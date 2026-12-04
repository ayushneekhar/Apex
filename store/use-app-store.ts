import { create } from 'zustand';

import type { ThemeId } from '@/constants/app-themes';
import {
  DEFAULT_SETTINGS,
  advanceWorkoutWeek,
  archiveWorkout as archiveWorkoutInDatabase,
  clearActiveWorkoutSession,
  countActiveAgentChanges,
  createGym as createGymInDatabase,
  createWorkout,
  createWorkoutSession,
  deleteGym as deleteGymInDatabase,
  ensureQuickWorkout,
  exportDatabaseBackup,
  importDatabaseBackupBytes,
  importDatabaseBackup,
  initializeDatabase,
  listAgentChangeLogs,
  listGyms,
  listWorkouts,
  loadActiveWorkoutSession,
  loadSettings,
  restoreWorkout as restoreWorkoutInDatabase,
  saveActiveWorkoutSession,
  saveThemeSetting,
  saveWeightUnitSetting,
  setDefaultGym as setDefaultGymInDatabase,
  undoAgentBatch as undoAgentBatchInDatabase,
  undoAgentChange as undoAgentChangeInDatabase,
  updateGym as updateGymInDatabase,
  updateWorkout,
  updateWorkoutSession,
} from '@/lib/database';
import {
  getDefaultGym,
  getEffectiveWeightUnit,
  resolveGymForLocation,
  snapWeightToGymEquipmentKg,
  type GymDetectionResult,
} from '@/lib/gyms';
import { createId } from '@/lib/id';
import { getCurrentCoordinates } from '@/lib/location';
import {
  DEFAULT_REST_SECONDS,
  QUICK_WORKOUT_ID,
  QUICK_WORKOUT_NAME,
  WARMUP_RAMP,
} from '@/constants/workout';
import {
  cancelScheduledNotification,
  createRestNotificationId,
  requestRestNotificationPermission,
  scheduleRestCompleteNotification,
  syncRestCompleteNotification,
} from '@/lib/rest-notifications';
import type { NitroOtaUpdateCheck } from '@/lib/nitro-ota';
import { requestSync } from '@/lib/server-sync';
import type { WeightUnit } from '@/lib/weight';
import type {
  ActiveRestTimer,
  ActiveWorkoutSession,
  ActiveWorkoutSet,
  AgentChangeLogEntry,
  AppSettings,
  Gym,
  GymCoordinates,
  GymDetectionStatus,
  GymSelectionMode,
  NewGymInput,
  NewWorkoutInput,
  NewWorkoutSessionInput,
  UpdateGymInput,
  UpdateWorkoutInput,
  UpdateWorkoutSessionInput,
  Workout,
} from '@/types/workout';

type AppStoreState = {
  hydrated: boolean;
  bootstrapping: boolean;
  workoutsLoading: boolean;
  mutating: boolean;
  error: string | null;
  settings: AppSettings;
  workouts: Workout[];
  gyms: Gym[];
  selectedGymId: string | null;
  gymSelectionMode: GymSelectionMode;
  gymDetectionStatus: GymDetectionStatus;
  detectedCoords: GymCoordinates | null;
  detectedDistanceMeters: number | null;
  agentChanges: AgentChangeLogEntry[];
  activeAgentChangeCount: number;
  activeSession: ActiveWorkoutSession | null;
  nitroOtaUpdateCheck: NitroOtaUpdateCheck | null;
  bootstrap: () => Promise<void>;
  clearError: () => void;
  setNitroOtaUpdateCheck: (updateCheck: NitroOtaUpdateCheck | null) => void;
  refreshWorkouts: () => Promise<void>;
  refreshAgentChanges: () => Promise<void>;
  reloadFromSync: () => Promise<void>;
  addGym: (input: NewGymInput) => Promise<Gym>;
  editGym: (input: UpdateGymInput) => Promise<Gym>;
  removeGym: (gymId: string) => Promise<void>;
  setDefaultGym: (gymId: string | null) => Promise<void>;
  selectGym: (gymId: string | null) => Promise<void>;
  detectCurrentGym: (options?: {
    requestPermission?: boolean;
    force?: boolean;
    attachToActiveSession?: boolean;
  }) => Promise<GymDetectionResult>;
  undoAgentChange: (changeLogId: string) => Promise<boolean>;
  undoAgentBatch: (batchId: string) => Promise<number>;
  exportBackup: () => Promise<string | null>;
  importBackup: () => Promise<boolean>;
  importBackupFromBytes: (bytes: Uint8Array) => Promise<void>;
  setTheme: (themeId: ThemeId) => Promise<void>;
  setWeightUnit: (unit: WeightUnit) => Promise<void>;
  addWorkout: (input: NewWorkoutInput) => Promise<void>;
  editWorkout: (input: UpdateWorkoutInput) => Promise<void>;
  addWorkoutSession: (input: NewWorkoutSessionInput) => Promise<void>;
  editWorkoutSession: (input: UpdateWorkoutSessionInput) => Promise<void>;
  applyWeeklyOverload: (workoutId: string) => Promise<void>;
  archiveWorkout: (workoutId: string) => Promise<void>;
  restoreWorkout: (workoutId: string) => Promise<void>;
  startWorkoutSession: (workoutId: string) => Promise<void>;
  startEmptyWorkoutSession: () => Promise<void>;
  addActiveSessionExercise: (input: {
    name: string;
    sets: number;
    reps: number;
    weightKg: number | null;
  }) => Promise<void>;
  addWarmupSet: (workoutExerciseId: string, unit: WeightUnit) => Promise<void>;
  removeWarmupSet: (setId: string) => Promise<void>;
  setActiveSessionExerciseNote: (workoutExerciseId: string, note: string) => Promise<void>;
  setActiveWorkoutBodyweight: (bodyweightKg: number | null) => Promise<void>;
  pauseActiveWorkoutSession: () => Promise<void>;
  resumeActiveWorkoutSession: () => Promise<void>;
  decrementOrCompleteSessionSet: (setId: string) => Promise<{
    shouldStartRest: boolean;
    restSet: ActiveWorkoutSet | null;
  }>;
  completeOrSetSessionSetReps: (
    setId: string,
    reps: number
  ) => Promise<{
    shouldStartRest: boolean;
    restSet: ActiveWorkoutSet | null;
  }>;
  setSessionSetCustomValues: (
    setId: string,
    reps: number,
    weightKg: number,
    weightScope?: "current" | "remaining" | "all"
  ) => Promise<void>;
  updateActiveSessionExerciseTargets: (
    workoutExerciseId: string,
    sets: number,
    reps: number,
    exerciseName?: string
  ) => Promise<void>;
  /** Resolves with the saved session, or null when there was nothing to finish. */
  finishActiveWorkoutSession: () => Promise<{ workoutId: string; sessionId: string } | null>;
  discardActiveWorkoutSession: () => Promise<void>;
};

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return 'Something unexpected happened.';
}

// Serialized, coalesced active-session persistence queue so rapid mid-workout
// taps never race concurrent SQLite writes or roll back newer state.
let pendingSessionToSave: ActiveWorkoutSession | null = null;
let activeSessionSaveLoop: Promise<void> | null = null;
let sessionSaveGeneration = 0;

function enqueueActiveSessionSave(
  session: ActiveWorkoutSession,
  onError?: (error: unknown) => void
): Promise<void> {
  pendingSessionToSave = session;
  const gen = sessionSaveGeneration;

  if (!activeSessionSaveLoop) {
    activeSessionSaveLoop = (async () => {
      while (pendingSessionToSave !== null && gen === sessionSaveGeneration) {
        const next = pendingSessionToSave;
        pendingSessionToSave = null;
        try {
          await saveActiveWorkoutSession(next);
        } catch (error) {
          onError?.(error);
        }
      }
    })().finally(() => {
      activeSessionSaveLoop = null;
    });
  }

  return activeSessionSaveLoop;
}

async function clearQueuedActiveSession(): Promise<void> {
  sessionSaveGeneration += 1;
  pendingSessionToSave = null;
  if (activeSessionSaveLoop) {
    await activeSessionSaveLoop.catch(() => undefined);
  }
  await clearActiveWorkoutSession();
}

let detectGymInFlight: Promise<GymDetectionResult> | null = null;

function sortWorkoutsByOrder(workouts: Workout[]): Workout[] {
  return [...workouts].sort((a, b) => {
    if (a.templateOrder !== b.templateOrder) {
      return a.templateOrder - b.templateOrder;
    }
    return b.createdAt - a.createdAt;
  });
}

function sortGymsByDefaultAndName(gyms: Gym[]): Gym[] {
  return [...gyms].sort((a, b) => {
    if (a.isDefault !== b.isDefault) {
      return a.isDefault ? -1 : 1;
    }
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });
}

function normalizeActiveWorkoutOrdersInMemory(workouts: Workout[]): Workout[] {
  const activeOrdered = workouts
    .filter((w) => w.archivedAt === null)
    .sort((a, b) => a.templateOrder - b.templateOrder || a.createdAt - b.createdAt);
  const orderById = new Map<string, number>();
  activeOrdered.forEach((w, idx) => orderById.set(w.id, idx + 1));

  return sortWorkoutsByOrder(
    workouts.map((w) => {
      const nextOrder = orderById.get(w.id);
      if (nextOrder === undefined || nextOrder === w.templateOrder) {
        return w;
      }
      return { ...w, templateOrder: nextOrder };
    })
  );
}

function getTargetWeightKg(workout: Workout, exercise: Workout['exercises'][number]): number {
  return exercise.startWeightKg + exercise.overloadIncrementKg * workout.weeksCompleted;
}

function getMostRecentWorkoutSession(workout: Workout): Workout['sessions'][number] | null {
  if (workout.sessions.length === 0) {
    return null;
  }

  return workout.sessions.reduce((latestSession, session) =>
    session.performedAt > latestSession.performedAt ? session : latestSession
  );
}

function getSessionSetIdLookupKey(workoutExerciseId: string, setNumber: number): string {
  return `${workoutExerciseId}:${setNumber}`;
}

function getSessionSetNameLookupKey(exerciseName: string, setNumber: number): string {
  return `${exerciseName.trim().toLowerCase()}:${setNumber}`;
}

/** Warm-ups never hold an exercise open: only working sets count as pending. */
function isPendingWorkingSet(setEntry: ActiveWorkoutSet): boolean {
  return !setEntry.isWarmup && setEntry.actualReps === 0;
}

function getExerciseCompletionCount(session: ActiveWorkoutSession, workoutExerciseId: string): number {
  return session.sets.filter(
    (setEntry) =>
      setEntry.workoutExerciseId === workoutExerciseId &&
      !setEntry.isWarmup &&
      setEntry.actualReps > 0
  ).length;
}

function getFirstPendingExerciseId(session: ActiveWorkoutSession): string | null {
  const orderedExerciseIds = Array.from(
    new Map(
      session.sets
        .slice()
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((setEntry) => [setEntry.workoutExerciseId, setEntry.sortOrder])
    ).keys()
  );

  for (const exerciseId of orderedExerciseIds) {
    const hasPendingSet = session.sets.some(
      (setEntry) =>
        setEntry.workoutExerciseId === exerciseId && isPendingWorkingSet(setEntry)
    );

    if (hasPendingSet) {
      return exerciseId;
    }
  }

  return null;
}

function getPreferredCurrentExerciseId(
  session: ActiveWorkoutSession,
  preferredExerciseId: string | null,
  fallbackExerciseId: string | null
): string | null {
  const hasPendingSets = (workoutExerciseId: string | null) =>
    workoutExerciseId !== null &&
    session.sets.some(
      (setEntry) =>
        setEntry.workoutExerciseId === workoutExerciseId && isPendingWorkingSet(setEntry)
    );

  if (hasPendingSets(preferredExerciseId)) {
    return preferredExerciseId;
  }

  if (hasPendingSets(fallbackExerciseId)) {
    return fallbackExerciseId;
  }

  return getFirstPendingExerciseId(session);
}

function getNextCurrentExerciseIdAfterCompletion(
  session: ActiveWorkoutSession,
  completedSet: ActiveWorkoutSet
): string | null {
  const supersetExerciseId = completedSet.supersetExerciseId;

  if (supersetExerciseId) {
    const completedCount = getExerciseCompletionCount(
      session,
      completedSet.workoutExerciseId
    );
    const supersetCompletedCount = getExerciseCompletionCount(
      session,
      supersetExerciseId
    );
    const supersetHasPendingSet = session.sets.some(
      (setEntry) =>
        setEntry.workoutExerciseId === supersetExerciseId &&
        isPendingWorkingSet(setEntry)
    );

    if (supersetHasPendingSet && completedCount > supersetCompletedCount) {
      return supersetExerciseId;
    }
  }

  // Stay on the exercise the user just interacted with if it still has pending sets
  const exerciseStillPending = session.sets.some(
    (setEntry) =>
      setEntry.workoutExerciseId === completedSet.workoutExerciseId &&
      isPendingWorkingSet(setEntry)
  );

  if (exerciseStillPending) {
    return completedSet.workoutExerciseId;
  }

  return getFirstPendingExerciseId(session);
}

function getExerciseNameForWorkoutExerciseId(
  session: ActiveWorkoutSession,
  workoutExerciseId: string | null
): string | null {
  if (!workoutExerciseId) {
    return null;
  }

  const setEntry = session.sets.find(
    (candidate) => candidate.workoutExerciseId === workoutExerciseId
  );

  return setEntry?.exerciseName ?? null;
}

function getRestTimerExerciseName(
  session: ActiveWorkoutSession,
  completedSet: ActiveWorkoutSet
): string {
  const exerciseStillPending = session.sets.some(
    (setEntry) =>
      setEntry.workoutExerciseId === completedSet.workoutExerciseId &&
      isPendingWorkingSet(setEntry)
  );

  if (exerciseStillPending) {
    return completedSet.exerciseName;
  }

  const nextExerciseName = getExerciseNameForWorkoutExerciseId(
    session,
    session.currentExerciseId
  );

  return nextExerciseName ?? completedSet.exerciseName;
}

function buildActiveRestTimer(
  session: ActiveWorkoutSession,
  completedSet: ActiveWorkoutSet,
  startedAt: number
): ActiveRestTimer {
  const durationMs = Math.max(1, Math.floor(completedSet.restSeconds)) * 1000;
  const endsAt = startedAt + durationMs;

  return {
    setId: completedSet.id,
    exerciseName: getRestTimerExerciseName(session, completedSet),
    startedAt,
    endsAt,
    durationMs,
    notificationId: createRestNotificationId(completedSet.id, endsAt),
  };
}

function buildSessionSets(workout: Workout): ActiveWorkoutSet[] {
  const mostRecentSession = getMostRecentWorkoutSession(workout);
  const lastSessionWeightByExerciseSet = new Map<string, number>();
  const lastSessionWeightByExerciseNameSet = new Map<string, number>();
  const lastSessionRepsByExerciseSet = new Map<string, number>();
  const lastSessionRepsByExerciseNameSet = new Map<string, number>();

  mostRecentSession?.sets.forEach((setEntry) => {
    if (setEntry.isWarmup) {
      return;
    }

    if (Number.isFinite(setEntry.weightKg)) {
      lastSessionWeightByExerciseSet.set(
        getSessionSetIdLookupKey(setEntry.workoutExerciseId, setEntry.setNumber),
        setEntry.weightKg
      );
      lastSessionWeightByExerciseNameSet.set(
        getSessionSetNameLookupKey(setEntry.exerciseName, setEntry.setNumber),
        setEntry.weightKg
      );
    }

    if (!Number.isFinite(setEntry.reps) || setEntry.reps < 0) {
      return;
    }

    lastSessionRepsByExerciseSet.set(
      getSessionSetIdLookupKey(setEntry.workoutExerciseId, setEntry.setNumber),
      Math.floor(setEntry.reps)
    );
    lastSessionRepsByExerciseNameSet.set(
      getSessionSetNameLookupKey(setEntry.exerciseName, setEntry.setNumber),
      Math.floor(setEntry.reps)
    );
  });

  return workout.exercises.flatMap((exercise) => {
    const targetWeightKg = getTargetWeightKg(workout, exercise);

    return Array.from({ length: exercise.sets }, (_, index) => {
      const setNumber = index + 1;
      const previousReps =
        lastSessionRepsByExerciseSet.get(getSessionSetIdLookupKey(exercise.id, setNumber)) ??
        lastSessionRepsByExerciseNameSet.get(getSessionSetNameLookupKey(exercise.name, setNumber)) ??
        null;
      const actualWeightKg =
        lastSessionWeightByExerciseSet.get(getSessionSetIdLookupKey(exercise.id, setNumber)) ??
        lastSessionWeightByExerciseNameSet.get(getSessionSetNameLookupKey(exercise.name, setNumber)) ??
        targetWeightKg;

      return {
        id: createId('active_set'),
        workoutExerciseId: exercise.id,
        exerciseName: exercise.name,
        sortOrder: exercise.sortOrder,
        setNumber,
        targetReps: exercise.reps,
        previousReps,
        targetWeightKg,
        actualWeightKg,
        restSeconds: exercise.restSeconds,
        actualReps: 0,
        supersetExerciseId: exercise.supersetExerciseId,
        completedAt: null,
        isWarmup: false,
      };
    });
  });
}

/** Most recent working set logged for an exercise name in any workout. */
function getLastLoggedSetForExercise(
  workouts: Workout[],
  exerciseName: string
): { weightKg: number; reps: number } | null {
  const key = exerciseName.trim().toLowerCase();
  let latest: { weightKg: number; reps: number; performedAt: number } | null = null;

  workouts.forEach((workout) => {
    workout.sessions.forEach((session) => {
      if (latest && session.performedAt <= latest.performedAt) {
        return;
      }

      const match = session.sets
        .filter(
          (setEntry) =>
            !setEntry.isWarmup &&
            setEntry.reps > 0 &&
            setEntry.exerciseName.trim().toLowerCase() === key
        )
        .sort((a, b) => b.weightKg - a.weightKg)[0];

      if (match) {
        latest = { weightKg: match.weightKg, reps: match.reps, performedAt: session.performedAt };
      }
    });
  });

  return latest;
}

function getMostRecentBodyweightKg(workouts: Workout[]): number | null {
  let latestBodyweight: number | null = null;
  let latestPerformedAt = -1;

  workouts.forEach((workout) => {
    workout.sessions.forEach((session) => {
      if (
        typeof session.bodyweightKg === 'number' &&
        Number.isFinite(session.bodyweightKg) &&
        session.bodyweightKg > 0 &&
        session.performedAt > latestPerformedAt
      ) {
        latestBodyweight = session.bodyweightKg;
        latestPerformedAt = session.performedAt;
      }
    });
  });

  return latestBodyweight;
}

function elapsedPauseMs(session: ActiveWorkoutSession, now: number): number {
  if (!session.isPaused || session.pauseStartedAt === null) {
    return 0;
  }

  return Math.max(0, now - session.pauseStartedAt);
}

function getElapsedSessionMs(session: ActiveWorkoutSession, now: number): number {
  return Math.max(0, now - session.startedAt - session.totalPausedMs - elapsedPauseMs(session, now));
}

function pauseSession(session: ActiveWorkoutSession, now: number): ActiveWorkoutSession {
  if (session.isPaused) {
    return session;
  }

  return {
    ...session,
    isPaused: true,
    pauseStartedAt: now,
  };
}

function resumeSession(session: ActiveWorkoutSession, now: number): ActiveWorkoutSession {
  if (!session.isPaused) {
    return {
      ...session,
      restoredFromAppClose: false,
    };
  }

  return {
    ...session,
    totalPausedMs: session.totalPausedMs + elapsedPauseMs(session, now),
    isPaused: false,
    pauseStartedAt: null,
    restoredFromAppClose: false,
  };
}

type PersistedState = Pick<
  AppStoreState,
  'settings' | 'workouts' | 'gyms' | 'activeAgentChangeCount' | 'activeSession'
>;

function resolveInitialSelectedGymId(
  gyms: Gym[],
  activeSession: ActiveWorkoutSession | null,
  currentSelectedGymId: string | null,
  selectionMode: GymSelectionMode
): { selectedGymId: string | null; gymSelectionMode: GymSelectionMode } {
  if (activeSession?.gymId && gyms.some((gym) => gym.id === activeSession.gymId)) {
    return { selectedGymId: activeSession.gymId, gymSelectionMode: selectionMode };
  }

  if (selectionMode === 'cleared') {
    return { selectedGymId: null, gymSelectionMode: 'cleared' };
  }

  if (currentSelectedGymId && gyms.some((gym) => gym.id === currentSelectedGymId)) {
    return { selectedGymId: currentSelectedGymId, gymSelectionMode: selectionMode };
  }

  const defaultGym = getDefaultGym(gyms);
  return {
    selectedGymId: defaultGym?.id ?? null,
    gymSelectionMode: 'auto',
  };
}

async function loadPersistedState(): Promise<PersistedState> {
  const [settings, workouts, gyms, activeAgentChangeCount, storedSession] = await Promise.all([
    loadSettings(),
    listWorkouts(),
    listGyms(),
    countActiveAgentChanges(),
    loadActiveWorkoutSession(),
  ]);

  let activeSession = storedSession;

  if (activeSession && !workouts.some((workout) => workout.id === activeSession?.workoutId)) {
    activeSession = null;
    await clearQueuedActiveSession();
  }

  if (activeSession && !activeSession.isPaused) {
    activeSession = {
      ...pauseSession(activeSession, Date.now()),
      restoredFromAppClose: true,
      currentExerciseId:
        activeSession.currentExerciseId ?? getFirstPendingExerciseId(activeSession),
    };
    await saveActiveWorkoutSession(activeSession);
  }

  if (activeSession && activeSession.currentExerciseId === null) {
    activeSession = {
      ...activeSession,
      currentExerciseId: getFirstPendingExerciseId(activeSession),
    };
    await saveActiveWorkoutSession(activeSession);
  }

  if (activeSession?.restTimer) {
    try {
      if (activeSession.restTimer.endsAt <= Date.now()) {
        await cancelScheduledNotification(activeSession.restTimer.notificationId);
      } else {
        await syncRestCompleteNotification(activeSession.restTimer);
      }
    } catch {
      // Notification recovery must never prevent the rest of the app from loading.
    }
  }

  return {
    settings,
    workouts,
    gyms,
    activeAgentChangeCount,
    activeSession,
  };
}

export const useAppStore = create<AppStoreState>((set, get) => ({
  hydrated: false,
  bootstrapping: false,
  workoutsLoading: false,
  mutating: false,
  error: null,
  settings: DEFAULT_SETTINGS,
  workouts: [],
  gyms: [],
  selectedGymId: null,
  gymSelectionMode: 'auto',
  gymDetectionStatus: 'idle',
  detectedCoords: null,
  detectedDistanceMeters: null,
  agentChanges: [],
  activeAgentChangeCount: 0,
  activeSession: null,
  nitroOtaUpdateCheck: null,
  bootstrap: async () => {
    if (get().hydrated || get().bootstrapping) {
      return;
    }

    set({ bootstrapping: true, error: null });

    try {
      await initializeDatabase();
      const persistedState = await loadPersistedState();
      const initialGym = resolveInitialSelectedGymId(
        persistedState.gyms,
        persistedState.activeSession,
        null,
        'auto'
      );

      set({
        ...persistedState,
        selectedGymId: initialGym.selectedGymId,
        gymSelectionMode: initialGym.gymSelectionMode,
        gymDetectionStatus: initialGym.selectedGymId ? 'matched_default' : 'idle',
        hydrated: true,
        error: null,
      });
    } catch (error) {
      set({
        error: errorMessage(error),
      });
    } finally {
      set({ bootstrapping: false });
    }
  },
  clearError: () => set({ error: null }),
  setNitroOtaUpdateCheck: (nitroOtaUpdateCheck) => set({ nitroOtaUpdateCheck }),
  refreshWorkouts: async () => {
    set({ workoutsLoading: true, error: null });

    try {
      const [workouts, gyms, activeAgentChangeCount] = await Promise.all([
        listWorkouts(),
        listGyms(),
        countActiveAgentChanges(),
      ]);
      const activeSession = get().activeSession;
      const nextGym = resolveInitialSelectedGymId(
        gyms,
        activeSession,
        get().selectedGymId,
        get().gymSelectionMode
      );

      if (activeSession && !workouts.some((workout) => workout.id === activeSession.workoutId)) {
        await clearQueuedActiveSession();
        set({
          workouts,
          gyms,
          selectedGymId: nextGym.selectedGymId,
          gymSelectionMode: nextGym.gymSelectionMode,
          activeAgentChangeCount,
          activeSession: null,
          error: null,
        });
      } else {
        set({
          workouts,
          gyms,
          selectedGymId: nextGym.selectedGymId,
          gymSelectionMode: nextGym.gymSelectionMode,
          activeAgentChangeCount,
          error: null,
        });
      }
    } catch (error) {
      set({ error: errorMessage(error) });
    } finally {
      set({ workoutsLoading: false });
    }
  },
  refreshAgentChanges: async () => {
    try {
      const agentChanges = await listAgentChangeLogs(200, false);
      const activeAgentChangeCount = agentChanges.filter((item) => item.undoneAt === null).length;
      set({ agentChanges, activeAgentChangeCount });
    } catch (error) {
      set({ error: errorMessage(error) });
    }
  },
  reloadFromSync: async () => {
    try {
      const [settings, workouts, gyms, activeAgentChangeCount] = await Promise.all([
        loadSettings(),
        listWorkouts(),
        listGyms(),
        countActiveAgentChanges(),
      ]);
      const activeSession = get().activeSession;
      const nextGym = resolveInitialSelectedGymId(
        gyms,
        activeSession,
        get().selectedGymId,
        get().gymSelectionMode
      );

      if (activeSession && !workouts.some((workout) => workout.id === activeSession.workoutId)) {
        await clearQueuedActiveSession();
        set({
          settings,
          workouts,
          gyms,
          selectedGymId: nextGym.selectedGymId,
          gymSelectionMode: nextGym.gymSelectionMode,
          activeAgentChangeCount,
          activeSession: null,
        });
      } else {
        set({
          settings,
          workouts,
          gyms,
          selectedGymId: nextGym.selectedGymId,
          gymSelectionMode: nextGym.gymSelectionMode,
          activeAgentChangeCount,
        });
      }
    } catch {
      // Never throw from background sync UI reload.
    }
  },
  addGym: async (input) => {
    set({ mutating: true, error: null });

    try {
      const created = await createGymInDatabase(input);
      const prevGyms = get().gyms;
      const gyms = sortGymsByDefaultAndName([
        ...(created.isDefault
          ? prevGyms.map((g) => (g.isDefault ? { ...g, isDefault: false } : g))
          : prevGyms),
        created,
      ]);
      const currentSelected = get().selectedGymId;
      const shouldSelect =
        created.isDefault || (currentSelected === null && get().gymSelectionMode === 'auto');
      set({
        gyms,
        ...(shouldSelect
          ? {
              selectedGymId: created.id,
              gymSelectionMode: 'auto' as const,
              gymDetectionStatus: created.isDefault ? ('matched_default' as const) : get().gymDetectionStatus,
            }
          : {}),
        error: null,
      });
      requestSync();
      return created;
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  editGym: async (input) => {
    set({ mutating: true, error: null });

    try {
      const updated = await updateGymInDatabase(input);
      const gyms = sortGymsByDefaultAndName(
        get().gyms.map((g) => {
          if (g.id === updated.id) {
            return updated;
          }
          if (updated.isDefault && g.isDefault) {
            return { ...g, isDefault: false };
          }
          return g;
        })
      );
      const activeSession = get().activeSession;
      let nextActiveSession = activeSession;

      if (activeSession && activeSession.gymId === updated.id && activeSession.locationName !== updated.name) {
        nextActiveSession = {
          ...activeSession,
          locationName: updated.name,
        };
        void enqueueActiveSessionSave(nextActiveSession);
      }

      set({
        gyms,
        activeSession: nextActiveSession,
        error: null,
      });
      requestSync();
      return updated;
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  removeGym: async (gymId) => {
    set({ mutating: true, error: null });

    try {
      await deleteGymInDatabase(gymId);
      const gyms = get().gyms.filter((g) => g.id !== gymId);
      const workouts = get().workouts.map((workout) => {
        const hasLink = workout.sessions.some((s) => s.gymId === gymId);
        if (!hasLink) {
          return workout;
        }
        return {
          ...workout,
          sessions: workout.sessions.map((s) =>
            s.gymId === gymId ? { ...s, gymId: null } : s
          ),
        };
      });
      const activeSession = get().activeSession;
      let nextActiveSession = activeSession;

      if (activeSession && activeSession.gymId === gymId) {
        nextActiveSession = {
          ...activeSession,
          gymId: null,
        };
        void enqueueActiveSessionSave(nextActiveSession);
      }

      const nextGym = resolveInitialSelectedGymId(
        gyms,
        nextActiveSession,
        get().selectedGymId === gymId ? null : get().selectedGymId,
        get().selectedGymId === gymId ? 'auto' : get().gymSelectionMode
      );

      set({
        gyms,
        workouts,
        activeSession: nextActiveSession,
        selectedGymId: nextGym.selectedGymId,
        gymSelectionMode: nextGym.gymSelectionMode,
        error: null,
      });
      requestSync();
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  setDefaultGym: async (gymId) => {
    set({ mutating: true, error: null });

    try {
      await setDefaultGymInDatabase(gymId);
      const now = Date.now();
      const gyms = sortGymsByDefaultAndName(
        get().gyms.map((g) => {
          const isDefault = gymId !== null && g.id === gymId;
          if (g.isDefault === isDefault) {
            return g;
          }
          return { ...g, isDefault, updatedAt: isDefault ? now : g.updatedAt };
        })
      );
      const currentMode = get().gymSelectionMode;
      const shouldUpdateSelected =
        currentMode === 'auto' && get().gymDetectionStatus !== 'matched_gps';

      set({
        gyms,
        ...(shouldUpdateSelected
          ? {
              selectedGymId: gymId,
              gymDetectionStatus: gymId ? ('matched_default' as const) : ('no_match' as const),
            }
          : {}),
        error: null,
      });
      requestSync();
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  selectGym: async (gymId) => {
    const gyms = get().gyms;
    const chosenGym = gymId ? gyms.find((gym) => gym.id === gymId) ?? null : null;
    const nextMode: GymSelectionMode = chosenGym ? 'manual' : 'cleared';
    const activeSession = get().activeSession;

    let nextActiveSession = activeSession;
    if (activeSession) {
      nextActiveSession = {
        ...activeSession,
        gymId: chosenGym?.id ?? null,
        locationName: chosenGym?.name ?? null,
      };
    }

    set({
      selectedGymId: chosenGym?.id ?? null,
      gymSelectionMode: nextMode,
      activeSession: nextActiveSession,
    });

    if (nextActiveSession) {
      void enqueueActiveSessionSave(nextActiveSession, (error) => {
        set({ error: errorMessage(error) });
      });
    }
  },
  detectCurrentGym: async (options) => {
    if (detectGymInFlight && !options?.force && !options?.requestPermission) {
      return detectGymInFlight;
    }

    const run = (async (): Promise<GymDetectionResult> => {
      const gyms = get().gyms;
      const force = options?.force === true;
      const requestPermission = options?.requestPermission === true;
      const attachToActiveSession = options?.attachToActiveSession === true;

      if (gyms.length === 0) {
        set({ gymDetectionStatus: 'idle', detectedDistanceMeters: null });
        return { gym: null, distanceMeters: null, matchedBy: 'none', coords: null };
      }

      const hasAnyGpsGym = gyms.some(
        (gym) => gym.latitude !== null && gym.longitude !== null
      );

      if (!hasAnyGpsGym) {
        const resolved = resolveGymForLocation(gyms, null);
        const canAutoSelect = force || get().gymSelectionMode === 'auto';
        set({
          gymDetectionStatus: resolved.matchedBy === 'default' ? 'matched_default' : 'no_match',
          detectedDistanceMeters: null,
          ...(canAutoSelect
            ? {
                selectedGymId: resolved.gym?.id ?? null,
                gymSelectionMode: 'auto' as const,
              }
            : {}),
        });
        return resolved;
      }

      set({ gymDetectionStatus: 'detecting' });

      const fix = await getCurrentCoordinates({
        requestPermission,
        highAccuracy: false,
        timeoutMs: requestPermission ? 8_000 : 4_500,
        allowLastKnown: !force,
      });

      const latestGyms = get().gyms;
      const coords = fix.ok ? fix.coords : null;
      const resolved = resolveGymForLocation(latestGyms, coords);

      let nextStatus: GymDetectionStatus;
      if (resolved.matchedBy === 'gps') {
        nextStatus = 'matched_gps';
      } else if (!fix.ok) {
        if (fix.reason === 'permission_denied') {
          nextStatus = resolved.matchedBy === 'default' ? 'matched_default' : 'permission_denied';
        } else if (fix.reason === 'services_disabled') {
          nextStatus = resolved.matchedBy === 'default' ? 'matched_default' : 'services_disabled';
        } else if (fix.reason === 'unavailable') {
          nextStatus = resolved.matchedBy === 'default' ? 'matched_default' : 'unavailable';
        } else {
          nextStatus = resolved.matchedBy === 'default' ? 'matched_default' : 'no_match';
        }
      } else {
        nextStatus = resolved.matchedBy === 'default' ? 'matched_default' : 'no_match';
      }

      const canAutoSelect = force || get().gymSelectionMode === 'auto';
      let nextActiveSession = get().activeSession;
      let sessionMutated = false;

      if (
        attachToActiveSession &&
        nextActiveSession &&
        canAutoSelect &&
        (resolved.matchedBy === 'gps' || (resolved.gym && !nextActiveSession.gymId))
      ) {
        nextActiveSession = {
          ...nextActiveSession,
          gymId: resolved.gym?.id ?? nextActiveSession.gymId,
          locationName: resolved.gym?.name ?? nextActiveSession.locationName,
          latitude: coords?.latitude ?? nextActiveSession.latitude,
          longitude: coords?.longitude ?? nextActiveSession.longitude,
        };
        sessionMutated = true;
      } else if (
        attachToActiveSession &&
        nextActiveSession &&
        coords &&
        nextActiveSession.latitude === null &&
        nextActiveSession.longitude === null
      ) {
        nextActiveSession = {
          ...nextActiveSession,
          latitude: coords.latitude,
          longitude: coords.longitude,
        };
        sessionMutated = true;
      }

      set({
        gymDetectionStatus: nextStatus,
        detectedCoords: coords ?? get().detectedCoords,
        detectedDistanceMeters: resolved.distanceMeters,
        activeSession: nextActiveSession,
        ...(canAutoSelect
          ? {
              selectedGymId: resolved.gym?.id ?? null,
              gymSelectionMode: 'auto' as const,
            }
          : {}),
      });

      if (sessionMutated && nextActiveSession) {
        void enqueueActiveSessionSave(nextActiveSession);
      }

      return resolved;
    })();

    detectGymInFlight = run;
    void run.finally(() => {
      if (detectGymInFlight === run) {
        detectGymInFlight = null;
      }
    });
    return run;
  },
  undoAgentChange: async (changeLogId) => {
    set({ mutating: true, error: null });

    try {
      const undone = await undoAgentChangeInDatabase(changeLogId);
      const [settings, workouts, agentChanges] = await Promise.all([
        loadSettings(),
        listWorkouts(),
        listAgentChangeLogs(200, false),
      ]);
      const activeAgentChangeCount = agentChanges.filter((item) => item.undoneAt === null).length;
      const activeSession = get().activeSession;

      if (activeSession && !workouts.some((workout) => workout.id === activeSession.workoutId)) {
        await clearQueuedActiveSession();
        set({
          settings,
          workouts,
          agentChanges,
          activeAgentChangeCount,
          activeSession: null,
          error: null,
        });
      } else {
        set({ settings, workouts, agentChanges, activeAgentChangeCount, error: null });
      }

      if (undone) {
        requestSync();
      }
      return undone;
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  undoAgentBatch: async (batchId) => {
    set({ mutating: true, error: null });

    try {
      const undoneCount = await undoAgentBatchInDatabase(batchId);
      const [settings, workouts, agentChanges] = await Promise.all([
        loadSettings(),
        listWorkouts(),
        listAgentChangeLogs(200, false),
      ]);
      const activeAgentChangeCount = agentChanges.filter((item) => item.undoneAt === null).length;
      const activeSession = get().activeSession;

      if (activeSession && !workouts.some((workout) => workout.id === activeSession.workoutId)) {
        await clearQueuedActiveSession();
        set({
          settings,
          workouts,
          agentChanges,
          activeAgentChangeCount,
          activeSession: null,
          error: null,
        });
      } else {
        set({ settings, workouts, agentChanges, activeAgentChangeCount, error: null });
      }

      if (undoneCount > 0) {
        requestSync();
      }
      return undoneCount;
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  exportBackup: async () => {
    set({ mutating: true, error: null });

    try {
      const backupUri = await exportDatabaseBackup();
      set({ error: null });
      return backupUri;
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  importBackup: async () => {
    set({ mutating: true, error: null });

    try {
      const imported = await importDatabaseBackup();

      if (!imported) {
        set({ error: null });
        return false;
      }

      await initializeDatabase({ force: true });
      const persistedState = await loadPersistedState();
      const initialGym = resolveInitialSelectedGymId(
        persistedState.gyms,
        persistedState.activeSession,
        null,
        'auto'
      );

      set({
        ...persistedState,
        agentChanges: [],
        selectedGymId: initialGym.selectedGymId,
        gymSelectionMode: initialGym.gymSelectionMode,
        gymDetectionStatus: initialGym.selectedGymId ? 'matched_default' : 'idle',
        error: null,
      });
      requestSync();

      return true;
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  importBackupFromBytes: async (bytes) => {
    set({ mutating: true, error: null });

    try {
      await importDatabaseBackupBytes(bytes);
      await initializeDatabase({ force: true });
      const persistedState = await loadPersistedState();
      const initialGym = resolveInitialSelectedGymId(
        persistedState.gyms,
        persistedState.activeSession,
        null,
        'auto'
      );

      set({
        ...persistedState,
        agentChanges: [],
        selectedGymId: initialGym.selectedGymId,
        gymSelectionMode: initialGym.gymSelectionMode,
        gymDetectionStatus: initialGym.selectedGymId ? 'matched_default' : 'idle',
        error: null,
      });
      requestSync();
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  setTheme: async (themeId) => {
    set((state) => ({
      settings: {
        ...state.settings,
        themeId,
      },
    }));

    try {
      await saveThemeSetting(themeId);
    } catch (error) {
      set({ error: errorMessage(error) });
    }
  },
  setWeightUnit: async (weightUnit) => {
    set((state) => ({
      settings: {
        ...state.settings,
        weightUnit,
      },
    }));

    try {
      await saveWeightUnitSetting(weightUnit);
    } catch (error) {
      set({ error: errorMessage(error) });
    }
  },
  addWorkout: async (input) => {
    set({ mutating: true, error: null });

    try {
      const created = await createWorkout(input);
      const prevWorkouts = get().workouts;
      const nextWorkouts = sortWorkoutsByOrder([
        ...prevWorkouts.map((w) =>
          w.archivedAt === null && w.templateOrder >= created.templateOrder
            ? { ...w, templateOrder: w.templateOrder + 1 }
            : w
        ),
        created,
      ]);
      set({ workouts: nextWorkouts, error: null });
      requestSync();
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  editWorkout: async (input) => {
    set({ mutating: true, error: null });

    try {
      const updated = await updateWorkout(input);
      const nextWorkouts = sortWorkoutsByOrder(
        get().workouts.map((w) => {
          if (w.id === updated.id) {
            return {
              ...w,
              name: updated.name,
              templateOrder: updated.templateOrder,
              exercises: updated.exercises,
            };
          }
          if (w.archivedAt !== null) {
            return w;
          }
          if (
            updated.templateOrder < updated.previousOrder &&
            w.templateOrder >= updated.templateOrder &&
            w.templateOrder < updated.previousOrder
          ) {
            return { ...w, templateOrder: w.templateOrder + 1 };
          }
          if (
            updated.templateOrder > updated.previousOrder &&
            w.templateOrder <= updated.templateOrder &&
            w.templateOrder > updated.previousOrder
          ) {
            return { ...w, templateOrder: w.templateOrder - 1 };
          }
          return w;
        })
      );
      set({ workouts: nextWorkouts, error: null });
      requestSync();
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  addWorkoutSession: async (input) => {
    set({ mutating: true, error: null });

    try {
      const createdSession = await createWorkoutSession(input);
      const nextWorkouts = get().workouts.map((w) => {
        if (w.id !== createdSession.workoutId) {
          return w;
        }
        return {
          ...w,
          sessions: [createdSession, ...w.sessions].sort((a, b) => b.performedAt - a.performedAt),
        };
      });
      set({ workouts: nextWorkouts, error: null });
      requestSync();
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  editWorkoutSession: async (input) => {
    set({ mutating: true, error: null });

    try {
      const updated = await updateWorkoutSession(input);
      const prevWorkouts = get().workouts;
      let existingSession: Workout['sessions'][number] | null = null;
      for (const w of prevWorkouts) {
        const match = w.sessions.find((s) => s.id === updated.sessionId);
        if (match) {
          existingSession = match;
          break;
        }
      }

      const patchedSession: Workout['sessions'][number] = {
        id: updated.sessionId,
        workoutId: updated.workoutId,
        performedAt: updated.performedAt,
        durationMs: updated.durationMs,
        bodyweightKg: updated.bodyweightKg,
        gymId: updated.gymId,
        locationName: updated.locationName,
        latitude: updated.latitude,
        longitude: updated.longitude,
        source: existingSession?.source ?? 'user',
        agentName: existingSession?.agentName ?? null,
        agentModifiedAt: existingSession?.agentModifiedAt ?? null,
        sets: updated.sets,
        exerciseNotes: existingSession?.exerciseNotes ?? [],
      };

      const nextWorkouts = prevWorkouts.map((w) => {
        const hadSession = w.sessions.some((s) => s.id === updated.sessionId);
        if (w.id === updated.workoutId) {
          const filtered = w.sessions.filter((s) => s.id !== updated.sessionId);
          return {
            ...w,
            sessions: [patchedSession, ...filtered].sort((a, b) => b.performedAt - a.performedAt),
          };
        }
        if (hadSession) {
          return {
            ...w,
            sessions: w.sessions.filter((s) => s.id !== updated.sessionId),
          };
        }
        return w;
      });
      set({ workouts: nextWorkouts, error: null });
      requestSync();
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  applyWeeklyOverload: async (workoutId) => {
    set({ mutating: true, error: null });

    try {
      await advanceWorkoutWeek(workoutId);
      const nextWorkouts = get().workouts.map((w) =>
        w.id === workoutId ? { ...w, weeksCompleted: w.weeksCompleted + 1 } : w
      );
      set({ workouts: nextWorkouts, error: null });
      requestSync();
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  archiveWorkout: async (workoutId) => {
    set({ mutating: true, error: null });

    try {
      const archivedAt = await archiveWorkoutInDatabase(workoutId);

      const activeSession = get().activeSession;
      if (activeSession?.workoutId === workoutId) {
        await clearQueuedActiveSession();
      }

      const nextWorkouts = normalizeActiveWorkoutOrdersInMemory(
        get().workouts.map((w) => (w.id === workoutId ? { ...w, archivedAt } : w))
      );
      set({
        workouts: nextWorkouts,
        activeSession: activeSession?.workoutId === workoutId ? null : activeSession,
        error: null,
      });
      requestSync();
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  restoreWorkout: async (workoutId) => {
    set({ mutating: true, error: null });

    try {
      const nextOrder = await restoreWorkoutInDatabase(workoutId);
      const nextWorkouts = sortWorkoutsByOrder(
        get().workouts.map((w) =>
          w.id === workoutId ? { ...w, archivedAt: null, templateOrder: nextOrder } : w
        )
      );
      set({ workouts: nextWorkouts, error: null });
      requestSync();
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  startWorkoutSession: async (workoutId) => {
    const existingSession = get().activeSession;

    if (existingSession && existingSession.workoutId !== workoutId) {
      throw new Error('Finish or discard the current active workout first.');
    }

    if (existingSession && existingSession.workoutId === workoutId) {
      return;
    }

    const workout = get().workouts.find((item) => item.id === workoutId);
    if (!workout || workout.archivedAt !== null) {
      throw new Error('Workout not found.');
    }

    const { gyms, selectedGymId, gymSelectionMode, detectedCoords } = get();
    const matchedSelectedGym = selectedGymId
      ? gyms.find((gym) => gym.id === selectedGymId) ?? null
      : null;
    const resolvedGym =
      matchedSelectedGym ?? (gymSelectionMode === 'auto' ? getDefaultGym(gyms) : null);

    const nextSession: ActiveWorkoutSession = {
      workoutId: workout.id,
      workoutName: workout.name,
      startedAt: Date.now(),
      bodyweightKg: getMostRecentBodyweightKg(get().workouts),
      gymId: resolvedGym?.id ?? null,
      locationName: resolvedGym?.name ?? null,
      latitude: detectedCoords?.latitude ?? null,
      longitude: detectedCoords?.longitude ?? null,
      totalPausedMs: 0,
      pauseStartedAt: null,
      isPaused: false,
      restoredFromAppClose: false,
      currentExerciseId: workout.exercises[0]?.id ?? null,
      restTimer: null,
      sets: buildSessionSets(workout),
      exerciseNotes: {},
    };

    set({ activeSession: nextSession, error: null });
    void requestRestNotificationPermission().catch(() => false);
    void enqueueActiveSessionSave(nextSession, (error) => {
      set({ error: errorMessage(error) });
    });

    // Non-blocking background GPS check on workout start if in auto mode
    if (
      gymSelectionMode === 'auto' &&
      gyms.some((gym) => gym.latitude !== null && gym.longitude !== null)
    ) {
      void get().detectCurrentGym({
        requestPermission: false,
        attachToActiveSession: true,
      });
    }
  },
  startEmptyWorkoutSession: async () => {
    if (get().activeSession) {
      throw new Error('Finish or discard the current active workout first.');
    }

    const quickWorkout = await ensureQuickWorkout();
    const existingWorkouts = get().workouts;
    const workouts = existingWorkouts.some((w) => w.id === QUICK_WORKOUT_ID)
      ? existingWorkouts
      : [...existingWorkouts, quickWorkout];
    const { gyms, selectedGymId, gymSelectionMode, detectedCoords } = get();
    const matchedSelectedGym = selectedGymId
      ? gyms.find((gym) => gym.id === selectedGymId) ?? null
      : null;
    const resolvedGym =
      matchedSelectedGym ?? (gymSelectionMode === 'auto' ? getDefaultGym(gyms) : null);

    const nextSession: ActiveWorkoutSession = {
      workoutId: QUICK_WORKOUT_ID,
      workoutName: QUICK_WORKOUT_NAME,
      startedAt: Date.now(),
      bodyweightKg: getMostRecentBodyweightKg(workouts),
      gymId: resolvedGym?.id ?? null,
      locationName: resolvedGym?.name ?? null,
      latitude: detectedCoords?.latitude ?? null,
      longitude: detectedCoords?.longitude ?? null,
      totalPausedMs: 0,
      pauseStartedAt: null,
      isPaused: false,
      restoredFromAppClose: false,
      currentExerciseId: null,
      restTimer: null,
      sets: [],
      exerciseNotes: {},
    };

    set({ workouts, activeSession: nextSession, error: null });
    void requestRestNotificationPermission().catch(() => false);
    void enqueueActiveSessionSave(nextSession, (error) => {
      set({ error: errorMessage(error) });
    });

    if (
      gymSelectionMode === 'auto' &&
      gyms.some((gym) => gym.latitude !== null && gym.longitude !== null)
    ) {
      void get().detectCurrentGym({
        requestPermission: false,
        attachToActiveSession: true,
      });
    }
  },
  addActiveSessionExercise: async ({ name, sets, reps, weightKg }) => {
    const session = get().activeSession;
    if (!session) {
      return;
    }

    const exerciseName = name.trim();
    if (!exerciseName) {
      throw new Error('Exercise name is required.');
    }

    const lastSet = getLastLoggedSetForExercise(get().workouts, exerciseName);
    const startWeightKg = weightKg ?? lastSet?.weightKg ?? 0;
    const workoutExerciseId = createId('exercise');
    const sortOrder =
      session.sets.reduce((highest, setEntry) => Math.max(highest, setEntry.sortOrder), -1) + 1;

    const newSets: ActiveWorkoutSet[] = Array.from(
      { length: Math.max(1, Math.floor(sets)) },
      (_, index) => ({
        id: createId('active_set'),
        workoutExerciseId,
        exerciseName,
        sortOrder,
        setNumber: index + 1,
        targetReps: Math.max(1, Math.floor(reps)),
        previousReps: lastSet?.reps ?? null,
        targetWeightKg: startWeightKg,
        actualWeightKg: startWeightKg,
        restSeconds: DEFAULT_REST_SECONDS,
        actualReps: 0,
        supersetExerciseId: null,
        completedAt: null,
        isWarmup: false,
      })
    );

    const updatedSession = { ...session, sets: [...session.sets, ...newSets] };
    const nextSession = {
      ...updatedSession,
      currentExerciseId: getPreferredCurrentExerciseId(
        updatedSession,
        session.currentExerciseId,
        workoutExerciseId
      ),
    };

    set({ activeSession: nextSession, error: null });
    void enqueueActiveSessionSave(nextSession, (error) => {
      set({ error: errorMessage(error) });
    });
  },
  addWarmupSet: async (workoutExerciseId, unit) => {
    const session = get().activeSession;
    if (!session) {
      return;
    }

    const exerciseSets = session.sets.filter(
      (setEntry) => setEntry.workoutExerciseId === workoutExerciseId
    );
    const workingSet = exerciseSets
      .filter((setEntry) => !setEntry.isWarmup)
      .sort((a, b) => a.setNumber - b.setNumber)[0];

    if (!workingSet) {
      return;
    }

    const warmupCount = exerciseSets.filter((setEntry) => setEntry.isWarmup).length;
    const step = WARMUP_RAMP[Math.min(warmupCount, WARMUP_RAMP.length - 1)];
    const activeGym =
      session.gymId
        ? get().gyms.find((gym) => gym.id === session.gymId) ?? null
        : null;
    const effectiveUnit = getEffectiveWeightUnit(unit, activeGym);
    // Bodyweight and assisted lifts have no load to ramp, so keep their weight.
    const weightKg =
      workingSet.actualWeightKg > 0
        ? snapWeightToGymEquipmentKg(
            workingSet.actualWeightKg * step.share,
            activeGym,
            workingSet.exerciseName,
            effectiveUnit
          ).weightKg
        : workingSet.actualWeightKg;

    const warmupSet: ActiveWorkoutSet = {
      ...workingSet,
      id: createId('active_set'),
      setNumber: warmupCount + 1,
      targetReps: step.reps,
      previousReps: null,
      targetWeightKg: weightKg,
      actualWeightKg: weightKg,
      actualReps: 0,
      completedAt: null,
      isWarmup: true,
    };

    const nextSession = { ...session, sets: [...session.sets, warmupSet] };

    set({ activeSession: nextSession, error: null });
    void enqueueActiveSessionSave(nextSession, (error) => {
      set({ error: errorMessage(error) });
    });
  },
  removeWarmupSet: async (setId) => {
    const session = get().activeSession;
    const removed = session?.sets.find((setEntry) => setEntry.id === setId);

    if (!session || !removed?.isWarmup) {
      return;
    }

    // Renumber the remaining warm-ups so they stay W1, W2, ...
    const warmupNumbers = new Map(
      session.sets
        .filter(
          (setEntry) =>
            setEntry.isWarmup &&
            setEntry.id !== setId &&
            setEntry.workoutExerciseId === removed.workoutExerciseId
        )
        .sort((a, b) => a.setNumber - b.setNumber)
        .map((setEntry, index) => [setEntry.id, index + 1])
    );
    const remainingSets = session.sets
      .filter((setEntry) => setEntry.id !== setId)
      .map((setEntry) => {
        const setNumber = warmupNumbers.get(setEntry.id);
        return setNumber === undefined || setNumber === setEntry.setNumber
          ? setEntry
          : { ...setEntry, setNumber };
      });

    const nextSession = { ...session, sets: remainingSets };

    set({ activeSession: nextSession, error: null });
    void enqueueActiveSessionSave(nextSession, (error) => {
      set({ error: errorMessage(error) });
    });
  },
  setActiveSessionExerciseNote: async (workoutExerciseId, note) => {
    const session = get().activeSession;
    if (!session) {
      return;
    }

    const trimmed = note.trim();
    const { [workoutExerciseId]: _previous, ...otherNotes } = session.exerciseNotes;
    const nextSession = {
      ...session,
      exerciseNotes: trimmed ? { ...otherNotes, [workoutExerciseId]: trimmed } : otherNotes,
    };

    set({ activeSession: nextSession, error: null });
    void enqueueActiveSessionSave(nextSession, (error) => {
      set({ error: errorMessage(error) });
    });
  },
  setActiveWorkoutBodyweight: async (bodyweightKg) => {
    const session = get().activeSession;
    if (!session) {
      return;
    }

    const normalizedBodyweight =
      bodyweightKg === null ? null : Number.isFinite(bodyweightKg) ? Math.max(0, bodyweightKg) : null;

    if (session.bodyweightKg === normalizedBodyweight) {
      return;
    }

    const nextSession = {
      ...session,
      bodyweightKg: normalizedBodyweight,
    };

    set({ activeSession: nextSession, error: null });
    void enqueueActiveSessionSave(nextSession, (error) => {
      set({ error: errorMessage(error) });
    });
  },
  pauseActiveWorkoutSession: async () => {
    const session = get().activeSession;
    if (!session || session.isPaused) {
      return;
    }

    const nextSession = {
      ...pauseSession(session, Date.now()),
      restoredFromAppClose: false,
    };

    set({ activeSession: nextSession, error: null });
    void enqueueActiveSessionSave(nextSession, (error) => {
      set({ error: errorMessage(error) });
    });
  },
  resumeActiveWorkoutSession: async () => {
    const session = get().activeSession;
    if (!session || !session.isPaused) {
      return;
    }

    const nextSession = resumeSession(session, Date.now());

    set({ activeSession: nextSession, error: null });
    void enqueueActiveSessionSave(nextSession, (error) => {
      set({ error: errorMessage(error) });
    });
  },
  decrementOrCompleteSessionSet: async (setId) => {
    const session = get().activeSession;
    if (!session) {
      return {
        shouldStartRest: false,
        restSet: null,
      };
    }

    let changed = false;
    let completedSet: ActiveWorkoutSet | null = null;
    let completedSupersetExerciseId: string | null = null;
    let decrementedExerciseId: string | null = null;
    let shouldStartRest = false;
    const completedAt = Date.now();
    const nextSets = session.sets.map((setEntry) => {
      if (setEntry.id !== setId) {
        return setEntry;
      }

      changed = true;

      if (setEntry.actualReps === 0) {
        const nextSet = {
          ...setEntry,
          actualReps: setEntry.targetReps,
          completedAt,
        };

        // Warm-ups lead straight into the next set: no rest, focus stays put.
        if (setEntry.isWarmup) {
          decrementedExerciseId = setEntry.workoutExerciseId;
          return nextSet;
        }

        completedSet = nextSet;
        completedSupersetExerciseId = setEntry.supersetExerciseId;
        shouldStartRest = true;
        return completedSet;
      }

      decrementedExerciseId = setEntry.workoutExerciseId;

      const nextReps = Math.max(0, setEntry.actualReps - 1);
      return {
        ...setEntry,
        actualReps: nextReps,
        completedAt: nextReps === 0 ? null : setEntry.completedAt,
      };
    });

    if (!changed) {
      return {
        shouldStartRest: false,
        restSet: null,
      };
    }

    const updatedSession = {
      ...session,
      sets: nextSets,
    };
    const nextSession = {
      ...updatedSession,
      currentExerciseId:
        completedSet && shouldStartRest
          ? getNextCurrentExerciseIdAfterCompletion(updatedSession, completedSet)
          : decrementedExerciseId ??
            updatedSession.currentExerciseId ??
            getFirstPendingExerciseId(updatedSession),
    };

    const shouldSkipRestForSuperset =
      completedSupersetExerciseId !== null &&
      nextSession.currentExerciseId === completedSupersetExerciseId;
    const nextRestTimer =
      completedSet && shouldStartRest && !shouldSkipRestForSuperset
        ? buildActiveRestTimer(nextSession, completedSet, completedAt)
        : nextSession.restTimer;
    const nextSessionWithRestTimer = {
      ...nextSession,
      restTimer: nextRestTimer,
    };
    const previousRestTimer = session.restTimer;

    set({ activeSession: nextSessionWithRestTimer, error: null });

    void (async () => {
      if (
        previousRestTimer?.notificationId &&
        previousRestTimer.notificationId !== nextRestTimer?.notificationId
      ) {
        await cancelScheduledNotification(previousRestTimer.notificationId);
      }

      if (
        nextRestTimer &&
        nextRestTimer.notificationId !== previousRestTimer?.notificationId
      ) {
        await scheduleRestCompleteNotification(nextRestTimer);
      }
    })().catch(() => undefined);

    void enqueueActiveSessionSave(nextSessionWithRestTimer, (error) => {
      set({ error: errorMessage(error) });
    });

    return {
      shouldStartRest: shouldStartRest && !shouldSkipRestForSuperset,
      restSet: completedSet,
    };
  },
  completeOrSetSessionSetReps: async (setId, reps) => {
    const session = get().activeSession;
    if (!session) {
      return { shouldStartRest: false, restSet: null };
    }

    const normalizedReps = Math.max(0, Math.floor(reps));
    const target = session.sets.find((setEntry) => setEntry.id === setId);
    if (!target || target.actualReps === normalizedReps) {
      return { shouldStartRest: false, restSet: null };
    }

    const completedAt = Date.now();
    const isCompletingPending = target.actualReps === 0 && normalizedReps > 0;
    let completedSet: ActiveWorkoutSet | null = null;
    let shouldStartRest = false;

    const nextSets = session.sets.map((setEntry) => {
      if (setEntry.id !== setId) {
        return setEntry;
      }

      const nextSet: ActiveWorkoutSet = {
        ...setEntry,
        actualReps: normalizedReps,
        completedAt:
          normalizedReps > 0 ? (setEntry.actualReps > 0 ? setEntry.completedAt : completedAt) : null,
      };

      if (isCompletingPending && !setEntry.isWarmup) {
        completedSet = nextSet;
        shouldStartRest = true;
      }

      return nextSet;
    });

    const updatedSession = {
      ...session,
      sets: nextSets,
    };
    const nextSession = {
      ...updatedSession,
      currentExerciseId:
        completedSet && shouldStartRest
          ? getNextCurrentExerciseIdAfterCompletion(updatedSession, completedSet)
          : isCompletingPending
            ? target.workoutExerciseId
            : updatedSession.currentExerciseId ?? getFirstPendingExerciseId(updatedSession),
    };

    const shouldSkipRestForSuperset =
      target.supersetExerciseId !== null &&
      nextSession.currentExerciseId === target.supersetExerciseId;
    const nextRestTimer =
      completedSet && shouldStartRest && !shouldSkipRestForSuperset
        ? buildActiveRestTimer(nextSession, completedSet, completedAt)
        : nextSession.restTimer;
    const nextSessionWithRestTimer = {
      ...nextSession,
      restTimer: nextRestTimer,
    };
    const previousRestTimer = session.restTimer;

    set({ activeSession: nextSessionWithRestTimer, error: null });

    if (nextRestTimer?.notificationId !== previousRestTimer?.notificationId) {
      void (async () => {
        if (previousRestTimer?.notificationId) {
          await cancelScheduledNotification(previousRestTimer.notificationId);
        }
        if (nextRestTimer) {
          await scheduleRestCompleteNotification(nextRestTimer);
        }
      })().catch(() => undefined);
    }

    void enqueueActiveSessionSave(nextSessionWithRestTimer, (error) => {
      set({ error: errorMessage(error) });
    });

    return {
      shouldStartRest: shouldStartRest && !shouldSkipRestForSuperset,
      restSet: completedSet,
    };
  },
  setSessionSetCustomValues: async (setId, reps, weightKg, weightScope = "current") => {
    const session = get().activeSession;
    if (!session) {
      return;
    }

    const normalizedReps = Math.max(0, Math.floor(reps));
    const normalizedWeightKg = Number.isFinite(weightKg) ? weightKg : 0;

    const selectedSet = session.sets.find((setEntry) => setEntry.id === setId);

    if (!selectedSet) {
      return;
    }

    let changed = false;
    // Warm-ups and working sets ramp separately, so a scope never crosses between them.
    const isSameKind = (setEntry: ActiveWorkoutSet) =>
      setEntry.workoutExerciseId === selectedSet.workoutExerciseId &&
      setEntry.isWarmup === selectedSet.isWarmup;
    const shouldApplyWeight = (setEntry: ActiveWorkoutSet) => {
      if (weightScope === "all") {
        return isSameKind(setEntry);
      }

      if (weightScope === "remaining") {
        return isSameKind(setEntry) && setEntry.setNumber >= selectedSet.setNumber;
      }

      return setEntry.id === setId;
    };

    const nextSets = session.sets.map((setEntry) => {
      const isSelectedSet = setEntry.id === setId;
      const applyWeight = shouldApplyWeight(setEntry);

      if (!isSelectedSet && !applyWeight) {
        return setEntry;
      }

      const nextReps = isSelectedSet ? normalizedReps : setEntry.actualReps;
      const wasCompleted = setEntry.actualReps > 0;
      const nowCompleted = nextReps > 0;
      const nextSet = {
        ...setEntry,
        actualReps: nextReps,
        actualWeightKg: applyWeight ? normalizedWeightKg : setEntry.actualWeightKg,
        completedAt: isSelectedSet
          ? (nowCompleted ? (wasCompleted ? setEntry.completedAt : Date.now()) : null)
          : setEntry.completedAt,
      };

      if (
        nextSet.actualReps !== setEntry.actualReps ||
        nextSet.actualWeightKg !== setEntry.actualWeightKg
      ) {
        changed = true;
      }

      return nextSet;
    });

    if (!changed) {
      return;
    }

    const nextSession = {
      ...session,
      sets: nextSets,
    };

    set({ activeSession: nextSession, error: null });
    void enqueueActiveSessionSave(nextSession, (error) => {
      set({ error: errorMessage(error) });
    });
  },
  updateActiveSessionExerciseTargets: async (workoutExerciseId, sets, reps, exerciseName) => {
    const session = get().activeSession;
    if (!session) {
      return;
    }

    const normalizedSets = Math.max(1, Math.floor(sets));
    const normalizedReps = Math.max(1, Math.floor(reps));
    const selectedSets = session.sets
      .filter(
        (setEntry) => setEntry.workoutExerciseId === workoutExerciseId && !setEntry.isWarmup
      )
      .sort((a, b) => a.setNumber - b.setNumber);

    if (selectedSets.length === 0) {
      return;
    }

    const currentExerciseName = selectedSets[0]?.exerciseName ?? "";
    const normalizedExerciseName = exerciseName?.trim() || currentExerciseName;

    if (!normalizedExerciseName) {
      throw new Error("Exercise name is required.");
    }

    const completedSetCount = selectedSets.filter((setEntry) => setEntry.actualReps > 0).length;

    if (normalizedSets < completedSetCount) {
      throw new Error(
        `Sets cannot be lower than ${completedSetCount} because completed sets would be lost.`
      );
    }

    let changed = selectedSets.length !== normalizedSets;
    if (normalizedExerciseName !== currentExerciseName) {
      changed = true;
    }
    const templateSet = selectedSets[selectedSets.length - 1] ?? selectedSets[0];
    const nextExerciseSets = Array.from({ length: normalizedSets }, (_, index) => {
      const existingSet = selectedSets[index];

      if (!existingSet) {
        changed = true;

        return {
          ...templateSet,
          id: createId('active_set'),
          setNumber: index + 1,
          exerciseName: normalizedExerciseName,
          targetReps: normalizedReps,
          previousReps: null,
          actualWeightKg: templateSet.actualWeightKg,
          actualReps: 0,
          completedAt: null,
        };
      }

      if (
        existingSet.setNumber !== index + 1 ||
        existingSet.targetReps !== normalizedReps ||
        existingSet.exerciseName !== normalizedExerciseName
      ) {
        changed = true;
      }

      return {
        ...existingSet,
        setNumber: index + 1,
        exerciseName: normalizedExerciseName,
        targetReps: normalizedReps,
      };
    });

    if (!changed) {
      return;
    }

    const nextSession = {
      ...session,
      sets: [
        ...session.sets
          .filter(
            (setEntry) => setEntry.workoutExerciseId !== workoutExerciseId || setEntry.isWarmup
          )
          .map((setEntry) =>
            setEntry.workoutExerciseId === workoutExerciseId
              ? { ...setEntry, exerciseName: normalizedExerciseName }
              : setEntry
          ),
        ...nextExerciseSets,
      ],
    };
    const nextSessionWithCurrentExercise = {
      ...nextSession,
      currentExerciseId: getPreferredCurrentExerciseId(
        nextSession,
        workoutExerciseId,
        session.currentExerciseId
      ),
    };

    set({ activeSession: nextSessionWithCurrentExercise, error: null });
    void enqueueActiveSessionSave(nextSessionWithCurrentExercise, (error) => {
      set({ error: errorMessage(error) });
    });
  },
  finishActiveWorkoutSession: async () => {
    const session = get().activeSession;

    if (!session) {
      return null;
    }

    set({ mutating: true, error: null });

    try {
      const finishedAt = Date.now();

      if (session.restTimer?.notificationId) {
        await cancelScheduledNotification(session.restTimer.notificationId).catch(() => undefined);
      }

      const createdSession = await createWorkoutSession({
        workoutId: session.workoutId,
        performedAt: finishedAt,
        durationMs: getElapsedSessionMs(session, finishedAt),
        bodyweightKg: session.bodyweightKg,
        gymId: session.gymId,
        locationName: session.locationName,
        latitude: session.latitude,
        longitude: session.longitude,
        sets: session.sets
          // An untouched warm-up is just a suggestion; only keep the ones done.
          .filter((setEntry) => !setEntry.isWarmup || setEntry.actualReps > 0)
          .sort((a, b) => {
            // Completed sets first, ordered by completion time
            if (a.completedAt !== null && b.completedAt !== null) {
              return a.completedAt - b.completedAt;
            }
            if (a.completedAt !== null) return -1;
            if (b.completedAt !== null) return 1;
            // Incomplete sets keep template order
            return a.sortOrder - b.sortOrder || a.setNumber - b.setNumber;
          })
          .map((setEntry) => ({
            workoutExerciseId: setEntry.workoutExerciseId,
            exerciseName: setEntry.exerciseName,
            setNumber: setEntry.setNumber,
            reps: setEntry.actualReps,
            weightKg: setEntry.actualWeightKg,
            isWarmup: setEntry.isWarmup,
          })),
        exerciseNotes: Object.entries(session.exerciseNotes).flatMap(
          ([workoutExerciseId, note]) => {
            const exerciseName = session.sets.find(
              (setEntry) => setEntry.workoutExerciseId === workoutExerciseId
            )?.exerciseName;
            const trimmed = note.trim();

            return exerciseName && trimmed
              ? [{ workoutExerciseId, exerciseName, note: trimmed }]
              : [];
          }
        ),
      });

      await clearQueuedActiveSession();

      const nextWorkouts = get().workouts.map((w) => {
        if (w.id !== createdSession.workoutId) {
          return w;
        }
        return {
          ...w,
          sessions: [createdSession, ...w.sessions].sort((a, b) => b.performedAt - a.performedAt),
        };
      });

      set({
        workouts: nextWorkouts,
        activeSession: null,
        error: null,
      });
      requestSync();

      return { workoutId: session.workoutId, sessionId: createdSession.id };
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    } finally {
      set({ mutating: false });
    }
  },
  discardActiveWorkoutSession: async () => {
    const session = get().activeSession;

    if (!session) {
      return;
    }

    try {
      if (session.restTimer?.notificationId) {
        await cancelScheduledNotification(session.restTimer.notificationId).catch(() => undefined);
      }

      set({ activeSession: null, error: null });
      await clearQueuedActiveSession();
    } catch (error) {
      set({ error: errorMessage(error) });
      throw error;
    }
  },
}));
