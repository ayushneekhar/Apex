import { useMemo, useState } from "react";

import { EXERCISE_LIBRARY } from "@/constants/exercise-library";
import {
  DEFAULT_REST_SECONDS,
  MAX_REST_SECONDS,
  MIN_REST_SECONDS,
} from "@/constants/workout";
import {
  formatWeightFromKg,
  formatWeightInputFromKg,
  getDefaultWeeklyIncrementKg,
  parseWeightInputToKg,
  type WeightUnit,
} from "@/lib/weight";
import type { NewWorkoutExerciseInput, Workout } from "@/types/workout";

import type { ExerciseDraft } from "../types";
import {
  clampRestSeconds,
  createExerciseDraft,
  parseRestSecondsInput,
} from "../utils";

type BuilderDeps = {
  weightUnit: WeightUnit;
  workoutCount: number;
  clearStoreError: () => void;
  addWorkout: (input: {
    name: string;
    templateOrder: number;
    exercises: NewWorkoutExerciseInput[];
  }) => Promise<void>;
  editWorkout: (input: {
    id: string;
    name: string;
    templateOrder: number;
    exercises: NewWorkoutExerciseInput[];
  }) => Promise<void>;
};

function sanitizeSupersetDrafts(drafts: ExerciseDraft[]): ExerciseDraft[] {
  return drafts.map((draft, index) => {
    const isLast = index === drafts.length - 1;
    const previousLinksToCurrent = index > 0 && drafts[index - 1]?.supersetWithNext;

    if (isLast || previousLinksToCurrent) {
      if (!draft.supersetWithNext) {
        return draft;
      }

      return {
        ...draft,
        supersetWithNext: false,
      };
    }

    return draft;
  });
}

export function useWorkoutBuilderController({
  weightUnit,
  workoutCount,
  clearStoreError,
  addWorkout,
  editWorkout,
}: BuilderDeps) {
  const [isComposerOpen, setIsComposerOpen] = useState(false);
  const [workoutName, setWorkoutName] = useState("");
  const [workoutOrder, setWorkoutOrder] = useState(String(workoutCount + 1));
  const [editingWorkoutId, setEditingWorkoutId] = useState<string | null>(null);
  const [customExerciseName, setCustomExerciseName] = useState("");
  const [exerciseDrafts, setExerciseDrafts] = useState<ExerciseDraft[]>([]);
  const [formError, setFormError] = useState<string | null>(null);

  const selectedExercises = useMemo(
    () => new Set(exerciseDrafts.map((draft) => draft.name.toLowerCase())),
    [exerciseDrafts]
  );

  const filteredExerciseLibrary = useMemo(() => {
    const query = customExerciseName.trim().toLowerCase();

    if (!query) {
      return EXERCISE_LIBRARY;
    }

    return EXERCISE_LIBRARY.filter((exerciseName) =>
      exerciseName.toLowerCase().includes(query)
    );
  }, [customExerciseName]);

  const defaultOverload = useMemo(
    () =>
      formatWeightFromKg(getDefaultWeeklyIncrementKg(weightUnit), weightUnit),
    [weightUnit]
  );

  function openComposer() {
    setIsComposerOpen(true);
    setWorkoutName("");
    setWorkoutOrder(String(workoutCount + 1));
    setEditingWorkoutId(null);
    setCustomExerciseName("");
    setExerciseDrafts([]);
    setFormError(null);
    clearStoreError();
  }

  function openComposerForEdit(workout: Workout) {
    setWorkoutName(workout.name);
    setWorkoutOrder(String(workout.templateOrder));
    setEditingWorkoutId(workout.id);
    setExerciseDrafts(
      [...workout.exercises]
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((exercise, index, exercises) => ({
          id: createExerciseDraft(exercise.name).id,
          existingExerciseId: exercise.id,
          name: exercise.name,
          sets: String(exercise.sets),
          reps: String(exercise.reps),
          restSeconds: String(exercise.restSeconds),
          startWeight: formatWeightInputFromKg(
            exercise.startWeightKg,
            weightUnit
          ),
          overload: formatWeightInputFromKg(
            exercise.overloadIncrementKg,
            weightUnit
          ),
          supersetWithNext:
            index < exercises.length - 1 &&
            exercise.supersetExerciseId === exercises[index + 1]?.id,
          source: exercise.source,
          agentName: exercise.agentName,
          agentModifiedAt: exercise.agentModifiedAt,
        }))
    );
    setCustomExerciseName("");
    setIsComposerOpen(true);
    setFormError(null);
    clearStoreError();
  }

  function closeComposer() {
    setIsComposerOpen(false);
    setWorkoutName("");
    setWorkoutOrder(String(workoutCount + 1));
    setEditingWorkoutId(null);
    setCustomExerciseName("");
    setExerciseDrafts([]);
    setFormError(null);
  }

  function addExerciseToDraft(name: string) {
    const normalized = name.trim();
    if (!normalized) {
      return;
    }

    setExerciseDrafts((current) => {
      if (
        current.some(
          (item) => item.name.toLowerCase() === normalized.toLowerCase()
        )
      ) {
        return current;
      }

      return [...current, createExerciseDraft(normalized)];
    });
  }

  function addCustomExercise() {
    addExerciseToDraft(customExerciseName);
    setCustomExerciseName("");
  }

  function removeExerciseDraft(id: string) {
    setExerciseDrafts((current) =>
      sanitizeSupersetDrafts(current.filter((item) => item.id !== id))
    );
  }

  function updateExerciseDraft(id: string, patch: Record<string, string>) {
    setExerciseDrafts((current) =>
      current.map((item) => (item.id === id ? { ...item, ...patch } : item))
    );
  }

  function moveExerciseDraft(id: string, direction: "up" | "down") {
    setExerciseDrafts((current) => {
      const index = current.findIndex((item) => item.id === id);
      if (index < 0) {
        return current;
      }

      const targetIndex = direction === "up" ? index - 1 : index + 1;
      if (targetIndex < 0 || targetIndex >= current.length) {
        return current;
      }

      const nextDrafts = [...current];
      const [draft] = nextDrafts.splice(index, 1);
      nextDrafts.splice(targetIndex, 0, draft);
      return sanitizeSupersetDrafts(nextDrafts);
    });
  }

  function toggleDraftSupersetWithNext(id: string) {
    setExerciseDrafts((current) => {
      const index = current.findIndex((item) => item.id === id);
      if (index < 0 || index === current.length - 1) {
        return current;
      }

      const enabled = !current[index]?.supersetWithNext;

      return sanitizeSupersetDrafts(
        current.map((item, itemIndex) => {
          if (itemIndex === index) {
            return {
              ...item,
              supersetWithNext: enabled,
            };
          }

          if (enabled && (itemIndex === index - 1 || itemIndex === index + 1)) {
            return {
              ...item,
              supersetWithNext: false,
            };
          }

          return item;
        })
      );
    });
  }

  function adjustDraftRestSeconds(id: string, delta: number) {
    setExerciseDrafts((current) =>
      current.map((item) => {
        if (item.id !== id) {
          return item;
        }

        const parsed = parseRestSecondsInput(item.restSeconds);
        const baseline =
          parsed === null ? DEFAULT_REST_SECONDS : clampRestSeconds(parsed);
        const nextRestSeconds = clampRestSeconds(baseline + delta);

        return {
          ...item,
          restSeconds: String(nextRestSeconds),
        };
      })
    );
  }

  async function submitWorkout() {
    const trimmedWorkoutName = workoutName.trim();

    if (!trimmedWorkoutName) {
      setFormError("Give this workout a name before saving.");
      return false;
    }

    const parsedOrder = Number.parseInt(workoutOrder.trim(), 10);

    if (!Number.isFinite(parsedOrder) || parsedOrder < 1) {
      setFormError("Workout order must be 1 or greater.");
      return false;
    }

    if (exerciseDrafts.length === 0) {
      setFormError("Add at least one exercise.");
      return false;
    }

    const parsedExercises: NewWorkoutExerciseInput[] = [];

    for (const draft of exerciseDrafts) {
      const sets = Number.parseInt(draft.sets, 10);
      const reps = Number.parseInt(draft.reps, 10);
      const restSecondsInput = parseRestSecondsInput(draft.restSeconds);
      const startWeightKg = parseWeightInputToKg(draft.startWeight, weightUnit);

      if (!Number.isFinite(sets) || sets < 1) {
        setFormError(`Sets for ${draft.name} must be 1 or greater.`);
        return false;
      }

      if (!Number.isFinite(reps) || reps < 1) {
        setFormError(`Reps for ${draft.name} must be 1 or greater.`);
        return false;
      }

      if (
        restSecondsInput === null ||
        restSecondsInput < MIN_REST_SECONDS ||
        restSecondsInput > MAX_REST_SECONDS
      ) {
        setFormError(
          `Rest timer for ${draft.name} must be between ${MIN_REST_SECONDS} and ${MAX_REST_SECONDS} seconds.`
        );
        return false;
      }

      if (startWeightKg === null) {
        setFormError(`Starting weight for ${draft.name} is invalid.`);
        return false;
      }

      const overloadValue = draft.overload.trim();
      const overloadKg = overloadValue
        ? parseWeightInputToKg(overloadValue, weightUnit)
        : getDefaultWeeklyIncrementKg(weightUnit);

      if (overloadKg === null || overloadKg <= 0) {
        setFormError(
          `Progressive overload for ${draft.name} must be above zero.`
        );
        return false;
      }

      parsedExercises.push({
        id: draft.existingExerciseId,
        name: draft.name,
        sets,
        reps,
        restSeconds: restSecondsInput,
        startWeightKg,
        overloadIncrementKg: overloadKg,
        supersetWithNext: draft.supersetWithNext,
        source: draft.source,
        agentName: draft.agentName,
        agentModifiedAt: draft.agentModifiedAt,
      });
    }

    try {
      setFormError(null);

      if (editingWorkoutId) {
        await editWorkout({
          id: editingWorkoutId,
          name: trimmedWorkoutName,
          templateOrder: parsedOrder,
          exercises: parsedExercises,
        });
      } else {
        await addWorkout({
          name: trimmedWorkoutName,
          templateOrder: parsedOrder,
          exercises: parsedExercises,
        });
      }

      closeComposer();
      return true;
    } catch {
      setFormError("Could not save this workout template. Try again.");
      return false;
    }
  }

  function clearFormError() {
    setFormError((current) => (current ? null : current));
  }

  return {
    isComposerOpen,
    workoutName,
    workoutOrder,
    editingWorkoutId,
    customExerciseName,
    exerciseDrafts,
    formError,
    selectedExercises,
    filteredExerciseLibrary,
    defaultOverload,

    openComposer,
    openComposerForEdit,
    closeComposer,
    setWorkoutName,
    setWorkoutOrder,
    setCustomExerciseName,
    addExerciseToDraft,
    addCustomExercise,
    removeExerciseDraft,
    updateExerciseDraft,
    moveExerciseDraft,
    toggleDraftSupersetWithNext,
    adjustDraftRestSeconds,
    submitWorkout,
    clearFormError,
  };
}

export type WorkoutBuilderController = ReturnType<
  typeof useWorkoutBuilderController
>;
