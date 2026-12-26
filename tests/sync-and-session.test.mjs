import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { compileFunction } from 'node:vm';
import { gunzipSync } from 'node:zlib';
import ts from 'typescript';

import { getRestReadout, nextClockTickMs } from '../screens/workouts/session-clock.ts';

const require = createRequire(import.meta.url);

// Load a fresh copy per test so timers, config and subscribers are isolated.
// Inject only native dependencies. Compression and the sync state machine are real.
function loadModule(file, mocks, globals = {}) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const load = compileFunction(outputText, ['exports', 'require', ...Object.keys(globals)]);
  load(exports, (name) => mocks[name] ?? require(name), ...Object.values(globals));
  return exports;
}

const reply = (body, status = 200) => ({
  status, ok: status >= 200 && status < 300, text: async () => JSON.stringify(body),
});

function setupSync({ fetch, upload, applyAgentOps }) {
  const settings = new Map([['server_sync_last_success_at', String(Date.now())]]);
  const timers = new Map();
  const snapshot = new Uint8Array(150_000).map((_, i) => i % 251);
  let file;
  const sync = loadModule('../lib/server-sync.ts', {
    'expo-secure-store': {
      getItemAsync: async () => JSON.stringify({
        enabled: true, serverUrl: 'https://test.invalid', syncToken: 'test',
      }),
    },
    'expo-file-system': {
      Directory: class {},
      Paths: { cache: 'cache' },
      File: class {
        create() {}
        write(bytes) { file = bytes; }
      },
    },
    'expo-file-system/legacy': {
      FileSystemUploadType: {},
      createUploadTask: () => ({ uploadAsync: () => upload(file) }),
    },
    '@/lib/nitro-ota': { getBinaryAppVersion: () => 'test' },
    '@/lib/database': {
      getAppSettings: async () => new Map(settings),
      setAppSetting: async (key, value) => settings.set(key, value),
      deleteAppSetting: async (key) => settings.delete(key),
      exportDatabaseBackupBytes: async () => snapshot,
      applyAgentOps,
    },
  }, {
    fetch,
    setTimeout(callback, ms) {
      if (ms === 0) queueMicrotask(callback);
      else timers.set(callback, ms);
      return callback;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  return { sync, settings, timers, snapshot };
}

test('lost acknowledgement refreshes committed data and retries without another edit', async () => {
  let attempts = 0;
  let refreshes = 0;
  const { sync, settings, timers } = setupSync({
    fetch: async (_, { method }) => {
      if (method === 'GET') return reply({ ops: [{ opId: 'a' }] });
      assert.equal(refreshes, 1);
      if (++attempts === 1) throw new Error('offline');
      return reply({ ok: true });
    },
    applyAgentOps: async () => ({ appliedCount: attempts ? 0 : 1, errorCount: 0, acks: [{ opId: 'a' }] }),
    upload: async () => ({ status: 200, body: '{"ok":true}' }),
  });
  sync.registerSyncDataChangedHandler(() => { refreshes++; });
  await sync.syncOnForegroundIfNeeded();
  assert.equal(settings.get('server_sync_dirty'), '1');
  assert.deepEqual([...timers.values()], [15_000]);
  const retry = timers.keys().next().value;
  timers.delete(retry);
  retry();
  await new Promise(setImmediate);
  assert.equal(attempts, 2);
  assert.equal(refreshes, 1);
  assert.equal(settings.get('server_sync_dirty'), '0');
  assert.equal(settings.has('server_sync_last_error'), false);
});

test('manual sync during a clean poll awaits a forced upload with lossless gzip and raw fallback', async () => {
  const poll = Promise.withResolvers();
  const started = Promise.withResolvers();
  let requests = 0;
  const uploads = [];
  const { sync, snapshot } = setupSync({
    fetch: async () => {
      started.resolve();
      if (++requests === 1) await poll.promise;
      return reply({ ops: [] });
    },
    upload: async (bytes) => {
      uploads.push(bytes);
      return uploads.length === 1 ? { status: 415 } : { status: 200, body: '{"ok":true}' };
    },
  });
  const foreground = sync.syncOnForegroundIfNeeded();
  await started.promise;
  const manual = sync.syncNow();
  poll.resolve();
  await foreground;
  assert.equal((await manual).ok, true);
  assert.equal(uploads.length, 2);
  assert.deepEqual(new Uint8Array(gunzipSync(uploads[0])), snapshot);
  assert.deepEqual(uploads[1], snapshot);
});

test('edits during an upload stay dirty and respect backoff, permanent conflicts do not auto-retry', async () => {
  for (const status of [200, 503, 409]) {
    const { sync, settings, timers } = setupSync({
      fetch: async () => reply({ ops: [] }),
      upload: async () => {
        if (status !== 409) sync.requestSync();
        return { status, body: '{"ok":true}' };
      },
    });
    const result = await sync.syncNow();
    assert.equal(result.ok, status === 200);
    assert.equal(settings.get('server_sync_dirty'), '1');
    assert.deepEqual([...timers.values()].map((ms) => Math.round(ms / 1000)),
      status === 409 ? [] : [status === 200 ? 5 : 15]);
  }
});

test('invalid successful HTTP responses cannot clear pending changes', async () => {
  for (const body of [{ ok: false, ops: [] }, {}, { ops: [{}] }]) {
    let uploaded = false;
    const { sync, settings } = setupSync({
      fetch: async () => reply(body),
      upload: async () => { uploaded = true; },
    });
    assert.equal((await sync.syncNow()).ok, false);
    assert.equal(uploaded, false);
    assert.equal(settings.get('server_sync_dirty'), '1');
  }
});

test('rest timer rounds up until the deadline, shows Ready, and realigns delayed ticks', () => {
  assert.deepEqual(getRestReadout(999, 1000), { durationMs: 1000, phase: 'counting' });
  assert.equal(getRestReadout(1000, 1000).phase, 'ready');
  assert.equal(getRestReadout(1999, 1000).phase, 'ready');
  assert.deepEqual(getRestReadout(2000, 1000), { durationMs: 1000, phase: 'overtime' });
  assert.equal(nextClockTickMs(999, 1000), 1);
  assert.equal(nextClockTickMs(1000, 1000), 1000);
  assert.equal(nextClockTickMs(6345, 1000), 655);
});

test('location watch stops after the first fix or late registration after timeout', async () => {
  for (const timeout of [true, false]) {
    let removals = 0;
    let cachedReads = 0;
    const registration = Promise.withResolvers();
    const location = loadModule('../lib/location.ts', {
      'expo-location': {
        Accuracy: { Balanced: 3 },
        getForegroundPermissionsAsync: async () => ({ granted: true }),
        hasServicesEnabledAsync: async () => true,
        getLastKnownPositionAsync: async () => { cachedReads++; },
        watchPositionAsync: (options, callback) => {
          assert.equal(options.mayShowUserSettingsDialog, false);
          if (!timeout) callback({ coords: { latitude: 1, longitude: 2, accuracy: 3 } });
          return registration.promise;
        },
      },
    });
    const result = await location.getCurrentCoordinates({ timeoutMs: 5, allowLastKnown: false });
    assert.equal(result.ok, !timeout);
    if (timeout) assert.equal(result.reason, 'timeout');
    registration.resolve({ remove: () => { removals++; } });
    await new Promise(setImmediate);
    assert.equal(removals, 1);
    assert.equal(cachedReads, 0);
  }
});

test('finishing is atomic, preserves the draft on failure and reads sets without a temp sort', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let setPlan;
  const executor = {
    execAsync: async (sql) => db.exec(sql),
    runAsync: async (sql, ...args) => db.prepare(sql).run(...args),
    getFirstAsync: async (sql, ...args) => db.prepare(sql).get(...args) ?? null,
    getAllAsync: async (sql, ...args) => {
      if (/FROM workout_session_sets\s+ORDER BY/i.test(sql)) {
        setPlan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all().map((row) => row.detail).join(' ');
      }
      return db.prepare(sql).all(...args);
    },
    async withTransactionAsync(task) {
      db.exec('BEGIN');
      try {
        await task();
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  let id = 0;
  const weight = loadModule('../lib/weight.ts', {});
  const database = loadModule('../lib/database.ts', {
    'expo-file-system': {},
    'expo-sqlite': { openDatabaseAsync: async () => executor },
    '@/constants/workout': { DEFAULT_REST_SECONDS: 90 },
    '@/constants/app-themes': {},
    '@/lib/weight': weight,
    '@/lib/agent-ops': loadModule('../lib/agent-ops.ts', {}),
    '@/lib/gyms': loadModule('../lib/gyms.ts', { './weight': weight }),
    '@/lib/provenance': { normalizeAuthorSource: (value) => value },
    '@/lib/id': { createId: () => String(++id) },
  });
  await database.initializeDatabase();
  db.exec(`
    INSERT INTO workouts (id, name, created_at) VALUES ('w', 'Push', 1);
    INSERT INTO active_workout_session VALUES (1, '{}', 1);
    CREATE TRIGGER fail_finish BEFORE INSERT ON app_settings
      BEGIN SELECT RAISE(ABORT, 'failed dirty marker'); END;
  `);
  const input = { workoutId: 'w', sets: [2, 1].map((setNumber) => ({
    workoutExerciseId: 'e', exerciseName: 'Press', setNumber, reps: 5, weightKg: 10,
  })) };
  const finish = () => database.createWorkoutSession(input, { finishActiveSession: true });
  await assert.rejects(finish(), /failed dirty marker/);
  assert.equal(db.prepare('SELECT count(*) n FROM active_workout_session').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM workout_sessions').get().n, 0);
  db.exec('DROP TRIGGER fail_finish');
  await finish();
  assert.equal(db.prepare('SELECT count(*) n FROM active_workout_session').get().n, 0);
  const settings = await database.getAppSettings(['server_sync_dirty']);
  assert.equal(settings.get('server_sync_dirty'), '1');
  const [workout] = await database.listWorkouts();
  assert.deepEqual(workout.sessions[0].sets.map((item) => item.setNumber), [1, 2]);
  assert.match(setPlan, /idx_workout_session_sets_session_id_set_number/);
  assert.doesNotMatch(setPlan, /TEMP B-TREE/);
});
