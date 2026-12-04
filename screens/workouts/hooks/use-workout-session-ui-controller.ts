import { useEffect, useMemo, useState } from "react";
import {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { designTokens } from "@/constants/design-system";
import {
  formatWeightInputFromKg,
  parseWeightInputToKg,
  type WeightUnit,
} from "@/lib/weight";
import type { ActiveWorkoutSession } from "@/types/workout";

import { SESSION_HEADER_COMPACT_AFTER_MS } from "../constants";
import { groupActiveSetsByExercise } from "../utils";

const { spacing } = designTokens;

type SessionUiDeps = {
  activeSession: ActiveWorkoutSession | null;
  weightUnit: WeightUnit;
  clearStoreError: () => void;
  startWorkoutSession: (workoutId: string) => Promise<void>;
  startEmptyWorkoutSession: () => Promise<void>;
  setActiveWorkoutBodyweight: (bodyweightKg: number | null) => Promise<void>;
  pauseActiveWorkoutSession: () => Promise<void>;
  resumeActiveWorkoutSession: () => Promise<void>;
};

export function useWorkoutSessionUiController({
  activeSession,
  weightUnit,
  clearStoreError,
  startWorkoutSession,
  startEmptyWorkoutSession,
  setActiveWorkoutBodyweight,
  pauseActiveWorkoutSession,
  resumeActiveWorkoutSession,
}: SessionUiDeps) {
  const [sessionActionError, setSessionActionError] = useState<string | null>(
    null
  );
  const [bodyweightInput, setBodyweightInput] = useState("");
  const [bodyweightError, setBodyweightError] = useState<string | null>(null);
  const [isSessionScreenOpen, setIsSessionScreenOpen] = useState(false);
  const [compactedForStartedAt, setCompactedForStartedAt] = useState<number | null>(null);

  const sessionHeaderCompactProgress = useSharedValue(0);

  const activeWorkoutId = activeSession?.workoutId ?? null;
  const activeBodyweightKg = activeSession?.bodyweightKg ?? null;
  const sessionStartedAt = activeSession?.startedAt ?? null;
  const sessionTotalPausedMs = activeSession?.totalPausedMs ?? 0;
  const sessionIsPaused = activeSession?.isPaused ?? false;
  const sessionPauseStartedAt = activeSession?.pauseStartedAt ?? null;

  const groupedActiveSets = useMemo(
    () => {
      const grouped = groupActiveSetsByExercise(activeSession?.sets ?? []);

      return grouped
        .map((group, index) => ({
          group,
          index,
          isCompleted: group.sets.length > 0 && group.sets.every((setEntry) => setEntry.actualReps > 0),
        }))
        .sort((a, b) => {
          if (a.isCompleted !== b.isCompleted) {
            return a.isCompleted ? 1 : -1;
          }

          if (a.isCompleted && b.isCompleted) {
            // Sort completed exercises by the time their first set was completed
            const aFirstCompleted = Math.min(...a.group.sets.filter((s) => s.completedAt !== null).map((s) => s.completedAt!));
            const bFirstCompleted = Math.min(...b.group.sets.filter((s) => s.completedAt !== null).map((s) => s.completedAt!));
            if (Number.isFinite(aFirstCompleted) && Number.isFinite(bFirstCompleted) && aFirstCompleted !== bFirstCompleted) {
              return aFirstCompleted - bFirstCompleted;
            }
          }

          if (!a.isCompleted && !b.isCompleted) {
            const activeCurrentExerciseId = activeSession?.currentExerciseId;
            const aIsCurrent = a.group.workoutExerciseId === activeCurrentExerciseId;
            const bIsCurrent = b.group.workoutExerciseId === activeCurrentExerciseId;

            if (aIsCurrent !== bIsCurrent) {
              return aIsCurrent ? -1 : 1;
            }
          }

          if (a.group.sortOrder !== b.group.sortOrder) {
            return a.group.sortOrder - b.group.sortOrder;
          }

          return a.index - b.index;
        })
        .map(({ group }) => group);
    },
    [activeSession?.currentExerciseId, activeSession?.sets]
  );

  const completedSetCount = useMemo(
    () =>
      activeSession?.sets.filter((setEntry) => !setEntry.isWarmup && setEntry.actualReps > 0)
        .length ?? 0,
    [activeSession?.sets]
  );

  const totalSessionVolumeKg = useMemo(
    () =>
      activeSession?.sets.reduce(
        (total, setEntry) =>
          setEntry.isWarmup
            ? total
            : total + Math.abs(setEntry.actualWeightKg) * setEntry.actualReps,
        0
      ) ?? 0,
    [activeSession?.sets]
  );

  const sessionHeaderAnimatedStyle = useAnimatedStyle(() => {
    const compactProgress = sessionHeaderCompactProgress.value;

    return {
      paddingTop: spacing.lg + (spacing.sm - spacing.lg) * compactProgress,
      paddingBottom: spacing.lg + (spacing.sm - spacing.lg) * compactProgress,
    };
  });

  const sessionHeaderDetailsAnimatedStyle = useAnimatedStyle(() => {
    const compactProgress = sessionHeaderCompactProgress.value;

    return {
      opacity: 1 - compactProgress,
      maxHeight: 120 * (1 - compactProgress),
      marginTop: spacing.md * (1 - compactProgress),
      transform: [{ translateY: -8 * compactProgress }],
    };
  });

  const shouldCompactSessionHeader =
    isSessionScreenOpen &&
    sessionStartedAt !== null &&
    compactedForStartedAt === sessionStartedAt;

  // One-shot timeout to compact the session header after SESSION_HEADER_COMPACT_AFTER_MS,
  // avoiding a 1Hz state tick in the parent screen controller.
  useEffect(() => {
    if (!isSessionScreenOpen || sessionStartedAt === null) {
      return;
    }

    const pausedDelta =
      sessionIsPaused && sessionPauseStartedAt !== null
        ? Date.now() - sessionPauseStartedAt
        : 0;
    const elapsedMs = Math.max(
      0,
      Date.now() - sessionStartedAt - sessionTotalPausedMs - pausedDelta
    );
    const remainingMs = Math.max(0, SESSION_HEADER_COMPACT_AFTER_MS - elapsedMs);
    if (sessionIsPaused && remainingMs > 0) {
      return;
    }

    const timeoutId = setTimeout(() => {
      setCompactedForStartedAt(sessionStartedAt);
    }, remainingMs);

    return () => {
      clearTimeout(timeoutId);
    };
  }, [
    isSessionScreenOpen,
    sessionIsPaused,
    sessionPauseStartedAt,
    sessionStartedAt,
    sessionTotalPausedMs,
  ]);

  useEffect(() => {
    sessionHeaderCompactProgress.value = withTiming(
      shouldCompactSessionHeader ? 1 : 0,
      {
        duration: 340,
        easing: Easing.linear,
      }
    );
  }, [sessionHeaderCompactProgress, shouldCompactSessionHeader]);

  useEffect(() => {
    if (!activeSession) {
      setIsSessionScreenOpen(false);
    }
  }, [activeSession]);

  useEffect(() => {
    if (!activeWorkoutId) {
      setBodyweightInput("");
      setBodyweightError(null);
      return;
    }

    if (activeBodyweightKg === null) {
      setBodyweightInput("");
      return;
    }

    setBodyweightInput(formatWeightInputFromKg(activeBodyweightKg, weightUnit));
  }, [activeBodyweightKg, activeWorkoutId, weightUnit]);

  async function saveSessionBodyweight() {
    const trimmed = bodyweightInput.trim();

    if (!trimmed) {
      try {
        await setActiveWorkoutBodyweight(null);
        setBodyweightError(null);
      } catch {
        setBodyweightError("Could not clear bodyweight right now.");
      }
      return;
    }

    const parsed = parseWeightInputToKg(trimmed, weightUnit);
    if (parsed === null || parsed <= 0) {
      setBodyweightError("Enter a valid bodyweight above zero.");
      return;
    }

    try {
      await setActiveWorkoutBodyweight(parsed);
      setBodyweightError(null);
    } catch {
      setBodyweightError("Could not save bodyweight right now.");
    }
  }

  async function beginWorkout(workoutId: string) {
    setSessionActionError(null);
    clearStoreError();

    if (activeSession && activeSession.workoutId !== workoutId) {
      setSessionActionError(
        "Finish or discard your active workout session before starting another."
      );
      return;
    }

    try {
      if (!activeSession) {
        await startWorkoutSession(workoutId);
      }

      setIsSessionScreenOpen(true);
    } catch {
      setSessionActionError(
        "Could not start this workout right now. Try again."
      );
    }
  }

  async function beginEmptyWorkout() {
    setSessionActionError(null);
    clearStoreError();

    if (activeSession) {
      setSessionActionError(
        "Finish or discard your active workout session before starting another."
      );
      return;
    }

    try {
      await startEmptyWorkoutSession();
      setIsSessionScreenOpen(true);
    } catch {
      setSessionActionError("Could not start a workout right now. Try again.");
    }
  }

  async function toggleSessionPaused() {
    if (!activeSession) {
      return;
    }

    if (activeSession.isPaused) {
      await resumeActiveWorkoutSession();
      return;
    }

    await pauseActiveWorkoutSession();
  }

  function clearBodyweightError() {
    setBodyweightError((current) => (current ? null : current));
  }

  function openSessionScreen() {
    setIsSessionScreenOpen(true);
  }

  function closeSessionScreen() {
    setIsSessionScreenOpen(false);
  }

  return {
    sessionActionError,
    setSessionActionError,

    bodyweightInput,
    bodyweightError,
    setBodyweightInput,
    saveSessionBodyweight,
    clearBodyweightError,

    isSessionScreenOpen,
    openSessionScreen,
    closeSessionScreen,

    groupedActiveSets,
    completedSetCount,
    totalSessionVolumeKg,
    shouldCompactSessionHeader,
    sessionHeaderAnimatedStyle,
    sessionHeaderDetailsAnimatedStyle,

    beginWorkout,
    beginEmptyWorkout,
    toggleSessionPaused,
  };
}

export type WorkoutSessionUiController = ReturnType<
  typeof useWorkoutSessionUiController
>;
