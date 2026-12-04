import { useFocusEffect, useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useCallback, useMemo, useRef, useState } from "react";
import { useAnimatedStyle } from "react-native-reanimated";

import { useAppTheme } from "@/hooks/use-app-theme";
import {
  applyGymTemplatesToWorkouts,
  getEffectiveWeightUnit,
} from "@/lib/gyms";
import {
  formatWeightFromKg,
  getDefaultWeeklyIncrementKg,
} from "@/lib/weight";
import {
  getActiveWeekStreak,
  getWeekRuns,
  getWeekStartTimestamp,
} from "@/lib/streaks";
import { QUICK_WORKOUT_ID } from "@/constants/workout";
import { getCurrentLevel } from "@/screens/workout-summary/summary-data";
import { useAppStore } from "@/store/use-app-store";
import type { RootStackParamList } from "@/types/navigation";

import { useSessionExerciseExtrasController } from "./use-session-exercise-extras-controller";
import { useWorkoutSessionSetActionsController } from "./use-workout-session-set-actions-controller";
import { useWorkoutSessionUiController } from "./use-workout-session-ui-controller";

export function useWorkoutsScreenController() {
  const theme = useAppTheme();
  const navigation =
    useNavigation<NativeStackNavigationProp<RootStackParamList>>();

  const workouts = useAppStore((state) => state.workouts);
  const gyms = useAppStore((state) => state.gyms);
  const selectedGymId = useAppStore((state) => state.selectedGymId);
  const gymSelectionMode = useAppStore((state) => state.gymSelectionMode);
  const gymDetectionStatus = useAppStore((state) => state.gymDetectionStatus);
  const detectedCoords = useAppStore((state) => state.detectedCoords);
  const detectedDistanceMeters = useAppStore((state) => state.detectedDistanceMeters);
  const settings = useAppStore((state) => state.settings);
  const mutating = useAppStore((state) => state.mutating);
  const error = useAppStore((state) => state.error);
  const activeSession = useAppStore((state) => state.activeSession);

  const clearError = useAppStore((state) => state.clearError);
  const selectGym = useAppStore((state) => state.selectGym);
  const detectCurrentGym = useAppStore((state) => state.detectCurrentGym);
  const applyWeeklyOverload = useAppStore((state) => state.applyWeeklyOverload);
  const archiveWorkout = useAppStore((state) => state.archiveWorkout);

  const startWorkoutSession = useAppStore((state) => state.startWorkoutSession);
  const startEmptyWorkoutSession = useAppStore((state) => state.startEmptyWorkoutSession);
  const addActiveSessionExercise = useAppStore((state) => state.addActiveSessionExercise);
  const addWarmupSet = useAppStore((state) => state.addWarmupSet);
  const removeWarmupSet = useAppStore((state) => state.removeWarmupSet);
  const setActiveSessionExerciseNote = useAppStore(
    (state) => state.setActiveSessionExerciseNote
  );
  const setActiveWorkoutBodyweight = useAppStore(
    (state) => state.setActiveWorkoutBodyweight
  );
  const pauseActiveWorkoutSession = useAppStore(
    (state) => state.pauseActiveWorkoutSession
  );
  const resumeActiveWorkoutSession = useAppStore(
    (state) => state.resumeActiveWorkoutSession
  );
  const decrementOrCompleteSessionSet = useAppStore(
    (state) => state.decrementOrCompleteSessionSet
  );
  const completeOrSetSessionSetReps = useAppStore(
    (state) => state.completeOrSetSessionSetReps
  );
  const setSessionSetCustomValues = useAppStore(
    (state) => state.setSessionSetCustomValues
  );
  const updateActiveSessionExerciseTargets = useAppStore(
    (state) => state.updateActiveSessionExerciseTargets
  );
  const finishActiveWorkoutSession = useAppStore(
    (state) => state.finishActiveWorkoutSession
  );
  const discardActiveWorkoutSession = useAppStore(
    (state) => state.discardActiveWorkoutSession
  );
  const editWorkout = useAppStore((state) => state.editWorkout);

  const [showAllForGymId, setShowAllForGymId] = useState<string | null>(null);
  const [currentWeekStart, setCurrentWeekStart] = useState(() =>
    getWeekStartTimestamp(Date.now())
  );
  const lastAutoDetectAtRef = useRef(0);

  const activeGym = useMemo(() => {
    const targetId = activeSession ? activeSession.gymId : selectedGymId;
    if (!targetId) {
      return null;
    }
    return gyms.find((gym) => gym.id === targetId) ?? null;
  }, [activeSession, gyms, selectedGymId]);

  const showAllGymTemplates =
    activeGym !== null && showAllForGymId === activeGym.id;

  const setShowAllGymTemplates = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      if (!activeGym) {
        setShowAllForGymId(null);
        return;
      }
      setShowAllForGymId((currentId) => {
        const currentValue = currentId === activeGym.id;
        const resolved = typeof next === "function" ? next(currentValue) : next;
        return resolved ? activeGym.id : null;
      });
    },
    [activeGym]
  );

  const effectiveWeightUnit = useMemo(
    () => getEffectiveWeightUnit(settings.weightUnit, activeGym),
    [activeGym, settings.weightUnit]
  );

  // Silently auto-detect nearest gym when entering Workouts screen (non-blocking).
  // Reads activeSession from store imperatively so set completions never re-trigger GPS.
  useFocusEffect(
    useCallback(() => {
      const nextWeekStart = getWeekStartTimestamp(Date.now());
      setCurrentWeekStart((prev) => (prev === nextWeekStart ? prev : nextWeekStart));

      if (gymSelectionMode !== "auto") {
        return;
      }
      const hasGpsGym = gyms.some(
        (gym) => gym.latitude !== null && gym.longitude !== null
      );
      if (!hasGpsGym) {
        return;
      }
      const now = Date.now();
      if (now - lastAutoDetectAtRef.current < 5 * 60_000) {
        return;
      }
      lastAutoDetectAtRef.current = now;
      void detectCurrentGym({
        requestPermission: false,
        attachToActiveSession: Boolean(useAppStore.getState().activeSession),
      });
    }, [detectCurrentGym, gymSelectionMode, gyms])
  );

  const activeWorkouts = useMemo(
    () =>
      workouts.filter(
        (workout) => workout.archivedAt === null && workout.id !== QUICK_WORKOUT_ID
      ),
    [workouts]
  );

  const defaultOverload = useMemo(
    () =>
      formatWeightFromKg(
        getDefaultWeeklyIncrementKg(effectiveWeightUnit),
        effectiveWeightUnit
      ),
    [effectiveWeightUnit]
  );

  const sessionUi = useWorkoutSessionUiController({
    activeSession,
    weightUnit: effectiveWeightUnit,
    clearStoreError: clearError,
    startWorkoutSession,
    startEmptyWorkoutSession,
    setActiveWorkoutBodyweight,
    pauseActiveWorkoutSession,
    resumeActiveWorkoutSession,
  });

  const sessionSetActions = useWorkoutSessionSetActionsController({
    activeSession,
    workouts,
    weightUnit: effectiveWeightUnit,
    setSessionActionError: sessionUi.setSessionActionError,
    closeSessionScreen: sessionUi.closeSessionScreen,
    onSessionFinished: (result) => navigation.navigate("WorkoutSummary", result),
    decrementOrCompleteSessionSet,
    completeOrSetSessionSetReps,
    setSessionSetCustomValues,
    updateActiveSessionExerciseTargets,
    editWorkout,
    finishActiveWorkoutSession,
    discardActiveWorkoutSession,
  });

  const sessionExerciseExtras = useSessionExerciseExtrasController({
    activeSession,
    workouts,
    weightUnit: effectiveWeightUnit,
    setSessionActionError: sessionUi.setSessionActionError,
    addActiveSessionExercise,
    addWarmupSet,
    removeWarmupSet,
    setActiveSessionExerciseNote,
  });

  const isQuickSession = activeSession?.workoutId === QUICK_WORKOUT_ID;

  const sessionDateFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      }),
    []
  );

  // All workouts, archived included: retiring a template shouldn't cost XP.
  const level = useMemo(() => getCurrentLevel(workouts), [workouts]);
  const weekStreak = useMemo(
    () =>
      getActiveWeekStreak(
        getWeekRuns(
          workouts.flatMap((workout) => workout.sessions.map((session) => session.performedAt)),
          currentWeekStart
        )
      ),
    [currentWeekStart, workouts]
  );

  const compactHero = activeWorkouts.length > 0;
  const moveTrackerCardToBottom = activeWorkouts.length > 1;

  const lastCompletedWorkout = useMemo(() => {
    let latest: { workoutId: string; name: string; performedAt: number } | null = null;

    activeWorkouts.forEach((workout) => {
      workout.sessions.forEach((session) => {
        if (!latest || session.performedAt > latest.performedAt) {
          latest = { workoutId: workout.id, name: workout.name, performedAt: session.performedAt };
        }
      });
    });

    return latest as { workoutId: string; name: string; performedAt: number } | null;
  }, [activeWorkouts]);

  const nextScheduledWorkout = useMemo(() => {
    if (!lastCompletedWorkout || activeWorkouts.length < 2) {
      return null;
    }

    const lastWorkoutIndex = activeWorkouts.findIndex(
      (workout) => workout.id === lastCompletedWorkout.workoutId
    );

    if (lastWorkoutIndex < 0) {
      return null;
    }

    return activeWorkouts[(lastWorkoutIndex + 1) % activeWorkouts.length] ?? null;
  }, [activeWorkouts, lastCompletedWorkout]);

  const baseOrderedWorkouts = useMemo(() => {
    const nextWorkoutId = nextScheduledWorkout?.id ?? null;
    const previousWorkoutId = lastCompletedWorkout?.workoutId ?? null;

    if (!nextWorkoutId || !previousWorkoutId || nextWorkoutId === previousWorkoutId) {
      return activeWorkouts;
    }

    const nextWorkout = activeWorkouts.find((workout) => workout.id === nextWorkoutId) ?? null;
    const previousWorkout =
      activeWorkouts.find((workout) => workout.id === previousWorkoutId) ?? null;

    if (!nextWorkout || !previousWorkout) {
      return activeWorkouts;
    }

    return [
      nextWorkout,
      ...activeWorkouts.filter(
        (workout) => workout.id !== nextWorkoutId && workout.id !== previousWorkoutId
      ),
      previousWorkout,
    ];
  }, [activeWorkouts, lastCompletedWorkout, nextScheduledWorkout]);

  const gymTemplatesView = useMemo(
    () =>
      applyGymTemplatesToWorkouts(
        baseOrderedWorkouts,
        activeGym,
        showAllGymTemplates
      ),
    [activeGym, baseOrderedWorkouts, showAllGymTemplates]
  );

  const openGymsManager = useCallback(() => {
    navigation.navigate("Gyms");
  }, [navigation]);

  const handleDetectCurrentGym = useCallback(
    () =>
      detectCurrentGym({
        requestPermission: true,
        force: true,
        attachToActiveSession: Boolean(activeSession),
      }),
    [activeSession, detectCurrentGym]
  );

  async function beginWorkout(workoutId: string) {
    await sessionUi.beginWorkout(workoutId);
  }

  return {
    theme,
    workouts: activeWorkouts,
    gyms,
    activeGym,
    gymSelectionMode,
    gymDetectionStatus,
    detectedCoords,
    detectedDistanceMeters,
    selectGym,
    handleDetectCurrentGym,
    openGymsManager,
    settings,
    effectiveWeightUnit,
    mutating,
    error,
    activeSession,
    sessionDateFormatter,
    defaultOverload,
    level,
    weekStreak,

    ...sessionUi,
    beginWorkout,

    ...sessionSetActions,
    ...sessionExerciseExtras,
    isQuickSession,
    compactHero,
    moveTrackerCardToBottom,
    orderedWorkouts: gymTemplatesView.workouts,
    gymTemplateIdSet: gymTemplatesView.gymTemplateIdSet,
    hiddenGymTemplateCount: gymTemplatesView.hiddenCount,
    isGymTemplateFiltering: gymTemplatesView.isFiltering,
    showAllGymTemplates,
    setShowAllGymTemplates,
    lastCompletedWorkout,
    nextScheduledWorkout,

    applyWeeklyOverload,
    archiveWorkout,
  };
}

export type WorkoutsScreenController = ReturnType<
  typeof useWorkoutsScreenController
>;
export type AnimatedViewStyle = ReturnType<typeof useAnimatedStyle>;
