import { File as FsFile, Paths } from 'expo-file-system';
import {
  createUploadTask,
  FileSystemUploadType,
} from 'expo-file-system/legacy';
import * as SecureStore from 'expo-secure-store';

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

const SYNC_DEBOUNCE_MS = 5_000;
const SYNC_TIMEOUT_MS = 30_000;
const FOREGROUND_STALE_MS = 6 * 60 * 60 * 1000;
const FOREGROUND_MIN_INTERVAL_MS = 10_000;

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
const statusListeners = new Set<StatusListener>();
const dataChangedListeners = new Set<DataChangedListener>();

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
  try {
    const raw = await SecureStore.getItemAsync(SERVER_SYNC_CONFIG_STORE_KEY);
    if (!raw) {
      return { ...DEFAULT_SERVER_SYNC_CONFIG };
    }

    const parsed = JSON.parse(raw) as Partial<ServerSyncConfig>;
    return normalizeConfig(parsed);
  } catch {
    return { ...DEFAULT_SERVER_SYNC_CONFIG };
  }
}

export async function saveServerSyncConfig(config: ServerSyncConfig): Promise<ServerSyncConfig> {
  const normalized = normalizeConfig(config);
  await SecureStore.setItemAsync(SERVER_SYNC_CONFIG_STORE_KEY, JSON.stringify(normalized));
  return normalized;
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

async function recordSyncSuccess(clearDirty: boolean): Promise<void> {
  try {
    await Promise.all([
      setAppSetting(SETTING_KEY_LAST_SUCCESS_AT, String(Date.now())),
      deleteAppSetting(SETTING_KEY_LAST_ERROR),
      ...(clearDirty ? [setAppSetting(SETTING_KEY_DIRTY, '0')] : []),
    ]);
  } catch {
    // Best-effort status persistence.
  }
}

async function recordSyncError(message: string): Promise<void> {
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

async function syncOnce(
  config: ServerSyncConfig,
  options: { uploadIfClean: boolean }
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

  const startVersion = mutationVersion;
  let timedOut = false;
  let tempFile: FsFile | null = null;
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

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

    // Step 2: Upload the current phone SQLite snapshot (now reflecting applied agent ops)
    const bytes = await exportDatabaseBackupBytes();
    const byteLength = bytes.byteLength;

    tempFile = new FsFile(
      Paths.cache,
      `apex-sync-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.db`
    );
    tempFile.create({ overwrite: true });
    tempFile.write(bytes);

    const headers = buildAuthHeaders(config, {
      'Content-Type': 'application/vnd.sqlite3',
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

    await recordSyncSuccess(mutationVersion === startVersion);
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
  } finally {
    if (timeoutId !== null) {
      clearTimeout(timeoutId);
    }

    if (tempFile) {
      try {
        if (tempFile.exists) {
          tempFile.delete();
        }
      } catch {
        // Best-effort temp file cleanup.
      }
    }
  }
}

function executeSyncWithGuard(
  requireEnabled: boolean,
  uploadIfClean = true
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

      return await syncOnce(config, { uploadIfClean });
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
      void executeSyncWithGuard(true, true);
    }
  });

  return run;
}

export async function syncNow(): Promise<ServerSyncResult> {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }

  if (inFlightPromise) {
    rerunRequested = true;
    return inFlightPromise;
  }

  return executeSyncWithGuard(false, true);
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

  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    void executeSyncWithGuard(true, true);
  }, SYNC_DEBOUNCE_MS);
}

export async function syncOnForegroundIfNeeded(): Promise<void> {
  try {
    const config = await loadServerSyncConfig();
    if (!config.enabled) {
      return;
    }

    const now = Date.now();
    const status = await loadServerSyncStatus();
    const isStale =
      status.lastSuccessAt === null || now - status.lastSuccessAt > FOREGROUND_STALE_MS;
    const needsUpload = status.dirty || isStale;

    if (!needsUpload && now - lastForegroundCheckAt < FOREGROUND_MIN_INTERVAL_MS) {
      return;
    }

    lastForegroundCheckAt = now;
    await executeSyncWithGuard(true, needsUpload);
  } catch {
    // Fail silently in the background.
  }
}
