#!/usr/bin/env node
/**
 * Integration tests for Apex agent provenance migrations, op application
 * (idempotency, FIFO ordering, per-op error isolation), and lossless single/batch undo.
 *
 * Compiles lib/agent-ops.ts into a temp directory via TypeScript and executes all tests
 * against a real in-memory SQLite database via Node 22's built-in node:sqlite.
 *
 * Usage: node scripts/test-agent-ops.mjs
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

const tmpOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-agent-ops-test-'));
process.on('exit', () => {
  try {
    fs.rmSync(tmpOutDir, { recursive: true, force: true });
  } catch {
    // Best-effort cleanup
  }
});

// Transpile lib/agent-ops.ts directly via the repo's TypeScript compiler
const sourceText = fs.readFileSync(path.join(REPO_ROOT, 'lib', 'agent-ops.ts'), 'utf8');
const transpiled = ts.transpileModule(sourceText, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    esModuleInterop: true,
  },
});
const agentOpsPath = path.join(tmpOutDir, 'agent-ops.cjs');
fs.writeFileSync(agentOpsPath, transpiled.outputText, 'utf8');
const agentOps = await import(pathToFileURL(agentOpsPath).href);
const {
  applyAgentOpsInDb,
  listAgentChangeLogInDb,
  runAgentProvenanceMigrations,
  undoAgentBatchInDb,
  undoAgentChangeInDb,
} = agentOps.default ?? agentOps;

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

async function seedLegacyApexSchema(exec) {
  await exec.execAsync(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE active_workout_session (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);

    CREATE TABLE app_settings (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL
    );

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

    INSERT INTO app_settings VALUES ('weight_unit', 'kg');
    INSERT INTO workouts VALUES ('w_user_1', 'Push A', 1, 1700000000000, 2, NULL);
    INSERT INTO workout_exercises VALUES ('ex_user_1', 'w_user_1', 'Bench Press', 4, 8, 90, 60.0, 2.5, 0, NULL);
    INSERT INTO workout_exercises VALUES ('ex_user_2', 'w_user_1', 'Overhead Press', 3, 10, 90, 40.0, 2.5, 1, NULL);
    INSERT INTO workout_sessions VALUES ('s_user_1', 'w_user_1', 1700100000000, 3600000, 75.0);
    INSERT INTO workout_session_sets VALUES ('set_user_1', 's_user_1', 'ex_user_1', 'Bench Press', 1, 8, 65.0, 0);
    INSERT INTO workout_session_exercise_notes VALUES ('note_user_1', 's_user_1', 'ex_user_1', 'Bench Press', 'Solid reps');
  `);
}

describe('Apex agent provenance migration, op application, and undo', () => {
  it('migrates legacy schema idempotently and defaults existing rows to user', async () => {
    const { exec } = createSqliteExecutor();
    await seedLegacyApexSchema(exec);

    // Run twice to guarantee idempotency
    await runAgentProvenanceMigrations(exec);
    await runAgentProvenanceMigrations(exec);

    const workout = await exec.getFirstAsync(
      'SELECT source, agent_name, agent_modified_at FROM workouts WHERE id = ?;',
      'w_user_1'
    );
    assert.deepEqual(
      { ...workout },
      { source: 'user', agent_name: null, agent_modified_at: null }
    );

    const setRow = await exec.getFirstAsync(
      'SELECT source, agent_name, agent_modified_at FROM workout_session_sets WHERE id = ?;',
      'set_user_1'
    );
    assert.deepEqual(
      { ...setRow },
      { source: 'user', agent_name: null, agent_modified_at: null }
    );

    const tables = await exec.getAllAsync(
      "SELECT name FROM sqlite_master WHERE type = 'table';"
    );
    const tableNames = new Set(tables.map((t) => t.name));
    assert.ok(tableNames.has('agent_applied_ops'));
    assert.ok(tableNames.has('agent_change_log'));
  });

  it('preserves user provenance when agent edits user-made rows and stamps agent metadata', async () => {
    const { exec } = createSqliteExecutor();
    await seedLegacyApexSchema(exec);
    await runAgentProvenanceMigrations(exec);

    const res = await applyAgentOpsInDb(exec, [
      {
        opId: 'op_edit_user_w',
        type: 'update_template',
        agentName: 'claude-opus',
        payload: { workoutId: 'w_user_1', name: 'Push A (Hypertrophy)' },
      },
      {
        opId: 'op_edit_user_set',
        type: 'update_session_set',
        agentName: 'claude-opus',
        payload: { setId: 'set_user_1', weightKg: 67.5, reps: 9 },
      },
    ]);

    assert.equal(res.appliedCount, 2);
    assert.equal(res.errorCount, 0);

    const w = await exec.getFirstAsync(
      'SELECT name, source, agent_name, agent_modified_at FROM workouts WHERE id = ?;',
      'w_user_1'
    );
    assert.equal(w.name, 'Push A (Hypertrophy)');
    assert.equal(w.source, 'user'); // Original authorship preserved
    assert.equal(w.agent_name, 'claude-opus');
    assert.ok(w.agent_modified_at > 0);

    const s = await exec.getFirstAsync(
      'SELECT weight_kg, reps, source, agent_name FROM workout_session_sets WHERE id = ?;',
      'set_user_1'
    );
    assert.equal(s.weight_kg, 67.5);
    assert.equal(s.reps, 9);
    assert.equal(s.source, 'user');
    assert.equal(s.agent_name, 'claude-opus');

    // Undo restores exact original state including null agent_name / agent_modified_at
    const changes = await listAgentChangeLogInDb(exec);
    const editWorkoutChange = changes.find((c) => c.opId === 'op_edit_user_w');
    assert.ok(editWorkoutChange);
    await undoAgentChangeInDb(exec, editWorkoutChange.id);

    const wRestored = await exec.getFirstAsync(
      'SELECT name, source, agent_name, agent_modified_at FROM workouts WHERE id = ?;',
      'w_user_1'
    );
    assert.deepEqual(
      { ...wRestored },
      {
        name: 'Push A',
        source: 'user',
        agent_name: null,
        agent_modified_at: null,
      }
    );
  });

  it('enforces idempotency, FIFO ordering, and per-op error isolation', async () => {
    const { exec } = createSqliteExecutor();
    await seedLegacyApexSchema(exec);
    await runAgentProvenanceMigrations(exec);

    const ops = [
      {
        opId: 'op_1',
        type: 'create_template',
        agentName: 'gemini-4',
        payload: {
          id: 'w_agent_pull',
          name: 'Pull A',
          exercises: [
            { id: 'ex_pull_1', name: 'Assisted Pull-Up', sets: 3, reps: 8, startWeightKg: -20 },
          ],
        },
      },
      {
        opId: 'op_2_bad',
        type: 'delete_session',
        agentName: 'gemini-4',
        payload: { sessionId: 'session_missing' },
      },
      {
        opId: 'op_3_chained',
        type: 'log_session',
        agentName: 'gemini-4',
        payload: {
          id: 's_agent_1',
          workoutId: 'w_agent_pull',
          performedAt: 1700200000000,
          sets: [
            { id: 'st_1', exerciseName: 'Assisted Pull-Up', setNumber: 1, reps: 8, weightKg: -17.5, isWarmup: false },
          ],
          notes: [{ id: 'nt_1', exerciseName: 'Assisted Pull-Up', note: 'Less assistance today' }],
        },
      },
    ];

    const first = await applyAgentOpsInDb(exec, ops);
    assert.equal(first.appliedCount, 2);
    assert.equal(first.errorCount, 1);
    assert.equal(first.acks[0].status, 'applied');
    assert.equal(first.acks[1].status, 'error');
    assert.match(first.acks[1].error ?? '', /not found/i);
    assert.equal(first.acks[2].status, 'applied');

    // Re-delivering the exact same ops is strictly idempotent
    const replay = await applyAgentOpsInDb(exec, ops);
    assert.equal(replay.appliedCount, 0);
    assert.equal(replay.errorCount, 0);
    assert.equal(replay.skippedDuplicateCount, 3);
    assert.deepEqual(
      replay.acks.map((a) => a.status),
      ['applied', 'error', 'applied']
    );

    const workoutCount = await exec.getFirstAsync(
      "SELECT COUNT(*) as cnt FROM workouts WHERE id = 'w_agent_pull';"
    );
    assert.equal(workoutCount.cnt, 1);
  });

  it('losslessly undoes cascading delete_template and multi-op batches', async () => {
    const { exec } = createSqliteExecutor();
    await seedLegacyApexSchema(exec);
    await runAgentProvenanceMigrations(exec);

    // 1. Delete Ayush's existing template (cascades exercises, session, set, and note)
    const delRes = await applyAgentOpsInDb(exec, [
      {
        opId: 'op_del_template',
        type: 'delete_template',
        agentName: 'gemini-4',
        payload: { workoutId: 'w_user_1' },
      },
    ]);
    assert.equal(delRes.appliedCount, 1);

    const afterDelCount = await exec.getFirstAsync(
      'SELECT COUNT(*) as cnt FROM workout_session_sets;'
    );
    assert.equal(afterDelCount.cnt, 0);

    // Undo via remote undo_change op by opId
    const undoRes = await applyAgentOpsInDb(exec, [
      {
        opId: 'op_undo_del',
        type: 'undo_change',
        agentName: 'gemini-4',
        payload: { opId: 'op_del_template' },
      },
    ]);
    assert.equal(undoRes.appliedCount, 1);

    // Verify full subtree restored with exact original IDs and user provenance
    const restoredW = await exec.getFirstAsync(
      "SELECT name, source FROM workouts WHERE id = 'w_user_1';"
    );
    assert.deepEqual({ ...restoredW }, { name: 'Push A', source: 'user' });
    const restoredExCnt = await exec.getFirstAsync(
      "SELECT COUNT(*) as cnt FROM workout_exercises WHERE workout_id = 'w_user_1';"
    );
    assert.equal(restoredExCnt.cnt, 2);
    const restoredSet = await exec.getFirstAsync(
      "SELECT weight_kg, source FROM workout_session_sets WHERE id = 'set_user_1';"
    );
    assert.deepEqual({ ...restoredSet }, { weight_kg: 65.0, source: 'user' });
    const restoredNote = await exec.getFirstAsync(
      "SELECT note FROM workout_session_exercise_notes WHERE id = 'note_user_1';"
    );
    assert.equal(restoredNote.note, 'Solid reps');

    // 2. Multi-op batch undo in reverse order
    const batchRes = await applyAgentOpsInDb(exec, [
      {
        opId: 'op_b1',
        batchId: 'batch_legs',
        type: 'create_template',
        agentName: 'claude',
        payload: {
          id: 'w_legs',
          name: 'Legs',
          exercises: [{ id: 'ex_sq', name: 'Barbell Back Squat', sets: 4, reps: 5, startWeightKg: 100 }],
        },
      },
      {
        opId: 'op_b2',
        batchId: 'batch_legs',
        type: 'add_template_exercise',
        agentName: 'claude',
        payload: {
          id: 'ex_rdl',
          workoutId: 'w_legs',
          name: 'Romanian Deadlift',
          sets: 3,
          reps: 8,
          startWeightKg: 80,
        },
      },
      {
        opId: 'op_b3',
        batchId: 'batch_legs',
        type: 'log_session',
        agentName: 'claude',
        payload: {
          id: 's_legs_1',
          workoutId: 'w_legs',
          performedAt: 1700300000000,
          sets: [{ id: 'st_sq_1', exerciseName: 'Barbell Back Squat', setNumber: 1, reps: 5, weightKg: 100 }],
        },
      },
    ]);
    assert.equal(batchRes.appliedCount, 3);

    const undoneCount = await undoAgentBatchInDb(exec, 'batch_legs');
    assert.equal(undoneCount, 3);

    const legsExists = await exec.getFirstAsync(
      "SELECT id FROM workouts WHERE id = 'w_legs';"
    );
    assert.equal(legsExists, null);
    const legsSessExists = await exec.getFirstAsync(
      "SELECT id FROM workout_sessions WHERE id = 's_legs_1';"
    );
    assert.equal(legsSessExists, null);
  });

  it('handles archive/unarchive, template/exercise reordering, and settings undo', async () => {
    const { exec } = createSqliteExecutor();
    await seedLegacyApexSchema(exec);
    await runAgentProvenanceMigrations(exec);

    const res = await applyAgentOpsInDb(exec, [
      {
        opId: 'op_arch',
        type: 'archive_template',
        agentName: 'codex',
        payload: { workoutId: 'w_user_1' },
      },
      {
        opId: 'op_unarch',
        type: 'unarchive_template',
        agentName: 'codex',
        payload: { workoutId: 'w_user_1' },
      },
      {
        opId: 'op_reorder_ex',
        type: 'reorder_template_exercises',
        agentName: 'codex',
        payload: { workoutId: 'w_user_1', exerciseIds: ['ex_user_2', 'ex_user_1'] },
      },
      {
        opId: 'op_setting',
        type: 'update_setting',
        agentName: 'codex',
        payload: { key: 'weight_unit', value: 'lb' },
      },
    ]);
    assert.equal(res.appliedCount, 4);
    assert.equal(res.errorCount, 0);

    const reordered = await exec.getAllAsync(
      "SELECT id, sort_order FROM workout_exercises WHERE workout_id = 'w_user_1' ORDER BY sort_order ASC;"
    );
    assert.deepEqual(
      reordered.map((r) => r.id),
      ['ex_user_2', 'ex_user_1']
    );

    const unit = await exec.getFirstAsync(
      "SELECT value FROM app_settings WHERE key = 'weight_unit';"
    );
    assert.equal(unit.value, 'lb');

    const logs = await listAgentChangeLogInDb(exec);
    const settingLog = logs.find((l) => l.opId === 'op_setting');
    assert.ok(settingLog);
    await undoAgentChangeInDb(exec, settingLog.id);

    const unitRestored = await exec.getFirstAsync(
      "SELECT value FROM app_settings WHERE key = 'weight_unit';"
    );
    assert.equal(unitRestored.value, 'kg');
  });

  it('rejects stale batch undo atomically, including a later user edit to a set', async () => {
    const { exec } = createSqliteExecutor();
    await seedLegacyApexSchema(exec);
    await runAgentProvenanceMigrations(exec);
    const result = await applyAgentOpsInDb(exec, [
      { opId: 'edit', batchId: 'batch', type: 'update_session_set', payload: { setId: 'set_user_1', reps: 9 } },
      { opId: 'units', batchId: 'batch', type: 'update_setting', payload: { key: 'weight_unit', value: 'lb' } },
    ]);
    assert.equal(result.appliedCount, 2);
    await exec.runAsync('UPDATE workout_session_sets SET reps = 11;');
    await assert.rejects(undoAgentBatchInDb(exec, 'batch'), /since been edited/);
    assert.equal((await exec.getFirstAsync('SELECT reps FROM workout_session_sets')).reps, 11);
    assert.equal((await exec.getFirstAsync('SELECT value FROM app_settings')).value, 'lb');
    assert.ok((await listAgentChangeLogInDb(exec)).every((log) => log.undoneAt === null));
  });

  it('protects in-progress and completed sessions from cascading deletes', async () => {
    const { exec } = createSqliteExecutor();
    await seedLegacyApexSchema(exec);
    await runAgentProvenanceMigrations(exec);
    await exec.runAsync('INSERT INTO active_workout_session VALUES (1, ?)', JSON.stringify({ workoutId: 'w_user_1' }));
    const result = await applyAgentOpsInDb(exec, [
      { opId: 'delete', type: 'delete_template', payload: { workoutId: 'w_user_1' } },
      { opId: 'create', type: 'create_template', payload: {
        id: 'second', name: 'Legs', exercises: [{ name: 'Squat', sets: 3, reps: 5, startWeightKg: 75 }],
      } },
    ]);
    assert.match(result.acks[0].error, /active workout/);
    assert.equal(result.appliedCount, 1);
    await exec.runAsync("INSERT INTO workout_sessions (id, workout_id, performed_at) VALUES ('new', 'second', 1)");
    await assert.rejects(undoAgentChangeInDb(exec, result.acks[1].result.changeId), /logged sessions/);
    assert.equal((await exec.getFirstAsync('SELECT count(*) AS count FROM workout_sessions')).count, 2);
  });

  it('rolls back restoration when an ID has been reused by a different session', async () => {
    const { exec } = createSqliteExecutor();
    await seedLegacyApexSchema(exec);
    await runAgentProvenanceMigrations(exec);
    const result = await applyAgentOpsInDb(exec, [
      { opId: 'remove', type: 'delete_session', payload: { sessionId: 's_user_1' } },
    ]);
    await exec.runAsync("INSERT INTO workout_sessions (id, workout_id, performed_at) VALUES ('s_user_1', 'w_user_1', 42)");
    await assert.rejects(undoAgentChangeInDb(exec, result.acks[0].result.changeId), /UNIQUE/);
    assert.equal((await exec.getFirstAsync('SELECT performed_at FROM workout_sessions')).performed_at, 42);
  });

  it('leaves a busy transaction unacknowledged for a safe retry', async () => {
    const { exec } = createSqliteExecutor();
    await seedLegacyApexSchema(exec);
    await runAgentProvenanceMigrations(exec);
    const ops = [{ opId: 'retry', type: 'update_setting', payload: { key: 'weight_unit', value: 'lb' } }];
    const busy = { ...exec, async withTransactionAsync() { throw new Error('database is locked'); } };
    await assert.rejects(applyAgentOpsInDb(busy, ops), /locked/);
    assert.equal((await applyAgentOpsInDb(exec, ops)).appliedCount, 1);
    assert.equal((await applyAgentOpsInDb(exec, ops)).skippedDuplicateCount, 1);
  });
});
