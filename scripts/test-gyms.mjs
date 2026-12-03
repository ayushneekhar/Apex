#!/usr/bin/env node
/**
 * Unit and SQLite integration tests for Apex Gym Location Logging,
 * GPS auto-detection, per-gym equipment/plate calculations, default templates,
 * schema migrations, and agent-ops compatibility.
 *
 * Compiles lib/weight.ts, lib/gyms.ts, and lib/agent-ops.ts into a temp directory
 * via TypeScript and executes all tests against a real in-memory SQLite database
 * via Node 22's built-in node:sqlite.
 *
 * Usage: node scripts/test-gyms.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const require = createRequire(import.meta.url);
const ts = require(path.join(REPO_ROOT, 'node_modules', 'typescript'));

const tmpOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-gyms-test-'));
process.on('exit', () => {
  try {
    fs.rmSync(tmpOutDir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup
  }
});

function transpileFile(relSourcePath, outFileName) {
  const sourceText = fs.readFileSync(path.join(REPO_ROOT, relSourcePath), 'utf8');
  const transpiled = ts.transpileModule(sourceText, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const outPath = path.join(tmpOutDir, outFileName);
  fs.writeFileSync(outPath, transpiled.outputText, 'utf8');
  return outPath;
}

transpileFile('lib/weight.ts', 'weight.js');
const gymsPath = transpileFile('lib/gyms.ts', 'gyms.js');
const agentOpsPath = transpileFile('lib/agent-ops.ts', 'agent-ops.js');

const gymsMod = await import(pathToFileURL(gymsPath).href);
const agentOpsMod = await import(pathToFileURL(agentOpsPath).href);

const {
  applyGymTemplatesToWorkouts,
  calculateBarbellPlatesPerSide,
  calculateDistanceMeters,
  createStandardGymPreset,
  findNearestMatchingGym,
  formatDistanceMeters,
  formatGymSettingsChips,
  getEffectiveWeightStepKg,
  getEffectiveWeightUnit,
  inferExerciseEquipmentKind,
  normalizeGymSettings,
  parseGymSettingsJson,
  resolveGymForLocation,
  runGymLocationMigrations,
  snapWeightToGymEquipmentKg,
} = gymsMod.default ?? gymsMod;

const {
  applyAgentOpsInDb,
  listAgentChangeLogInDb,
  runAgentProvenanceMigrations,
  undoAgentChangeInDb,
} = agentOpsMod.default ?? agentOpsMod;

function createSqliteExecutor() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');

  const exec = {
    async execAsync(source) {
      db.exec(source);
    },
    async runAsync(source, ...params) {
      const stmt = db.prepare(source);
      return stmt.run(...params);
    },
    async getFirstAsync(source, ...params) {
      const stmt = db.prepare(source);
      const row = stmt.get(...params);
      return row ?? null;
    },
    async getAllAsync(source, ...params) {
      const stmt = db.prepare(source);
      return stmt.all(...params);
    },
    async withTransactionAsync(task) {
      db.exec('BEGIN;');
      try {
        await task();
        db.exec('COMMIT;');
      } catch (err) {
        db.exec('ROLLBACK;');
        throw err;
      }
    },
  };

  return { db, exec };
}

async function seedLegacySchema(exec) {
  await exec.execAsync(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE app_settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
    CREATE TABLE workouts (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      template_order INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      weeks_completed INTEGER NOT NULL DEFAULT 0,
      archived_at INTEGER
    );
    CREATE TABLE workout_exercises (
      id TEXT PRIMARY KEY NOT NULL,
      workout_id TEXT NOT NULL,
      name TEXT NOT NULL,
      sets INTEGER NOT NULL,
      reps INTEGER NOT NULL,
      rest_seconds INTEGER NOT NULL DEFAULT 90,
      start_weight_kg REAL NOT NULL,
      overload_increment_kg REAL NOT NULL,
      sort_order INTEGER NOT NULL,
      superset_with_exercise_id TEXT,
      FOREIGN KEY (workout_id) REFERENCES workouts(id) ON DELETE CASCADE
    );
    CREATE TABLE workout_sessions (
      id TEXT PRIMARY KEY NOT NULL,
      workout_id TEXT NOT NULL,
      performed_at INTEGER NOT NULL,
      duration_ms INTEGER,
      bodyweight_kg REAL,
      FOREIGN KEY (workout_id) REFERENCES workouts(id) ON DELETE CASCADE
    );
    CREATE TABLE workout_session_sets (
      id TEXT PRIMARY KEY NOT NULL,
      session_id TEXT NOT NULL,
      workout_exercise_id TEXT NOT NULL,
      exercise_name TEXT NOT NULL,
      set_number INTEGER NOT NULL,
      reps INTEGER NOT NULL,
      weight_kg REAL NOT NULL,
      is_warmup INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (session_id) REFERENCES workout_sessions(id) ON DELETE CASCADE
    );
    CREATE TABLE workout_session_exercise_notes (
      id TEXT PRIMARY KEY NOT NULL,
      session_id TEXT NOT NULL,
      workout_exercise_id TEXT NOT NULL,
      exercise_name TEXT NOT NULL,
      note TEXT NOT NULL,
      FOREIGN KEY (session_id) REFERENCES workout_sessions(id) ON DELETE CASCADE
    );
    INSERT INTO workouts VALUES ('w1', 'Push A', 1, 1700000000000, 0, NULL);
    INSERT INTO workout_exercises VALUES ('e1', 'w1', 'Bench Press', 3, 8, 90, 60, 2.5, 0, NULL);
    INSERT INTO workout_sessions VALUES ('s_old', 'w1', 1700050000000, 2400000, 75);
  `);
}

function makeGym(overrides = {}) {
  return {
    id: 'gym_1',
    name: 'Iron Forge',
    latitude: 37.7749,
    longitude: -122.4194,
    radiusMeters: 200,
    isDefault: false,
    settings: normalizeGymSettings(null),
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
    ...overrides,
  };
}

describe('Gym SQLite migration & agent-ops compatibility', () => {
  it('migrates legacy DB idempotently and preserves location columns across agent ops & undo', async () => {
    const { exec } = createSqliteExecutor();
    await seedLegacySchema(exec);

    // Run both migrations twice to guarantee idempotency
    await runGymLocationMigrations(exec);
    await runAgentProvenanceMigrations(exec);
    await runGymLocationMigrations(exec);
    await runAgentProvenanceMigrations(exec);

    // Verify gyms table exists and can store a gym
    const settingsJson = JSON.stringify(createStandardGymPreset('kg'));
    await exec.runAsync(
      `INSERT INTO gyms (id, name, latitude, longitude, radius_meters, is_default, settings_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);`,
      'gym_home',
      'Home Garage',
      37.7749,
      -122.4194,
      150,
      1,
      settingsJson,
      1700000000000,
      1700000000000
    );

    // Legacy session has NULL location fields
    const oldSession = await exec.getFirstAsync(
      'SELECT gym_id, location_name, latitude, longitude FROM workout_sessions WHERE id = ?;',
      's_old'
    );
    assert.deepEqual(
      { ...oldSession },
      { gym_id: null, location_name: null, latitude: null, longitude: null }
    );

    // Agent logs a session with gym location metadata, then updates it, then undoes the update
    const res = await applyAgentOpsInDb(exec, [
      {
        opId: 'op_log_loc',
        type: 'log_session',
        agentName: 'coach-ai',
        payload: {
          id: 's_loc_1',
          workoutId: 'w1',
          performedAt: 1700200000000,
          gymId: 'gym_home',
          locationName: 'Home Garage',
          latitude: 37.7749,
          longitude: -122.4194,
          sets: [{ exerciseName: 'Bench Press', setNumber: 1, reps: 8, weightKg: 80 }],
        },
      },
      {
        opId: 'op_update_loc',
        type: 'update_session',
        agentName: 'coach-ai',
        payload: {
          sessionId: 's_loc_1',
          locationName: 'Downtown Gym',
          gymId: null,
        },
      },
    ]);

    assert.equal(res.appliedCount, 2);
    assert.equal(res.errorCount, 0);

    const updated = await exec.getFirstAsync(
      'SELECT gym_id, location_name, latitude, longitude FROM workout_sessions WHERE id = ?;',
      's_loc_1'
    );
    assert.equal(updated.gym_id, null);
    assert.equal(updated.location_name, 'Downtown Gym');
    assert.equal(updated.latitude, 37.7749);

    const changes = await listAgentChangeLogInDb(exec);
    const updateChange = changes.find((c) => c.opId === 'op_update_loc');
    assert.ok(updateChange);
    await undoAgentChangeInDb(exec, updateChange.id);

    const restored = await exec.getFirstAsync(
      'SELECT gym_id, location_name, latitude, longitude FROM workout_sessions WHERE id = ?;',
      's_loc_1'
    );
    assert.deepEqual(
      { ...restored },
      {
        gym_id: 'gym_home',
        location_name: 'Home Garage',
        latitude: 37.7749,
        longitude: -122.4194,
      }
    );
  });
});

describe('GPS distance calculation & gym auto-detection', () => {
  it('computes accurate Haversine distances and formats them cleanly', () => {
    // ~111m per 0.001 deg latitude
    const dist = calculateDistanceMeters(37.7749, -122.4194, 37.7759, -122.4194);
    assert.ok(dist > 105 && dist < 118, `expected ~111m, got ${dist}`);
    assert.equal(formatDistanceMeters(84), '84m');
    assert.equal(formatDistanceMeters(1450), '1.5 km');
  });

  it('matches nearest gym within radius and falls back to default when out of range', () => {
    const gymA = makeGym({
      id: 'gym_a',
      name: 'Commercial Gym',
      latitude: 37.7749,
      longitude: -122.4194,
      radiusMeters: 200,
    });
    const gymB = makeGym({
      id: 'gym_b',
      name: 'Home Gym',
      latitude: 37.785,
      longitude: -122.409,
      radiusMeters: 150,
      isDefault: true,
    });

    // Inside gymA radius (~55m away)
    const hitA = findNearestMatchingGym([gymA, gymB], {
      latitude: 37.7754,
      longitude: -122.4194,
    });
    assert.equal(hitA?.gym.id, 'gym_a');
    assert.ok(hitA.distanceMeters < 80);

    // Far away -> resolves to default fallback gymB
    const far = resolveGymForLocation([gymA, gymB], {
      latitude: 37.9,
      longitude: -122.5,
    });
    assert.equal(far.matchedBy, 'default');
    assert.equal(far.gym?.id, 'gym_b');

    // No GPS coords -> resolves to default fallback gymB
    const noGps = resolveGymForLocation([gymA, gymB], null);
    assert.equal(noGps.matchedBy, 'default');
    assert.equal(noGps.gym?.id, 'gym_b');
  });
});

describe('Per-gym equipment settings, plate calculator & snapping', () => {
  it('calculates per-side barbell plate breakdowns for KG and LB gyms', () => {
    const kgGym = makeGym({ settings: createStandardGymPreset('kg') });
    // 100 kg = 20 kg bar + (25 + 15) per side
    const kg100 = calculateBarbellPlatesPerSide(
      100,
      kgGym.settings.equipment.barbellWeightKg,
      kgGym.settings.equipment.availablePlatesKg
    );
    assert.equal(kg100.exact, true);
    assert.deepEqual(kg100.perSideKg, [25, 15]);
    assert.equal(kg100.achievableTotalKg, 100);

    // Non-exact weight (e.g. 61 kg on 2.5 kg smallest pair -> 60 kg achievable)
    const kg61 = calculateBarbellPlatesPerSide(61, 20, [25, 20, 15, 10, 5, 2.5, 1.25]);
    assert.equal(kg61.exact, false);
    assert.equal(kg61.achievableTotalKg, 60);

    // LB gym: 135 lb = 45 lb bar + 45 lb plate per side
    const lbGym = makeGym({ settings: createStandardGymPreset('lb') });
    assert.equal(getEffectiveWeightUnit('kg', lbGym), 'lb');
    const lb135Kg = 135 / 2.2046226218;
    const lbBreakdown = calculateBarbellPlatesPerSide(
      lb135Kg,
      lbGym.settings.equipment.barbellWeightKg,
      lbGym.settings.equipment.availablePlatesKg
    );
    assert.equal(lbBreakdown.exact, true);
    assert.equal(lbBreakdown.perSideKg.length, 1);
  });

  it('infers equipment kind and snaps/clamps dumbbell & cable weights', () => {
    assert.equal(inferExerciseEquipmentKind('Bench Press'), 'barbell');
    assert.equal(inferExerciseEquipmentKind('Incline Dumbbell Press'), 'dumbbell');
    assert.equal(inferExerciseEquipmentKind('Lat Pulldown'), 'cable');
    assert.equal(inferExerciseEquipmentKind('Cable Lateral Raise'), 'dumbbell'); // lateral raise -> dumbbell

    const homeGym = makeGym({
      settings: createStandardGymPreset('home_kg'),
    });
    assert.equal(getEffectiveWeightStepKg(homeGym, 'Dumbbell Curl', 'kg'), 2.5);

    // Clamps dumbbell weight to home gym's 32.5 kg max
    const clamped = snapWeightToGymEquipmentKg(40, homeGym, 'Dumbbell Row', 'kg');
    assert.equal(clamped.weightKg, 32.5);
    assert.equal(clamped.clampedToMax, true);

    // Snaps barbell warm-up to available plates
    const snappedBar = snapWeightToGymEquipmentKg(51.2, homeGym, 'Back Squat', 'kg');
    assert.equal(snappedBar.weightKg, 50);

    // Parses corrupted JSON safely
    const safeSettings = parseGymSettingsJson('{bad json');
    assert.deepEqual(safeSettings.defaultTemplateIds, []);

    const chips = formatGymSettingsChips(homeGym, 'kg');
    assert.ok(chips.some((c) => c.includes('Bar')));
    assert.ok(chips.some((c) => c.includes('DB')));
  });
});

describe('Per-gym default templates (prioritize & filter modes)', () => {
  const workouts = [
    { id: 'w1', name: 'Push A' },
    { id: 'w2', name: 'Pull A' },
    { id: 'w3', name: 'Legs A' },
    { id: 'w4', name: 'Home Full Body' },
  ];

  it('pins gym templates to the top in prioritize mode', () => {
    const gym = makeGym({
      settings: normalizeGymSettings({
        defaultTemplateIds: ['w4', 'w2'],
        templateMode: 'prioritize',
      }),
    });

    const result = applyGymTemplatesToWorkouts(workouts, gym, false);
    assert.deepEqual(
      result.workouts.map((w) => w.id),
      ['w4', 'w2', 'w1', 'w3']
    );
    assert.equal(result.isFiltering, false);
    assert.equal(result.hiddenCount, 0);
    assert.ok(result.gymTemplateIdSet.has('w4'));
  });

  it('filters to gym templates in filter mode and supports showAllOverride', () => {
    const gym = makeGym({
      settings: normalizeGymSettings({
        defaultTemplateIds: ['w4'],
        templateMode: 'filter',
      }),
    });

    const filtered = applyGymTemplatesToWorkouts(workouts, gym, false);
    assert.deepEqual(
      filtered.workouts.map((w) => w.id),
      ['w4']
    );
    assert.equal(filtered.isFiltering, true);
    assert.equal(filtered.hiddenCount, 3);

    const overridden = applyGymTemplatesToWorkouts(workouts, gym, true);
    assert.deepEqual(
      overridden.workouts.map((w) => w.id),
      ['w4', 'w1', 'w2', 'w3']
    );
    assert.equal(overridden.isFiltering, false);
  });
});
