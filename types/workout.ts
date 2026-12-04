import type { ThemeId } from '@/constants/app-themes';
import type { WeightUnit } from '@/lib/weight';

export type AuthorSource = 'user' | 'agent';

export type AuthorProvenance = {
  source: AuthorSource;
  agentName: string | null;
  agentModifiedAt: number | null;
};

export type WorkoutExercise = AuthorProvenance & {
  id: string;
  name: string;
  sets: number;
  reps: number;
  restSeconds: number;
  startWeightKg: number;
  overloadIncrementKg: number;
  sortOrder: number;
  supersetExerciseId: string | null;
};

export type WorkoutSessionSet = AuthorProvenance & {
  id: string;
  workoutExerciseId: string;
  exerciseName: string;
  setNumber: number;
  reps: number;
  weightKg: number;
  /** Warm-ups are kept for the log but left out of volume, PRs and XP. */
  isWarmup: boolean;
};

export type NewWorkoutSessionExerciseNoteInput = {
  workoutExerciseId: string;
  exerciseName: string;
  note: string;
};

export type WorkoutSessionExerciseNote = AuthorProvenance & {
  id?: string;
  workoutExerciseId: string;
  exerciseName: string;
  note: string;
};

export type WorkoutSession = AuthorProvenance & {
  id: string;
  workoutId: string;
  performedAt: number;
  durationMs: number | null;
  bodyweightKg: number | null;
  gymId: string | null;
  locationName: string | null;
  latitude: number | null;
  longitude: number | null;
  sets: WorkoutSessionSet[];
  exerciseNotes: WorkoutSessionExerciseNote[];
};

export type Workout = AuthorProvenance & {
  id: string;
  name: string;
  templateOrder: number;
  createdAt: number;
  weeksCompleted: number;
  archivedAt: number | null;
  exercises: WorkoutExercise[];
  sessions: WorkoutSession[];
};

export type NewWorkoutExerciseInput = {
  /** Preserves existing exercise ID across template edits when provided. */
  id?: string;
  name: string;
  sets: number;
  reps: number;
  restSeconds: number;
  startWeightKg: number;
  overloadIncrementKg: number;
  supersetWithNext: boolean;
  source?: AuthorSource;
  agentName?: string | null;
  agentModifiedAt?: number | null;
};

export type NewWorkoutInput = {
  name: string;
  templateOrder: number;
  exercises: NewWorkoutExerciseInput[];
};

export type UpdateWorkoutInput = {
  id: string;
  name: string;
  templateOrder: number;
  exercises: NewWorkoutExerciseInput[];
};

export type NewWorkoutSessionSetInput = {
  workoutExerciseId: string;
  exerciseName: string;
  setNumber: number;
  reps: number;
  weightKg: number;
  isWarmup?: boolean;
  source?: AuthorSource;
  agentName?: string | null;
  agentModifiedAt?: number | null;
};

export type NewWorkoutSessionInput = {
  workoutId: string;
  performedAt?: number;
  durationMs?: number | null;
  bodyweightKg?: number | null;
  gymId?: string | null;
  locationName?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  sets: NewWorkoutSessionSetInput[];
  exerciseNotes?: NewWorkoutSessionExerciseNoteInput[];
};

export type UpdateWorkoutSessionInput = {
  sessionId: string;
  workoutId: string;
  performedAt: number;
  durationMs?: number | null;
  bodyweightKg?: number | null;
  gymId?: string | null;
  locationName?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  sets: NewWorkoutSessionSetInput[];
};

export type AgentChangeEntityType =
  | 'template'
  | 'template_exercise'
  | 'session'
  | 'set'
  | 'note'
  | 'setting';

export type AgentChangeLogEntry = {
  id: string;
  opId: string;
  batchId: string | null;
  opType: string;
  agentName: string;
  entityType: AgentChangeEntityType;
  entityId: string;
  summary: string;
  beforeJson: string | null;
  afterJson: string | null;
  createdAt: number;
  undoneAt: number | null;
};

export type AgentOp = {
  seq?: number;
  opId: string;
  type: string;
  agentName: string;
  batchId?: string | null;
  reason?: string | null;
  payload: Record<string, unknown>;
  createdAt?: string;
};

export type AgentOpAck = {
  opId: string;
  status: 'applied' | 'error';
  error?: string | null;
  result?: Record<string, unknown> | null;
  appliedAt: number;
};

export type AppSettings = {
  themeId: ThemeId;
  weightUnit: WeightUnit;
};

export type ActiveWorkoutSet = {
  id: string;
  workoutExerciseId: string;
  exerciseName: string;
  sortOrder: number;
  setNumber: number;
  targetReps: number;
  previousReps: number | null;
  targetWeightKg: number;
  actualWeightKg: number;
  restSeconds: number;
  actualReps: number;
  supersetExerciseId: string | null;
  completedAt: number | null;
  isWarmup: boolean;
};

export type ActiveRestTimer = {
  setId: string;
  exerciseName: string;
  startedAt: number;
  endsAt: number;
  durationMs: number;
  notificationId: string;
};

export type GymTemplateMode = 'prioritize' | 'filter';

export type GymCoordinates = {
  latitude: number;
  longitude: number;
};

export type GymEquipmentSettings = {
  /** Barbell weight in kg (null uses standard 20 kg / 45 lb). */
  barbellWeightKg: number | null;
  /** Available plates per side in kg, sorted descending (null uses standard defaults). */
  availablePlatesKg: number[] | null;
  /** Optional explicit plate/barbell increment override in kg. */
  plateIncrementKg: number | null;
  /** Dumbbell weight step in kg. */
  dumbbellIncrementKg: number | null;
  /** Maximum available dumbbell weight in kg. */
  dumbbellMaxKg: number | null;
  /** Cable / machine weight stack step in kg. */
  cableStackIncrementKg: number | null;
  /** Maximum available cable / machine stack weight in kg. */
  cableStackMaxKg: number | null;
};

export type GymSettings = {
  /** Optional per-gym weight unit override; null inherits global app weightUnit. */
  weightUnitOverride: WeightUnit | null;
  equipment: GymEquipmentSettings;
  /** Workout template IDs linked to this gym, in priority order. */
  defaultTemplateIds: string[];
  /** Whether linked templates are pinned to top or filtered to by default. */
  templateMode: GymTemplateMode;
};

export type Gym = {
  id: string;
  name: string;
  latitude: number | null;
  longitude: number | null;
  radiusMeters: number;
  isDefault: boolean;
  settings: GymSettings;
  createdAt: number;
  updatedAt: number;
};

export type NewGymInput = {
  name: string;
  latitude?: number | null;
  longitude?: number | null;
  radiusMeters?: number;
  isDefault?: boolean;
  settings?: Partial<GymSettings>;
};

export type UpdateGymInput = {
  id: string;
  name: string;
  latitude?: number | null;
  longitude?: number | null;
  radiusMeters?: number;
  isDefault?: boolean;
  settings?: Partial<GymSettings>;
};

export type GymSelectionMode = 'auto' | 'manual' | 'cleared';

export type GymDetectionStatus =
  | 'idle'
  | 'detecting'
  | 'matched_gps'
  | 'matched_default'
  | 'no_match'
  | 'permission_denied'
  | 'services_disabled'
  | 'unavailable';

export type ActiveWorkoutSession = {
  workoutId: string;
  workoutName: string;
  startedAt: number;
  bodyweightKg: number | null;
  gymId: string | null;
  locationName: string | null;
  latitude: number | null;
  longitude: number | null;
  totalPausedMs: number;
  pauseStartedAt: number | null;
  isPaused: boolean;
  restoredFromAppClose: boolean;
  currentExerciseId: string | null;
  restTimer: ActiveRestTimer | null;
  sets: ActiveWorkoutSet[];
  /** Note text keyed by workoutExerciseId. */
  exerciseNotes: Record<string, string>;
};
