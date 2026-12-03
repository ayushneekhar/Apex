import { useEffect, useMemo, useState } from "react";

import { EXERCISE_LIBRARY } from "@/constants/exercise-library";
import { QUICK_WORKOUT_ID } from "@/constants/workout";

import {
  triggerLightImpactHaptic,
  triggerLongPressHaptic,
  triggerSuccessHaptic,
} from "@/lib/haptics";
import {
  formatWeightInputFromKg,
  parseWeightInputToKg,
  type WeightUnit,
} from "@/lib/weight";
import type {
  ActiveRestTimer,
  ActiveWorkoutSession,
  ActiveWorkoutSet,
  NewWorkoutExerciseInput,
  Workout,
} from "@/types/workout";

import type { CustomSetEditMode, CustomWeightApplyScope } from "../types";

type SessionSetActionsDeps = {
  activeSession: ActiveWorkoutSession | null;
  workouts: Workout[];
  weightUnit: WeightUnit;
  now: number;
  setSessionActionError: (value: string | null) => void;
  closeSessionScreen: () => void;
  onSessionFinished: (result: { workoutId: string; sessionId: string }) => void;
  decrementOrCompleteSessionSet: (
    setId: string
  ) => Promise<{
    shouldStartRest: boolean;
    restSet: ActiveWorkoutSet | null;
  }>;
  setSessionSetCustomValues: (
    setId: string,
    reps: number,
    weightKg: number,
    weightScope?: CustomWeightApplyScope
  ) => Promise<void>;
  updateActiveSessionExerciseTargets: (
    workoutExerciseId: string,
    sets: number,
    reps: number,
    exerciseName?: string
  ) => Promise<void>;
  editWorkout: (input: {
    id: string;
    name: string;
    templateOrder: number;
    exercises: NewWorkoutExerciseInput[];
  }) => Promise<void>;
  finishActiveWorkoutSession: () => Promise<{ workoutId: string; sessionId: string } | null>;
  discardActiveWorkoutSession: () => Promise<void>;
};

type CustomSetSaveResult =
  | {
      error: string;
    }
  | {
      reps: number;
      weightKg: number;
    };

function getRestRemainingMs(
  activeRestTimer: ActiveRestTimer | null,
  now: number
) {
  if (!activeRestTimer) {
    return 0;
  }

  return Math.max(0, activeRestTimer.endsAt - now);
}

function getRestProgress(
  activeRestTimer: ActiveRestTimer | null,
  restRemainingMs: number
) {
  if (!activeRestTimer || activeRestTimer.durationMs <= 0) {
    return 0;
  }

  return Math.min(
    1,
    Math.max(
      0,
      (activeRestTimer.durationMs - restRemainingMs) /
        activeRestTimer.durationMs
    )
  );
}

function getRestOvertimeMs(
  activeRestTimer: ActiveRestTimer | null,
  now: number
) {
  if (!activeRestTimer) {
    return 0;
  }

  return Math.max(0, now - activeRestTimer.endsAt);
}

function resolveCustomSetValues({
  setEntry,
  editMode,
  repsInput,
  weightInput,
  weightUnit,
}: {
  setEntry: ActiveWorkoutSet;
  editMode: CustomSetEditMode;
  repsInput: string;
  weightInput: string;
  weightUnit: WeightUnit;
}): CustomSetSaveResult {
  if (editMode === "reps") {
    const parsedReps = Number.parseInt(repsInput.trim(), 10);

    if (!Number.isFinite(parsedReps) || parsedReps < 0) {
      return { error: "Reps must be zero or above." };
    }

    return {
      reps: parsedReps,
      weightKg: setEntry.actualWeightKg,
    };
  }

  const parsedWeightKg = parseWeightInputToKg(weightInput.trim(), weightUnit);

  if (parsedWeightKg === null) {
    return { error: "Weight is invalid. Use a valid number." };
  }

  return {
    reps: setEntry.actualReps,
    weightKg: parsedWeightKg,
  };
}

export function useWorkoutSessionSetActionsController({
  activeSession,
  workouts,
  weightUnit,
  now,
  setSessionActionError,
  closeSessionScreen,
  onSessionFinished,
  decrementOrCompleteSessionSet,
  setSessionSetCustomValues,
  updateActiveSessionExerciseTargets,
  editWorkout,
  finishActiveWorkoutSession,
  discardActiveWorkoutSession,
}: SessionSetActionsDeps) {
  const [customSetId, setCustomSetId] = useState<string | null>(null);
  const [customSetEditMode, setCustomSetEditMode] =
    useState<CustomSetEditMode>("reps");
  const [customSetRepsInput, setCustomSetRepsInput] = useState("");
  const [customSetWeightInput, setCustomSetWeightInput] = useState("");
  const [customSetError, setCustomSetError] = useState<string | null>(null);
  const [customWeightApplyScope, setCustomWeightApplyScope] =
    useState<CustomWeightApplyScope>("current");
  const [exerciseEditorExerciseId, setExerciseEditorExerciseId] = useState<string | null>(null);
  const [exerciseEditorNameInput, setExerciseEditorNameInput] = useState("");
  const [exerciseEditorSetsInput, setExerciseEditorSetsInput] = useState("");
  const [exerciseEditorRepsInput, setExerciseEditorRepsInput] = useState("");
  const [exerciseEditorError, setExerciseEditorError] = useState<string | null>(null);
  const [isDiscardSessionModalOpen, setIsDiscardSessionModalOpen] =
    useState(false);

  const [isScrubbingSetReps, setIsScrubbingSetReps] = useState(false);

  const customSetEntry = useMemo(
    () =>
      activeSession?.sets.find((setEntry) => setEntry.id === customSetId) ??
      null,
    [activeSession?.sets, customSetId]
  );
  const exerciseEditorSets = useMemo(
    () =>
      activeSession?.sets
        .filter(
          (setEntry) =>
            setEntry.workoutExerciseId === exerciseEditorExerciseId && !setEntry.isWarmup
        )
        .sort((a, b) => a.setNumber - b.setNumber) ?? [],
    [activeSession?.sets, exerciseEditorExerciseId]
  );
  const exerciseEditorWorkout = useMemo(
    () =>
      activeSession
        ? workouts.find((workout) => workout.id === activeSession.workoutId) ?? null
        : null,
    [activeSession, workouts]
  );
  // Exercises added mid-session (or in a quick workout) have no template row to update.
  // Matched by id or name, the same way saving to the template finds the exercise.
  const exerciseEditorInTemplate = useMemo(() => {
    const selectedName = exerciseEditorSets[0]?.exerciseName.trim().toLowerCase() ?? "";

    return (
      exerciseEditorWorkout?.exercises.some(
        (exercise) =>
          exercise.id === exerciseEditorExerciseId ||
          exercise.name.trim().toLowerCase() === selectedName
      ) ?? false
    );
  }, [exerciseEditorExerciseId, exerciseEditorSets, exerciseEditorWorkout]);
  const exerciseEditorFilteredLibrary = useMemo(() => {
    const query = exerciseEditorNameInput.trim().toLowerCase();

    if (!query) {
      return EXERCISE_LIBRARY;
    }

    return EXERCISE_LIBRARY.filter((exerciseName) =>
      exerciseName.toLowerCase().includes(query)
    );
  }, [exerciseEditorNameInput]);
  const activeRestTimer = activeSession?.restTimer ?? null;

  const restRemainingMs = useMemo(
    () => getRestRemainingMs(activeRestTimer, now),
    [activeRestTimer, now]
  );
  const restProgress = useMemo(
    () => getRestProgress(activeRestTimer, restRemainingMs),
    [activeRestTimer, restRemainingMs]
  );
  const restOvertimeMs = useMemo(
    () => getRestOvertimeMs(activeRestTimer, now),
    [activeRestTimer, now]
  );
  const restIsComplete = activeRestTimer !== null && restRemainingMs === 0;

  useEffect(() => {
    if (!activeSession) {
      closeCustomSetModal();
      closeExerciseEditor();
      setIsDiscardSessionModalOpen(false);
    }
  }, [activeSession]);

  function openCustomSetModal(
    setEntry: ActiveWorkoutSet,
    mode: CustomSetEditMode
  ) {
    setCustomSetId(setEntry.id);
    setCustomSetEditMode(mode);
    setCustomSetRepsInput(String(setEntry.actualReps));
    setCustomSetWeightInput(
      formatWeightInputFromKg(setEntry.actualWeightKg, weightUnit)
    );
    setCustomSetError(null);
    setCustomWeightApplyScope("current");
  }

  function closeCustomSetModal() {
    setCustomSetId(null);
    setCustomSetEditMode("reps");
    setCustomSetRepsInput("");
    setCustomSetWeightInput("");
    setCustomSetError(null);
    setCustomWeightApplyScope("current");
  }

  function openExerciseEditor(workoutExerciseId: string) {
    const selectedSets = activeSession?.sets
      .filter(
        (setEntry) => setEntry.workoutExerciseId === workoutExerciseId && !setEntry.isWarmup
      )
      .sort((a, b) => a.setNumber - b.setNumber);

    if (!selectedSets || selectedSets.length === 0) {
      return;
    }

    setExerciseEditorExerciseId(workoutExerciseId);
    setExerciseEditorNameInput(selectedSets[0]?.exerciseName ?? "");
    setExerciseEditorSetsInput(String(selectedSets.length));
    setExerciseEditorRepsInput(String(selectedSets[0]?.targetReps ?? 0));
    setExerciseEditorError(null);
  }

  function closeExerciseEditor() {
    setExerciseEditorExerciseId(null);
    setExerciseEditorNameInput("");
    setExerciseEditorSetsInput("");
    setExerciseEditorRepsInput("");
    setExerciseEditorError(null);
  }

  async function saveCustomSetValues() {
    if (!customSetId || !customSetEntry) {
      return;
    }

    const resolvedValues = resolveCustomSetValues({
      setEntry: customSetEntry,
      editMode: customSetEditMode,
      repsInput: customSetRepsInput,
      weightInput: customSetWeightInput,
      weightUnit,
    });

    if ("error" in resolvedValues) {
      setCustomSetError(resolvedValues.error);
      return;
    }

    try {
      await setSessionSetCustomValues(
        customSetId,
        resolvedValues.reps,
        resolvedValues.weightKg,
        customSetEditMode === "weight" ? customWeightApplyScope : "current"
      );
      closeCustomSetModal();
    } catch {
      setCustomSetError("Could not save set values. Try again.");
    }
  }

  async function saveExerciseEditorValues(scope: "session" | "template") {
    if (!exerciseEditorExerciseId || exerciseEditorSets.length === 0) {
      return;
    }

    const parsedSets = Number.parseInt(exerciseEditorSetsInput.trim(), 10);
    const parsedReps = Number.parseInt(exerciseEditorRepsInput.trim(), 10);
    const normalizedExerciseName = exerciseEditorNameInput.trim();

    if (!normalizedExerciseName) {
      setExerciseEditorError("Exercise name is required.");
      return;
    }

    if (!Number.isFinite(parsedSets) || parsedSets < 1) {
      setExerciseEditorError("Sets must be 1 or greater.");
      return;
    }

    if (!Number.isFinite(parsedReps) || parsedReps < 1) {
      setExerciseEditorError("Reps must be 1 or greater.");
      return;
    }

    const completedSetCount = exerciseEditorSets.filter(
      (setEntry) => setEntry.actualReps > 0
    ).length;

    if (parsedSets < completedSetCount) {
      setExerciseEditorError(
        `Sets cannot be lower than ${completedSetCount} because completed sets would be lost.`
      );
      return;
    }

    try {
      await updateActiveSessionExerciseTargets(
        exerciseEditorExerciseId,
        parsedSets,
        parsedReps,
        normalizedExerciseName
      );
    } catch (error) {
      if (error instanceof Error && error.message) {
        setExerciseEditorError(error.message);
        return;
      }

      setExerciseEditorError("Could not save exercise changes. Try again.");
      return;
    }

    if (scope === "template") {
      try {
        if (!exerciseEditorWorkout) {
          throw new Error("Workout not found.");
        }

        const selectedExerciseName = exerciseEditorSets[0]?.exerciseName.trim().toLowerCase() ?? "";
        const orderedExercises = exerciseEditorWorkout.exercises
          .slice()
          .sort((a, b) => a.sortOrder - b.sortOrder);

        await editWorkout({
          id: exerciseEditorWorkout.id,
          name: exerciseEditorWorkout.name,
          templateOrder: exerciseEditorWorkout.templateOrder,
          exercises: orderedExercises.map((exercise, index, exercises) => {
            const isSelectedExercise =
              exercise.id === exerciseEditorExerciseId ||
              exercise.name.trim().toLowerCase() === selectedExerciseName;

            return {
              name: isSelectedExercise ? normalizedExerciseName : exercise.name,
              sets: isSelectedExercise ? parsedSets : exercise.sets,
              reps: isSelectedExercise ? parsedReps : exercise.reps,
              restSeconds: exercise.restSeconds,
              startWeightKg: exercise.startWeightKg,
              overloadIncrementKg: exercise.overloadIncrementKg,
              supersetWithNext:
                index < exercises.length - 1 &&
                exercise.supersetExerciseId === exercises[index + 1]?.id,
            };
          }),
        });
      } catch (error) {
        const errorMessage =
          error instanceof Error && error.message
            ? error.message
            : "Could not save the template.";

        setExerciseEditorError(`Saved for this workout only. ${errorMessage}`);
        return;
      }
    }

    closeExerciseEditor();
  }

  async function handleSetPress(setEntry: ActiveWorkoutSet) {
    try {
      const result = await decrementOrCompleteSessionSet(setEntry.id);
      setSessionActionError(null);

      if (result.shouldStartRest && result.restSet) {
        triggerSuccessHaptic();
        return;
      }
    } catch {
      setSessionActionError("Could not update this set right now.");
    }
  }

  function handleSetWeightPress(setEntry: ActiveWorkoutSet) {
    triggerLightImpactHaptic();
    openCustomSetModal(setEntry, "weight");
  }

  function handleSetLongPress(setEntry: ActiveWorkoutSet) {
    triggerLongPressHaptic();
    openCustomSetModal(setEntry, "reps");
  }

  function handleSetRepScrubStart() {
    triggerLongPressHaptic();
    setIsScrubbingSetReps(true);
  }

  function handleSetRepScrubCancel() {
    setIsScrubbingSetReps(false);
  }

  async function handleSetRepScrubCommit(
    setEntry: ActiveWorkoutSet,
    reps: number
  ) {
    setIsScrubbingSetReps(false);

    if (reps === setEntry.actualReps) {
      return;
    }

    try {
      // Completing a pending set goes through the tap path first so it
      // advances the current exercise and starts rest exactly like a tap.
      if (setEntry.actualReps === 0 && reps > 0) {
        const result = await decrementOrCompleteSessionSet(setEntry.id);

        if (result.shouldStartRest && result.restSet) {
          triggerSuccessHaptic();
        }

        if (reps === setEntry.targetReps) {
          setSessionActionError(null);
          return;
        }
      }

      await setSessionSetCustomValues(setEntry.id, reps, setEntry.actualWeightKg);
      setSessionActionError(null);
    } catch {
      setSessionActionError("Could not update this set right now.");
    }
  }

  function openDiscardSessionModal() {
    setSessionActionError(null);
    setIsDiscardSessionModalOpen(true);
  }

  function closeDiscardSessionModal() {
    setIsDiscardSessionModalOpen(false);
  }

  async function handleDiscardSession() {
    try {
      await discardActiveWorkoutSession();
      closeSessionScreen();
      setIsDiscardSessionModalOpen(false);
    } catch {
      setSessionActionError("Could not discard the current session.");
    }
  }

  async function handleFinishSession() {
    const hasLoggedSet =
      activeSession?.sets.some((setEntry) => !setEntry.isWarmup && setEntry.actualReps > 0) ??
      false;

    // A template session is a plan worth recording even if skipped; an empty quick one isn't.
    if (activeSession?.workoutId === QUICK_WORKOUT_ID && !hasLoggedSet) {
      setSessionActionError("Log at least one set before finishing, or delete this workout.");
      return;
    }

    try {
      const result = await finishActiveWorkoutSession();
      closeSessionScreen();

      if (result) {
        onSessionFinished(result);
      }
    } catch {
      setSessionActionError("Could not save this workout session.");
    }
  }

  function clearCustomSetError() {
    setCustomSetError((current) => (current ? null : current));
  }

  function clearExerciseEditorError() {
    setExerciseEditorError((current) => (current ? null : current));
  }

  return {
    activeRestTimer,
    restRemainingMs,
    restProgress,
    restOvertimeMs,
    restIsComplete,

    handleSetPress,
    handleSetWeightPress,
    handleSetLongPress,
    isScrubbingSetReps,
    handleSetRepScrubStart,
    handleSetRepScrubCancel,
    handleSetRepScrubCommit,

    customSetId,
    customSetEntry,
    customSetEditMode,
    customSetRepsInput,
    customSetWeightInput,
    customSetError,
    customWeightApplyScope,
    setCustomSetRepsInput,
    setCustomSetWeightInput,
    setCustomWeightApplyScope,
    saveCustomSetValues,
    closeCustomSetModal,
    clearCustomSetError,

    exerciseEditorExerciseId,
    exerciseEditorSets,
    exerciseEditorNameInput,
    exerciseEditorFilteredLibrary,
    exerciseEditorInTemplate,
    exerciseEditorSetsInput,
    exerciseEditorRepsInput,
    exerciseEditorError,
    setExerciseEditorNameInput,
    setExerciseEditorSetsInput,
    setExerciseEditorRepsInput,
    openExerciseEditor,
    closeExerciseEditor,
    saveExerciseEditorValues,
    clearExerciseEditorError,

    isDiscardSessionModalOpen,
    openDiscardSessionModal,
    closeDiscardSessionModal,
    handleDiscardSession,
    handleFinishSession,
  };
}

export type WorkoutSessionSetActionsController = ReturnType<
  typeof useWorkoutSessionSetActionsController
>;
