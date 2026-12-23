import type { Workout, WorkoutSession, WorkoutSessionSet } from '@/types/workout';

type ExerciseHistory = {
  session: WorkoutSession;
  byNumber: Map<number, WorkoutSessionSet>;
  last: WorkoutSessionSet;
};

function key(name: string) {
  return name.trim().toLowerCase();
}

/** Keep each exercise's working sets together, even when templates have different lengths. */
export function getPreviousSets(workouts: Workout[], exerciseNames: string[]) {
  const wanted = new Set(exerciseNames.map(key));
  const history = new Map<string, ExerciseHistory>();

  for (const workout of workouts) {
    for (const session of workout.sessions) {
      for (const set of session.sets) {
        if (set.isWarmup || !Number.isFinite(set.reps) || set.reps <= 0 || !Number.isFinite(set.weightKg)) {
          continue;
        }
        const name = key(set.exerciseName);
        if (!wanted.has(name)) {
          continue;
        }

        let entry = history.get(name);
        if (!entry || session.performedAt > entry.session.performedAt) {
          entry = { session, byNumber: new Map(), last: set };
          history.set(name, entry);
        }
        if (entry.session !== session) {
          continue;
        }
        entry.byNumber.set(set.setNumber, set);
        if (set.setNumber >= entry.last.setNumber) {
          entry.last = set;
        }
      }
    }
  }

  return (exerciseName: string, setNumber: number, fallbackWeightKg: number) => {
    const entry = history.get(key(exerciseName));
    const previous = entry?.byNumber.get(setNumber) ?? entry?.last;
    return {
      actualWeightKg: previous?.weightKg ?? fallbackWeightKg,
      previousReps: previous?.reps ?? null,
    };
  };
}
