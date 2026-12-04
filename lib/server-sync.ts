import { Directory, File as FsFile, Paths } from 'expo-file-system';
import {
  createUploadTask,
  FileSystemUploadType,
} from 'expo-file-system/legacy';
import * as SecureStore from 'expo-secure-store';
import { gzipSync } from 'fflate';

import {
  applyAgentOps,
  deleteAppSetting,
  exportDatabaseBackupBytes,
  getAppSetting,
  setAppSetting,
} from '@/lib/database';
import { getBinaryAppVersion } from '@/lib/nitro-ota';
import type { AgentOp, AgentOpAck } from '@/types/workout';

const SERVER_SYNC_CONFIG_STORE_KEY = 'apex.server-sync.config.v1';
const SETTING_KEY_DIRTY = 'server_sync_dirty';
const SETTING_KEY_LAST_SUCCESS_AT = 'server_sync_last_success_at';
const SETTING_KEY_LAST_ERROR = 'server_sync_last_error';
const SETTING_KEY_LAST_SYNCED_HASH = 'server_sync_last_synced_hash';

const SYNC_DEBOUNCE_MS = 5_000;
const SYNC_TIMEOUT_MS = 30_000;
const FOREGROUND_STALE_MS = 6 * 60 * 60 * 1000;
const FOREGROUND_MIN_INTERVAL_MS = 10_000;
const OFFLINE_BACKOFF_STEPS_MS = [15_000, 60_000, 5 * 60_000] as const;

export type ServerSyncConfig = {
  enabled: boolean;
  serverUrl: string;
  syncToken: string;
  cfClientId: string;
  cfClientSecret: string;
};

export type ServerSyncStatus = {
  dirty: boolean;
  lastSuccessAt: number | null;
  lastError: string | null;
  inFlight: boolean;
  lastAppliedOpsCount: number;
};

export type ServerSyncResult =
  | {
      ok: true;
      receivedAt: string;
      sizeBytes: number;
      appliedOpsCount: number;
      errorOpsCount: number;
    }
  | {
      ok: false;
      error: string;
    };

type ServerSyncResponsePayload = {
  ok?: unknown;
  receivedAt?: unknown;
  sizeBytes?: unknown;
  error?: unknown;
  message?: unknown;
};

type OpsFetchResponsePayload = {
  ok?: unknown;
  ops?: unknown;
  error?: unknown;
};

type StatusListener = (status: ServerSyncStatus) => void;
type DataChangedListener = () => Promise<void> | void;

export const DEFAULT_SERVER_SYNC_CONFIG: ServerSyncConfig = {
  enabled: false,
  serverUrl: '',
  syncToken: '',
  cfClientId: '',
  cfClientSecret: '',
};

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let inFlightPromise: Promise<ServerSyncResult> | null = null;
let rerunRequested = false;
let mutationVersion = 0;
let lastForegroundCheckAt = 0;
let lastAppliedOpsCount = 0;
let consecutiveFailures = 0;
let nextAllowedAutoSyncAt = 0;
let cachedConfig: ServerSyncConfig | null = null;
let tempFilesSwept = false;
const statusListeners = new Set<StatusListener>();
const dataChangedListeners = new Set<DataChangedListener>();

/** Fast deterministic 64-bit FNV-1a + length fingerprint for pre-upload change detection. */
function fingerprintBytes(bytes: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= b ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${bytes.length}:${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0)
    .toString(16)
    .padStart(8, '0')}`;
}

function sweepOrphanedSyncTempFiles(): void {
  if (tempFilesSwept) {
    return;
  }
  tempFilesSwept = true;

  try {
    const cacheDir = new Directory(Paths.cache);
    if (!cacheDir.exists) {
      return;
    }
    for (const entry of cacheDir.list()) {
      if (
        entry instanceof FsFile &&
        entry.name.startsWith('apex-sync-') &&
        (entry.name.endsWith('.db') || entry.name.endsWith('.db.gz'))
      ) {
        try {
          entry.delete();
        } catch {
          // Best-effort cleanup.
        }
      }
    }
  } catch {
    // Ignore cache directory listing failures.
  }
}

export function normalizeServerUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function isValidServerUrl(url: string): boolean {
  const normalized = normalizeServerUrl(url);
  if (!/^https?:\/\//i.test(normalized)) {
    return false;
  }

  try {
    const parsed = new URL(normalized);
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

function normalizeConfig(raw: Partial<ServerSyncConfig> | null | undefined): ServerSyncConfig {
  return {
    enabled: raw?.enabled === true,
    serverUrl: typeof raw?.serverUrl === 'string' ? normalizeServerUrl(raw.serverUrl) : '',
    syncToken: typeof raw?.syncToken === 'string' ? raw.syncToken.trim() : '',
    cfClientId: typeof raw?.cfClientId === 'string' ? raw.cfClientId.trim() : '',
    cfClientSecret: typeof raw?.cfClientSecret === 'string' ? raw.cfClientSecret.trim() : '',
  };
}

export async function loadServerSyncConfig(): Promise<ServerSyncConfig> {
  if (cachedConfig !== null) {
    return { ...cachedConfig };
  }

  try {
    const raw = await SecureStore.getItemAsync(SERVER_SYNC_CONFIG_STORE_KEY);
    if (!raw) {
      cachedConfig = { ...DEFAULT_SERVER_SYNC_CONFIG };
      return { ...cachedConfig };
    }

    const parsed = JSON.parse(raw) as Partial<ServerSyncConfig>;
    cachedConfig = normalizeConfig(parsed);
    return { ...cachedConfig };
  } catch {
    return { ...DEFAULT_SERVER_SYNC_CONFIG };
  }
}

export async function saveServerSyncConfig(config: ServerSyncConfig): Promise<ServerSyncConfig> {
  const normalized = normalizeConfig(config);
  await SecureStore.setItemAsync(SERVER_SYNC_CONFIG_STORE_KEY, JSON.stringify(normalized));
  cachedConfig = normalized;
  return { ...normalized };
}

export async function loadServerSyncStatus(): Promise<ServerSyncStatus> {
  try {
    const [dirtyRaw, lastSuccessRaw, lastErrorRaw] = await Promise.all([
      getAppSetting(SETTING_KEY_DIRTY),
      getAppSetting(SETTING_KEY_LAST_SUCCESS_AT),
      getAppSetting(SETTING_KEY_LAST_ERROR),
    ]);

    const parsedLastSuccess =
      lastSuccessRaw !== null ? Number.parseInt(lastSuccessRaw, 10) : Number.NaN;

    return {
      dirty: dirtyRaw === '1',
      lastSuccessAt:
        Number.isFinite(parsedLastSuccess) && parsedLastSuccess > 0 ? parsedLastSuccess : null,
      lastError: lastErrorRaw && lastErrorRaw.trim().length > 0 ? lastErrorRaw : null,
      inFlight: inFlightPromise !== null,
      lastAppliedOpsCount,
    };
  } catch {
    return {
      dirty: false,
      lastSuccessAt: null,
      lastError: null,
      inFlight: inFlightPromise !== null,
      lastAppliedOpsCount,
    };
  }
}

async function emitStatusUpdate(): Promise<void> {
  if (statusListeners.size === 0) {
    return;
  }

  const status = await loadServerSyncStatus();
  for (const listener of statusListeners) {
    try {
      listener(status);
    } catch {
      // Never let a UI subscriber break background sync.
    }
  }
}

async function notifyDataChanged(): Promise<void> {
  for (const listener of dataChangedListeners) {
    try {
      await listener();
    } catch {
      // Never let a subscriber break background sync.
    }
  }
}

export function subscribeServerSyncStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
}

export function registerSyncDataChangedHandler(listener: DataChangedListener): () => void {
  dataChangedListeners.add(listener);
  return () => {
    dataChangedListeners.delete(listener);
  };
}

async function setDirtyFlag(dirty: boolean): Promise<void> {
  try {
    await setAppSetting(SETTING_KEY_DIRTY, dirty ? '1' : '0');
  } catch {
    // Best-effort status persistence.
  }
}

async function recordSyncSuccess(clearDirty: boolean, syncedHash?: string): Promise<void> {
  consecutiveFailures = 0;
  nextAllowedAutoSyncAt = 0;
  try {
    await Promise.all([
      setAppSetting(SETTING_KEY_LAST_SUCCESS_AT, String(Date.now())),
      deleteAppSetting(SETTING_KEY_LAST_ERROR),
      ...(clearDirty ? [setAppSetting(SETTING_KEY_DIRTY, '0')] : []),
      ...(syncedHash ? [setAppSetting(SETTING_KEY_LAST_SYNCED_HASH, syncedHash)] : []),
    ]);
  } catch {
    // Best-effort status persistence.
  }
}

async function recordSyncError(message: string): Promise<void> {
  const stepIndex = Math.min(consecutiveFailures, OFFLINE_BACKOFF_STEPS_MS.length - 1);
  consecutiveFailures += 1;
  nextAllowedAutoSyncAt = Date.now() + OFFLINE_BACKOFF_STEPS_MS[stepIndex];
  try {
    await Promise.all([
      setAppSetting(SETTING_KEY_LAST_ERROR, message),
      setAppSetting(SETTING_KEY_DIRTY, '1'),
    ]);
  } catch {
    // Best-effort status persistence.
  }
}

function getErrorMessage(error: unknown, timedOut: boolean): string {
  if (timedOut) {
    return 'Sync request timed out.';
  }

  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.trim();
  }

  return 'Sync failed.';
}

function extractResponseErrorMessage(status: number, bodyText: string): string {
  if (status === 401) {
    return 'Unauthorized (401): invalid sync token.';
  }

  try {
    const payload = JSON.parse(bodyText) as ServerSyncResponsePayload;
    if (typeof payload.error === 'string' && payload.error.trim().length > 0) {
      return payload.error.trim();
    }
    if (typeof payload.message === 'string' && payload.message.trim().length > 0) {
      return payload.message.trim();
    }
  } catch {
    // Ignore non-JSON error bodies.
  }

  return `Server returned ${status}.`;
}

function buildAuthHeaders(
  config: ServerSyncConfig,
  extra?: Record<string, string>
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.syncToken}`,
    ...extra,
  };

  if (config.cfClientId && config.cfClientSecret) {
    headers['CF-Access-Client-Id'] = config.cfClientId;
    headers['CF-Access-Client-Secret'] = config.cfClientSecret;
  }

  return headers;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

async function ackOpsOnServer(config: ServerSyncConfig, acks: AgentOpAck[]): Promise<void> {
  if (acks.length === 0) {
    return;
  }

  const response = await fetchWithTimeout(
    `${config.serverUrl}/pc/api/apex/ops/ack`,
    {
      method: 'POST',
      headers: buildAuthHeaders(config, {
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify({ acks }),
    },
    SYNC_TIMEOUT_MS
  );

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    throw new Error(extractResponseErrorMessage(response.status, bodyText));
  }
}

async function pullAndApplyPendingOps(config: ServerSyncConfig): Promise<{
  appliedCount: number;
  errorCount: number;
  hadOps: boolean;
}> {
  const response = await fetchWithTimeout(
    `${config.serverUrl}/pc/api/apex/ops?status=pending&limit=200`,
    {
      method: 'GET',
      headers: buildAuthHeaders(config),
    },
    SYNC_TIMEOUT_MS
  );

  // Gracefully support older pc-control servers without /ops endpoint
  if (response.status === 404) {
    return { appliedCount: 0, errorCount: 0, hadOps: false };
  }

  const bodyText = await response.text();
  if (!response.ok) {
    throw new Error(extractResponseErrorMessage(response.status, bodyText));
  }

  let payload: OpsFetchResponsePayload;
  try {
    payload = JSON.parse(bodyText) as OpsFetchResponsePayload;
  } catch {
    throw new Error('Server returned invalid JSON for pending ops.');
  }

  const rawOps = Array.isArray(payload.ops) ? (payload.ops as AgentOp[]) : [];
  if (rawOps.length === 0) {
    return { appliedCount: 0, errorCount: 0, hadOps: false };
  }

  const result = await applyAgentOps(rawOps);
  await ackOpsOnServer(config, result.acks);

  if (result.appliedCount > 0) {
    lastAppliedOpsCount = result.appliedCount;
    await notifyDataChanged();
  }

  return {
    appliedCount: result.appliedCount,
    errorCount: result.errorCount,
    hadOps: true,
  };
}

async function uploadSnapshotFile(
  config: ServerSyncConfig,
  payloadBytes: Uint8Array,
  compressed: boolean
): Promise<{
  response: Awaited<ReturnType<ReturnType<typeof createUploadTask>['uploadAsync']>>;
  timedOut: boolean;
}> {
  let timedOut = false;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const suffix = compressed ? '.db.gz' : '.db';
  const tempFile = new FsFile(
    Paths.cache,
    `apex-sync-${Date.now()}-${Math.random().toString(36).slice(2, 10)}${suffix}`
  );

  try {
    tempFile.create({ overwrite: true });
    tempFile.write(payloadBytes);

    const headers = buildAuthHeaders(config, {
      'Content-Type': 'application/vnd.sqlite3',
      ...(compressed ? { 'Content-Encoding': 'gzip' } : {}),
      'X-Apex-Client-Time': new Date().toISOString(),
      'X-Apex-App-Version': getBinaryAppVersion(),
    });

    const uploadTask = createUploadTask(`${config.serverUrl}/pc/api/apex/sync`, tempFile.uri, {
      httpMethod: 'POST',
      uploadType: FileSystemUploadType.BINARY_CONTENT,
      headers,
    });

    timeoutId = setTimeout(() => {
      timedOut = true;
      void uploadTask.cancelAsync().catch(() => undefined);
    }, SYNC_TIMEOUT_MS);

    const response = await uploadTask.uploadAsync();
    return { response, timedOut };
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }

    try {
      if (tempFile.exists) {
        tempFile.delete();
      }
    } catch {
      // Best-effort temp file cleanup.
    }
  }
}

async function syncOnce(
  config: ServerSyncConfig,
  options: { uploadIfClean: boolean; forceUpload?: boolean }
): Promise<ServerSyncResult> {
  if (!isValidServerUrl(config.serverUrl)) {
    const error = 'Server URL must start with https:// or http://.';
    await recordSyncError(error);
    return { ok: false, error };
  }

  if (!config.syncToken) {
    const error = 'Sync token is required.';
    await recordSyncError(error);
    return { ok: false, error };
  }

  sweepOrphanedSyncTempFiles();

  const startVersion = mutationVersion;
  let timedOut = false;

  try {
    // Step 1: Pull and apply any pending PC -> phone agent ops first
    const opsResult = await pullAndApplyPendingOps(config);

    // If this was a clean foreground check and no ops were applied, skip uploading the DB snapshot
    if (!options.uploadIfClean && opsResult.appliedCount === 0 && opsResult.errorCount === 0) {
      return {
        ok: true,
        receivedAt: new Date().toISOString(),
        sizeBytes: 0,
        appliedOpsCount: 0,
        errorOpsCount: 0,
      };
    }

    // Step 2: Serialize SQLite snapshot and skip upload if identical to last synced hash
    const bytes = await exportDatabaseBackupBytes();
    const byteLength = bytes.byteLength;
    const currentHash = fingerprintBytes(bytes);

    if (!options.forceUpload && opsResult.appliedCount === 0) {
      const [lastSyncedHash, lastSuccessRaw] = await Promise.all([
        getAppSetting(SETTING_KEY_LAST_SYNCED_HASH),
        getAppSetting(SETTING_KEY_LAST_SUCCESS_AT),
      ]);
      if (lastSyncedHash === currentHash && lastSuccessRaw !== null) {
        await recordSyncSuccess(mutationVersion === startVersion, currentHash);
        return {
          ok: true,
          receivedAt: new Date().toISOString(),
          sizeBytes: 0,
          appliedOpsCount: 0,
          errorOpsCount: opsResult.errorCount,
        };
      }
    }

    // Step 3: Gzip-compress SQLite snapshot (typically 70-80% smaller), falling back to raw on 415
    let uploadBytes: Uint8Array = bytes;
    let useGzip = false;
    try {
      const compressed = gzipSync(bytes, { level: 6 });
      if (compressed.byteLength < bytes.byteLength) {
        uploadBytes = compressed;
        useGzip = true;
      }
    } catch {
      uploadBytes = bytes;
      useGzip = false;
    }

    let uploadResult = await uploadSnapshotFile(config, uploadBytes, useGzip);
    timedOut = uploadResult.timedOut;

    if (useGzip && uploadResult.response?.status === 415) {
      // Backward compatibility for older pc-control servers without gzip support.
      uploadResult = await uploadSnapshotFile(config, bytes, false);
      timedOut = uploadResult.timedOut;
    }

    const response = uploadResult.response;

    if (!response) {
      const error = timedOut ? 'Sync request timed out.' : 'Sync upload was cancelled.';
      await recordSyncError(error);
      return { ok: false, error };
    }

    if (response.status < 200 || response.status >= 300) {
      const error = extractResponseErrorMessage(response.status, response.body);
      await recordSyncError(error);
      return { ok: false, error };
    }

    let payload: ServerSyncResponsePayload;
    try {
      payload = JSON.parse(response.body) as ServerSyncResponsePayload;
    } catch {
      const error = 'Server returned an invalid JSON response.';
      await recordSyncError(error);
      return { ok: false, error };
    }

    if (payload.ok !== true) {
      const error =
        typeof payload.error === 'string' && payload.error.trim().length > 0
          ? payload.error.trim()
          : 'Server rejected the sync payload.';
      await recordSyncError(error);
      return { ok: false, error };
    }

    const receivedAt =
      typeof payload.receivedAt === 'string' ? payload.receivedAt : new Date().toISOString();
    const sizeBytes =
      typeof payload.sizeBytes === 'number' && Number.isFinite(payload.sizeBytes)
        ? payload.sizeBytes
        : byteLength;

    await recordSyncSuccess(mutationVersion === startVersion, currentHash);
    return {
      ok: true,
      receivedAt,
      sizeBytes,
      appliedOpsCount: opsResult.appliedCount,
      errorOpsCount: opsResult.errorCount,
    };
  } catch (error) {
    const isAbort = error instanceof Error && error.name === 'AbortError';
    const message = getErrorMessage(error, timedOut || isAbort);
    await recordSyncError(message);
    return { ok: false, error: message };
  }
}

function executeSyncWithGuard(
  requireEnabled: boolean,
  uploadIfClean = true,
  forceUpload = false
): Promise<ServerSyncResult> {
  if (inFlightPromise) {
    if (requireEnabled) {
      rerunRequested = true;
    }
    return inFlightPromise;
  }

  const run = (async (): Promise<ServerSyncResult> => {
    try {
      const config = await loadServerSyncConfig();
      if (requireEnabled && !config.enabled) {
        return { ok: false, error: 'Server sync is disabled.' };
      }

      return await syncOnce(config, { uploadIfClean, forceUpload });
    } catch (error) {
      const message = getErrorMessage(error, false);
      await recordSyncError(message);
      return { ok: false, error: message };
    }
  })();

  inFlightPromise = run;
  void emitStatusUpdate();

  void run.finally(() => {
    inFlightPromise = null;
    void emitStatusUpdate();

    if (rerunRequested) {
      rerunRequested = false;
      void executeSyncWithGuard(true, true, false);
    }
  });

  return run;
}

export async function syncNow(): Promise<ServerSyncResult> {
  consecutiveFailures = 0;
  nextAllowedAutoSyncAt = 0;

  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }

  if (inFlightPromise) {
    rerunRequested = true;
    return inFlightPromise;
  }

  return executeSyncWithGuard(false, true, true);
}

export function requestSync(): void {
  mutationVersion += 1;
  void setDirtyFlag(true);

  if (inFlightPromise) {
    rerunRequested = true;
    return;
  }

  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }

  const delayMs = Math.max(SYNC_DEBOUNCE_MS, nextAllowedAutoSyncAt - Date.now());
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void executeSyncWithGuard(true, true, false);
  }, delayMs);
}

export async function syncOnForegroundIfNeeded(): Promise<void> {
  try {
    const config = await loadServerSyncConfig();
    if (!config.enabled) {
      return;
    }

    const now = Date.now();
    if (now < nextAllowedAutoSyncAt) {
      return;
    }

    const status = await loadServerSyncStatus();
    const isStale =
      status.lastSuccessAt === null || now - status.lastSuccessAt > FOREGROUND_STALE_MS;
    const needsUpload = status.dirty || isStale;

    if (!needsUpload && now - lastForegroundCheckAt < FOREGROUND_MIN_INTERVAL_MS) {
      return;
    }

    lastForegroundCheckAt = now;
    await executeSyncWithGuard(true, needsUpload, false);
  } catch {
    // Fail silently in the background.
  }
}
