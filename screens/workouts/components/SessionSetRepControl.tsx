import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import {
  Gesture,
  GestureDetector,
  type GestureUpdateEvent,
  type PanGestureHandlerEventPayload,
} from 'react-native-gesture-handler';

import type { AppTheme } from '@/constants/app-themes';
import { designTokens } from '@/constants/design-system';
import { triggerMediumImpactHaptic, triggerSelectionHaptic } from '@/lib/haptics';
import type { ActiveWorkoutSet } from '@/types/workout';

import type { WorkoutsScreenController } from '../hooks/use-workouts-screen-controller';
import { SetRepMeter } from './SetRepMeter';
import { styles } from './SessionExerciseList.styles';

const { opacity } = designTokens;

const HOLD_TO_SCRUB_MS = 260;
const PX_PER_REP = 18;
const MAX_REPS_ABOVE_TARGET = 15;

/**
 * Top section of a set box. Tap completes the set or removes a rep. Press and
 * hold, then drag up/down to scrub reps (committed on release). Press and hold
 * without dragging opens the reps editor.
 */
export function SessionSetRepControl({
  controller,
  theme,
  setEntry,
}: {
  controller: WorkoutsScreenController['setActions'];
  theme: AppTheme;
  setEntry: ActiveWorkoutSet;
}) {
  const [pressed, setPressed] = useState(false);
  const [previewReps, setPreviewReps] = useState<number | null>(null);
  // Holds the scrubbed value while the commit is in flight so the meter
  // doesn't flash the old (or intermediate "completed at target") reps.
  const [committingReps, setCommittingReps] = useState<number | null>(null);
  const commitSeqRef = useRef(0);
  const scrubRef = useRef({ active: false, stepped: false, baseReps: 0, reps: 0 });

  // Pending sets scrub relative to the target, since "a couple short of
  // target" is the usual adjustment.
  const baseReps = setEntry.actualReps > 0 ? setEntry.actualReps : setEntry.targetReps;
  const maxReps = Math.max(baseReps, setEntry.targetReps) + MAX_REPS_ABOVE_TARGET;

  const latestRef = useRef({
    controller,
    setEntry,
    baseReps,
    maxReps,
  });

  useEffect(() => {
    latestRef.current = { controller, setEntry, baseReps, maxReps };
  }, [baseReps, controller, maxReps, setEntry]);

  const handleScrubStart = useCallback(() => {
    const current = latestRef.current;
    scrubRef.current = {
      active: true,
      stepped: false,
      baseReps: current.baseReps,
      reps: current.baseReps,
    };
    current.controller.handleSetRepScrubStart();
  }, []);

  const handleScrubUpdate = useCallback(
    (event: GestureUpdateEvent<PanGestureHandlerEventPayload>) => {
      const current = latestRef.current;
      const scrub = scrubRef.current;
      const steps = Math.round(-event.translationY / PX_PER_REP);
      if (!scrub.stepped && steps === 0) {
        return;
      }

      const nextReps = Math.min(current.maxReps, Math.max(0, scrub.baseReps + steps));

      if (scrub.stepped && nextReps === scrub.reps) {
        return;
      }

      scrub.stepped = true;
      scrub.reps = nextReps;
      setPreviewReps(nextReps);

      if (nextReps === current.setEntry.targetReps) {
        triggerMediumImpactHaptic();
      } else {
        triggerSelectionHaptic();
      }
    },
    []
  );

  const handleScrubFinalize = useCallback((_event: unknown, success: boolean) => {
    const current = latestRef.current;
    const scrub = scrubRef.current;

    if (!scrub.active) {
      return;
    }

    scrubRef.current = { ...scrub, active: false };
    setPreviewReps(null);

    if (!success) {
      current.controller.handleSetRepScrubCancel();
      return;
    }

    if (!scrub.stepped) {
      current.controller.handleSetRepScrubCancel();
      current.controller.handleSetLongPress(current.setEntry);
      return;
    }

    const commitSeq = ++commitSeqRef.current;
    setCommittingReps(scrub.reps);
    void current.controller
      .handleSetRepScrubCommit(current.setEntry, scrub.reps)
      .finally(() => {
        if (commitSeqRef.current === commitSeq) {
          setCommittingReps(null);
        }
      });
  }, []);

  const handleTapBegin = useCallback(() => {
    setPressed(true);
  }, []);

  const handleTapEnd = useCallback((_event: unknown, success: boolean) => {
    if (success) {
      const current = latestRef.current;
      void current.controller.handleSetPress(current.setEntry);
    }
  }, []);

  const handleTapFinalize = useCallback(() => {
    setPressed(false);
  }, []);

  // Stable memoized gesture so GestureDetector never tears down/re-attaches native handlers on re-render.
  const gesture = useMemo(() => {
    const scrubGesture = Gesture.Pan()
      .runOnJS(true)
      .activateAfterLongPress(HOLD_TO_SCRUB_MS)
      .shouldCancelWhenOutside(false)
      // RNGH registers gesture listeners without invoking them during render.
      // eslint-disable-next-line react-hooks/refs
      .onStart(handleScrubStart)
      // eslint-disable-next-line react-hooks/refs
      .onUpdate(handleScrubUpdate)
      // eslint-disable-next-line react-hooks/refs
      .onFinalize(handleScrubFinalize);

    const tapGesture = Gesture.Tap()
      .runOnJS(true)
      .maxDistance(12)
      .onBegin(handleTapBegin)
      // eslint-disable-next-line react-hooks/refs
      .onEnd(handleTapEnd)
      .onFinalize(handleTapFinalize);

    return Gesture.Exclusive(scrubGesture, tapGesture);
  }, [
    handleScrubFinalize,
    handleScrubStart,
    handleScrubUpdate,
    handleTapBegin,
    handleTapEnd,
    handleTapFinalize,
  ]);

  const isScrubbing = previewReps !== null;

  return (
    <GestureDetector gesture={gesture}>
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={
          setEntry.isWarmup ? `Warm-up ${setEntry.setNumber}` : `Set ${setEntry.setNumber}`
        }
        accessibilityValue={{
          text: setEntry.actualReps > 0
            ? `${setEntry.actualReps} of ${setEntry.targetReps} reps`
            : `Not done, target ${setEntry.targetReps} reps`,
        }}
        accessibilityActions={[
          { name: 'activate' },
          { name: 'increment' },
          { name: 'decrement' },
          { name: 'longpress', label: 'Edit reps' },
        ]}
        onAccessibilityAction={(event) => {
          switch (event.nativeEvent.actionName) {
            case 'activate':
              void controller.handleSetPress(setEntry);
              break;
            case 'increment':
              void controller.handleSetRepScrubCommit(
                setEntry,
                setEntry.actualReps > 0 ? Math.min(maxReps, setEntry.actualReps + 1) : setEntry.targetReps
              );
              break;
            case 'decrement':
              void controller.handleSetRepScrubCommit(setEntry, Math.max(0, setEntry.actualReps - 1));
              break;
            case 'longpress':
              controller.handleSetLongPress(setEntry);
              break;
          }
        }}
        style={[
          styles.setBoxMain,
          isScrubbing ? { backgroundColor: `${theme.palette.accent}14` } : null,
          { opacity: pressed && !isScrubbing ? opacity.pressedSoft : 1 },
        ]}
      >
        <SetRepMeter
          theme={theme}
          label={setEntry.isWarmup ? `W${setEntry.setNumber}` : `Set ${setEntry.setNumber}`}
          actualReps={previewReps ?? committingReps ?? setEntry.actualReps}
          targetReps={setEntry.targetReps}
          previousReps={setEntry.isWarmup ? undefined : setEntry.previousReps}
          fastTransition={isScrubbing}
        />
      </View>
    </GestureDetector>
  );
}
