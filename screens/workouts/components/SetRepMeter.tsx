import { useEffect } from 'react';
import { View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import { AppText } from '@/components/ui/app-text';
import type { AppTheme } from '@/constants/app-themes';

import { styles } from './SetRepMeter.styles';

const FILL_EASING = Easing.bezier(0.2, 0, 0, 1);
const FILL_DURATION_MS = 280;
const SCRUB_FILL_DURATION_MS = 60;

type SetRepMeterProps = {
  theme: AppTheme;
  /** Top label, e.g. "Set 2" or "W1". */
  label: string;
  actualReps: number;
  targetReps: number;
  /** Omit to hide the "Prev" line entirely (warm-ups have no history to show). */
  previousReps?: number | null;
  /** Faster fill transition during live rep scrubbing. */
  fastTransition?: boolean;
};

function getFillFraction(actualReps: number, targetReps: number): number {
  if (actualReps <= 0) {
    return 0;
  }

  if (targetReps <= 0) {
    return 1;
  }

  return Math.min(actualReps / targetReps, 1);
}

function SetRepMeterLabels({
  label,
  actualReps,
  targetReps,
  previousReps,
  inverse,
}: Omit<SetRepMeterProps, 'theme'> & { inverse: boolean }) {
  const completed = actualReps > 0;
  const mutedTone = inverse ? 'inverse' : 'muted';

  return (
    <>
      <AppText variant="micro" tone={mutedTone} style={inverse ? styles.inverseMuted : null}>
        {label}
      </AppText>
      <AppText variant="heading" tone={inverse ? 'inverse' : completed ? 'accent' : 'primary'}>
        {completed ? actualReps : '--'}
      </AppText>
      <AppText variant="micro" tone={mutedTone} style={inverse ? styles.inverseMuted : null}>
        / {targetReps}
      </AppText>
      {previousReps !== undefined ? (
        <AppText variant="micro" tone={mutedTone} style={inverse ? styles.inverseMuted : null}>
          Prev {previousReps ?? '--'}
        </AppText>
      ) : null}
    </>
  );
}

/**
 * Vertical rep progress meter. Uses GPU-composited translateY (never layout height)
 * so the accent fill rises from the bottom and counter-translates the inverse
 * labels at 120fps without triggering Yoga layout passes.
 */
export function SetRepMeter({ theme, fastTransition = false, ...labelProps }: SetRepMeterProps) {
  // Kept as a shared value (not React state) so the fill worklet re-runs when
  // layout settles; a JS closure value could leave the fill stuck at 0.
  const meterHeight = useSharedValue(0);
  const fraction = getFillFraction(labelProps.actualReps, labelProps.targetReps);
  const progress = useSharedValue(fraction);

  useEffect(() => {
    progress.value = withTiming(fraction, {
      duration: fastTransition ? SCRUB_FILL_DURATION_MS : FILL_DURATION_MS,
      easing: FILL_EASING,
    });
  }, [fastTransition, fraction, progress]);

  const fillStyle = useAnimatedStyle(() => {
    const h = meterHeight.value;
    const offset = (1 - progress.value) * h;
    return {
      opacity: h > 0 && progress.value > 0 ? 1 : 0,
      transform: [{ translateY: offset }],
    };
  });

  const inverseLabelsStyle = useAnimatedStyle(() => {
    const offset = -(1 - progress.value) * meterHeight.value;
    return {
      transform: [{ translateY: offset }],
    };
  });

  return (
    <View
      style={styles.meter}
      onLayout={(event) => {
        meterHeight.set(event.nativeEvent.layout.height);
      }}
    >
      <View style={styles.labels}>
        <SetRepMeterLabels {...labelProps} inverse={false} />
      </View>

      <Animated.View
        pointerEvents="none"
        style={[styles.fill, { backgroundColor: theme.palette.accent }, fillStyle]}
      >
        <Animated.View style={[styles.labels, styles.inverseLabels, inverseLabelsStyle]}>
          <SetRepMeterLabels {...labelProps} inverse />
        </Animated.View>
      </Animated.View>
    </View>
  );
}
