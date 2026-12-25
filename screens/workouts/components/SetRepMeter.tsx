import { View } from 'react-native';
import Animated, { cubicBezier, useReducedMotion } from 'react-native-reanimated';

import { AppText } from '@/components/ui/app-text';
import type { AppTheme } from '@/constants/app-themes';

import { getFillFraction, getFillTranslation } from './set-rep-meter-fill';
import { styles } from './SetRepMeter.styles';

const FILL_EASING = cubicBezier(0.2, 0, 0, 1);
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
 * Vertical rep progress meter. The accent fill slides up from the bottom while the
 * inverse labels inside it counter-slide, so text reads correctly on either side of
 * the edge. Only transforms change, so animating never triggers a Yoga layout pass.
 *
 * This uses a CSS transition rather than useAnimatedStyle on purpose. An animated style
 * keeps its final value outside React, and Reanimated 4.5.1 drops that value unsynced if
 * JS timers pause (app backgrounded, screen locked) within ~2s of the animation; the next
 * React commit then restores the old empty fill. With a transition, React always owns the
 * resting position and Reanimated only animates towards it.
 */
export function SetRepMeter({ theme, fastTransition = false, ...labelProps }: SetRepMeterProps) {
  const reduceMotion = useReducedMotion();
  const translation = getFillTranslation(
    getFillFraction(labelProps.actualReps, labelProps.targetReps)
  );
  const transition = {
    transitionProperty: 'transform',
    transitionDuration: reduceMotion
      ? 0
      : fastTransition
        ? SCRUB_FILL_DURATION_MS
        : FILL_DURATION_MS,
    transitionTimingFunction: FILL_EASING,
  } as const;

  return (
    <View style={styles.meter}>
      <View style={styles.labels}>
        <SetRepMeterLabels {...labelProps} inverse={false} />
      </View>

      <Animated.View
        pointerEvents="none"
        style={[
          styles.fill,
          { backgroundColor: theme.palette.accent, transform: [{ translateY: translation.fill }] },
          transition,
        ]}
      >
        <Animated.View
          style={[
            styles.labels,
            styles.inverseLabels,
            { transform: [{ translateY: translation.inverseLabels }] },
            transition,
          ]}
        >
          <SetRepMeterLabels {...labelProps} inverse />
        </Animated.View>
      </Animated.View>
    </View>
  );
}
