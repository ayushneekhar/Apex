import Ionicons from '@expo/vector-icons/Ionicons';
import { useNavigation, useRoute, type RouteProp } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { memo, useEffect, useMemo, useState, type ComponentProps, type ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import Animated, {
  Easing,
  FadeInDown,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AppText } from '@/components/ui/app-text';
import { NeonButton } from '@/components/ui/neon-button';
import { NeonGridBackground } from '@/components/ui/neon-grid-background';
import type { AppTheme } from '@/constants/app-themes';
import { designTokens } from '@/constants/design-system';
import { useAppTheme } from '@/hooks/use-app-theme';
import { triggerMediumImpactHaptic, triggerSuccessHaptic } from '@/lib/haptics';
import { convertKgToUnit } from '@/lib/weight';
import { useAppStore } from '@/store/use-app-store';
import type { RootStackParamList } from '@/types/navigation';

import { CompletionRing } from './workout-summary/components/CompletionRing';
import { ConfettiBurst } from './workout-summary/components/ConfettiBurst';
import { buildWorkoutSummary, type LevelProgress } from './workout-summary/summary-data';
import { useCountUp } from './workout-summary/use-count-up';
import { formatDuration } from './workouts/utils';
import { RING_SIZE, styles } from './WorkoutSummaryScreen.styles';

type WorkoutSummaryNavigationProp = NativeStackNavigationProp<
  RootStackParamList,
  'WorkoutSummary'
>;
type WorkoutSummaryRouteProp = RouteProp<RootStackParamList, 'WorkoutSummary'>;

/** Delay before each card's entrance, so the screen builds up top to bottom. */
const STAGGER_MS = 110;
const XP_BAR_DELAY_MS = 900;

function formatCount(value: number): string {
  const rounded = Math.round(value);
  return Math.abs(rounded) >= 10_000
    ? `${Number((rounded / 1000).toFixed(1))}k`
    : rounded.toLocaleString();
}

function formatRounded(value: number): string {
  return String(Math.round(value));
}

function formatSessionNumber(value: number): string {
  return `#${Math.round(value)}`;
}

function formatXpEarned(value: number): string {
  return `+${Math.round(value)}`;
}

function enterAt(step: number) {
  return FadeInDown.delay(step * STAGGER_MS).duration(420).easing(Easing.out(Easing.cubic));
}

/**
 * Isolated leaf counter so 60fps requestAnimationFrame updates only re-render
 * a single Text node instead of the entire WorkoutSummaryScreen + Skia ring.
 */
const CountUpText = memo(function CountUpText({
  target,
  delayMs = 0,
  durationMs,
  format = formatRounded,
  suffix,
  ...textProps
}: {
  target: number;
  delayMs?: number;
  durationMs?: number;
  format?: (value: number) => string;
  suffix?: ReactNode;
} & Omit<ComponentProps<typeof AppText>, 'children'>) {
  const value = useCountUp(target, delayMs, durationMs);
  return (
    <AppText {...textProps}>
      {format(value)}
      {suffix}
    </AppText>
  );
});

const StatTile = memo(function StatTile({
  theme,
  icon,
  label,
  value,
  unit,
  badge,
}: {
  theme: AppTheme;
  icon: ComponentProps<typeof Ionicons>['name'];
  label: string;
  value: ReactNode;
  unit?: string;
  badge?: { text: string; positive: boolean } | null;
}) {
  return (
    <View
      style={[
        styles.tile,
        { borderColor: theme.palette.border, backgroundColor: theme.palette.panel },
      ]}
    >
      <View style={styles.tileHeader}>
        <Ionicons
          name={icon}
          size={designTokens.sizes.iconTiny}
          color={theme.palette.textMuted}
        />
        <AppText variant="micro" tone="muted">
          {label}
        </AppText>
      </View>
      <View style={styles.tileValueRow}>
        {typeof value === 'string' ? (
          <AppText variant="title" numberOfLines={1} adjustsFontSizeToFit>
            {value}
          </AppText>
        ) : (
          value
        )}
        {unit ? (
          <AppText variant="micro" tone="muted" style={styles.tileUnit}>
            {unit}
          </AppText>
        ) : null}
      </View>
      {badge ? (
        <AppText variant="micro" tone={badge.positive ? 'success' : 'danger'}>
          {badge.text}
        </AppText>
      ) : null}
    </View>
  );
});

const XpBar = memo(function XpBar({
  theme,
  before,
  after,
}: {
  theme: AppTheme;
  before: LevelProgress;
  after: LevelProgress;
}) {
  const fill = useSharedValue(before.xpIntoLevel / before.xpForLevel);
  const trackWidth = useSharedValue(0);
  const leveledUp = after.level > before.level;

  useEffect(() => {
    const target = after.xpIntoLevel / after.xpForLevel;
    const timing = { duration: 800, easing: Easing.out(Easing.cubic) };

    // A level-up tops the bar off, then refills it from empty for the new level.
    fill.value = withDelay(
      XP_BAR_DELAY_MS,
      leveledUp
        ? withSequence(withTiming(1, timing), withTiming(0, { duration: 0 }), withTiming(target, timing))
        : withTiming(target, timing)
    );
  }, [after, fill, leveledUp]);

  // GPU-composited horizontal slide (clipped by track overflow:'hidden') — zero layout thrashing.
  const fillStyle = useAnimatedStyle(() => ({
    opacity: trackWidth.value > 0 ? 1 : 0,
    transform: [{ translateX: (fill.value - 1) * trackWidth.value }],
  }));

  return (
    <View
      style={[styles.xpTrack, { backgroundColor: theme.palette.panelSoft }]}
      onLayout={(event) => {
        trackWidth.value = event.nativeEvent.layout.width;
      }}
    >
      <Animated.View
        style={[
          styles.xpFill,
          { width: '100%', backgroundColor: theme.palette.accent, shadowColor: theme.palette.accent },
          fillStyle,
        ]}
      />
    </View>
  );
});

export default function WorkoutSummaryScreen() {
  const theme = useAppTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<WorkoutSummaryNavigationProp>();
  const route = useRoute<WorkoutSummaryRouteProp>();
  const { layout } = designTokens;

  const { workoutId, sessionId } = route.params;
  const workouts = useAppStore((state) => state.workouts);
  const weightUnit = useAppStore((state) => state.settings.weightUnit);

  // Snapshot once: later edits to history shouldn't reshuffle the celebration.
  const [summary] = useState(() =>
    buildWorkoutSummary(workouts, workoutId, sessionId, weightUnit)
  );

  useEffect(() => {
    if (!summary) {
      return;
    }

    triggerSuccessHaptic();

    if (summary.levelAfter.level > summary.levelBefore.level) {
      const timeout = setTimeout(triggerMediumImpactHaptic, XP_BAR_DELAY_MS + 800);
      return () => clearTimeout(timeout);
    }
  }, [summary]);

  const confettiColors = useMemo(
    () => [
      theme.palette.accent,
      theme.palette.accentStrong,
      theme.palette.accentSecondary,
      theme.palette.success,
      theme.palette.textPrimary,
    ],
    [theme]
  );

  const handleDone = () => navigation.goBack();

  if (!summary) {
    return (
      <View
        style={[
          styles.screen,
          styles.missing,
          { backgroundColor: theme.palette.background, paddingBottom: insets.bottom },
        ]}
      >
        <AppText tone="muted">Workout saved.</AppText>
        <NeonButton title="Done" onPress={handleDone} />
      </View>
    );
  }

  const completion =
    summary.plannedSets > 0 ? summary.completedSets / summary.plannedSets : 1;
  const leveledUp = summary.levelAfter.level > summary.levelBefore.level;
  const volumeDelta = summary.volumeDeltaPct;
  const volumeInUnit = convertKgToUnit(summary.volumeKg, weightUnit);
  let step = 0;

  return (
    <View style={[styles.screen, { backgroundColor: theme.palette.background }]}>
      <NeonGridBackground />

      <ScrollView
        bounces={false}
        overScrollMode="never"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: insets.top + layout.screenTopInset,
            paddingBottom: insets.bottom + layout.screenTopInset * 2,
          },
        ]}
      >
        <Animated.View entering={enterAt(step++)} style={styles.hero}>
          <AppText variant="micro" tone="muted" numberOfLines={1}>
            {summary.locationName
              ? `${summary.workoutName} · ${summary.locationName}`
              : summary.workoutName}
          </AppText>
          <AppText variant="heading" tone="accent">
            Complete
          </AppText>
        </Animated.View>

        <Animated.View entering={enterAt(step++)} style={styles.ringWrap}>
          <CompletionRing theme={theme} progress={completion} size={RING_SIZE}>
            <AppText variant="micro" tone="muted">
              Workout
            </AppText>
            <CountUpText
              target={summary.sessionNumber}
              delayMs={250}
              durationMs={1100}
              format={formatSessionNumber}
              variant="display"
              numberOfLines={1}
              adjustsFontSizeToFit
              style={styles.ringNumber}
            />
            <AppText variant="label" tone="accent">
              {Math.round(completion * 100)}%
            </AppText>
          </CompletionRing>
        </Animated.View>

        <Animated.View
          entering={enterAt(step++)}
          style={[
            styles.card,
            styles.streakCard,
            { borderColor: theme.palette.accent, backgroundColor: theme.palette.panel },
          ]}
        >
          <View style={styles.streakMain}>
            <Ionicons name="flame" size={44} color={theme.palette.accent} />
            <View>
              <CountUpText
                target={summary.weekStreak}
                delayMs={2 * STAGGER_MS + 200}
                variant="display"
                style={styles.streakNumber}
              />
              <AppText variant="micro" tone="muted">
                Week streak
              </AppText>
            </View>
            {summary.streakGrew ? (
              <View style={[styles.pill, { backgroundColor: theme.palette.accent }]}>
                <AppText variant="label" tone="inverse">
                  +1
                </AppText>
              </View>
            ) : null}
          </View>
          <View style={styles.weekPips}>
            {summary.recentWeeks.map((trained, index) => (
              <View
                key={index}
                style={[
                  styles.weekPip,
                  {
                    backgroundColor: trained ? theme.palette.accent : theme.palette.panelSoft,
                    borderColor: trained ? theme.palette.accentStrong : theme.palette.border,
                  },
                ]}
              />
            ))}
          </View>
        </Animated.View>

        <Animated.View entering={enterAt(step++)} style={styles.tileRow}>
          <StatTile
            theme={theme}
            icon="time-outline"
            label="Time"
            value={
              summary.durationMs === null ? (
                '—'
              ) : (
                <CountUpText
                  target={summary.durationMs}
                  delayMs={3 * STAGGER_MS + 200}
                  format={formatDuration}
                  variant="title"
                  numberOfLines={1}
                  adjustsFontSizeToFit
                />
              )
            }
          />
          <StatTile
            theme={theme}
            icon="barbell-outline"
            label="Volume"
            value={
              <CountUpText
                target={volumeInUnit}
                delayMs={3 * STAGGER_MS + 200}
                format={formatCount}
                variant="title"
                numberOfLines={1}
                adjustsFontSizeToFit
              />
            }
            unit={weightUnit}
            badge={
              volumeDelta === null || Math.round(volumeDelta) === 0
                ? null
                : {
                    text: `${volumeDelta > 0 ? '▲' : '▼'} ${Math.abs(Math.round(volumeDelta))}%`,
                    positive: volumeDelta > 0,
                  }
            }
          />
        </Animated.View>

        <Animated.View entering={enterAt(step++)} style={styles.tileRow}>
          <StatTile
            theme={theme}
            icon="layers-outline"
            label="Sets"
            value={
              <CountUpText
                target={summary.completedSets}
                delayMs={4 * STAGGER_MS + 200}
                variant="title"
                numberOfLines={1}
                adjustsFontSizeToFit
              />
            }
            unit={`/ ${summary.plannedSets}`}
          />
          <StatTile
            theme={theme}
            icon="repeat-outline"
            label="Reps"
            value={
              <CountUpText
                target={summary.totalReps}
                delayMs={4 * STAGGER_MS + 200}
                format={formatCount}
                variant="title"
                numberOfLines={1}
                adjustsFontSizeToFit
              />
            }
          />
        </Animated.View>

        {summary.prs.length > 0 ? (
          <Animated.View
            entering={enterAt(step++)}
            style={[
              styles.card,
              { borderColor: theme.palette.success, backgroundColor: theme.palette.panel },
            ]}
          >
            <View style={styles.prHeader}>
              <Ionicons name="trophy" size={28} color={theme.palette.success} />
              <AppText variant="title" tone="success">
                {summary.prs.length}
              </AppText>
              <AppText variant="micro" tone="muted">
                {summary.prs.length === 1 ? 'New PR' : 'New PRs'}
              </AppText>
            </View>
            {summary.prs.map((pr) => (
              <View key={pr.exerciseName} style={styles.prRow}>
                <AppText tone="muted" numberOfLines={1} style={styles.prName}>
                  {pr.exerciseName}
                </AppText>
                <AppText variant="label">{pr.bestSet}</AppText>
              </View>
            ))}
          </Animated.View>
        ) : null}

        <Animated.View
          entering={enterAt(step++)}
          style={[
            styles.card,
            { borderColor: theme.palette.border, backgroundColor: theme.palette.panel },
          ]}
        >
          <View style={styles.xpHeader}>
            <CountUpText
              target={summary.xpEarned}
              delayMs={XP_BAR_DELAY_MS}
              format={formatXpEarned}
              variant="title"
              tone="accent"
              suffix={
                <AppText variant="label" tone="accent">
                  {' '}XP
                </AppText>
              }
            />
            <View
              style={[
                styles.pill,
                leveledUp
                  ? { backgroundColor: theme.palette.accent }
                  : { borderWidth: designTokens.border.thin, borderColor: theme.palette.border },
              ]}
            >
              <AppText variant="label" tone={leveledUp ? 'inverse' : 'primary'}>
                {leveledUp ? `Lv ${summary.levelAfter.level} ▲` : `Lv ${summary.levelAfter.level}`}
              </AppText>
            </View>
          </View>
          <XpBar theme={theme} before={summary.levelBefore} after={summary.levelAfter} />
          <AppText variant="micro" tone="muted">
            {summary.levelAfter.xpIntoLevel} / {summary.levelAfter.xpForLevel}
          </AppText>
        </Animated.View>

        <Animated.View entering={enterAt(step++)} style={styles.actions}>
          <View style={styles.actionPrimary}>
            <NeonButton title="Done" onPress={handleDone} />
          </View>
          <View style={styles.actionSecondary}>
            <NeonButton
              title="Details"
              variant="ghost"
              onPress={() => navigation.replace('SessionDetails', { workoutId, sessionId })}
            />
          </View>
        </Animated.View>
      </ScrollView>

      <ConfettiBurst colors={confettiColors} originY={insets.top + RING_SIZE * 0.6} />
    </View>
  );
}
