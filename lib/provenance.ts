import type { AppTheme } from '@/constants/app-themes';
import type { AuthorProvenance, AuthorSource, Workout, WorkoutSession } from '@/types/workout';

export type SourceFilter = 'all' | 'user' | 'agent';

export type ProvenanceStatus = 'user' | 'agent_created' | 'agent_edited';

export function normalizeAuthorSource(value: unknown): AuthorSource {
  return value === 'agent' ? 'agent' : 'user';
}

export function getProvenanceStatus(
  provenance: Partial<AuthorProvenance> | null | undefined
): ProvenanceStatus {
  if (!provenance) {
    return 'user';
  }

  if (provenance.source === 'agent') {
    return 'agent_created';
  }

  if (
    typeof provenance.agentModifiedAt === 'number' &&
    Number.isFinite(provenance.agentModifiedAt) &&
    provenance.agentModifiedAt > 0
  ) {
    return 'agent_edited';
  }

  return 'user';
}

export function isAgentTouched(
  provenance: Partial<AuthorProvenance> | null | undefined
): boolean {
  return getProvenanceStatus(provenance) !== 'user';
}

export function getWorkoutEffectiveProvenance(workout: Workout): AuthorProvenance {
  if (isAgentTouched(workout)) {
    return {
      source: workout.source,
      agentName: workout.agentName,
      agentModifiedAt: workout.agentModifiedAt,
    };
  }

  const touchedExercise = workout.exercises.find((exercise) => isAgentTouched(exercise));
  if (touchedExercise) {
    return {
      source: 'user',
      agentName: touchedExercise.agentName,
      agentModifiedAt: touchedExercise.agentModifiedAt ?? Date.now(),
    };
  }

  return {
    source: 'user',
    agentName: null,
    agentModifiedAt: null,
  };
}

export function getSessionEffectiveProvenance(session: WorkoutSession): AuthorProvenance {
  if (isAgentTouched(session)) {
    return {
      source: session.source,
      agentName: session.agentName,
      agentModifiedAt: session.agentModifiedAt,
    };
  }

  const touchedSet = session.sets.find((setEntry) => isAgentTouched(setEntry));
  if (touchedSet) {
    return {
      source: 'user',
      agentName: touchedSet.agentName,
      agentModifiedAt: touchedSet.agentModifiedAt ?? session.performedAt,
    };
  }

  const touchedNote = session.exerciseNotes.find((noteEntry) => isAgentTouched(noteEntry));
  if (touchedNote) {
    return {
      source: 'user',
      agentName: touchedNote.agentName,
      agentModifiedAt: touchedNote.agentModifiedAt ?? session.performedAt,
    };
  }

  return {
    source: 'user',
    agentName: null,
    agentModifiedAt: null,
  };
}

export function matchesSourceFilter(
  provenance: Partial<AuthorProvenance> | null | undefined,
  filter: SourceFilter
): boolean {
  if (filter === 'all') {
    return true;
  }

  const touched = isAgentTouched(provenance);
  return filter === 'agent' ? touched : !touched;
}

export function getAgentBadgeLabel(
  provenance: Partial<AuthorProvenance> | null | undefined,
  detailed = false
): string | null {
  const status = getProvenanceStatus(provenance);
  if (status === 'user') {
    return null;
  }

  const agentName =
    typeof provenance?.agentName === 'string' && provenance.agentName.trim().length > 0
      ? provenance.agentName.trim()
      : null;

  if (status === 'agent_created') {
    return detailed && agentName ? `Agent · ${agentName}` : 'Agent';
  }

  return detailed && agentName ? `Agent edited · ${agentName}` : 'Agent edited';
}

export function getAgentCardTintStyle(
  theme: AppTheme,
  provenance: Partial<AuthorProvenance> | null | undefined
): { borderColor?: string; backgroundColor?: string } | null {
  if (!isAgentTouched(provenance)) {
    return null;
  }

  return {
    borderColor: `${theme.palette.accentSecondary}55`,
    backgroundColor: `${theme.palette.accentSecondary}10`,
  };
}
