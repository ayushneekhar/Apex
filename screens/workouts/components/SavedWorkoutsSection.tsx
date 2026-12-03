import Ionicons from '@expo/vector-icons/Ionicons';
import { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';

import { SourceFilterBar } from '@/components/ui/agent-badge';
import { AppText } from '@/components/ui/app-text';
import { NeonButton } from '@/components/ui/neon-button';
import { designTokens } from '@/constants/design-system';
import {
  getWorkoutEffectiveProvenance,
  isAgentTouched,
  matchesSourceFilter,
  type SourceFilter,
} from '@/lib/provenance';

import type { WorkoutsScreenController } from '../hooks/use-workouts-screen-controller';
import { ErrorNotice } from './common/ErrorNotice';
import { SavedWorkoutCard } from './SavedWorkoutCard';
import { styles } from './SavedWorkoutsSection.styles';

export function SavedWorkoutsSection({
  controller,
}: {
  controller: WorkoutsScreenController;
}) {
  const { theme } = controller;
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>('all');

  const agentWorkoutCount = useMemo(
    () =>
      controller.orderedWorkouts.filter((workout) =>
        isAgentTouched(getWorkoutEffectiveProvenance(workout))
      ).length,
    [controller.orderedWorkouts]
  );

  const displayedWorkouts = useMemo(
    () =>
      controller.orderedWorkouts.filter((workout) =>
        matchesSourceFilter(getWorkoutEffectiveProvenance(workout), sourceFilter)
      ),
    [controller.orderedWorkouts, sourceFilter]
  );

  return (
    <View style={styles.list}>
      {controller.activeSession ? (
        <View
          style={[
            styles.resumeBanner,
            {
              borderColor: theme.palette.accent,
              backgroundColor: theme.palette.panel,
            },
          ]}
        >
          <View style={styles.resumeBannerTextWrap}>
            <AppText variant="label" tone="accent">
              Active Session
            </AppText>
            <AppText variant="heading">{controller.activeSession.workoutName}</AppText>
          </View>
          <NeonButton title="Open" onPress={controller.openSessionScreen} />
        </View>
      ) : (
        <NeonButton
          title="Start empty workout"
          variant="ghost"
          onPress={() => void controller.beginEmptyWorkout()}
          disabled={controller.mutating}
        />
      )}

      <View style={styles.sectionHeader}>
        <AppText variant="heading">Saved Workouts</AppText>
        <AppText variant="micro" tone="muted">
          {sourceFilter === 'all' && !controller.isGymTemplateFiltering
            ? `${controller.workouts.length} total`
            : `${displayedWorkouts.length} of ${controller.workouts.length}`}
        </AppText>
      </View>

      {controller.activeGym &&
      controller.activeGym.settings.templateMode === 'filter' &&
      controller.gymTemplateIdSet.size > 0 &&
      (controller.hiddenGymTemplateCount > 0 || controller.showAllGymTemplates) ? (
        <View
          style={[
            styles.gymFilterRow,
            {
              borderColor: `${theme.palette.accent}55`,
              backgroundColor: `${theme.palette.accent}12`,
            },
          ]}
        >
          <View style={styles.gymFilterLeft}>
            <Ionicons name="location-outline" size={14} color={theme.palette.accent} />
            <AppText variant="micro" tone="accent" numberOfLines={1} style={{ flex: 1 }}>
              {controller.showAllGymTemplates
                ? `Showing all templates (${controller.activeGym.name})`
                : `Filtered for ${controller.activeGym.name} (+${controller.hiddenGymTemplateCount} hidden)`}
            </AppText>
          </View>
          <Pressable
            onPress={() => controller.setShowAllGymTemplates((prev) => !prev)}
            style={({ pressed }) => [
              styles.gymFilterToggle,
              {
                borderColor: theme.palette.accent,
                backgroundColor: theme.palette.panel,
                opacity: pressed ? designTokens.opacity.pressedSoft : 1,
              },
            ]}
          >
            <AppText variant="micro" tone="accent">
              {controller.showAllGymTemplates ? 'Gym only' : 'Show all'}
            </AppText>
          </Pressable>
        </View>
      ) : null}

      {controller.orderedWorkouts.length > 0 ? (
        <SourceFilterBar
          theme={theme}
          value={sourceFilter}
          onChange={setSourceFilter}
          agentCount={agentWorkoutCount}
        />
      ) : null}

      {controller.error ? <ErrorNotice message={controller.error} /> : null}
      {controller.sessionActionError ? <ErrorNotice message={controller.sessionActionError} /> : null}

      {displayedWorkouts.length === 0 ? (
        <View
          style={[
            styles.emptyCard,
            {
              borderColor: theme.palette.border,
              backgroundColor: theme.palette.panel,
            },
          ]}
        >
          <AppText variant="heading">
            {sourceFilter === 'all'
              ? 'No workouts yet'
              : sourceFilter === 'agent'
                ? 'No agent templates'
                : 'No personal templates'}
          </AppText>
          <AppText tone="muted">
            {sourceFilter === 'all'
              ? 'Add your first workout to unlock quick starts, live timer tracking, and set-by-set session logs.'
              : 'Switch the filter above to view your other workout templates.'}
          </AppText>
        </View>
      ) : null}

      {displayedWorkouts.map((workout) => (
        <SavedWorkoutCard key={workout.id} controller={controller} workout={workout} />
      ))}
    </View>
  );
}
