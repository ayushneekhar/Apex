import type {
  AgentChangeEntityType,
  AgentChangeLogEntry,
  AgentOp,
  AgentOpAck,
} from '../types/workout';

const QUICK_WORKOUT_ID = 'workout_quick';
const QUICK_WORKOUT_NAME = 'Quick Workout';
const DEFAULT_REST_SECONDS = 90;
const MIN_REST_SECONDS = 15;
const MAX_REST_SECONDS = 600;
const DEFAULT_OVERLOAD_INCREMENT_KG = 2.5;

const VALID_THEME_IDS = new Set(['neon-noir', 'electric-ocean', 'laser-sunset']);
const VALID_WEIGHT_UNITS = new Set(['kg', 'lb']);

export type SqliteBindValue = string | number | null | Uint8Array;

export interface SqliteExecutor {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, ...params: SqliteBindValue[]): Promise<unknown>;
  getFirstAsync<T>(source: string, ...params: SqliteBindValue[]): Promise<T | null>;
  getAllAsync<T>(source: string, ...params: SqliteBindValue[]): Promise<T[]>;
  withTransactionAsync(task: () => Promise<void>): Promise<void>;
}

type DbWorkoutRow = {
  id: string;
  name: string;
  template_order: number;
  created_at: number;
  weeks_completed: number;
  archived_at: number | null;
  source: string;
  agent_name: string | null;
  agent_modified_at: number | null;
};

type DbExerciseRow = {
  id: string;
  workout_id: string;
  name: string;
  sets: number;
  reps: number;
  rest_seconds: number;
  start_weight_kg: number;
  overload_increment_kg: number;
  sort_order: number;
  superset_with_exercise_id: string | null;
  source: string;
  agent_name: string | null;
  agent_modified_at: number | null;
};

type DbSessionRow = {
  id: string;
  workout_id: string;
  performed_at: number;
  duration_ms: number | null;
  bodyweight_kg: number | null;
  gym_id?: string | null;
  location_name?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  source: string;
  agent_name: string | null;
  agent_modified_at: number | null;
};

type DbSetRow = {
  id: string;
  session_id: string;
  workout_exercise_id: string;
  exercise_name: string;
  set_number: number;
  reps: number;
  weight_kg: number;
  is_warmup: number;
  source: string;
  agent_name: string | null;
  agent_modified_at: number | null;
};

type DbNoteRow = {
  id: string;
  session_id: string;
  workout_exercise_id: string;
  exercise_name: string;
  note: string;
  source: string;
  agent_name: string | null;
  agent_modified_at: number | null;
};

type DbChangeLogRow = {
  id: string;
  op_id: string;
  batch_id: string | null;
  op_type: string;
  agent_name: string;
  entity_type: string;
  entity_id: string;
  summary: string;
  before_json: string | null;
  after_json: string | null;
  created_at: number;
  undone_at: number | null;
};

type DbAppliedOpRow = {
  op_id: string;
  status: string;
  error: string | null;
  result_json: string | null;
  applied_at: number;
};

function makeLocalId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

async function ensureColumns(
  db: SqliteExecutor,
  table: string,
  columns: { name: string; ddl: string }[]
): Promise<void> {
  const existing = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table});`);
  const existingSet = new Set(existing.map((col) => col.name));
  for (const col of columns) {
    if (!existingSet.has(col.name)) {
      await db.execAsync(`ALTER TABLE ${table} ADD COLUMN ${col.ddl};`);
    }
  }
}

/**
 * Self-contained schema migration adding provenance columns and agent ops/undo tables.
 * Safe to run repeatedly on new DBs, existing DBs, and imported older backups.
 */
export async function runAgentProvenanceMigrations(db: SqliteExecutor): Promise<void> {
  const provenanceColumns = [
    { name: 'source', ddl: "source TEXT NOT NULL DEFAULT 'user'" },
    { name: 'agent_name', ddl: 'agent_name TEXT' },
    { name: 'agent_modified_at', ddl: 'agent_modified_at INTEGER' },
  ];

  await ensureColumns(db, 'workouts', provenanceColumns);
  await ensureColumns(db, 'workout_exercises', provenanceColumns);
  await ensureColumns(db, 'workout_sessions', [
    ...provenanceColumns,
    { name: 'gym_id', ddl: 'gym_id TEXT' },
    { name: 'location_name', ddl: 'location_name TEXT' },
    { name: 'latitude', ddl: 'latitude REAL' },
    { name: 'longitude', ddl: 'longitude REAL' },
  ]);
  await ensureColumns(db, 'workout_session_sets', provenanceColumns);
  await ensureColumns(db, 'workout_session_exercise_notes', provenanceColumns);

  await db.execAsync(`
    CREATE TABLE IF NOT EXISTS agent_applied_ops (
      op_id TEXT PRIMARY KEY NOT NULL,
      op_type TEXT NOT NULL,
      agent_name TEXT NOT NULL,
      batch_id TEXT,
      status TEXT NOT NULL,
      error TEXT,
      result_json TEXT,
      applied_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_change_log (
      id TEXT PRIMARY KEY NOT NULL,
      op_id TEXT NOT NULL,
      batch_id TEXT,
      op_type TEXT NOT NULL,
      agent_name TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      summary TEXT NOT NULL,
      before_json TEXT,
      after_json TEXT,
      created_at INTEGER NOT NULL,
      undone_at INTEGER
    );

    CREATE INDEX IF NOT EXISTS idx_agent_change_log_created_at
      ON agent_change_log(created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_agent_change_log_batch_id
      ON agent_change_log(batch_id);

    CREATE INDEX IF NOT EXISTS idx_agent_change_log_op_id
      ON agent_change_log(op_id);
  `);
}

export async function normalizeActiveTemplateOrders(db: SqliteExecutor): Promise<void> {
  const rows = await db.getAllAsync<{
    id: string;
    template_order: number | null;
    created_at: number;
  }>(
    `
      SELECT id, template_order, created_at
      FROM workouts
      WHERE archived_at IS NULL
      ORDER BY
        CASE
          WHEN template_order IS NULL OR template_order < 1 THEN 1
          ELSE 0
        END ASC,
        template_order ASC,
        created_at ASC;
    `
  );

  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (row.template_order !== index + 1) {
      await db.runAsync(
        'UPDATE workouts SET template_order = ? WHERE id = ?;',
        index + 1,
        row.id
      );
    }
  }
}

async function ensureQuickWorkoutRow(db: SqliteExecutor, now: number): Promise<void> {
  await db.runAsync(
    `
      INSERT OR IGNORE INTO workouts (
        id, name, template_order, created_at, weeks_completed, archived_at, source, agent_name, agent_modified_at
      )
      VALUES (?, ?, 0, ?, 0, ?, 'user', NULL, NULL);
    `,
    QUICK_WORKOUT_ID,
    QUICK_WORKOUT_NAME,
    now,
    now
  );
}

async function normalizeExerciseSortOrders(db: SqliteExecutor, workoutId: string): Promise<void> {
  const rows = await db.getAllAsync<{ id: string; sort_order: number }>(
    'SELECT id, sort_order FROM workout_exercises WHERE workout_id = ? ORDER BY sort_order ASC, rowid ASC;',
    workoutId
  );
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i].sort_order !== i) {
      await db.runAsync('UPDATE workout_exercises SET sort_order = ? WHERE id = ?;', i, rows[i].id);
    }
  }
}

function asRecord(val: unknown, label: string): Record<string, unknown> {
  if (!val || typeof val !== 'object' || Array.isArray(val)) {
    throw new Error(`${label} must be an object.`);
  }
  return val as Record<string, unknown>;
}

function asNonEmptyString(val: unknown, field: string): string {
  if (typeof val !== 'string' || val.trim().length === 0) {
    throw new Error(`${field} must be a non-empty string.`);
  }
  return val.trim();
}

function asFiniteNumber(val: unknown, field: string): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    throw new Error(`${field} must be a finite number.`);
  }
  return val;
}

function asInt(val: unknown, field: string, minVal?: number, maxVal?: number): number {
  const n = asFiniteNumber(val, field);
  const iv = Math.floor(n);
  if (iv !== n) {
    throw new Error(`${field} must be an integer.`);
  }
  if (minVal !== undefined && iv < minVal) {
    throw new Error(`${field} must be >= ${minVal}.`);
  }
  if (maxVal !== undefined && iv > maxVal) {
    throw new Error(`${field} must be <= ${maxVal}.`);
  }
  return iv;
}

type ExerciseInput = {
  id: string;
  name: string;
  sets: number;
  reps: number;
  restSeconds: number;
  startWeightKg: number;
  overloadIncrementKg: number;
  supersetWithNext: boolean;
};

function parseExercisesArray(raw: unknown): ExerciseInput[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('exercises must be a non-empty array.');
  }
  return raw.map((item, idx) => {
    const rec = asRecord(item, `exercises[${idx}]`);
    const id =
      typeof rec.id === 'string' && rec.id.trim().length > 0
        ? rec.id.trim()
        : makeLocalId('exercise');
    const name = asNonEmptyString(rec.name, `exercises[${idx}].name`);
    const sets = asInt(rec.sets, `exercises[${idx}].sets`, 1, 50);
    const reps = asInt(rec.reps, `exercises[${idx}].reps`, 1, 500);
    const restRaw = rec.restSeconds ?? DEFAULT_REST_SECONDS;
    const restSeconds = asInt(restRaw, `exercises[${idx}].restSeconds`, MIN_REST_SECONDS, MAX_REST_SECONDS);
    const startWeightKg = asFiniteNumber(rec.startWeightKg, `exercises[${idx}].startWeightKg`);
    const incRaw = rec.overloadIncrementKg ?? DEFAULT_OVERLOAD_INCREMENT_KG;
    const overloadIncrementKg = asFiniteNumber(incRaw, `exercises[${idx}].overloadIncrementKg`);
    if (overloadIncrementKg <= 0) {
      throw new Error(`exercises[${idx}].overloadIncrementKg must be > 0.`);
    }
    const supersetWithNext = rec.supersetWithNext === true;
    return {
      id,
      name,
      sets,
      reps,
      restSeconds,
      startWeightKg,
      overloadIncrementKg,
      supersetWithNext,
    };
  });
}

async function insertExercisesWithSupersets(
  db: SqliteExecutor,
  workoutId: string,
  exercises: ExerciseInput[],
  agentName: string,
  now: number
): Promise<void> {
  const supersetPartnerIds = new Map<number, string>();
  exercises.forEach((exercise, index) => {
    if (!exercise.supersetWithNext || index >= exercises.length - 1) {
      return;
    }
    supersetPartnerIds.set(index, exercises[index + 1].id);
    supersetPartnerIds.set(index + 1, exercise.id);
  });

  for (let index = 0; index < exercises.length; index += 1) {
    const ex = exercises[index];
    await db.runAsync(
      `
        INSERT INTO workout_exercises (
          id, workout_id, name, sets, reps, rest_seconds,
          start_weight_kg, overload_increment_kg, sort_order,
          superset_with_exercise_id, source, agent_name, agent_modified_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'agent', ?, ?);
      `,
      ex.id,
      workoutId,
      ex.name,
      ex.sets,
      ex.reps,
      ex.restSeconds,
      ex.startWeightKg,
      ex.overloadIncrementKg,
      index,
      supersetPartnerIds.get(index) ?? null,
      agentName,
      now
    );
  }
}

async function insertWorkoutRowExact(db: SqliteExecutor, row: DbWorkoutRow): Promise<void> {
  await db.runAsync(
    `
      INSERT INTO workouts (
        id, name, template_order, created_at, weeks_completed, archived_at,
        source, agent_name, agent_modified_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);
    `,
    row.id,
    row.name,
    row.template_order,
    row.created_at,
    row.weeks_completed,
    row.archived_at,
    row.source,
    row.agent_name,
    row.agent_modified_at
  );
}

async function insertExerciseRowExact(db: SqliteExecutor, row: DbExerciseRow): Promise<void> {
  await db.runAsync(
    `
      INSERT INTO workout_exercises (
        id, workout_id, name, sets, reps, rest_seconds,
        start_weight_kg, overload_increment_kg, sort_order,
        superset_with_exercise_id, source, agent_name, agent_modified_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
    `,
    row.id,
    row.workout_id,
    row.name,
    row.sets,
    row.reps,
    row.rest_seconds,
    row.start_weight_kg,
    row.overload_increment_kg,
    row.sort_order,
    row.superset_with_exercise_id,
    row.source,
    row.agent_name,
    row.agent_modified_at
  );
}

async function insertSessionRowExact(db: SqliteExecutor, row: DbSessionRow): Promise<void> {
  await db.runAsync(
    `
      INSERT INTO workout_sessions (
        id, workout_id, performed_at, duration_ms, bodyweight_kg,
        gym_id, location_name, latitude, longitude,
        source, agent_name, agent_modified_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
    `,
    row.id,
    row.workout_id,
    row.performed_at,
    row.duration_ms,
    row.bodyweight_kg,
    row.gym_id ?? null,
    row.location_name ?? null,
    row.latitude ?? null,
    row.longitude ?? null,
    row.source,
    row.agent_name,
    row.agent_modified_at
  );
}

async function insertSetRowExact(db: SqliteExecutor, row: DbSetRow): Promise<void> {
  await db.runAsync(
    `
      INSERT INTO workout_session_sets (
        id, session_id, workout_exercise_id, exercise_name, set_number,
        reps, weight_kg, is_warmup, source, agent_name, agent_modified_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
    `,
    row.id,
    row.session_id,
    row.workout_exercise_id,
    row.exercise_name,
    row.set_number,
    row.reps,
    row.weight_kg,
    row.is_warmup,
    row.source,
    row.agent_name,
    row.agent_modified_at
  );
}

async function insertNoteRowExact(db: SqliteExecutor, row: DbNoteRow): Promise<void> {
  await db.runAsync(
    `
      INSERT INTO workout_session_exercise_notes (
        id, session_id, workout_exercise_id, exercise_name, note,
        source, agent_name, agent_modified_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?);
    `,
    row.id,
    row.session_id,
    row.workout_exercise_id,
    row.exercise_name,
    row.note,
    row.source,
    row.agent_name,
    row.agent_modified_at
  );
}

async function recordChangeLog(
  db: SqliteExecutor,
  entry: {
    opId: string;
    batchId: string | null;
    opType: string;
    agentName: string;
    entityType: AgentChangeEntityType;
    entityId: string;
    summary: string;
    beforeObj: unknown;
    afterObj: unknown;
    createdAt: number;
  }
): Promise<string> {
  const changeId = makeLocalId('chg');
  await db.runAsync(
    `
      INSERT INTO agent_change_log (
        id, op_id, batch_id, op_type, agent_name, entity_type, entity_id,
        summary, before_json, after_json, created_at, undone_at
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL);
    `,
    changeId,
    entry.opId,
    entry.batchId,
    entry.opType,
    entry.agentName,
    entry.entityType,
    entry.entityId,
    entry.summary,
    entry.beforeObj === null || entry.beforeObj === undefined ? null : JSON.stringify(entry.beforeObj),
    entry.afterObj === null || entry.afterObj === undefined ? null : JSON.stringify(entry.afterObj),
    entry.createdAt
  );
  return changeId;
}

async function assertTemplateInactive(db: SqliteExecutor, workoutId: string): Promise<void> {
  const active = await db.getFirstAsync<{ payload: string }>(
    'SELECT payload FROM active_workout_session WHERE id = 1;'
  );
  if (active && JSON.parse(active.payload)?.workoutId === workoutId) {
    throw new Error('Finish or discard the active workout before deleting its template.');
  }
}

// Compare only fields recorded by this version of the snapshot. Older backups
// may lack newer columns, and SQLite makes no promises about child row order.
function assertUnchanged(expected: unknown, current: unknown): void {
  if (expected && current && typeof expected === 'object' && typeof current === 'object' &&
      Object.entries(expected).every(([key, value]) =>
        (current as Record<string, unknown>)[key] === value
      )) {
    return;
  }
  throw new Error('Cannot undo this change because the data has since been edited or deleted.');
}

async function checkUndoSnapshot(
  db: SqliteExecutor,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null
): Promise<void> {
  if (!after) return;
  const workout = (after.workout ?? before?.workout) as DbWorkoutRow | undefined;
  const session = after.session as DbSessionRow | undefined;
  for (const [field, table] of [
    ['workout', 'workouts'], ['session', 'workout_sessions'], ['exercise', 'workout_exercises'],
    ['set', 'workout_session_sets'], ['note', 'workout_session_exercise_notes'],
  ] as const) {
    const expected = after[field] as { id: string } | undefined;
    if (expected) {
      assertUnchanged(expected, await db.getFirstAsync(`SELECT * FROM ${table} WHERE id = ?;`, expected.id));
    }
  }
  for (const [field, table, column, parent] of [
    ['exercises', 'workout_exercises', 'workout_id', workout],
    ['sets', 'workout_session_sets', 'session_id', session],
    ['notes', 'workout_session_exercise_notes', 'session_id', session],
  ] as const) {
    if (!parent || !Array.isArray(after[field])) continue;
    const rows = await db.getAllAsync<{ id: string }>(
      `SELECT * FROM ${table} WHERE ${column} = ?;`, parent.id
    );
    const byId = new Map(rows.map((item) => [item.id, item]));
    const expected = after[field] as { id: string }[];
    if (rows.length !== expected.length) {
      throw new Error('Cannot undo this change because items have been added or removed.');
    }
    for (const item of expected) assertUnchanged(item, byId.get(item.id));
  }
  if (typeof after.key === 'string') {
    assertUnchanged(after, await db.getFirstAsync('SELECT key, value FROM app_settings WHERE key = ?;', after.key));
  }
  if (Array.isArray(after.workoutIds)) {
    const active = await db.getAllAsync<{ id: string }>(
      'SELECT id FROM workouts WHERE archived_at IS NULL ORDER BY template_order;'
    );
    if (active.length !== after.workoutIds.length ||
        after.workoutIds.some((id, index) => id !== active[index].id)) {
      throw new Error('Cannot undo this change because the template order has changed.');
    }
  }
}

async function revertSingleChangeInTx(db: SqliteExecutor, row: DbChangeLogRow, now: number): Promise<void> {
  if (row.undone_at !== null) {
    return;
  }

  const before = row.before_json ? (JSON.parse(row.before_json) as Record<string, unknown>) : null;
  const after = row.after_json ? (JSON.parse(row.after_json) as Record<string, unknown>) : null;

  await checkUndoSnapshot(db, before, after);

  switch (row.op_type) {
    case 'create_template': {
      const workout = after?.workout as DbWorkoutRow | undefined;
      if (workout?.id) {
        await assertTemplateInactive(db, workout.id);
        if (await db.getFirstAsync('SELECT 1 FROM workout_sessions WHERE workout_id = ? LIMIT 1;', workout.id)) {
          throw new Error('Cannot remove a template with logged sessions. Archive it instead.');
        }
        await db.runAsync('DELETE FROM workouts WHERE id = ?;', workout.id);
      }
      await normalizeActiveTemplateOrders(db);
      break;
    }

    case 'delete_template': {
      const workout = before?.workout as DbWorkoutRow | undefined;
      const exercises = (before?.exercises as DbExerciseRow[] | undefined) ?? [];
      const sessions = (before?.sessions as DbSessionRow[] | undefined) ?? [];
      const sets = (before?.sets as DbSetRow[] | undefined) ?? [];
      const notes = (before?.notes as DbNoteRow[] | undefined) ?? [];
      if (!workout) {
        throw new Error('Cannot undo delete_template: missing snapshot.');
      }
      await insertWorkoutRowExact(db, workout);
      for (const ex of exercises) {
        await insertExerciseRowExact(db, ex);
      }
      for (const sess of sessions) {
        await insertSessionRowExact(db, sess);
      }
      for (const st of sets) {
        await insertSetRowExact(db, st);
      }
      for (const nt of notes) {
        await insertNoteRowExact(db, nt);
      }
      await normalizeActiveTemplateOrders(db);
      break;
    }

    case 'archive_template':
    case 'unarchive_template': {
      const workout = before?.workout as DbWorkoutRow | undefined;
      if (!workout) {
        throw new Error(`Cannot undo ${row.op_type}: missing snapshot.`);
      }
      await db.runAsync(
        `
          UPDATE workouts
          SET archived_at = ?, template_order = ?, source = ?, agent_name = ?, agent_modified_at = ?
          WHERE id = ?;
        `,
        workout.archived_at,
        workout.template_order,
        workout.source,
        workout.agent_name,
        workout.agent_modified_at,
        workout.id
      );
      await normalizeActiveTemplateOrders(db);
      break;
    }

    case 'update_template': {
      const workout = before?.workout as DbWorkoutRow | undefined;
      const exercises = before?.exercises as DbExerciseRow[] | undefined;
      if (!workout) {
        throw new Error('Cannot undo update_template: missing snapshot.');
      }
      await db.runAsync(
        `
          UPDATE workouts
          SET name = ?, template_order = ?, weeks_completed = ?, archived_at = ?,
              source = ?, agent_name = ?, agent_modified_at = ?
          WHERE id = ?;
        `,
        workout.name,
        workout.template_order,
        workout.weeks_completed,
        workout.archived_at,
        workout.source,
        workout.agent_name,
        workout.agent_modified_at,
        workout.id
      );
      if (exercises !== undefined) {
        await db.runAsync('DELETE FROM workout_exercises WHERE workout_id = ?;', workout.id);
        for (const ex of exercises) {
          await insertExerciseRowExact(db, ex);
        }
      }
      await normalizeActiveTemplateOrders(db);
      break;
    }

    case 'reorder_templates': {
      const orders = (before?.orders as {
        id: string;
        template_order: number;
        agent_name: string | null;
        agent_modified_at: number | null;
      }[] | undefined) ?? [];
      for (const item of orders) {
        await db.runAsync(
          `
            UPDATE workouts
            SET template_order = ?, agent_name = ?, agent_modified_at = ?
            WHERE id = ?;
          `,
          item.template_order,
          item.agent_name,
          item.agent_modified_at,
          item.id
        );
      }
      await normalizeActiveTemplateOrders(db);
      break;
    }

    case 'add_template_exercise': {
      const added = after?.exercise as DbExerciseRow | undefined;
      const prevPartner = before?.partner as DbExerciseRow | null | undefined;
      const prevWorkout = before?.workout as DbWorkoutRow | undefined;
      if (added?.id) {
        await db.runAsync('DELETE FROM workout_exercises WHERE id = ?;', added.id);
      }
      if (prevPartner) {
        await db.runAsync(
          'UPDATE workout_exercises SET superset_with_exercise_id = ?, agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          prevPartner.superset_with_exercise_id, prevPartner.agent_name, prevPartner.agent_modified_at, prevPartner.id
        );
      }
      if (prevWorkout) {
        await db.runAsync(
          'UPDATE workouts SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          prevWorkout.agent_name,
          prevWorkout.agent_modified_at,
          prevWorkout.id
        );
        await normalizeExerciseSortOrders(db, prevWorkout.id);
      }
      break;
    }

    case 'update_template_exercise': {
      const prevExercises = (before?.exercises as DbExerciseRow[] | undefined) ?? [];
      const prevWorkout = before?.workout as DbWorkoutRow | undefined;
      if (prevWorkout) {
        await db.runAsync('DELETE FROM workout_exercises WHERE workout_id = ?;', prevWorkout.id);
      }
      for (const ex of prevExercises) {
        await insertExerciseRowExact(db, ex);
      }
      if (prevWorkout) {
        await db.runAsync(
          'UPDATE workouts SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          prevWorkout.agent_name,
          prevWorkout.agent_modified_at,
          prevWorkout.id
        );
      }
      break;
    }

    case 'remove_template_exercise': {
      const prevExercises = (before?.exercises as DbExerciseRow[] | undefined) ?? [];
      const prevWorkout = before?.workout as DbWorkoutRow | undefined;
      if (prevWorkout) {
        const exists = await db.getFirstAsync<{ id: string }>(
          'SELECT id FROM workouts WHERE id = ?;',
          prevWorkout.id
        );
        if (!exists) {
          throw new Error('Cannot restore exercise: parent template no longer exists.');
        }
        await db.runAsync('DELETE FROM workout_exercises WHERE workout_id = ?;', prevWorkout.id);
        for (const ex of prevExercises) {
          await insertExerciseRowExact(db, ex);
        }
        await db.runAsync(
          'UPDATE workouts SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          prevWorkout.agent_name,
          prevWorkout.agent_modified_at,
          prevWorkout.id
        );
      }
      break;
    }

    case 'reorder_template_exercises': {
      const prevExercises = (before?.exercises as DbExerciseRow[] | undefined) ?? [];
      const prevWorkout = before?.workout as DbWorkoutRow | undefined;
      for (const ex of prevExercises) {
        await db.runAsync(
          `
            UPDATE workout_exercises
            SET sort_order = ?, superset_with_exercise_id = ?, agent_name = ?, agent_modified_at = ?
            WHERE id = ?;
          `,
          ex.sort_order,
          ex.superset_with_exercise_id,
          ex.agent_name,
          ex.agent_modified_at,
          ex.id
        );
      }
      if (prevWorkout) {
        await db.runAsync(
          'UPDATE workouts SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          prevWorkout.agent_name,
          prevWorkout.agent_modified_at,
          prevWorkout.id
        );
      }
      break;
    }

    case 'log_session': {
      const session = after?.session as DbSessionRow | undefined;
      if (session?.id) {
        await db.runAsync('DELETE FROM workout_sessions WHERE id = ?;', session.id);
      }
      break;
    }

    case 'delete_session': {
      const session = before?.session as DbSessionRow | undefined;
      const sets = (before?.sets as DbSetRow[] | undefined) ?? [];
      const notes = (before?.notes as DbNoteRow[] | undefined) ?? [];
      if (!session) {
        throw new Error('Cannot undo delete_session: missing snapshot.');
      }
      const parent = await db.getFirstAsync<{ id: string }>(
        'SELECT id FROM workouts WHERE id = ?;',
        session.workout_id
      );
      if (!parent) {
        if (session.workout_id === QUICK_WORKOUT_ID) {
          await ensureQuickWorkoutRow(db, now);
        } else {
          throw new Error(`Cannot restore session: parent workout '${session.workout_id}' was deleted.`);
        }
      }
      await insertSessionRowExact(db, session);
      for (const st of sets) {
        await insertSetRowExact(db, st);
      }
      for (const nt of notes) {
        await insertNoteRowExact(db, nt);
      }
      break;
    }

    case 'update_session': {
      const session = before?.session as DbSessionRow | undefined;
      const sets = before?.sets as DbSetRow[] | undefined;
      const notes = before?.notes as DbNoteRow[] | undefined;
      if (!session) {
        throw new Error('Cannot undo update_session: missing snapshot.');
      }
      await db.runAsync(
        `
          UPDATE workout_sessions
          SET workout_id = ?, performed_at = ?, duration_ms = ?, bodyweight_kg = ?,
              gym_id = ?, location_name = ?, latitude = ?, longitude = ?,
              source = ?, agent_name = ?, agent_modified_at = ?
          WHERE id = ?;
        `,
        session.workout_id,
        session.performed_at,
        session.duration_ms,
        session.bodyweight_kg,
        session.gym_id ?? null,
        session.location_name ?? null,
        session.latitude ?? null,
        session.longitude ?? null,
        session.source,
        session.agent_name,
        session.agent_modified_at,
        session.id
      );
      if (sets !== undefined) {
        await db.runAsync('DELETE FROM workout_session_sets WHERE session_id = ?;', session.id);
        for (const st of sets) {
          await insertSetRowExact(db, st);
        }
      }
      if (notes !== undefined) {
        await db.runAsync('DELETE FROM workout_session_exercise_notes WHERE session_id = ?;', session.id);
        for (const nt of notes) {
          await insertNoteRowExact(db, nt);
        }
      }
      break;
    }

    case 'add_session_set': {
      const added = after?.set as DbSetRow | undefined;
      const prevSession = before?.session as DbSessionRow | undefined;
      if (added?.id) {
        await db.runAsync('DELETE FROM workout_session_sets WHERE id = ?;', added.id);
      }
      if (prevSession) {
        await db.runAsync(
          'UPDATE workout_sessions SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          prevSession.agent_name,
          prevSession.agent_modified_at,
          prevSession.id
        );
      }
      break;
    }

    case 'update_session_set': {
      const prevSet = before?.set as DbSetRow | undefined;
      const prevSession = before?.session as DbSessionRow | undefined;
      if (prevSet) {
        await db.runAsync('DELETE FROM workout_session_sets WHERE id = ?;', prevSet.id);
        await insertSetRowExact(db, prevSet);
      }
      if (prevSession) {
        await db.runAsync(
          'UPDATE workout_sessions SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          prevSession.agent_name,
          prevSession.agent_modified_at,
          prevSession.id
        );
      }
      break;
    }

    case 'delete_session_set': {
      const prevSet = before?.set as DbSetRow | undefined;
      const prevSession = before?.session as DbSessionRow | undefined;
      if (!prevSet) {
        throw new Error('Cannot undo delete_session_set: missing snapshot.');
      }
      const sessExists = await db.getFirstAsync<{ id: string }>(
        'SELECT id FROM workout_sessions WHERE id = ?;',
        prevSet.session_id
      );
      if (!sessExists) {
        throw new Error('Cannot restore set: parent session no longer exists.');
      }
      await insertSetRowExact(db, prevSet);
      if (prevSession) {
        await db.runAsync(
          'UPDATE workout_sessions SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          prevSession.agent_name,
          prevSession.agent_modified_at,
          prevSession.id
        );
      }
      break;
    }

    case 'upsert_session_note': {
      const prevNote = before?.note as DbNoteRow | null | undefined;
      const afterNote = after?.note as DbNoteRow | undefined;
      const prevSession = before?.session as DbSessionRow | undefined;
      if (prevNote) {
        await db.runAsync('DELETE FROM workout_session_exercise_notes WHERE id = ?;', prevNote.id);
        await insertNoteRowExact(db, prevNote);
      } else if (afterNote?.id) {
        await db.runAsync('DELETE FROM workout_session_exercise_notes WHERE id = ?;', afterNote.id);
      }
      if (prevSession) {
        await db.runAsync(
          'UPDATE workout_sessions SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          prevSession.agent_name,
          prevSession.agent_modified_at,
          prevSession.id
        );
      }
      break;
    }

    case 'delete_session_note': {
      const prevNote = before?.note as DbNoteRow | undefined;
      const prevSession = before?.session as DbSessionRow | undefined;
      if (!prevNote) {
        throw new Error('Cannot undo delete_session_note: missing snapshot.');
      }
      const sessExists = await db.getFirstAsync<{ id: string }>(
        'SELECT id FROM workout_sessions WHERE id = ?;',
        prevNote.session_id
      );
      if (!sessExists) {
        throw new Error('Cannot restore note: parent session no longer exists.');
      }
      await insertNoteRowExact(db, prevNote);
      if (prevSession) {
        await db.runAsync(
          'UPDATE workout_sessions SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          prevSession.agent_name,
          prevSession.agent_modified_at,
          prevSession.id
        );
      }
      break;
    }

    case 'update_setting': {
      const key = before?.key as string | undefined;
      const prevValue = before?.value as string | null | undefined;
      if (key) {
        if (prevValue === null || prevValue === undefined) {
          await db.runAsync('DELETE FROM app_settings WHERE key = ?;', key);
        } else {
          await db.runAsync(
            'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value;',
            key,
            prevValue
          );
        }
      }
      break;
    }

    default:
      throw new Error(`Undo not supported for op type '${row.op_type}'.`);
  }

  await db.runAsync('UPDATE agent_change_log SET undone_at = ? WHERE id = ?;', now, row.id);
}

export async function undoAgentChangeInDb(db: SqliteExecutor, changeLogId: string): Promise<boolean> {
  let undone = false;
  await db.withTransactionAsync(async () => {
    const row = await db.getFirstAsync<DbChangeLogRow>(
      'SELECT * FROM agent_change_log WHERE id = ?;',
      changeLogId
    );
    if (!row) {
      throw new Error(`Change '${changeLogId}' not found.`);
    }
    if (row.undone_at !== null) {
      return;
    }
    await revertSingleChangeInTx(db, row, Date.now());
    undone = true;
  });
  return undone;
}

export async function undoAgentBatchInDb(db: SqliteExecutor, batchId: string): Promise<number> {
  let count = 0;
  await db.withTransactionAsync(async () => {
    const rows = await db.getAllAsync<DbChangeLogRow>(
      `
        SELECT * FROM agent_change_log
        WHERE batch_id = ? AND undone_at IS NULL
        ORDER BY created_at DESC, rowid DESC;
      `,
      batchId
    );
    const now = Date.now();
    for (const row of rows) {
      await revertSingleChangeInTx(db, row, now);
      count += 1;
    }
  });
  return count;
}

export async function countActiveAgentChangesInDb(db: SqliteExecutor): Promise<number> {
  const row = await db.getFirstAsync<{ count: number }>(
    'SELECT COUNT(*) AS count FROM agent_change_log WHERE undone_at IS NULL;'
  );
  return typeof row?.count === 'number' && Number.isFinite(row.count) ? row.count : 0;
}

export async function pruneUndoneAgentChangeSnapshotsInDb(
  db: SqliteExecutor,
  olderThanMs = 30 * 24 * 60 * 60 * 1000
): Promise<void> {
  const cutoff = Date.now() - olderThanMs;
  await db.runAsync(
    `
      UPDATE agent_change_log
      SET before_json = NULL, after_json = NULL
      WHERE undone_at IS NOT NULL
        AND undone_at < ?
        AND (before_json IS NOT NULL OR after_json IS NOT NULL);
    `,
    cutoff
  );
}

export async function listAgentChangeLogInDb(
  db: SqliteExecutor,
  limit = 100,
  includeSnapshots = false
): Promise<AgentChangeLogEntry[]> {
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
  if (includeSnapshots) {
    const rows = await db.getAllAsync<DbChangeLogRow>(
      `
        SELECT id, op_id, batch_id, op_type, agent_name, entity_type, entity_id,
               summary, before_json, after_json, created_at, undone_at
        FROM agent_change_log
        ORDER BY created_at DESC, rowid DESC
        LIMIT ?;
      `,
      safeLimit
    );

    return rows.map((row) => ({
      id: row.id,
      opId: row.op_id,
      batchId: row.batch_id,
      opType: row.op_type,
      agentName: row.agent_name,
      entityType: row.entity_type as AgentChangeEntityType,
      entityId: row.entity_id,
      summary: row.summary,
      beforeJson: row.before_json,
      afterJson: row.after_json,
      createdAt: row.created_at,
      undoneAt: row.undone_at,
    }));
  }

  const rows = await db.getAllAsync<Omit<DbChangeLogRow, 'before_json' | 'after_json'>>(
    `
      SELECT id, op_id, batch_id, op_type, agent_name, entity_type, entity_id,
             summary, created_at, undone_at
      FROM agent_change_log
      ORDER BY created_at DESC, rowid DESC
      LIMIT ?;
    `,
    safeLimit
  );

  return rows.map((row) => ({
    id: row.id,
    opId: row.op_id,
    batchId: row.batch_id,
    opType: row.op_type,
    agentName: row.agent_name,
    entityType: row.entity_type as AgentChangeEntityType,
    entityId: row.entity_id,
    summary: row.summary,
    beforeJson: null,
    afterJson: null,
    createdAt: row.created_at,
    undoneAt: row.undone_at,
  }));
}

async function executeOpInTx(
  db: SqliteExecutor,
  op: AgentOp,
  now: number
): Promise<Record<string, unknown>> {
  const payload = asRecord(op.payload, 'payload');
  const agentName =
    typeof op.agentName === 'string' && op.agentName.trim().length > 0
      ? op.agentName.trim()
      : 'ai-agent';
  const batchId =
    typeof op.batchId === 'string' && op.batchId.trim().length > 0 ? op.batchId.trim() : null;

  switch (op.type) {
    case 'create_template': {
      const id =
        typeof payload.id === 'string' && payload.id.trim().length > 0
          ? payload.id.trim()
          : makeLocalId('workout');
      if (id === QUICK_WORKOUT_ID) {
        throw new Error(`Cannot create reserved template '${QUICK_WORKOUT_ID}'.`);
      }
      const existing = await db.getFirstAsync<{ id: string }>('SELECT id FROM workouts WHERE id = ?;', id);
      if (existing) {
        throw new Error(`Template '${id}' already exists.`);
      }
      const name = asNonEmptyString(payload.name, 'name');
      const exercises = parseExercisesArray(payload.exercises);
      const weeksCompleted =
        payload.weeksCompleted !== undefined ? asInt(payload.weeksCompleted, 'weeksCompleted', 0) : 0;

      const { count } = (await db.getFirstAsync<{ count: number }>(
        'SELECT COUNT(*) as count FROM workouts WHERE archived_at IS NULL;'
      )) ?? { count: 0 };
      const requestedOrder =
        payload.templateOrder !== undefined ? asInt(payload.templateOrder, 'templateOrder', 1) : count + 1;
      const desiredOrder = Math.min(Math.max(1, requestedOrder), count + 1);

      await db.runAsync(
        'UPDATE workouts SET template_order = template_order + 1 WHERE template_order >= ? AND archived_at IS NULL;',
        desiredOrder
      );

      await db.runAsync(
        `
          INSERT INTO workouts (
            id, name, template_order, created_at, weeks_completed, archived_at,
            source, agent_name, agent_modified_at
          )
          VALUES (?, ?, ?, ?, ?, NULL, 'agent', ?, ?);
        `,
        id,
        name,
        desiredOrder,
        now,
        weeksCompleted,
        agentName,
        now
      );

      await insertExercisesWithSupersets(db, id, exercises, agentName, now);
      await normalizeActiveTemplateOrders(db);

      const createdWorkout = await db.getFirstAsync<DbWorkoutRow>('SELECT * FROM workouts WHERE id = ?;', id);
      const createdExercises = await db.getAllAsync<DbExerciseRow>(
        'SELECT * FROM workout_exercises WHERE workout_id = ? ORDER BY sort_order ASC;',
        id
      );

      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'template',
        entityId: id,
        summary: `Created template "${name}" (${exercises.length} exercise${exercises.length === 1 ? '' : 's'})`,
        beforeObj: null,
        afterObj: { workout: createdWorkout, exercises: createdExercises },
        createdAt: now,
      });

      return { changeId, workoutId: id, exerciseIds: exercises.map((e) => e.id) };
    }

    case 'update_template': {
      const workoutId = asNonEmptyString(payload.workoutId, 'workoutId');
      if (workoutId === QUICK_WORKOUT_ID) {
        throw new Error(`Cannot modify reserved template '${QUICK_WORKOUT_ID}'.`);
      }
      const beforeWorkout = await db.getFirstAsync<DbWorkoutRow>(
        'SELECT * FROM workouts WHERE id = ?;',
        workoutId
      );
      if (!beforeWorkout) {
        throw new Error(`Template '${workoutId}' not found.`);
      }
      const replacingExercises = payload.exercises !== undefined;
      const beforeExercises = replacingExercises
        ? await db.getAllAsync<DbExerciseRow>(
            'SELECT * FROM workout_exercises WHERE workout_id = ? ORDER BY sort_order ASC;',
            workoutId
          )
        : undefined;

      const nextName =
        payload.name !== undefined ? asNonEmptyString(payload.name, 'name') : beforeWorkout.name;
      const nextWeeks =
        payload.weeksCompleted !== undefined
          ? asInt(payload.weeksCompleted, 'weeksCompleted', 0)
          : beforeWorkout.weeks_completed;

      let desiredOrder = beforeWorkout.template_order;
      if (payload.templateOrder !== undefined && beforeWorkout.archived_at === null) {
        const { count } = (await db.getFirstAsync<{ count: number }>(
          'SELECT COUNT(*) as count FROM workouts WHERE archived_at IS NULL;'
        )) ?? { count: 1 };
        const currentOrder = Math.max(1, beforeWorkout.template_order);
        desiredOrder = Math.min(Math.max(1, asInt(payload.templateOrder, 'templateOrder', 1)), Math.max(1, count));
        if (desiredOrder < currentOrder) {
          await db.runAsync(
            'UPDATE workouts SET template_order = template_order + 1 WHERE id != ? AND archived_at IS NULL AND template_order >= ? AND template_order < ?;',
            workoutId,
            desiredOrder,
            currentOrder
          );
        } else if (desiredOrder > currentOrder) {
          await db.runAsync(
            'UPDATE workouts SET template_order = template_order - 1 WHERE id != ? AND archived_at IS NULL AND template_order <= ? AND template_order > ?;',
            workoutId,
            desiredOrder,
            currentOrder
          );
        }
      }

      // Preserve original source ('user' stays 'user'); stamp agent_name + agent_modified_at
      await db.runAsync(
        `
          UPDATE workouts
          SET name = ?, template_order = ?, weeks_completed = ?, agent_name = ?, agent_modified_at = ?
          WHERE id = ?;
        `,
        nextName,
        desiredOrder,
        nextWeeks,
        agentName,
        now,
        workoutId
      );

      if (replacingExercises) {
        const exercises = parseExercisesArray(payload.exercises);
        await db.runAsync('DELETE FROM workout_exercises WHERE workout_id = ?;', workoutId);
        await insertExercisesWithSupersets(db, workoutId, exercises, agentName, now);
      }

      await normalizeActiveTemplateOrders(db);

      const afterWorkout = await db.getFirstAsync<DbWorkoutRow>('SELECT * FROM workouts WHERE id = ?;', workoutId);
      const afterExercises = replacingExercises
        ? await db.getAllAsync<DbExerciseRow>(
            'SELECT * FROM workout_exercises WHERE workout_id = ? ORDER BY sort_order ASC;',
            workoutId
          )
        : undefined;

      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'template',
        entityId: workoutId,
        summary: `Updated template "${nextName}"`,
        beforeObj: { workout: beforeWorkout, ...(replacingExercises ? { exercises: beforeExercises } : {}) },
        afterObj: { workout: afterWorkout, ...(replacingExercises ? { exercises: afterExercises } : {}) },
        createdAt: now,
      });

      return { changeId, workoutId };
    }

    case 'archive_template': {
      const workoutId = asNonEmptyString(payload.workoutId, 'workoutId');
      if (workoutId === QUICK_WORKOUT_ID) {
        throw new Error(`Cannot archive reserved template '${QUICK_WORKOUT_ID}'.`);
      }
      const beforeWorkout = await db.getFirstAsync<DbWorkoutRow>(
        'SELECT * FROM workouts WHERE id = ?;',
        workoutId
      );
      if (!beforeWorkout) {
        throw new Error(`Template '${workoutId}' not found.`);
      }

      await db.runAsync(
        `
          UPDATE workouts
          SET archived_at = ?, agent_name = ?, agent_modified_at = ?
          WHERE id = ?;
        `,
        now,
        agentName,
        now,
        workoutId
      );
      await normalizeActiveTemplateOrders(db);

      const afterWorkout = await db.getFirstAsync<DbWorkoutRow>('SELECT * FROM workouts WHERE id = ?;', workoutId);
      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'template',
        entityId: workoutId,
        summary: `Archived template "${beforeWorkout.name}"`,
        beforeObj: { workout: beforeWorkout },
        afterObj: { workout: afterWorkout },
        createdAt: now,
      });

      return { changeId, workoutId };
    }

    case 'unarchive_template': {
      const workoutId = asNonEmptyString(payload.workoutId, 'workoutId');
      if (workoutId === QUICK_WORKOUT_ID) {
        throw new Error(`Cannot unarchive reserved template '${QUICK_WORKOUT_ID}'.`);
      }
      const beforeWorkout = await db.getFirstAsync<DbWorkoutRow>(
        'SELECT * FROM workouts WHERE id = ?;',
        workoutId
      );
      if (!beforeWorkout) {
        throw new Error(`Template '${workoutId}' not found.`);
      }

      const { maxOrder } = (await db.getFirstAsync<{ maxOrder: number | null }>(
        'SELECT MAX(template_order) as maxOrder FROM workouts WHERE archived_at IS NULL;'
      )) ?? { maxOrder: null };
      const nextOrder = (maxOrder ?? 0) + 1;

      await db.runAsync(
        `
          UPDATE workouts
          SET archived_at = NULL, template_order = ?, agent_name = ?, agent_modified_at = ?
          WHERE id = ?;
        `,
        nextOrder,
        agentName,
        now,
        workoutId
      );
      await normalizeActiveTemplateOrders(db);

      const afterWorkout = await db.getFirstAsync<DbWorkoutRow>('SELECT * FROM workouts WHERE id = ?;', workoutId);
      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'template',
        entityId: workoutId,
        summary: `Restored template "${beforeWorkout.name}"`,
        beforeObj: { workout: beforeWorkout },
        afterObj: { workout: afterWorkout },
        createdAt: now,
      });

      return { changeId, workoutId };
    }

    case 'delete_template': {
      const workoutId = asNonEmptyString(payload.workoutId, 'workoutId');
      if (workoutId === QUICK_WORKOUT_ID) {
        throw new Error(`Cannot delete reserved template '${QUICK_WORKOUT_ID}'.`);
      }
      await assertTemplateInactive(db, workoutId);
      const beforeWorkout = await db.getFirstAsync<DbWorkoutRow>(
        'SELECT * FROM workouts WHERE id = ?;',
        workoutId
      );
      if (!beforeWorkout) {
        throw new Error(`Template '${workoutId}' not found.`);
      }
      const beforeExercises = await db.getAllAsync<DbExerciseRow>(
        'SELECT * FROM workout_exercises WHERE workout_id = ? ORDER BY sort_order ASC;',
        workoutId
      );
      const beforeSessions = await db.getAllAsync<DbSessionRow>(
        'SELECT * FROM workout_sessions WHERE workout_id = ?;',
        workoutId
      );
      const beforeSets = await db.getAllAsync<DbSetRow>(
        `SELECT * FROM workout_session_sets WHERE session_id IN
          (SELECT id FROM workout_sessions WHERE workout_id = ?);`, workoutId
      );
      const beforeNotes = await db.getAllAsync<DbNoteRow>(
        `SELECT * FROM workout_session_exercise_notes WHERE session_id IN
          (SELECT id FROM workout_sessions WHERE workout_id = ?);`, workoutId
      );

      await db.runAsync('DELETE FROM workouts WHERE id = ?;', workoutId);
      await normalizeActiveTemplateOrders(db);

      const sessionSuffix =
        beforeSessions.length > 0
          ? ` (+ ${beforeSessions.length} session${beforeSessions.length === 1 ? '' : 's'})`
          : '';
      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'template',
        entityId: workoutId,
        summary: `Deleted template "${beforeWorkout.name}"${sessionSuffix}`,
        beforeObj: {
          workout: beforeWorkout,
          exercises: beforeExercises,
          sessions: beforeSessions,
          sets: beforeSets,
          notes: beforeNotes,
        },
        afterObj: null,
        createdAt: now,
      });

      return { changeId, workoutId };
    }

    case 'reorder_templates': {
      const rawIds = payload.workoutIds;
      if (!Array.isArray(rawIds) || rawIds.length === 0) {
        throw new Error('workoutIds must be a non-empty array.');
      }
      const requestedIds = rawIds.map((item, i) => asNonEmptyString(item, `workoutIds[${i}]`));
      const activeWorkouts = await db.getAllAsync<DbWorkoutRow>(
        'SELECT * FROM workouts WHERE archived_at IS NULL ORDER BY template_order ASC, created_at ASC;'
      );
      const activeMap = new Map(activeWorkouts.map((w) => [w.id, w]));
      for (const wid of requestedIds) {
        if (!activeMap.has(wid)) {
          throw new Error(`Active template '${wid}' not found.`);
        }
      }

      const requestedSet = new Set(requestedIds);
      if (requestedSet.size !== requestedIds.length) throw new Error('Duplicate IDs in reorder request.');
      const finalOrder = [
        ...requestedIds,
        ...activeWorkouts.filter((w) => !requestedSet.has(w.id)).map((w) => w.id),
      ];

      const beforeOrders = activeWorkouts.map((w) => ({
        id: w.id,
        template_order: w.template_order,
        agent_name: w.agent_name,
        agent_modified_at: w.agent_modified_at,
      }));

      for (let i = 0; i < finalOrder.length; i += 1) {
        await db.runAsync(
          'UPDATE workouts SET template_order = ?, agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          i + 1,
          agentName,
          now,
          finalOrder[i]
        );
      }

      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'template',
        entityId: finalOrder[0],
        summary: `Reordered ${finalOrder.length} workout template${finalOrder.length === 1 ? '' : 's'}`,
        beforeObj: { orders: beforeOrders },
        afterObj: { workoutIds: finalOrder },
        createdAt: now,
      });

      return { changeId, workoutIds: finalOrder };
    }

    case 'add_template_exercise': {
      const workoutId = asNonEmptyString(payload.workoutId, 'workoutId');
      const beforeWorkout = await db.getFirstAsync<DbWorkoutRow>(
        'SELECT * FROM workouts WHERE id = ?;',
        workoutId
      );
      if (!beforeWorkout) {
        throw new Error(`Template '${workoutId}' not found.`);
      }
      const exId =
        typeof payload.id === 'string' && payload.id.trim().length > 0
          ? payload.id.trim()
          : makeLocalId('exercise');
      const name = asNonEmptyString(payload.name, 'name');
      const sets = asInt(payload.sets, 'sets', 1, 50);
      const reps = asInt(payload.reps, 'reps', 1, 500);
      const restSeconds = asInt(
        payload.restSeconds ?? DEFAULT_REST_SECONDS,
        'restSeconds',
        MIN_REST_SECONDS,
        MAX_REST_SECONDS
      );
      const startWeightKg = asFiniteNumber(payload.startWeightKg, 'startWeightKg');
      const overloadIncrementKg = asFiniteNumber(
        payload.overloadIncrementKg ?? DEFAULT_OVERLOAD_INCREMENT_KG,
        'overloadIncrementKg'
      );
      if (overloadIncrementKg <= 0) {
        throw new Error('overloadIncrementKg must be > 0.');
      }

      const existing = await db.getAllAsync<DbExerciseRow>(
        'SELECT * FROM workout_exercises WHERE workout_id = ? ORDER BY sort_order ASC;',
        workoutId
      );
      const insertAt =
        payload.insertAt !== undefined
          ? Math.min(Math.max(0, asInt(payload.insertAt, 'insertAt', 0)), existing.length)
          : existing.length;

      let partnerBefore: DbExerciseRow | null = null;
      const supersetId =
        typeof payload.supersetWithExerciseId === 'string' && payload.supersetWithExerciseId.trim().length > 0
          ? payload.supersetWithExerciseId.trim()
          : null;
      if (supersetId) {
        partnerBefore =
          existing.find((e) => e.id === supersetId) ?? null;
        if (!partnerBefore) {
          throw new Error(`Superset partner exercise '${supersetId}' not found in template.`);
        }
      }

      await db.runAsync(
        'UPDATE workout_exercises SET sort_order = sort_order + 1 WHERE workout_id = ? AND sort_order >= ?;',
        workoutId,
        insertAt
      );

      await db.runAsync(
        `
          INSERT INTO workout_exercises (
            id, workout_id, name, sets, reps, rest_seconds,
            start_weight_kg, overload_increment_kg, sort_order,
            superset_with_exercise_id, source, agent_name, agent_modified_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'agent', ?, ?);
        `,
        exId,
        workoutId,
        name,
        sets,
        reps,
        restSeconds,
        startWeightKg,
        overloadIncrementKg,
        insertAt,
        supersetId,
        agentName,
        now
      );

      if (supersetId) {
        await db.runAsync(
          'UPDATE workout_exercises SET superset_with_exercise_id = ?, agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          exId,
          agentName,
          now,
          supersetId
        );
      }

      await db.runAsync(
        'UPDATE workouts SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
        agentName,
        now,
        workoutId
      );
      await normalizeExerciseSortOrders(db, workoutId);

      const createdEx = await db.getFirstAsync<DbExerciseRow>(
        'SELECT * FROM workout_exercises WHERE id = ?;',
        exId
      );
      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'template_exercise',
        entityId: exId,
        summary: `Added "${name}" (${sets}×${reps}) to "${beforeWorkout.name}"`,
        beforeObj: { workout: beforeWorkout, partner: partnerBefore },
        afterObj: {
          exercise: createdEx,
          exercises: await db.getAllAsync<DbExerciseRow>('SELECT * FROM workout_exercises WHERE workout_id = ?;', workoutId),
        },
        createdAt: now,
      });

      return { changeId, workoutId, exerciseId: exId };
    }

    case 'update_template_exercise': {
      const workoutId = asNonEmptyString(payload.workoutId, 'workoutId');
      const exerciseId = asNonEmptyString(payload.exerciseId, 'exerciseId');
      const beforeWorkout = await db.getFirstAsync<DbWorkoutRow>(
        'SELECT * FROM workouts WHERE id = ?;',
        workoutId
      );
      if (!beforeWorkout) {
        throw new Error(`Template '${workoutId}' not found.`);
      }
      const beforeExercises = await db.getAllAsync<DbExerciseRow>(
        'SELECT * FROM workout_exercises WHERE workout_id = ? ORDER BY sort_order ASC;',
        workoutId
      );
      const target = beforeExercises.find((e) => e.id === exerciseId);
      if (!target) {
        throw new Error(`Exercise '${exerciseId}' not found in template '${workoutId}'.`);
      }

      const nextName = payload.name !== undefined ? asNonEmptyString(payload.name, 'name') : target.name;
      const nextSets = payload.sets !== undefined ? asInt(payload.sets, 'sets', 1, 50) : target.sets;
      const nextReps = payload.reps !== undefined ? asInt(payload.reps, 'reps', 1, 500) : target.reps;
      const nextRest =
        payload.restSeconds !== undefined
          ? asInt(payload.restSeconds, 'restSeconds', MIN_REST_SECONDS, MAX_REST_SECONDS)
          : target.rest_seconds;
      const nextStartWeight =
        payload.startWeightKg !== undefined
          ? asFiniteNumber(payload.startWeightKg, 'startWeightKg')
          : target.start_weight_kg;
      const nextInc =
        payload.overloadIncrementKg !== undefined
          ? asFiniteNumber(payload.overloadIncrementKg, 'overloadIncrementKg')
          : target.overload_increment_kg;
      if (nextInc <= 0) {
        throw new Error('overloadIncrementKg must be > 0.');
      }

      let nextSuperset = target.superset_with_exercise_id;
      if ('supersetWithExerciseId' in payload) {
        if (payload.supersetWithExerciseId === null || payload.supersetWithExerciseId === '') {
          nextSuperset = null;
        } else {
          const partnerId = asNonEmptyString(payload.supersetWithExerciseId, 'supersetWithExerciseId');
          if (partnerId === exerciseId) {
            throw new Error('An exercise cannot superset with itself.');
          }
          if (!beforeExercises.some((e) => e.id === partnerId)) {
            throw new Error(`Superset partner '${partnerId}' not found in template.`);
          }
          nextSuperset = partnerId;
        }
      }

      // Clear old superset partner link if changing
      if (target.superset_with_exercise_id && target.superset_with_exercise_id !== nextSuperset) {
        await db.runAsync(
          'UPDATE workout_exercises SET superset_with_exercise_id = NULL, agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          agentName,
          now,
          target.superset_with_exercise_id
        );
      }

      await db.runAsync(
        `
          UPDATE workout_exercises
          SET name = ?, sets = ?, reps = ?, rest_seconds = ?,
              start_weight_kg = ?, overload_increment_kg = ?,
              superset_with_exercise_id = ?, agent_name = ?, agent_modified_at = ?
          WHERE id = ?;
        `,
        nextName,
        nextSets,
        nextReps,
        nextRest,
        nextStartWeight,
        nextInc,
        nextSuperset,
        agentName,
        now,
        exerciseId
      );

      if (nextSuperset && nextSuperset !== target.superset_with_exercise_id) {
        // Clear any existing partner of the new partner
        const newPartner = beforeExercises.find((e) => e.id === nextSuperset);
        if (newPartner?.superset_with_exercise_id && newPartner.superset_with_exercise_id !== exerciseId) {
          await db.runAsync(
            'UPDATE workout_exercises SET superset_with_exercise_id = NULL WHERE id = ?;',
            newPartner.superset_with_exercise_id
          );
        }
        await db.runAsync(
          'UPDATE workout_exercises SET superset_with_exercise_id = ?, agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          exerciseId,
          agentName,
          now,
          nextSuperset
        );
      }

      await db.runAsync(
        'UPDATE workouts SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
        agentName,
        now,
        workoutId
      );

      const afterExercises = await db.getAllAsync<DbExerciseRow>(
        'SELECT * FROM workout_exercises WHERE workout_id = ? ORDER BY sort_order ASC;',
        workoutId
      );
      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'template_exercise',
        entityId: exerciseId,
        summary: `Updated "${nextName}" in "${beforeWorkout.name}"`,
        beforeObj: { workout: beforeWorkout, exercises: beforeExercises },
        afterObj: { exercises: afterExercises },
        createdAt: now,
      });

      return { changeId, workoutId, exerciseId };
    }

    case 'remove_template_exercise': {
      const workoutId = asNonEmptyString(payload.workoutId, 'workoutId');
      const exerciseId = asNonEmptyString(payload.exerciseId, 'exerciseId');
      const beforeWorkout = await db.getFirstAsync<DbWorkoutRow>(
        'SELECT * FROM workouts WHERE id = ?;',
        workoutId
      );
      if (!beforeWorkout) {
        throw new Error(`Template '${workoutId}' not found.`);
      }
      const beforeExercises = await db.getAllAsync<DbExerciseRow>(
        'SELECT * FROM workout_exercises WHERE workout_id = ? ORDER BY sort_order ASC;',
        workoutId
      );
      const target = beforeExercises.find((e) => e.id === exerciseId);
      if (!target) {
        throw new Error(`Exercise '${exerciseId}' not found in template '${workoutId}'.`);
      }

      if (target.superset_with_exercise_id) {
        await db.runAsync(
          'UPDATE workout_exercises SET superset_with_exercise_id = NULL, agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          agentName,
          now,
          target.superset_with_exercise_id
        );
      }
      await db.runAsync('DELETE FROM workout_exercises WHERE id = ?;', exerciseId);
      await normalizeExerciseSortOrders(db, workoutId);
      await db.runAsync(
        'UPDATE workouts SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
        agentName,
        now,
        workoutId
      );

      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'template_exercise',
        entityId: exerciseId,
        summary: `Removed "${target.name}" from "${beforeWorkout.name}"`,
        beforeObj: { workout: beforeWorkout, exercises: beforeExercises },
        afterObj: {
          exercises: await db.getAllAsync<DbExerciseRow>('SELECT * FROM workout_exercises WHERE workout_id = ?;', workoutId),
        },
        createdAt: now,
      });

      return { changeId, workoutId, exerciseId };
    }

    case 'reorder_template_exercises': {
      const workoutId = asNonEmptyString(payload.workoutId, 'workoutId');
      const beforeWorkout = await db.getFirstAsync<DbWorkoutRow>(
        'SELECT * FROM workouts WHERE id = ?;',
        workoutId
      );
      if (!beforeWorkout) {
        throw new Error(`Template '${workoutId}' not found.`);
      }
      const rawIds = payload.exerciseIds;
      if (!Array.isArray(rawIds) || rawIds.length === 0) {
        throw new Error('exerciseIds must be a non-empty array.');
      }
      const requestedIds = rawIds.map((item, i) => asNonEmptyString(item, `exerciseIds[${i}]`));
      const beforeExercises = await db.getAllAsync<DbExerciseRow>(
        'SELECT * FROM workout_exercises WHERE workout_id = ? ORDER BY sort_order ASC;',
        workoutId
      );
      const byId = new Map(beforeExercises.map((e) => [e.id, e]));
      for (const eid of requestedIds) {
        if (!byId.has(eid)) {
          throw new Error(`Exercise '${eid}' not found in template '${workoutId}'.`);
        }
      }
      const reqSet = new Set(requestedIds);
      if (reqSet.size !== requestedIds.length) throw new Error('Duplicate IDs in reorder request.');
      const finalOrder = [
        ...requestedIds,
        ...beforeExercises.filter((e) => !reqSet.has(e.id)).map((e) => e.id),
      ];
      const posMap = new Map(finalOrder.map((id, idx) => [id, idx]));

      for (let idx = 0; idx < finalOrder.length; idx += 1) {
        const eid = finalOrder[idx];
        const prev = byId.get(eid)!;
        // Keep superset link only if still adjacent
        const partnerPos = prev.superset_with_exercise_id ? posMap.get(prev.superset_with_exercise_id) : undefined;
        const nextSuperset =
          partnerPos !== undefined && Math.abs(partnerPos - idx) === 1
            ? prev.superset_with_exercise_id
            : null;
        await db.runAsync(
          'UPDATE workout_exercises SET sort_order = ?, superset_with_exercise_id = ?, agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          idx,
          nextSuperset,
          agentName,
          now,
          eid
        );
      }
      await db.runAsync(
        'UPDATE workouts SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
        agentName,
        now,
        workoutId
      );

      const afterExercises = await db.getAllAsync<DbExerciseRow>(
        'SELECT * FROM workout_exercises WHERE workout_id = ? ORDER BY sort_order ASC;',
        workoutId
      );
      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'template_exercise',
        entityId: workoutId,
        summary: `Reordered exercises in "${beforeWorkout.name}"`,
        beforeObj: { workout: beforeWorkout, exercises: beforeExercises },
        afterObj: { exercises: afterExercises },
        createdAt: now,
      });

      return { changeId, workoutId, exerciseIds: finalOrder };
    }

    case 'log_session': {
      const sessionId =
        typeof payload.id === 'string' && payload.id.trim().length > 0
          ? payload.id.trim()
          : makeLocalId('session');
      const existing = await db.getFirstAsync<{ id: string }>(
        'SELECT id FROM workout_sessions WHERE id = ?;',
        sessionId
      );
      if (existing) {
        throw new Error(`Session '${sessionId}' already exists.`);
      }
      const workoutId =
        typeof payload.workoutId === 'string' && payload.workoutId.trim().length > 0
          ? payload.workoutId.trim()
          : QUICK_WORKOUT_ID;
      if (workoutId === QUICK_WORKOUT_ID) {
        await ensureQuickWorkoutRow(db, now);
      }
      const workout = await db.getFirstAsync<DbWorkoutRow>('SELECT * FROM workouts WHERE id = ?;', workoutId);
      if (!workout) {
        throw new Error(`Workout template '${workoutId}' not found.`);
      }

      const performedAt =
        payload.performedAt !== undefined ? asInt(payload.performedAt, 'performedAt', 0) : now;
      const durationMs =
        payload.durationMs === undefined || payload.durationMs === null
          ? null
          : asInt(payload.durationMs, 'durationMs', 0);
      const bodyweightKg =
        payload.bodyweightKg === undefined || payload.bodyweightKg === null
          ? null
          : asFiniteNumber(payload.bodyweightKg, 'bodyweightKg');
      const gymId =
        typeof payload.gymId === 'string' && payload.gymId.trim().length > 0
          ? payload.gymId.trim()
          : null;
      const locationName =
        typeof payload.locationName === 'string' && payload.locationName.trim().length > 0
          ? payload.locationName.trim()
          : null;
      const latitude =
        payload.latitude === undefined || payload.latitude === null
          ? null
          : asFiniteNumber(payload.latitude, 'latitude');
      const longitude =
        payload.longitude === undefined || payload.longitude === null
          ? null
          : asFiniteNumber(payload.longitude, 'longitude');

      if (!Array.isArray(payload.sets) || payload.sets.length === 0) {
        throw new Error('sets must be a non-empty array.');
      }

      await db.runAsync(
        `
          INSERT INTO workout_sessions (
            id, workout_id, performed_at, duration_ms, bodyweight_kg,
            gym_id, location_name, latitude, longitude,
            source, agent_name, agent_modified_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'agent', ?, ?);
        `,
        sessionId,
        workoutId,
        performedAt,
        durationMs,
        bodyweightKg,
        gymId,
        locationName,
        latitude,
        longitude,
        agentName,
        now
      );

      const templateExercises = await db.getAllAsync<{ id: string; name: string }>(
        'SELECT id, name FROM workout_exercises WHERE workout_id = ?;',
        workoutId
      );
      const exIdByLower = new Map(templateExercises.map((e) => [e.name.toLowerCase(), e.id]));
      const sessionExIdByLower = new Map<string, string>();

      for (let i = 0; i < payload.sets.length; i += 1) {
        const sRec = asRecord(payload.sets[i], `sets[${i}]`);
        const setId =
          typeof sRec.id === 'string' && sRec.id.trim().length > 0
            ? sRec.id.trim()
            : makeLocalId('session_set');
        const exerciseName = asNonEmptyString(sRec.exerciseName, `sets[${i}].exerciseName`);
        const low = exerciseName.toLowerCase();
        let weid =
          typeof sRec.workoutExerciseId === 'string' && sRec.workoutExerciseId.trim().length > 0
            ? sRec.workoutExerciseId.trim()
            : sessionExIdByLower.get(low) ?? exIdByLower.get(low) ?? makeLocalId('exref');
        sessionExIdByLower.set(low, weid);
        const setNumber = asInt(sRec.setNumber, `sets[${i}].setNumber`, 1, 200);
        const reps = asInt(sRec.reps, `sets[${i}].reps`, 0, 1000);
        const weightKg = asFiniteNumber(sRec.weightKg, `sets[${i}].weightKg`);
        const isWarmup = sRec.isWarmup === true ? 1 : 0;

        await db.runAsync(
          `
            INSERT INTO workout_session_sets (
              id, session_id, workout_exercise_id, exercise_name, set_number,
              reps, weight_kg, is_warmup, source, agent_name, agent_modified_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'agent', ?, ?);
          `,
          setId,
          sessionId,
          weid,
          exerciseName,
          setNumber,
          reps,
          weightKg,
          isWarmup,
          agentName,
          now
        );
      }

      const rawNotes = Array.isArray(payload.notes) ? payload.notes : [];
      for (let i = 0; i < rawNotes.length; i += 1) {
        const nRec = asRecord(rawNotes[i], `notes[${i}]`);
        const noteId =
          typeof nRec.id === 'string' && nRec.id.trim().length > 0
            ? nRec.id.trim()
            : makeLocalId('session_note');
        const exerciseName = asNonEmptyString(nRec.exerciseName, `notes[${i}].exerciseName`);
        const note = asNonEmptyString(nRec.note, `notes[${i}].note`);
        const low = exerciseName.toLowerCase();
        const weid =
          typeof nRec.workoutExerciseId === 'string' && nRec.workoutExerciseId.trim().length > 0
            ? nRec.workoutExerciseId.trim()
            : sessionExIdByLower.get(low) ?? exIdByLower.get(low) ?? makeLocalId('exref');
        await db.runAsync(
          `
            INSERT INTO workout_session_exercise_notes (
              id, session_id, workout_exercise_id, exercise_name, note,
              source, agent_name, agent_modified_at
            )
            VALUES (?, ?, ?, ?, ?, 'agent', ?, ?);
          `,
          noteId,
          sessionId,
          weid,
          exerciseName,
          note,
          agentName,
          now
        );
      }

      const createdSession = await db.getFirstAsync<DbSessionRow>(
        'SELECT * FROM workout_sessions WHERE id = ?;',
        sessionId
      );
      const createdSets = await db.getAllAsync<DbSetRow>(
        'SELECT * FROM workout_session_sets WHERE session_id = ?;',
        sessionId
      );
      const createdNotes = await db.getAllAsync<DbNoteRow>(
        'SELECT * FROM workout_session_exercise_notes WHERE session_id = ?;',
        sessionId
      );

      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'session',
        entityId: sessionId,
        summary: `Logged "${workout.name}" session (${createdSets.length} set${createdSets.length === 1 ? '' : 's'})`,
        beforeObj: null,
        afterObj: { session: createdSession, sets: createdSets, notes: createdNotes },
        createdAt: now,
      });

      return { changeId, sessionId, workoutId, setCount: createdSets.length };
    }

    case 'update_session': {
      const sessionId = asNonEmptyString(payload.sessionId, 'sessionId');
      const beforeSession = await db.getFirstAsync<DbSessionRow>(
        'SELECT * FROM workout_sessions WHERE id = ?;',
        sessionId
      );
      if (!beforeSession) {
        throw new Error(`Session '${sessionId}' not found.`);
      }

      const nextWorkoutId =
        payload.workoutId !== undefined ? asNonEmptyString(payload.workoutId, 'workoutId') : beforeSession.workout_id;
      if (nextWorkoutId === QUICK_WORKOUT_ID) {
        await ensureQuickWorkoutRow(db, now);
      }
      const workout = await db.getFirstAsync<DbWorkoutRow>('SELECT * FROM workouts WHERE id = ?;', nextWorkoutId);
      if (!workout) {
        throw new Error(`Workout template '${nextWorkoutId}' not found.`);
      }

      const nextPerformedAt =
        payload.performedAt !== undefined
          ? asInt(payload.performedAt, 'performedAt', 0)
          : beforeSession.performed_at;
      const nextDurationMs =
        'durationMs' in payload
          ? payload.durationMs === null
            ? null
            : asInt(payload.durationMs, 'durationMs', 0)
          : beforeSession.duration_ms;
      const nextBodyweightKg =
        'bodyweightKg' in payload
          ? payload.bodyweightKg === null
            ? null
            : asFiniteNumber(payload.bodyweightKg, 'bodyweightKg')
          : beforeSession.bodyweight_kg;
      const nextGymId =
        'gymId' in payload
          ? payload.gymId === null
            ? null
            : typeof payload.gymId === 'string' && payload.gymId.trim().length > 0
              ? payload.gymId.trim()
              : null
          : (beforeSession.gym_id ?? null);
      const nextLocationName =
        'locationName' in payload
          ? payload.locationName === null
            ? null
            : typeof payload.locationName === 'string' && payload.locationName.trim().length > 0
              ? payload.locationName.trim()
              : null
          : (beforeSession.location_name ?? null);
      const nextLatitude =
        'latitude' in payload
          ? payload.latitude === null
            ? null
            : asFiniteNumber(payload.latitude, 'latitude')
          : (beforeSession.latitude ?? null);
      const nextLongitude =
        'longitude' in payload
          ? payload.longitude === null
            ? null
            : asFiniteNumber(payload.longitude, 'longitude')
          : (beforeSession.longitude ?? null);

      const replacingSets = payload.sets !== undefined;
      const replacingNotes = payload.notes !== undefined;
      const beforeSets = replacingSets
        ? await db.getAllAsync<DbSetRow>('SELECT * FROM workout_session_sets WHERE session_id = ?;', sessionId)
        : undefined;
      const beforeNotes = replacingNotes
        ? await db.getAllAsync<DbNoteRow>(
            'SELECT * FROM workout_session_exercise_notes WHERE session_id = ?;',
            sessionId
          )
        : undefined;

      await db.runAsync(
        `
          UPDATE workout_sessions
          SET workout_id = ?, performed_at = ?, duration_ms = ?, bodyweight_kg = ?,
              gym_id = ?, location_name = ?, latitude = ?, longitude = ?,
              agent_name = ?, agent_modified_at = ?
          WHERE id = ?;
        `,
        nextWorkoutId,
        nextPerformedAt,
        nextDurationMs,
        nextBodyweightKg,
        nextGymId,
        nextLocationName,
        nextLatitude,
        nextLongitude,
        agentName,
        now,
        sessionId
      );

      if (replacingSets) {
        if (!Array.isArray(payload.sets)) {
          throw new Error('sets must be an array.');
        }
        await db.runAsync('DELETE FROM workout_session_sets WHERE session_id = ?;', sessionId);
        for (let i = 0; i < payload.sets.length; i += 1) {
          const sRec = asRecord(payload.sets[i], `sets[${i}]`);
          const setId =
            typeof sRec.id === 'string' && sRec.id.trim().length > 0
              ? sRec.id.trim()
              : makeLocalId('session_set');
          const exerciseName = asNonEmptyString(sRec.exerciseName, `sets[${i}].exerciseName`);
          const weid =
            typeof sRec.workoutExerciseId === 'string' && sRec.workoutExerciseId.trim().length > 0
              ? sRec.workoutExerciseId.trim()
              : makeLocalId('exref');
          const setNumber = asInt(sRec.setNumber, `sets[${i}].setNumber`, 1, 200);
          const reps = asInt(sRec.reps, `sets[${i}].reps`, 0, 1000);
          const weightKg = asFiniteNumber(sRec.weightKg, `sets[${i}].weightKg`);
          const isWarmup = sRec.isWarmup === true ? 1 : 0;

          await db.runAsync(
            `
              INSERT INTO workout_session_sets (
                id, session_id, workout_exercise_id, exercise_name, set_number,
                reps, weight_kg, is_warmup, source, agent_name, agent_modified_at
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'agent', ?, ?);
            `,
            setId,
            sessionId,
            weid,
            exerciseName,
            setNumber,
            reps,
            weightKg,
            isWarmup,
            agentName,
            now
          );
        }
      }

      if (replacingNotes) {
        if (!Array.isArray(payload.notes)) {
          throw new Error('notes must be an array.');
        }
        await db.runAsync('DELETE FROM workout_session_exercise_notes WHERE session_id = ?;', sessionId);
        for (let i = 0; i < payload.notes.length; i += 1) {
          const nRec = asRecord(payload.notes[i], `notes[${i}]`);
          const noteId =
            typeof nRec.id === 'string' && nRec.id.trim().length > 0
              ? nRec.id.trim()
              : makeLocalId('session_note');
          const exerciseName = asNonEmptyString(nRec.exerciseName, `notes[${i}].exerciseName`);
          const note = asNonEmptyString(nRec.note, `notes[${i}].note`);
          const weid =
            typeof nRec.workoutExerciseId === 'string' && nRec.workoutExerciseId.trim().length > 0
              ? nRec.workoutExerciseId.trim()
              : makeLocalId('exref');
          await db.runAsync(
            `
              INSERT INTO workout_session_exercise_notes (
                id, session_id, workout_exercise_id, exercise_name, note,
                source, agent_name, agent_modified_at
              )
              VALUES (?, ?, ?, ?, ?, 'agent', ?, ?);
            `,
            noteId,
            sessionId,
            weid,
            exerciseName,
            note,
            agentName,
            now
          );
        }
      }

      const afterSession = await db.getFirstAsync<DbSessionRow>(
        'SELECT * FROM workout_sessions WHERE id = ?;',
        sessionId
      );
      const afterSets = replacingSets
        ? await db.getAllAsync<DbSetRow>('SELECT * FROM workout_session_sets WHERE session_id = ?;', sessionId)
        : undefined;
      const afterNotes = replacingNotes
        ? await db.getAllAsync<DbNoteRow>(
            'SELECT * FROM workout_session_exercise_notes WHERE session_id = ?;',
            sessionId
          )
        : undefined;

      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'session',
        entityId: sessionId,
        summary: `Updated "${workout.name}" session`,
        beforeObj: {
          session: beforeSession,
          ...(replacingSets ? { sets: beforeSets } : {}),
          ...(replacingNotes ? { notes: beforeNotes } : {}),
        },
        afterObj: {
          session: afterSession,
          ...(replacingSets ? { sets: afterSets } : {}),
          ...(replacingNotes ? { notes: afterNotes } : {}),
        },
        createdAt: now,
      });

      return { changeId, sessionId };
    }

    case 'delete_session': {
      const sessionId = asNonEmptyString(payload.sessionId, 'sessionId');
      const beforeSession = await db.getFirstAsync<DbSessionRow>(
        'SELECT * FROM workout_sessions WHERE id = ?;',
        sessionId
      );
      if (!beforeSession) {
        throw new Error(`Session '${sessionId}' not found.`);
      }
      const workout = await db.getFirstAsync<{ name: string }>(
        'SELECT name FROM workouts WHERE id = ?;',
        beforeSession.workout_id
      );
      const beforeSets = await db.getAllAsync<DbSetRow>(
        'SELECT * FROM workout_session_sets WHERE session_id = ?;',
        sessionId
      );
      const beforeNotes = await db.getAllAsync<DbNoteRow>(
        'SELECT * FROM workout_session_exercise_notes WHERE session_id = ?;',
        sessionId
      );

      await db.runAsync('DELETE FROM workout_sessions WHERE id = ?;', sessionId);

      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'session',
        entityId: sessionId,
        summary: `Deleted "${workout?.name ?? 'Workout'}" session (${beforeSets.length} set${beforeSets.length === 1 ? '' : 's'})`,
        beforeObj: { session: beforeSession, sets: beforeSets, notes: beforeNotes },
        afterObj: null,
        createdAt: now,
      });

      return { changeId, sessionId };
    }

    case 'add_session_set': {
      const sessionId = asNonEmptyString(payload.sessionId, 'sessionId');
      const beforeSession = await db.getFirstAsync<DbSessionRow>(
        'SELECT * FROM workout_sessions WHERE id = ?;',
        sessionId
      );
      if (!beforeSession) {
        throw new Error(`Session '${sessionId}' not found.`);
      }
      const setId =
        typeof payload.id === 'string' && payload.id.trim().length > 0
          ? payload.id.trim()
          : makeLocalId('session_set');
      const exerciseName = asNonEmptyString(payload.exerciseName, 'exerciseName');
      const reps = asInt(payload.reps, 'reps', 0, 1000);
      const weightKg = asFiniteNumber(payload.weightKg, 'weightKg');
      const isWarmup = payload.isWarmup === true ? 1 : 0;

      const existingSameEx = await db.getAllAsync<DbSetRow>(
        'SELECT * FROM workout_session_sets WHERE session_id = ? AND LOWER(exercise_name) = LOWER(?);',
        sessionId,
        exerciseName
      );
      const weid =
        typeof payload.workoutExerciseId === 'string' && payload.workoutExerciseId.trim().length > 0
          ? payload.workoutExerciseId.trim()
          : existingSameEx[0]?.workout_exercise_id ?? makeLocalId('exref');
      const setNumber =
        payload.setNumber !== undefined
          ? asInt(payload.setNumber, 'setNumber', 1, 200)
          : existingSameEx.filter((s) => s.is_warmup === isWarmup).reduce((m, s) => Math.max(m, s.set_number), 0) + 1;

      await db.runAsync(
        `
          INSERT INTO workout_session_sets (
            id, session_id, workout_exercise_id, exercise_name, set_number,
            reps, weight_kg, is_warmup, source, agent_name, agent_modified_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'agent', ?, ?);
        `,
        setId,
        sessionId,
        weid,
        exerciseName,
        setNumber,
        reps,
        weightKg,
        isWarmup,
        agentName,
        now
      );
      await db.runAsync(
        'UPDATE workout_sessions SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
        agentName,
        now,
        sessionId
      );

      const createdSet = await db.getFirstAsync<DbSetRow>(
        'SELECT * FROM workout_session_sets WHERE id = ?;',
        setId
      );
      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'set',
        entityId: setId,
        summary: `Added ${isWarmup ? 'warm-up ' : ''}set for "${exerciseName}" (${weightKg} kg × ${reps})`,
        beforeObj: { session: beforeSession },
        afterObj: { set: createdSet },
        createdAt: now,
      });

      return { changeId, sessionId, setId };
    }

    case 'update_session_set': {
      const setId = asNonEmptyString(payload.setId, 'setId');
      const beforeSet = await db.getFirstAsync<DbSetRow>(
        'SELECT * FROM workout_session_sets WHERE id = ?;',
        setId
      );
      if (!beforeSet) {
        throw new Error(`Session set '${setId}' not found.`);
      }
      const beforeSession = await db.getFirstAsync<DbSessionRow>(
        'SELECT * FROM workout_sessions WHERE id = ?;',
        beforeSet.session_id
      );

      const nextName =
        payload.exerciseName !== undefined
          ? asNonEmptyString(payload.exerciseName, 'exerciseName')
          : beforeSet.exercise_name;
      const nextSetNum =
        payload.setNumber !== undefined
          ? asInt(payload.setNumber, 'setNumber', 1, 200)
          : beforeSet.set_number;
      const nextReps =
        payload.reps !== undefined ? asInt(payload.reps, 'reps', 0, 1000) : beforeSet.reps;
      const nextWeight =
        payload.weightKg !== undefined
          ? asFiniteNumber(payload.weightKg, 'weightKg')
          : beforeSet.weight_kg;
      const nextWarmup =
        payload.isWarmup !== undefined ? (payload.isWarmup === true ? 1 : 0) : beforeSet.is_warmup;

      await db.runAsync(
        `
          UPDATE workout_session_sets
          SET exercise_name = ?, set_number = ?, reps = ?, weight_kg = ?, is_warmup = ?,
              agent_name = ?, agent_modified_at = ?
          WHERE id = ?;
        `,
        nextName,
        nextSetNum,
        nextReps,
        nextWeight,
        nextWarmup,
        agentName,
        now,
        setId
      );
      if (beforeSession) {
        await db.runAsync(
          'UPDATE workout_sessions SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          agentName,
          now,
          beforeSession.id
        );
      }

      const afterSet = await db.getFirstAsync<DbSetRow>(
        'SELECT * FROM workout_session_sets WHERE id = ?;',
        setId
      );
      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'set',
        entityId: setId,
        summary: `Updated "${nextName}" set ${nextSetNum} (${nextWeight} kg × ${nextReps})`,
        beforeObj: { set: beforeSet, session: beforeSession },
        afterObj: { set: afterSet },
        createdAt: now,
      });

      return { changeId, setId };
    }

    case 'delete_session_set': {
      const setId = asNonEmptyString(payload.setId, 'setId');
      const beforeSet = await db.getFirstAsync<DbSetRow>(
        'SELECT * FROM workout_session_sets WHERE id = ?;',
        setId
      );
      if (!beforeSet) {
        throw new Error(`Session set '${setId}' not found.`);
      }
      const beforeSession = await db.getFirstAsync<DbSessionRow>(
        'SELECT * FROM workout_sessions WHERE id = ?;',
        beforeSet.session_id
      );

      await db.runAsync('DELETE FROM workout_session_sets WHERE id = ?;', setId);
      if (beforeSession) {
        await db.runAsync(
          'UPDATE workout_sessions SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          agentName,
          now,
          beforeSession.id
        );
      }

      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'set',
        entityId: setId,
        summary: `Deleted "${beforeSet.exercise_name}" set ${beforeSet.set_number}`,
        beforeObj: { set: beforeSet, session: beforeSession },
        afterObj: null,
        createdAt: now,
      });

      return { changeId, setId };
    }

    case 'upsert_session_note': {
      const sessionId = asNonEmptyString(payload.sessionId, 'sessionId');
      const beforeSession = await db.getFirstAsync<DbSessionRow>(
        'SELECT * FROM workout_sessions WHERE id = ?;',
        sessionId
      );
      if (!beforeSession) {
        throw new Error(`Session '${sessionId}' not found.`);
      }
      const exerciseName = asNonEmptyString(payload.exerciseName, 'exerciseName');
      const note = asNonEmptyString(payload.note, 'note');

      const existingNote = await db.getFirstAsync<DbNoteRow>(
        'SELECT * FROM workout_session_exercise_notes WHERE session_id = ? AND LOWER(exercise_name) = LOWER(?);',
        sessionId,
        exerciseName
      );

      let noteId: string;
      if (existingNote) {
        noteId = existingNote.id;
        await db.runAsync(
          `
            UPDATE workout_session_exercise_notes
            SET note = ?, exercise_name = ?, agent_name = ?, agent_modified_at = ?
            WHERE id = ?;
          `,
          note,
          exerciseName,
          agentName,
          now,
          noteId
        );
      } else {
        noteId =
          typeof payload.id === 'string' && payload.id.trim().length > 0
            ? payload.id.trim()
            : makeLocalId('session_note');
        const matchingSet = await db.getFirstAsync<{ workout_exercise_id: string }>(
          'SELECT workout_exercise_id FROM workout_session_sets WHERE session_id = ? AND LOWER(exercise_name) = LOWER(?) LIMIT 1;',
          sessionId,
          exerciseName
        );
        const weid =
          typeof payload.workoutExerciseId === 'string' && payload.workoutExerciseId.trim().length > 0
            ? payload.workoutExerciseId.trim()
            : matchingSet?.workout_exercise_id ?? makeLocalId('exref');
        await db.runAsync(
          `
            INSERT INTO workout_session_exercise_notes (
              id, session_id, workout_exercise_id, exercise_name, note,
              source, agent_name, agent_modified_at
            )
            VALUES (?, ?, ?, ?, ?, 'agent', ?, ?);
          `,
          noteId,
          sessionId,
          weid,
          exerciseName,
          note,
          agentName,
          now
        );
      }

      await db.runAsync(
        'UPDATE workout_sessions SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
        agentName,
        now,
        sessionId
      );

      const afterNote = await db.getFirstAsync<DbNoteRow>(
        'SELECT * FROM workout_session_exercise_notes WHERE id = ?;',
        noteId
      );
      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'note',
        entityId: noteId,
        summary: `${existingNote ? 'Updated' : 'Added'} note for "${exerciseName}"`,
        beforeObj: { note: existingNote, session: beforeSession },
        afterObj: { note: afterNote },
        createdAt: now,
      });

      return { changeId, noteId, sessionId };
    }

    case 'delete_session_note': {
      let existingNote: DbNoteRow | null = null;
      if (typeof payload.noteId === 'string' && payload.noteId.trim().length > 0) {
        existingNote = await db.getFirstAsync<DbNoteRow>(
          'SELECT * FROM workout_session_exercise_notes WHERE id = ?;',
          payload.noteId.trim()
        );
      } else if (
        typeof payload.sessionId === 'string' &&
        typeof payload.exerciseName === 'string'
      ) {
        existingNote = await db.getFirstAsync<DbNoteRow>(
          'SELECT * FROM workout_session_exercise_notes WHERE session_id = ? AND LOWER(exercise_name) = LOWER(?);',
          payload.sessionId.trim(),
          payload.exerciseName.trim()
        );
      } else {
        throw new Error('delete_session_note requires noteId, or sessionId and exerciseName.');
      }

      if (!existingNote) {
        throw new Error('Session note not found.');
      }
      const beforeSession = await db.getFirstAsync<DbSessionRow>(
        'SELECT * FROM workout_sessions WHERE id = ?;',
        existingNote.session_id
      );

      await db.runAsync('DELETE FROM workout_session_exercise_notes WHERE id = ?;', existingNote.id);
      if (beforeSession) {
        await db.runAsync(
          'UPDATE workout_sessions SET agent_name = ?, agent_modified_at = ? WHERE id = ?;',
          agentName,
          now,
          beforeSession.id
        );
      }

      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'note',
        entityId: existingNote.id,
        summary: `Deleted note for "${existingNote.exercise_name}"`,
        beforeObj: { note: existingNote, session: beforeSession },
        afterObj: null,
        createdAt: now,
      });

      return { changeId, noteId: existingNote.id };
    }

    case 'update_setting': {
      const key = asNonEmptyString(payload.key, 'key');
      const value = asNonEmptyString(payload.value, 'value');
      if (key === 'weight_unit') {
        if (!VALID_WEIGHT_UNITS.has(value)) {
          throw new Error(`Invalid weight_unit '${value}'.`);
        }
      } else if (key === 'theme_id') {
        if (!VALID_THEME_IDS.has(value)) {
          throw new Error(`Invalid theme_id '${value}'.`);
        }
      } else {
        throw new Error(`Setting '${key}' cannot be modified by agents.`);
      }

      const prevRow = await db.getFirstAsync<{ value: string }>(
        'SELECT value FROM app_settings WHERE key = ?;',
        key
      );
      await db.runAsync(
        'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value;',
        key,
        value
      );

      const changeId = await recordChangeLog(db, {
        opId: op.opId,
        batchId,
        opType: op.type,
        agentName,
        entityType: 'setting',
        entityId: key,
        summary: `Changed setting ${key} to "${value}"`,
        beforeObj: { key, value: prevRow?.value ?? null },
        afterObj: { key, value },
        createdAt: now,
      });

      return { changeId, key, value };
    }

    case 'undo_change': {
      const targetChangeId =
        typeof payload.changeId === 'string' && payload.changeId.trim().length > 0
          ? payload.changeId.trim()
          : null;
      const targetOpId =
        typeof payload.opId === 'string' && payload.opId.trim().length > 0
          ? payload.opId.trim()
          : null;
      const targetBatchId =
        typeof payload.batchId === 'string' && payload.batchId.trim().length > 0
          ? payload.batchId.trim()
          : null;

      if (targetChangeId) {
        const row = await db.getFirstAsync<DbChangeLogRow>(
          'SELECT * FROM agent_change_log WHERE id = ?;',
          targetChangeId
        );
        if (!row) {
          throw new Error(`Change '${targetChangeId}' not found.`);
        }
        await revertSingleChangeInTx(db, row, now);
        return { undoneCount: row.undone_at === null ? 1 : 0, undoneChangeIds: [row.id] };
      }

      if (targetOpId) {
        const row = await db.getFirstAsync<DbChangeLogRow>(
          'SELECT * FROM agent_change_log WHERE op_id = ?;',
          targetOpId
        );
        if (!row) {
          throw new Error(`No applied change found for op '${targetOpId}'.`);
        }
        await revertSingleChangeInTx(db, row, now);
        return { undoneCount: row.undone_at === null ? 1 : 0, undoneChangeIds: [row.id] };
      }

      if (targetBatchId) {
        const rows = await db.getAllAsync<DbChangeLogRow>(
          `
            SELECT * FROM agent_change_log
            WHERE batch_id = ? AND undone_at IS NULL
            ORDER BY created_at DESC, rowid DESC;
          `,
          targetBatchId
        );
        if (rows.length === 0) {
          throw new Error(`No active changes found for batch '${targetBatchId}'.`);
        }
        for (const row of rows) {
          await revertSingleChangeInTx(db, row, now);
        }
        return { undoneCount: rows.length, undoneChangeIds: rows.map((r) => r.id) };
      }

      throw new Error('undo_change requires changeId, opId, or batchId.');
    }

    default:
      throw new Error(`Unsupported op type: ${op.type}`);
  }
}

/**
 * Apply an ordered batch of PC -> phone ops with strict idempotency and per-op error isolation.
 * Returns one AgentOpAck per input op, plus counts of newly applied and errored ops.
 */
export async function applyAgentOpsInDb(
  db: SqliteExecutor,
  ops: AgentOp[]
): Promise<{
  acks: AgentOpAck[];
  appliedCount: number;
  errorCount: number;
  skippedDuplicateCount: number;
}> {
  const acks: AgentOpAck[] = [];
  let appliedCount = 0;
  let errorCount = 0;
  let skippedDuplicateCount = 0;

  for (const op of ops) {
    const opId = typeof op?.opId === 'string' ? op.opId.trim() : '';
    if (!opId) {
      continue;
    }

    // Strict idempotency check
    const already = await db.getFirstAsync<DbAppliedOpRow>(
      'SELECT op_id, status, error, result_json, applied_at FROM agent_applied_ops WHERE op_id = ?;',
      opId
    );
    if (already) {
      skippedDuplicateCount += 1;
      let parsedResult: Record<string, unknown> | null = null;
      if (already.result_json) {
        try {
          parsedResult = JSON.parse(already.result_json) as Record<string, unknown>;
        } catch {
          parsedResult = null;
        }
      }
      acks.push({
        opId: already.op_id,
        status: already.status === 'error' ? 'error' : 'applied',
        error: already.error,
        result: parsedResult,
        appliedAt: already.applied_at,
      });
      continue;
    }

    const now = Date.now();
    const agentName =
      typeof op.agentName === 'string' && op.agentName.trim().length > 0
        ? op.agentName.trim()
        : 'ai-agent';
    const batchId =
      typeof op.batchId === 'string' && op.batchId.trim().length > 0 ? op.batchId.trim() : null;

    try {
      let result: Record<string, unknown> = {};
      await db.withTransactionAsync(async () => {
        result = await executeOpInTx(db, op, now);
        await db.runAsync(
          `
            INSERT INTO agent_applied_ops (
              op_id, op_type, agent_name, batch_id, status, error, result_json, applied_at
            )
            VALUES (?, ?, ?, ?, 'applied', NULL, ?, ?);
          `,
          opId,
          op.type,
          agentName,
          batchId,
          JSON.stringify(result),
          now
        );
      });
      appliedCount += 1;
      acks.push({
        opId,
        status: 'applied',
        result,
        appliedAt: now,
      });
    } catch (error) {
      // A busy WAL snapshot or an I/O failure is retryable. Never persist a
      // permanent negative acknowledgement for a transient database failure.
      if (error instanceof Error && /SQLITE_(BUSY|LOCKED|IOERR|FULL)|database (?:table )?is locked|disk I\/O error|disk is full/i.test(error.message)) {
        throw error;
      }
      const errMsg = error instanceof Error && error.message.trim().length > 0
        ? error.message.trim()
        : 'Failed to apply agent op.';
      await db.runAsync(
        `
          INSERT INTO agent_applied_ops (
            op_id, op_type, agent_name, batch_id, status, error, result_json, applied_at
          )
          VALUES (?, ?, ?, ?, 'error', ?, NULL, ?);
        `,
        opId,
        op.type ?? 'unknown',
        agentName,
        batchId,
        errMsg,
        now
      );
      errorCount += 1;
      acks.push({
        opId,
        status: 'error',
        error: errMsg,
        appliedAt: now,
      });
    }
  }

  return { acks, appliedCount, errorCount, skippedDuplicateCount };
}
