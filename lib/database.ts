import { Directory, File } from 'expo-file-system';
import {
  backupDatabaseAsync,
  deserializeDatabaseAsync,
  openDatabaseAsync,
  type SQLiteDatabase,
} from 'expo-sqlite';

import { DEFAULT_REST_SECONDS, QUICK_WORKOUT_ID, QUICK_WORKOUT_NAME } from '@/constants/workout';
import { DEFAULT_THEME_ID, isThemeId, type ThemeId } from '@/constants/app-themes';
import {
  applyAgentOpsInDb,
  countActiveAgentChangesInDb,
  listAgentChangeLogInDb,
  pruneUndoneAgentChangeSnapshotsInDb,
  runAgentProvenanceMigrations,
  undoAgentBatchInDb,
  undoAgentChangeInDb,
} from '@/lib/agent-ops';
import {
  normalizeCoordinate,
  normalizeGymRadiusMeters,
  normalizeGymSettings,
  parseGymSettingsJson,
  runGymLocationMigrations,
} from '@/lib/gyms';
import { createId } from '@/lib/id';
import { normalizeAuthorSource } from '@/lib/provenance';
import { DEFAULT_WEIGHT_UNIT, isWeightUnit, type WeightUnit } from '@/lib/weight';
import type {
  ActiveWorkoutSession,
  AgentChangeLogEntry,
  AgentOp,
  AgentOpAck,
  AppSettings,
  Gym,
  NewGymInput,
  NewWorkoutInput,
  NewWorkoutSessionInput,
  UpdateGymInput,
  UpdateWorkoutInput,
  UpdateWorkoutSessionInput,
  Workout,
  WorkoutExercise,
  WorkoutSession,
  WorkoutSessionExerciseNote,
  WorkoutSessionSet,
} from '@/types/workout';

const DB_NAME = 'apex.db';
const CURRENT_SCHEMA_VERSION = 2;

type SettingKey = 'theme_id' | 'weight_unit';

type SettingRow = {
  key: SettingKey;
  value: string;
};

type WorkoutRow = {
  id: string;
  name: string;
  template_order: number;
  created_at: number;
  weeks_completed: number;
  archived_at: number | null;
  source: string | null;
  agent_name: string | null;
  agent_modified_at: number | null;
};

type WorkoutExerciseRow = {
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
  source: string | null;
  agent_name: string | null;
  agent_modified_at: number | null;
};

type WorkoutSessionRow = {
  id: string;
  workout_id: string;
  performed_at: number;
  duration_ms: number | null;
  bodyweight_kg: number | null;
  gym_id: string | null;
  location_name: string | null;
  latitude: number | null;
  longitude: number | null;
  source: string | null;
  agent_name: string | null;
  agent_modified_at: number | null;
};

type GymRow = {
  id: string;
  name: string;
  latitude: number | null;
  longitude: number | null;
  radius_meters: number;
  is_default: number;
  settings_json: string;
  created_at: number;
  updated_at: number;
};

type WorkoutSessionSetRow = {
  id: string;
  session_id: string;
  workout_exercise_id: string;
  exercise_name: string;
  set_number: number;
  reps: number;
  weight_kg: number;
  is_warmup: number;
  source: string | null;
  agent_name: string | null;
  agent_modified_at: number | null;
};

type WorkoutSessionExerciseNoteRow = {
  id: string;
  session_id: string;
  workout_exercise_id: string;
  exercise_name: string;
  note: string;
  source: string | null;
  agent_name: string | null;
  agent_modified_at: number | null;
};

type ActiveWorkoutSessionRow = {
  payload: string;
};

let databasePromise: Promise<SQLiteDatabase> | null = null;

export const DEFAULT_SETTINGS: AppSettings = {
  themeId: DEFAULT_THEME_ID,
  weightUnit: DEFAULT_WEIGHT_UNIT,
};

async function getDatabase(): Promise<SQLiteDatabase> {
  if (!databasePromise) {
    databasePromise = openDatabaseAsync(DB_NAME).then(async (db) => {
      await db.execAsync(`
        PRAGMA busy_timeout = 3000;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA temp_store = MEMORY;
        PRAGMA foreign_keys = ON;
      `);
      return db;
    });
  }

  return databasePromise;
}

function isUserCancellationError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }

  return /cancel/i.test(error.message);
}

async function normalizeWorkoutTemplateOrders(db: SQLiteDatabase): Promise<void> {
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

  const seenOrders = new Set<number>();
  const needsNormalization = rows.some((row, index) => {
    const normalizedOrder =
      typeof row.template_order === 'number' && Number.isFinite(row.template_order)
        ? Math.floor(row.template_order)
        : 0;

    if (normalizedOrder !== index + 1 || normalizedOrder < 1 || seenOrders.has(normalizedOrder)) {
      return true;
    }

    seenOrders.add(normalizedOrder);
    return false;
  });

  if (!needsNormalization) {
    return;
  }

  for (const [index, row] of rows.entries()) {
    await db.runAsync(
      'UPDATE workouts SET template_order = ? WHERE id = ?;',
      index + 1,
      row.id
    );
  }
}

export async function initializeDatabase(options?: { force?: boolean }): Promise<void> {
  const db = await getDatabase();

  if (!options?.force) {
    const versionRow = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;');
    if ((versionRow?.user_version ?? 0) >= CURRENT_SCHEMA_VERSION) {
      return;
    }
  }

  await db.execAsync(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workouts (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      template_order INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      weeks_completed INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS workout_exercises (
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

    CREATE TABLE IF NOT EXISTS workout_sessions (
      id TEXT PRIMARY KEY NOT NULL,
      workout_id TEXT NOT NULL,
      performed_at INTEGER NOT NULL,
      duration_ms INTEGER,
      bodyweight_kg REAL,
      FOREIGN KEY (workout_id) REFERENCES workouts(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS workout_session_sets (
      id TEXT PRIMARY KEY NOT NULL,
      session_id TEXT NOT NULL,
      workout_exercise_id TEXT NOT NULL,
      exercise_name TEXT NOT NULL,
      set_number INTEGER NOT NULL,
      reps INTEGER NOT NULL,
      weight_kg REAL NOT NULL,
      FOREIGN KEY (session_id) REFERENCES workout_sessions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS workout_session_exercise_notes (
      id TEXT PRIMARY KEY NOT NULL,
      session_id TEXT NOT NULL,
      workout_exercise_id TEXT NOT NULL,
      exercise_name TEXT NOT NULL,
      note TEXT NOT NULL,
      FOREIGN KEY (session_id) REFERENCES workout_sessions(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS active_workout_session (
      id INTEGER PRIMARY KEY NOT NULL CHECK (id = 1),
      payload TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_workout_exercises_workout_id
      ON workout_exercises(workout_id);

    CREATE INDEX IF NOT EXISTS idx_workout_sessions_workout_id_performed_at
      ON workout_sessions(workout_id, performed_at DESC);

    CREATE INDEX IF NOT EXISTS idx_workout_sessions_performed_at
      ON workout_sessions(performed_at DESC);

    CREATE INDEX IF NOT EXISTS idx_workout_session_sets_session_id_set_number
      ON workout_session_sets(session_id, set_number ASC);

    CREATE INDEX IF NOT EXISTS idx_workout_session_exercise_notes_session_id
      ON workout_session_exercise_notes(session_id);
  `);

  const sessionTableColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(workout_sessions);');
  const hasBodyweightColumn = sessionTableColumns.some((column) => column.name === 'bodyweight_kg');
  const hasDurationColumn = sessionTableColumns.some((column) => column.name === 'duration_ms');

  if (!hasBodyweightColumn) {
    await db.execAsync('ALTER TABLE workout_sessions ADD COLUMN bodyweight_kg REAL;');
  }

  if (!hasDurationColumn) {
    await db.execAsync('ALTER TABLE workout_sessions ADD COLUMN duration_ms INTEGER;');
  }

  const sessionSetTableColumns = await db.getAllAsync<{ name: string }>(
    'PRAGMA table_info(workout_session_sets);'
  );
  const hasWarmupColumn = sessionSetTableColumns.some((column) => column.name === 'is_warmup');

  if (!hasWarmupColumn) {
    await db.execAsync(
      'ALTER TABLE workout_session_sets ADD COLUMN is_warmup INTEGER NOT NULL DEFAULT 0;'
    );
  }

  await db.execAsync(`
    CREATE INDEX IF NOT EXISTS idx_workout_session_sets_exercise_name
      ON workout_session_sets(exercise_name, is_warmup);
  `);

  const exerciseTableColumns = await db.getAllAsync<{ name: string }>(
    'PRAGMA table_info(workout_exercises);'
  );
  const hasRestSecondsColumn = exerciseTableColumns.some((column) => column.name === 'rest_seconds');

  if (!hasRestSecondsColumn) {
    await db.execAsync(
      `ALTER TABLE workout_exercises ADD COLUMN rest_seconds INTEGER NOT NULL DEFAULT ${DEFAULT_REST_SECONDS};`
    );
  }

  const hasSupersetColumn = exerciseTableColumns.some(
    (column) => column.name === 'superset_with_exercise_id'
  );

  if (!hasSupersetColumn) {
    await db.execAsync(
      'ALTER TABLE workout_exercises ADD COLUMN superset_with_exercise_id TEXT;'
    );
  }

  const workoutTableColumns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(workouts);');
  const hasTemplateOrderColumn = workoutTableColumns.some((column) => column.name === 'template_order');
  const hasArchivedAtColumn = workoutTableColumns.some((column) => column.name === 'archived_at');

  if (!hasTemplateOrderColumn) {
    await db.execAsync('ALTER TABLE workouts ADD COLUMN template_order INTEGER NOT NULL DEFAULT 1;');
  }

  if (!hasArchivedAtColumn) {
    await db.execAsync('ALTER TABLE workouts ADD COLUMN archived_at INTEGER;');
  }

  await runGymLocationMigrations(db);
  await runAgentProvenanceMigrations(db);
  await normalizeWorkoutTemplateOrders(db);
  await pruneUndoneAgentChangeSnapshotsInDb(db).catch(() => undefined);
  await db.execAsync(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION};`);
}

function normalizeActiveWorkoutSession(value: unknown): ActiveWorkoutSession | null {
  if (!value || typeof value !== 'object') {
    return null;
  }

  const session = value as Partial<ActiveWorkoutSession>;
  const normalizedBodyweight =
    session.bodyweightKg === undefined || session.bodyweightKg === null ? null : session.bodyweightKg;
  const normalizedCurrentExerciseId =
    typeof session.currentExerciseId === 'string' ? session.currentExerciseId : null;
  const normalizedRestTimer =
    session.restTimer && typeof session.restTimer === 'object' ? session.restTimer : null;

  if (
    typeof session.workoutId !== 'string' ||
    typeof session.workoutName !== 'string' ||
    typeof session.startedAt !== 'number' ||
    (typeof normalizedBodyweight !== 'number' && normalizedBodyweight !== null) ||
    typeof session.totalPausedMs !== 'number' ||
    (session.pauseStartedAt !== null && typeof session.pauseStartedAt !== 'number') ||
    typeof session.isPaused !== 'boolean' ||
    typeof session.restoredFromAppClose !== 'boolean' ||
    (normalizedRestTimer !== null &&
      (typeof normalizedRestTimer.setId !== 'string' ||
        typeof normalizedRestTimer.exerciseName !== 'string' ||
        typeof normalizedRestTimer.startedAt !== 'number' ||
        typeof normalizedRestTimer.endsAt !== 'number' ||
        typeof normalizedRestTimer.durationMs !== 'number' ||
        typeof normalizedRestTimer.notificationId !== 'string')) ||
    !Array.isArray(session.sets)
  ) {
    return null;
  }

  const setsAreValid = session.sets.every((set) => {
    if (!set || typeof set !== 'object') {
      return false;
    }

    const activeSet = set as ActiveWorkoutSession['sets'][number];
    const normalizedRestSeconds =
      typeof activeSet.restSeconds === 'number' && activeSet.restSeconds > 0
        ? Math.floor(activeSet.restSeconds)
        : DEFAULT_REST_SECONDS;
    const normalizedActualWeightKg =
      typeof activeSet.actualWeightKg === 'number' && Number.isFinite(activeSet.actualWeightKg)
        ? activeSet.actualWeightKg
        : activeSet.targetWeightKg;

    return (
      typeof activeSet.id === 'string' &&
      typeof activeSet.workoutExerciseId === 'string' &&
      typeof activeSet.exerciseName === 'string' &&
      typeof activeSet.sortOrder === 'number' &&
      typeof activeSet.setNumber === 'number' &&
      typeof activeSet.targetReps === 'number' &&
      typeof activeSet.targetWeightKg === 'number' &&
      typeof normalizedActualWeightKg === 'number' &&
      Number.isFinite(normalizedActualWeightKg) &&
      typeof normalizedRestSeconds === 'number' &&
      typeof activeSet.actualReps === 'number' &&
      (activeSet.supersetExerciseId === null || typeof activeSet.supersetExerciseId === 'string')
    );
  });

  if (!setsAreValid) {
    return null;
  }

  return {
    workoutId: session.workoutId,
    workoutName: session.workoutName,
    startedAt: session.startedAt,
    bodyweightKg: normalizedBodyweight,
    gymId: typeof session.gymId === 'string' && session.gymId.trim().length > 0 ? session.gymId : null,
    locationName:
      typeof session.locationName === 'string' && session.locationName.trim().length > 0
        ? session.locationName.trim()
        : null,
    latitude: normalizeCoordinate(session.latitude, -90, 90),
    longitude: normalizeCoordinate(session.longitude, -180, 180),
    totalPausedMs: session.totalPausedMs,
    pauseStartedAt: session.pauseStartedAt,
    isPaused: session.isPaused,
    restoredFromAppClose: session.restoredFromAppClose,
    currentExerciseId: normalizedCurrentExerciseId,
    restTimer:
      normalizedRestTimer === null
        ? null
        : {
            setId: normalizedRestTimer.setId,
            exerciseName: normalizedRestTimer.exerciseName,
            startedAt: normalizedRestTimer.startedAt,
            endsAt: normalizedRestTimer.endsAt,
            durationMs: normalizedRestTimer.durationMs,
            notificationId: normalizedRestTimer.notificationId,
          },
    sets: session.sets.map((set) => ({
      ...set,
      previousReps:
        typeof set.previousReps === 'number' &&
        Number.isFinite(set.previousReps) &&
        set.previousReps >= 0
          ? Math.floor(set.previousReps)
          : null,
      actualWeightKg:
        typeof set.actualWeightKg === 'number' && Number.isFinite(set.actualWeightKg)
          ? set.actualWeightKg
          : set.targetWeightKg,
      sortOrder: typeof set.sortOrder === 'number' ? Math.floor(set.sortOrder) : 0,
      restSeconds:
        typeof set.restSeconds === 'number' && set.restSeconds > 0
          ? Math.floor(set.restSeconds)
          : DEFAULT_REST_SECONDS,
      supersetExerciseId:
        typeof set.supersetExerciseId === 'string' ? set.supersetExerciseId : null,
      isWarmup: set.isWarmup === true,
    })),
    exerciseNotes: normalizeExerciseNotes(session.exerciseNotes),
  };
}

function normalizeExerciseNotes(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') {
    return {};
  }

  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  );
}

export async function loadActiveWorkoutSession(): Promise<ActiveWorkoutSession | null> {
  const db = await getDatabase();
  const row = await db.getFirstAsync<ActiveWorkoutSessionRow>(
    'SELECT payload FROM active_workout_session WHERE id = 1;'
  );

  if (!row) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(row.payload);
    return normalizeActiveWorkoutSession(parsed);
  } catch {
    return null;
  }
}

export async function saveActiveWorkoutSession(session: ActiveWorkoutSession): Promise<void> {
  const db = await getDatabase();

  await db.runAsync(
    `
      INSERT INTO active_workout_session (id, payload, updated_at)
      VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        payload = excluded.payload,
        updated_at = excluded.updated_at;
    `,
    JSON.stringify(session),
    Date.now()
  );
}

export async function clearActiveWorkoutSession(): Promise<void> {
  const db = await getDatabase();
  await db.runAsync('DELETE FROM active_workout_session WHERE id = 1;');
}

export async function loadSettings(): Promise<AppSettings> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<SettingRow>(
    'SELECT key, value FROM app_settings WHERE key IN (?, ?);',
    'theme_id',
    'weight_unit'
  );

  let themeId: ThemeId = DEFAULT_THEME_ID;
  let weightUnit: WeightUnit = DEFAULT_WEIGHT_UNIT;

  rows.forEach((row) => {
    if (row.key === 'theme_id' && isThemeId(row.value)) {
      themeId = row.value;
      return;
    }

    if (row.key === 'weight_unit' && isWeightUnit(row.value)) {
      weightUnit = row.value;
    }
  });

  return {
    themeId,
    weightUnit,
  };
}

export async function getAppSettings(keys: string[]): Promise<Map<string, string>> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    `SELECT key, value FROM app_settings WHERE key IN (${keys.map(() => '?').join(', ')});`,
    ...keys
  );
  return new Map(rows.map(({ key, value }) => [key, value]));
}

export async function setAppSetting(key: string, value: string): Promise<void> {
  const db = await getDatabase();

  await db.runAsync(
    `
      INSERT INTO app_settings (key, value)
      VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
      WHERE value <> excluded.value;
    `,
    key,
    value
  );
}

export async function deleteAppSetting(key: string): Promise<void> {
  const db = await getDatabase();
  await db.runAsync('DELETE FROM app_settings WHERE key = ?;', key);
}

async function saveSetting(key: SettingKey, value: string): Promise<void> {
  await setAppSetting(key, value);
}

export async function saveThemeSetting(themeId: ThemeId): Promise<void> {
  await saveSetting('theme_id', themeId);
}

export async function saveWeightUnitSetting(unit: WeightUnit): Promise<void> {
  await saveSetting('weight_unit', unit);
}

export async function listWorkouts(): Promise<Workout[]> {
  const db = await getDatabase();

  const [workoutRows, exerciseRows, sessionRows, sessionSetRows, noteRows] = await Promise.all([
    db.getAllAsync<WorkoutRow>(
      `
        SELECT
          id,
          name,
          template_order,
          created_at,
          weeks_completed,
          archived_at,
          source,
          agent_name,
          agent_modified_at
        FROM workouts
        ORDER BY template_order ASC, created_at DESC;
      `
    ),
    db.getAllAsync<WorkoutExerciseRow>(
      `
        SELECT
          id,
          workout_id,
          name,
          sets,
          reps,
          rest_seconds,
          start_weight_kg,
          overload_increment_kg,
          sort_order,
          superset_with_exercise_id,
          source,
          agent_name,
          agent_modified_at
        FROM workout_exercises
        ORDER BY sort_order ASC;
      `
    ),
    db.getAllAsync<WorkoutSessionRow>(
      `
        SELECT
          id,
          workout_id,
          performed_at,
          duration_ms,
          bodyweight_kg,
          gym_id,
          location_name,
          latitude,
          longitude,
          source,
          agent_name,
          agent_modified_at
        FROM workout_sessions
        ORDER BY performed_at DESC;
      `
    ),
    db.getAllAsync<WorkoutSessionSetRow>(
      `
        SELECT
          id,
          session_id,
          workout_exercise_id,
          exercise_name,
          set_number,
          reps,
          weight_kg,
          is_warmup,
          source,
          agent_name,
          agent_modified_at
        FROM workout_session_sets
        ORDER BY session_id, set_number ASC;
      `
    ),
    db.getAllAsync<WorkoutSessionExerciseNoteRow>(
      `
        SELECT
          id,
          session_id,
          workout_exercise_id,
          exercise_name,
          note,
          source,
          agent_name,
          agent_modified_at
        FROM workout_session_exercise_notes;
      `
    ),
  ]);

  const exerciseMap = new Map<string, WorkoutExercise[]>();

  exerciseRows.forEach((row) => {
    const mapped: WorkoutExercise = {
      id: row.id,
      name: row.name,
      sets: row.sets,
      reps: row.reps,
      restSeconds:
        Number.isFinite(row.rest_seconds) && row.rest_seconds > 0
          ? Math.floor(row.rest_seconds)
          : DEFAULT_REST_SECONDS,
      startWeightKg: row.start_weight_kg,
      overloadIncrementKg: row.overload_increment_kg,
      sortOrder: row.sort_order,
      supersetExerciseId: row.superset_with_exercise_id,
      source: normalizeAuthorSource(row.source),
      agentName: row.agent_name ?? null,
      agentModifiedAt: row.agent_modified_at ?? null,
    };

    const existing = exerciseMap.get(row.workout_id);
    if (existing) {
      existing.push(mapped);
      return;
    }

    exerciseMap.set(row.workout_id, [mapped]);
  });

  const sessionSetMap = new Map<string, WorkoutSessionSet[]>();

  sessionSetRows.forEach((row) => {
    const mapped: WorkoutSessionSet = {
      id: row.id,
      workoutExerciseId: row.workout_exercise_id,
      exerciseName: row.exercise_name,
      setNumber: row.set_number,
      reps: row.reps,
      weightKg: row.weight_kg,
      isWarmup: row.is_warmup === 1,
      source: normalizeAuthorSource(row.source),
      agentName: row.agent_name ?? null,
      agentModifiedAt: row.agent_modified_at ?? null,
    };

    const existing = sessionSetMap.get(row.session_id);
    if (existing) {
      existing.push(mapped);
      return;
    }

    sessionSetMap.set(row.session_id, [mapped]);
  });

  const noteMap = new Map<string, WorkoutSessionExerciseNote[]>();

  noteRows.forEach((row) => {
    const mapped: WorkoutSessionExerciseNote = {
      id: row.id,
      workoutExerciseId: row.workout_exercise_id,
      exerciseName: row.exercise_name,
      note: row.note,
      source: normalizeAuthorSource(row.source),
      agentName: row.agent_name ?? null,
      agentModifiedAt: row.agent_modified_at ?? null,
    };

    const existing = noteMap.get(row.session_id);
    if (existing) {
      existing.push(mapped);
      return;
    }

    noteMap.set(row.session_id, [mapped]);
  });

  const sessionMap = new Map<string, WorkoutSession[]>();

  sessionRows.forEach((row) => {
    const mapped: WorkoutSession = {
      id: row.id,
      workoutId: row.workout_id,
      performedAt: row.performed_at,
      durationMs:
        typeof row.duration_ms === 'number' && Number.isFinite(row.duration_ms) && row.duration_ms >= 0
          ? Math.floor(row.duration_ms)
          : null,
      bodyweightKg: row.bodyweight_kg,
      gymId: row.gym_id ?? null,
      locationName: row.location_name ?? null,
      latitude: normalizeCoordinate(row.latitude, -90, 90),
      longitude: normalizeCoordinate(row.longitude, -180, 180),
      source: normalizeAuthorSource(row.source),
      agentName: row.agent_name ?? null,
      agentModifiedAt: row.agent_modified_at ?? null,
      sets: sessionSetMap.get(row.id) ?? [],
      exerciseNotes: noteMap.get(row.id) ?? [],
    };

    const existing = sessionMap.get(row.workout_id);
    if (existing) {
      existing.push(mapped);
      return;
    }

    sessionMap.set(row.workout_id, [mapped]);
  });

  return workoutRows.map((row) => ({
    id: row.id,
    name: row.name,
    templateOrder: row.template_order,
    createdAt: row.created_at,
    weeksCompleted: row.weeks_completed,
    archivedAt: row.archived_at,
    source: normalizeAuthorSource(row.source),
    agentName: row.agent_name ?? null,
    agentModifiedAt: row.agent_modified_at ?? null,
    exercises: exerciseMap.get(row.id) ?? [],
    sessions: sessionMap.get(row.id) ?? [],
  }));
}

async function insertBatchedRows(
  db: SQLiteDatabase,
  tableAndColumns: string,
  columnCount: number,
  rows: (string | number | null)[][]
): Promise<void> {
  if (rows.length === 0) {
    return;
  }

  const maxRowsPerBatch = Math.max(1, Math.floor(900 / columnCount));
  const rowPlaceholder = `(${Array.from({ length: columnCount }, () => '?').join(', ')})`;

  for (let offset = 0; offset < rows.length; offset += maxRowsPerBatch) {
    const chunk = rows.slice(offset, offset + maxRowsPerBatch);
    const placeholders = chunk.map(() => rowPlaceholder).join(', ');
    const params: (string | number | null)[] = [];
    for (const row of chunk) {
      params.push(...row);
    }
    await db.runAsync(`INSERT INTO ${tableAndColumns} VALUES ${placeholders};`, ...params);
  }
}

export async function createWorkout(input: NewWorkoutInput): Promise<Workout> {
  const db = await getDatabase();
  const workoutId = createId('workout');
  const createdAt = Date.now();
  const trimmedName = input.name.trim();
  const exerciseIds = input.exercises.map((exercise) => exercise.id?.trim() || createId('exercise'));
  const supersetPartnerIds = new Map<number, string>();

  input.exercises.forEach((exercise, index) => {
    if (!exercise.supersetWithNext || index >= input.exercises.length - 1) {
      return;
    }

    supersetPartnerIds.set(index, exerciseIds[index + 1] ?? '');
    supersetPartnerIds.set(index + 1, exerciseIds[index] ?? '');
  });

  let desiredOrder = 1;

  await db.withTransactionAsync(async () => {
    const { count } = (await db.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) as count FROM workouts WHERE archived_at IS NULL;'
    )) ?? { count: 0 };
    const requestedOrder = Number.isFinite(input.templateOrder)
      ? Math.floor(input.templateOrder)
      : count + 1;
    desiredOrder = Math.min(Math.max(1, requestedOrder), count + 1);

    await db.runAsync(
      'UPDATE workouts SET template_order = template_order + 1 WHERE template_order >= ? AND archived_at IS NULL;',
      desiredOrder
    );

    await db.runAsync(
      `
        INSERT INTO workouts (id, name, template_order, created_at, weeks_completed)
        VALUES (?, ?, ?, ?, ?);
      `,
      workoutId,
      trimmedName,
      desiredOrder,
      createdAt,
      0
    );

    await insertBatchedRows(
      db,
      `workout_exercises (
        id,
        workout_id,
        name,
        sets,
        reps,
        rest_seconds,
        start_weight_kg,
        overload_increment_kg,
        sort_order,
        superset_with_exercise_id
      )`,
      10,
      input.exercises.map((exercise, index) => [
        exerciseIds[index],
        workoutId,
        exercise.name.trim(),
        exercise.sets,
        exercise.reps,
        exercise.restSeconds,
        exercise.startWeightKg,
        exercise.overloadIncrementKg,
        index,
        supersetPartnerIds.get(index) ?? null,
      ])
    );
  });

  return {
    id: workoutId,
    name: trimmedName,
    templateOrder: desiredOrder,
    createdAt,
    weeksCompleted: 0,
    archivedAt: null,
    source: 'user',
    agentName: null,
    agentModifiedAt: null,
    exercises: input.exercises.map((exercise, index) => ({
      id: exerciseIds[index],
      name: exercise.name.trim(),
      sets: exercise.sets,
      reps: exercise.reps,
      restSeconds: exercise.restSeconds,
      startWeightKg: exercise.startWeightKg,
      overloadIncrementKg: exercise.overloadIncrementKg,
      sortOrder: index,
      supersetExerciseId: supersetPartnerIds.get(index) ?? null,
      source: exercise.source ?? 'user',
      agentName: exercise.agentName ?? null,
      agentModifiedAt: exercise.agentModifiedAt ?? null,
    })),
    sessions: [],
  };
}

export async function createWorkoutSession(
  input: NewWorkoutSessionInput,
  options?: { finishActiveSession: boolean }
): Promise<WorkoutSession> {
  const db = await getDatabase();
  const sessionId = createId('session');
  const performedAt = input.performedAt ?? Date.now();
  const durationMs =
    typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs >= 0
      ? Math.floor(input.durationMs)
      : null;
  const bodyweightKg = input.bodyweightKg ?? null;
  const gymId = input.gymId ?? null;
  const locationName = input.locationName?.trim() || null;
  const latitude = normalizeCoordinate(input.latitude, -90, 90);
  const longitude = normalizeCoordinate(input.longitude, -180, 180);

  const createdSets: WorkoutSessionSet[] = input.sets.map((set) => ({
    id: createId('session_set'),
    workoutExerciseId: set.workoutExerciseId,
    exerciseName: set.exerciseName,
    setNumber: set.setNumber,
    reps: set.reps,
    weightKg: set.weightKg,
    isWarmup: set.isWarmup === true,
    source: set.source ?? 'user',
    agentName: set.agentName ?? null,
    agentModifiedAt: set.agentModifiedAt ?? null,
  }));

  const createdNotes: WorkoutSessionExerciseNote[] = (input.exerciseNotes ?? []).map((note) => ({
    id: createId('session_note'),
    workoutExerciseId: note.workoutExerciseId,
    exerciseName: note.exerciseName,
    note: note.note,
    source: 'user',
    agentName: null,
    agentModifiedAt: null,
  }));

  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `
      INSERT INTO workout_sessions (
        id,
        workout_id,
        performed_at,
        duration_ms,
        bodyweight_kg,
        gym_id,
        location_name,
        latitude,
        longitude
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);
      `,
      sessionId,
      input.workoutId,
      performedAt,
      durationMs,
      bodyweightKg,
      gymId,
      locationName,
      latitude,
      longitude
    );

    await insertBatchedRows(
      db,
      `workout_session_sets (
        id,
        session_id,
        workout_exercise_id,
        exercise_name,
        set_number,
        reps,
        weight_kg,
        is_warmup
      )`,
      8,
      createdSets.map((set) => [
        set.id,
        sessionId,
        set.workoutExerciseId,
        set.exerciseName,
        set.setNumber,
        set.reps,
        set.weightKg,
        set.isWarmup ? 1 : 0,
      ])
    );

    await insertBatchedRows(
      db,
      `workout_session_exercise_notes (
        id,
        session_id,
        workout_exercise_id,
        exercise_name,
        note
      )`,
      5,
      createdNotes.map((note) => [
        note.id ?? createId('session_note'),
        sessionId,
        note.workoutExerciseId,
        note.exerciseName,
        note.note,
      ])
    );

    if (options?.finishActiveSession) {
      // A crash must leave either the recoverable draft or the finished
      // session, never both. Keep the pending upload durable in the same commit.
      await db.execAsync(`
        DELETE FROM active_workout_session WHERE id = 1;
        INSERT INTO app_settings (key, value) VALUES ('server_sync_dirty', '1')
        ON CONFLICT(key) DO UPDATE SET value = '1' WHERE value <> '1';
      `);
    }
  });

  return {
    id: sessionId,
    workoutId: input.workoutId,
    performedAt,
    durationMs,
    bodyweightKg,
    gymId,
    locationName,
    latitude,
    longitude,
    source: 'user',
    agentName: null,
    agentModifiedAt: null,
    sets: [...createdSets].sort((a, b) => a.setNumber - b.setNumber),
    exerciseNotes: createdNotes,
  };
}

export async function updateWorkout(input: UpdateWorkoutInput): Promise<{
  id: string;
  name: string;
  templateOrder: number;
  previousOrder: number;
  exercises: WorkoutExercise[];
}> {
  const db = await getDatabase();
  const trimmedName = input.name.trim();
  const seenIds = new Set<string>();
  const exerciseIds = input.exercises.map((exercise) => {
    const candidate = exercise.id?.trim();
    if (candidate && !seenIds.has(candidate)) {
      seenIds.add(candidate);
      return candidate;
    }
    const fresh = createId('exercise');
    seenIds.add(fresh);
    return fresh;
  });
  const supersetPartnerIds = new Map<number, string>();

  input.exercises.forEach((exercise, index) => {
    if (!exercise.supersetWithNext || index >= input.exercises.length - 1) {
      return;
    }

    supersetPartnerIds.set(index, exerciseIds[index + 1] ?? '');
    supersetPartnerIds.set(index + 1, exerciseIds[index] ?? '');
  });

  let currentOrder = 1;
  let desiredOrder = 1;

  await db.withTransactionAsync(async () => {
    const existingWorkout = await db.getFirstAsync<{ template_order: number }>(
      'SELECT template_order FROM workouts WHERE id = ?;',
      input.id
    );

    if (!existingWorkout) {
      throw new Error('Workout not found.');
    }

    const { count } = (await db.getFirstAsync<{ count: number }>(
      'SELECT COUNT(*) as count FROM workouts WHERE archived_at IS NULL;'
    )) ?? { count: 0 };
    currentOrder = Math.max(1, Math.floor(existingWorkout.template_order));
    const requestedOrder = Number.isFinite(input.templateOrder)
      ? Math.floor(input.templateOrder)
      : currentOrder;
    desiredOrder = Math.min(Math.max(1, requestedOrder), Math.max(1, count));

    if (desiredOrder < currentOrder) {
      await db.runAsync(
        `
          UPDATE workouts
          SET template_order = template_order + 1
          WHERE id != ? AND archived_at IS NULL AND template_order >= ? AND template_order < ?;
        `,
        input.id,
        desiredOrder,
        currentOrder
      );
    } else if (desiredOrder > currentOrder) {
      await db.runAsync(
        `
          UPDATE workouts
          SET template_order = template_order - 1
          WHERE id != ? AND archived_at IS NULL AND template_order <= ? AND template_order > ?;
        `,
        input.id,
        desiredOrder,
        currentOrder
      );
    }

    await db.runAsync(
      `
        UPDATE workouts
        SET name = ?, template_order = ?
        WHERE id = ?;
      `,
      trimmedName,
      desiredOrder,
      input.id
    );

    await db.runAsync('DELETE FROM workout_exercises WHERE workout_id = ?;', input.id);

    await insertBatchedRows(
      db,
      `workout_exercises (
        id,
        workout_id,
        name,
        sets,
        reps,
        rest_seconds,
        start_weight_kg,
        overload_increment_kg,
        sort_order,
        superset_with_exercise_id,
        source,
        agent_name,
        agent_modified_at
      )`,
      13,
      input.exercises.map((exercise, index) => [
        exerciseIds[index],
        input.id,
        exercise.name.trim(),
        exercise.sets,
        exercise.reps,
        exercise.restSeconds,
        exercise.startWeightKg,
        exercise.overloadIncrementKg,
        index,
        supersetPartnerIds.get(index) ?? null,
        exercise.source ?? 'user',
        exercise.agentName ?? null,
        exercise.agentModifiedAt ?? null,
      ])
    );
  });

  return {
    id: input.id,
    name: trimmedName,
    templateOrder: desiredOrder,
    previousOrder: currentOrder,
    exercises: input.exercises.map((exercise, index) => ({
      id: exerciseIds[index],
      name: exercise.name.trim(),
      sets: exercise.sets,
      reps: exercise.reps,
      restSeconds: exercise.restSeconds,
      startWeightKg: exercise.startWeightKg,
      overloadIncrementKg: exercise.overloadIncrementKg,
      sortOrder: index,
      supersetExerciseId: supersetPartnerIds.get(index) ?? null,
      source: exercise.source ?? 'user',
      agentName: exercise.agentName ?? null,
      agentModifiedAt: exercise.agentModifiedAt ?? null,
    })),
  };
}

export async function updateWorkoutSession(input: UpdateWorkoutSessionInput): Promise<{
  sessionId: string;
  workoutId: string;
  performedAt: number;
  durationMs: number | null;
  bodyweightKg: number | null;
  gymId: string | null;
  locationName: string | null;
  latitude: number | null;
  longitude: number | null;
  sets: WorkoutSessionSet[];
}> {
  const db = await getDatabase();
  const durationMs =
    typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs >= 0
      ? Math.floor(input.durationMs)
      : null;
  const bodyweightKg = input.bodyweightKg ?? null;

  const updatedSets: WorkoutSessionSet[] = input.sets.map((set) => ({
    id: createId('session_set'),
    workoutExerciseId: set.workoutExerciseId,
    exerciseName: set.exerciseName,
    setNumber: set.setNumber,
    reps: set.reps,
    weightKg: set.weightKg,
    isWarmup: set.isWarmup === true,
    source: set.source ?? 'user',
    agentName: set.agentName ?? null,
    agentModifiedAt: set.agentModifiedAt ?? null,
  }));

  let resolvedGymId: string | null = null;
  let resolvedLocationName: string | null = null;
  let resolvedLatitude: number | null = null;
  let resolvedLongitude: number | null = null;

  await db.withTransactionAsync(async () => {
    const existing = await db.getFirstAsync<{
      gym_id: string | null;
      location_name: string | null;
      latitude: number | null;
      longitude: number | null;
    }>(
      'SELECT gym_id, location_name, latitude, longitude FROM workout_sessions WHERE id = ?;',
      input.sessionId
    );
    resolvedGymId = input.gymId !== undefined ? input.gymId : (existing?.gym_id ?? null);
    resolvedLocationName =
      input.locationName !== undefined
        ? (input.locationName?.trim() || null)
        : (existing?.location_name ?? null);
    resolvedLatitude =
      input.latitude !== undefined
        ? normalizeCoordinate(input.latitude, -90, 90)
        : (existing?.latitude ?? null);
    resolvedLongitude =
      input.longitude !== undefined
        ? normalizeCoordinate(input.longitude, -180, 180)
        : (existing?.longitude ?? null);

    await db.runAsync(
      `
        UPDATE workout_sessions
        SET workout_id = ?, performed_at = ?, duration_ms = ?, bodyweight_kg = ?,
            gym_id = ?, location_name = ?, latitude = ?, longitude = ?
        WHERE id = ?;
      `,
      input.workoutId,
      input.performedAt,
      durationMs,
      bodyweightKg,
      resolvedGymId,
      resolvedLocationName,
      resolvedLatitude,
      resolvedLongitude,
      input.sessionId
    );

    await db.runAsync('DELETE FROM workout_session_sets WHERE session_id = ?;', input.sessionId);

    await insertBatchedRows(
      db,
      `workout_session_sets (
        id,
        session_id,
        workout_exercise_id,
        exercise_name,
        set_number,
        reps,
        weight_kg,
        is_warmup,
        source,
        agent_name,
        agent_modified_at
      )`,
      11,
      updatedSets.map((set) => [
        set.id,
        input.sessionId,
        set.workoutExerciseId,
        set.exerciseName,
        set.setNumber,
        set.reps,
        set.weightKg,
        set.isWarmup ? 1 : 0,
        set.source,
        set.agentName,
        set.agentModifiedAt,
      ])
    );
  });

  return {
    sessionId: input.sessionId,
    workoutId: input.workoutId,
    performedAt: input.performedAt,
    durationMs,
    bodyweightKg,
    gymId: resolvedGymId,
    locationName: resolvedLocationName,
    latitude: resolvedLatitude,
    longitude: resolvedLongitude,
    sets: [...updatedSets].sort((a, b) => a.setNumber - b.setNumber),
  };
}

/** Creates the hidden workout that empty sessions are logged under, if it's missing. */
export async function ensureQuickWorkout(): Promise<Workout> {
  const db = await getDatabase();
  const now = Date.now();

  await db.runAsync(
    `
      INSERT OR IGNORE INTO workouts (id, name, template_order, created_at, weeks_completed, archived_at)
      VALUES (?, ?, 0, ?, 0, ?);
    `,
    QUICK_WORKOUT_ID,
    QUICK_WORKOUT_NAME,
    now,
    now
  );

  return {
    id: QUICK_WORKOUT_ID,
    name: QUICK_WORKOUT_NAME,
    templateOrder: 0,
    createdAt: now,
    weeksCompleted: 0,
    archivedAt: now,
    source: 'user',
    agentName: null,
    agentModifiedAt: null,
    exercises: [],
    sessions: [],
  };
}

export async function advanceWorkoutWeek(workoutId: string): Promise<void> {
  const db = await getDatabase();

  await db.runAsync(
    `
      UPDATE workouts
      SET weeks_completed = weeks_completed + 1
      WHERE id = ?;
    `,
    workoutId
  );
}

export async function archiveWorkout(workoutId: string): Promise<number> {
  const db = await getDatabase();
  const archivedAt = Date.now();

  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `
        UPDATE workouts
        SET archived_at = ?
        WHERE id = ?;
      `,
      archivedAt,
      workoutId
    );
    await normalizeWorkoutTemplateOrders(db);
  });

  return archivedAt;
}

export async function restoreWorkout(workoutId: string): Promise<number> {
  const db = await getDatabase();
  let nextOrder = 1;

  await db.withTransactionAsync(async () => {
    const { maxOrder } = (await db.getFirstAsync<{ maxOrder: number | null }>(
      `
        SELECT MAX(template_order) as maxOrder
        FROM workouts
        WHERE archived_at IS NULL;
      `
    )) ?? { maxOrder: null };
    nextOrder = (maxOrder ?? 0) + 1;

    await db.runAsync(
      `
        UPDATE workouts
        SET archived_at = NULL, template_order = ?
        WHERE id = ?;
      `,
      nextOrder,
      workoutId
    );
  });

  return nextOrder;
}

/** @deprecated Use archiveWorkout instead. */
export async function deleteWorkout(workoutId: string): Promise<void> {
  await archiveWorkout(workoutId);
}

export async function exportDatabaseBackup(): Promise<string | null> {
  try {
    const serialized = await exportDatabaseBackupBytes();
    const destinationDirectory = await Directory.pickDirectoryAsync();

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backupFile = destinationDirectory.createFile(
      `apex-backup-${timestamp}.db`,
      'application/octet-stream'
    );
    await backupFile.write(serialized);

    return backupFile.uri;
  } catch (error) {
    if (isUserCancellationError(error)) {
      return null;
    }

    throw error;
  }
}

export async function exportDatabaseBackupBytes(): Promise<Uint8Array> {
  const db = await getDatabase();
  // Ensure WAL frames are checkpointed before serializing the main DB bytes.
  await db.execAsync('PRAGMA wal_checkpoint(PASSIVE);').catch(() => undefined);
  return db.serializeAsync();
}

type SqliteTableRow = {
  name: string;
};

async function assertValidBackupDatabase(db: SQLiteDatabase): Promise<void> {
  const tableRows = await db.getAllAsync<SqliteTableRow>(
    "SELECT name FROM sqlite_master WHERE type = 'table';"
  );
  const tableNames = new Set(tableRows.map((row) => row.name));
  const requiredTables = [
    'workouts',
    'workout_exercises',
    'workout_sessions',
    'workout_session_sets',
  ];

  if (requiredTables.some((tableName) => !tableNames.has(tableName))) {
    throw new Error('Selected file is not a valid Apex backup.');
  }
}

export async function importDatabaseBackupBytes(bytes: Uint8Array): Promise<void> {
  let sourceDatabase: SQLiteDatabase | null = null;

  try {
    if (bytes.length === 0) {
      throw new Error('Selected backup file is empty.');
    }

    sourceDatabase = await deserializeDatabaseAsync(bytes);
    await assertValidBackupDatabase(sourceDatabase);

    const destinationDatabase = await getDatabase();
    await backupDatabaseAsync({
      sourceDatabase,
      destDatabase: destinationDatabase,
    });
  } finally {
    if (sourceDatabase) {
      await sourceDatabase.closeAsync();
    }
  }
}

export async function importDatabaseBackup(): Promise<boolean> {
  try {
    const picked = await File.pickFileAsync();
    const pickedFile = Array.isArray(picked) ? picked[0] : picked;

    if (!pickedFile) {
      return false;
    }

    const bytes = await pickedFile.bytes();
    await importDatabaseBackupBytes(bytes);

    return true;
  } catch (error) {
    if (isUserCancellationError(error)) {
      return false;
    }

    throw error;
  }
}

// Expo transactions include every statement on their connection. A failed agent
// op must never roll back a concurrent set save or join a user's transaction.
async function withAgentConnection<T>(task: (db: SQLiteDatabase) => Promise<T>): Promise<T> {
  const db = await openDatabaseAsync(DB_NAME, { useNewConnection: true });
  try {
    await db.execAsync('PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON;');
    return await task(db);
  } finally {
    await db.closeAsync();
  }
}

export async function applyAgentOps(ops: AgentOp[]): Promise<{
  acks: AgentOpAck[];
  appliedCount: number;
  errorCount: number;
  skippedDuplicateCount: number;
}> {
  return withAgentConnection((db) => applyAgentOpsInDb(db, ops));
}

export async function listAgentChangeLogs(
  limit = 100,
  includeSnapshots = false
): Promise<AgentChangeLogEntry[]> {
  const db = await getDatabase();
  return listAgentChangeLogInDb(db, limit, includeSnapshots);
}

export async function countActiveAgentChanges(): Promise<number> {
  const db = await getDatabase();
  return countActiveAgentChangesInDb(db);
}

export async function undoAgentChange(changeLogId: string): Promise<boolean> {
  return withAgentConnection((db) => undoAgentChangeInDb(db, changeLogId));
}

export async function undoAgentBatch(batchId: string): Promise<number> {
  return withAgentConnection((db) => undoAgentBatchInDb(db, batchId));
}

function mapGymRow(row: GymRow): Gym {
  return {
    id: row.id,
    name: row.name,
    latitude: normalizeCoordinate(row.latitude, -90, 90),
    longitude: normalizeCoordinate(row.longitude, -180, 180),
    radiusMeters: normalizeGymRadiusMeters(row.radius_meters),
    isDefault: row.is_default === 1,
    settings: parseGymSettingsJson(row.settings_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function listGyms(): Promise<Gym[]> {
  const db = await getDatabase();
  const rows = await db.getAllAsync<GymRow>(
    `
      SELECT
        id,
        name,
        latitude,
        longitude,
        radius_meters,
        is_default,
        settings_json,
        created_at,
        updated_at
      FROM gyms
      ORDER BY is_default DESC, name COLLATE NOCASE ASC;
    `
  );

  return rows.map(mapGymRow);
}

export async function createGym(input: NewGymInput): Promise<Gym> {
  const db = await getDatabase();
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error('Gym name is required.');
  }

  const id = createId('gym');
  const now = Date.now();
  const latitude = normalizeCoordinate(input.latitude, -90, 90);
  const longitude = normalizeCoordinate(input.longitude, -180, 180);
  const hasCoords = latitude !== null && longitude !== null;
  const radiusMeters = normalizeGymRadiusMeters(input.radiusMeters);
  const isDefault = input.isDefault === true;
  const settings = normalizeGymSettings(input.settings);

  await db.withTransactionAsync(async () => {
    if (isDefault) {
      await db.runAsync('UPDATE gyms SET is_default = 0 WHERE is_default = 1;');
    }

    await db.runAsync(
      `
        INSERT INTO gyms (
          id,
          name,
          latitude,
          longitude,
          radius_meters,
          is_default,
          settings_json,
          created_at,
          updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?);
      `,
      id,
      trimmedName,
      hasCoords ? latitude : null,
      hasCoords ? longitude : null,
      radiusMeters,
      isDefault ? 1 : 0,
      JSON.stringify(settings),
      now,
      now
    );
  });

  return {
    id,
    name: trimmedName,
    latitude: hasCoords ? latitude : null,
    longitude: hasCoords ? longitude : null,
    radiusMeters,
    isDefault,
    settings,
    createdAt: now,
    updatedAt: now,
  };
}

export async function updateGym(input: UpdateGymInput): Promise<Gym> {
  const db = await getDatabase();
  const trimmedName = input.name.trim();
  if (!trimmedName) {
    throw new Error('Gym name is required.');
  }

  const existing = await db.getFirstAsync<GymRow>('SELECT * FROM gyms WHERE id = ?;', input.id);
  if (!existing) {
    throw new Error('Gym not found.');
  }

  const now = Date.now();
  const latitude = normalizeCoordinate(
    input.latitude !== undefined ? input.latitude : existing.latitude,
    -90,
    90
  );
  const longitude = normalizeCoordinate(
    input.longitude !== undefined ? input.longitude : existing.longitude,
    -180,
    180
  );
  const hasCoords = latitude !== null && longitude !== null;
  const radiusMeters = normalizeGymRadiusMeters(
    input.radiusMeters !== undefined ? input.radiusMeters : existing.radius_meters
  );
  const isDefault =
    input.isDefault !== undefined ? input.isDefault : existing.is_default === 1;
  const settings = normalizeGymSettings(
    input.settings !== undefined ? input.settings : parseGymSettingsJson(existing.settings_json)
  );

  await db.withTransactionAsync(async () => {
    if (isDefault) {
      await db.runAsync(
        'UPDATE gyms SET is_default = 0 WHERE is_default = 1 AND id != ?;',
        input.id
      );
    }

    await db.runAsync(
      `
        UPDATE gyms
        SET name = ?,
            latitude = ?,
            longitude = ?,
            radius_meters = ?,
            is_default = ?,
            settings_json = ?,
            updated_at = ?
        WHERE id = ?;
      `,
      trimmedName,
      hasCoords ? latitude : null,
      hasCoords ? longitude : null,
      radiusMeters,
      isDefault ? 1 : 0,
      JSON.stringify(settings),
      now,
      input.id
    );
  });

  return {
    id: input.id,
    name: trimmedName,
    latitude: hasCoords ? latitude : null,
    longitude: hasCoords ? longitude : null,
    radiusMeters,
    isDefault,
    settings,
    createdAt: existing.created_at,
    updatedAt: now,
  };
}

export async function setDefaultGym(gymId: string | null): Promise<void> {
  const db = await getDatabase();
  const now = Date.now();

  await db.withTransactionAsync(async () => {
    await db.runAsync('UPDATE gyms SET is_default = 0 WHERE is_default = 1;');
    if (gymId) {
      await db.runAsync(
        'UPDATE gyms SET is_default = 1, updated_at = ? WHERE id = ?;',
        now,
        gymId
      );
    }
  });
}

export async function deleteGym(gymId: string): Promise<void> {
  const db = await getDatabase();

  await db.withTransactionAsync(async () => {
    // Keep historical location_name on logged sessions, just unlink the deleted gym_id.
    await db.runAsync(
      'UPDATE workout_sessions SET gym_id = NULL WHERE gym_id = ?;',
      gymId
    );
    await db.runAsync('DELETE FROM gyms WHERE id = ?;', gymId);
  });
}
