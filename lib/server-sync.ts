import { File as FsFile, Paths } from 'expo-file-system';
import {
  createUploadTask,
  FileSystemUploadType,
} from 'expo-file-system/legacy';
import * as SecureStore from 'expo-secure-store';

import {
  deleteAppSetting,
  exportDatabaseBackupBytes,
  getAppSetting,
  setAppSetting,
} from '@/lib/database';
import { getBinaryAppVersion } from '@/lib/nitro-ota';

const SERVER_SYNC_CONFIG_STORE_KEY = 'apex.server-sync.config.v1';
const SETTING_KEY_DIRTY = 'server_sync_dirty';
const SETTING_KEY_LAST_SUCCESS_AT = 'server_sync_last_success_at';
const SETTING_KEY_LAST_ERROR = 'server_sync_last_error';

const SYNC_DEBOUNCE_MS = 5_000;
const SYNC_TIMEOUT_MS = 30_000;
const FOREGROUND_STALE_MS = 6 * 60 * 60 * 1000;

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
};

export type ServerSyncResult =
  | {
      ok: true;
      receivedAt: string;
      sizeBytes: number;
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

type StatusListener = (status: ServerSyncStatus) => void;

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
const statusListeners = new Set<StatusListener>();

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
    };
  } catch {
    return {
      dirty: false,
      lastSuccessAt: null,
      lastError: null,
      inFlight: inFlightPromise !== null,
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

export function subscribeServerSyncStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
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

async function uploadSnapshotOnce(config: ServerSyncConfig): Promise<ServerSyncResult> {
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
    const bytes = await exportDatabaseBackupBytes();
    const byteLength = bytes.byteLength;

    tempFile = new FsFile(
      Paths.cache,
      `apex-sync-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.db`
    );
    tempFile.create({ overwrite: true });
    tempFile.write(bytes);

    const headers: Record<string, string> = {
      Authorization: `Bearer ${config.syncToken}`,
      'Content-Type': 'application/vnd.sqlite3',
      'X-Apex-Client-Time': new Date().toISOString(),
      'X-Apex-App-Version': getBinaryAppVersion(),
    };

    if (config.cfClientId && config.cfClientSecret) {
      headers['CF-Access-Client-Id'] = config.cfClientId;
      headers['CF-Access-Client-Secret'] = config.cfClientSecret;
    }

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
    return { ok: true, receivedAt, sizeBytes };
  } catch (error) {
    const message = getErrorMessage(error, timedOut);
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

function executeSyncWithGuard(requireEnabled: boolean): Promise<ServerSyncResult> {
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

      return await uploadSnapshotOnce(config);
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
      void executeSyncWithGuard(true);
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

  return executeSyncWithGuard(false);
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
    void executeSyncWithGuard(true);
  }, SYNC_DEBOUNCE_MS);
}

export async function syncOnForegroundIfNeeded(): Promise<void> {
  try {
    const config = await loadServerSyncConfig();
    if (!config.enabled) {
      return;
    }

    const status = await loadServerSyncStatus();
    const isStale =
      status.lastSuccessAt === null || Date.now() - status.lastSuccessAt > FOREGROUND_STALE_MS;

    if (!status.dirty && !isStale) {
      return;
    }

    await executeSyncWithGuard(true);
  } catch {
    // Fail silently in the background.
  }
}
