import Ionicons from "@expo/vector-icons/Ionicons";
import { memo, useEffect, useState } from "react";
import { AppState, Platform, Pressable, View } from "react-native";

import { AppText } from "@/components/ui/app-text";
import type { AppTheme } from "@/constants/app-themes";
import { designTokens } from "@/constants/design-system";
import {
  getAndroidRestAlarmStatus,
  openAndroidExactAlarmSettings,
  openAndroidNotificationSettings,
} from "@/lib/rest-notifications";
import { formatWeightFromKg } from "@/lib/weight";
import type { AndroidRestAlarmStatus } from "@/modules/rest-timer-alarm";
import type { ActiveRestTimer, ActiveWorkoutSession } from "@/types/workout";

import type { WorkoutsScreenController } from "../hooks/use-workouts-screen-controller";
import { formatDuration, getElapsedMs } from "../utils";
import { getRestReadout, nextClockTickMs } from "../session-clock";
import { RestProgressBar } from "./RestProgressBar";
import { styles } from "./SessionSummaryCard.styles";

const { opacity, sizes } = designTokens;

const StatCell = memo(function StatCell({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <View style={styles.sessionStatCell}>
      <AppText variant="micro" tone="muted" style={styles.sessionStatLabel}>
        {label}
      </AppText>
      <AppText variant="heading">{value}</AppText>
    </View>
  );
});

function useForegroundClock(origin: number, paused = false) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (paused) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      timer = setTimeout(tick, nextClockTickMs(current, origin));
    };
    const subscription = AppState.addEventListener("change", (state) => {
      clearTimeout(timer);
      if (state === "active") tick();
    });
    if (AppState.currentState !== "background") timer = setTimeout(tick, 0);
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [origin, paused]);
  return now;
}

const SessionElapsedText = memo(function SessionElapsedText({
  session,
}: {
  session: ActiveWorkoutSession;
}) {
  const now = useForegroundClock(session.startedAt + session.totalPausedMs, session.isPaused);

  return (
    <AppText variant="display" style={styles.timerDigits} numberOfLines={1} adjustsFontSizeToFit>
      {formatDuration(getElapsedMs(session, now))}
    </AppText>
  );
});

/** Isolated 1Hz leaf rest readout + Skia progress bar. */
const RestTimerSection = memo(function RestTimerSection({
  theme,
  restTimer,
}: {
  theme: AppTheme;
  restTimer: ActiveRestTimer;
}) {
  const now = useForegroundClock(restTimer.endsAt);
  const [androidAlarmStatus, setAndroidAlarmStatus] =
    useState<AndroidRestAlarmStatus | null>(() =>
      Platform.OS === "android" ? getAndroidRestAlarmStatus() : null
    );

  useEffect(() => {
    if (Platform.OS !== "android") {
      return;
    }

    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        setAndroidAlarmStatus(getAndroidRestAlarmStatus());
      }
    });

    return () => {
      subscription.remove();
    };
  }, []);

  const { phase: restPhase, durationMs } = getRestReadout(now, restTimer.endsAt);
  const restIsComplete = restPhase !== "counting";
  const overtime = restPhase === "overtime";
  const notificationsBlocked =
    androidAlarmStatus !== null &&
    (!androidAlarmStatus.notificationsEnabled || !androidAlarmStatus.channelEnabled);
  const exactAlarmsMissing =
    androidAlarmStatus !== null &&
    !notificationsBlocked &&
    !androidAlarmStatus.canScheduleExactAlarms;

  return (
    <View
      style={[
        styles.restTimerCard,
        {
          borderColor:
            overtime
              ? theme.palette.danger
              : restIsComplete
              ? theme.palette.success
              : theme.palette.accent,
          backgroundColor: theme.palette.panelSoft,
        },
      ]}
    >
      <View style={styles.restTimerHeaderRow}>
        <AppText variant="micro" tone="muted">
          Rest Timer
        </AppText>
        <AppText
          variant="label"
          style={styles.timerDigits}
          tone={
            overtime
              ? "danger"
              : restIsComplete
              ? "success"
              : "accent"
          }
        >
          {restIsComplete
            ? overtime
              ? `+${formatDuration(durationMs)}`
              : "Ready"
            : formatDuration(durationMs)}
        </AppText>
      </View>
      <AppText tone="muted">
        {overtime
          ? `${restTimer.exerciseName}: overtime rest.`
          : restIsComplete
          ? `${restTimer.exerciseName}: go crush the next set.`
          : `${restTimer.exerciseName}: recover now.`}
      </AppText>
      <RestProgressBar theme={theme} restTimer={restTimer} phase={restPhase} />
      {notificationsBlocked || exactAlarmsMissing ? (
        <View
          style={[
            styles.restAlarmNotice,
            {
              borderColor: `${theme.palette.danger}55`,
              backgroundColor: theme.palette.panel,
            },
          ]}
        >
          <AppText
            variant="micro"
            tone="muted"
            style={styles.restAlarmNoticeText}
          >
            {notificationsBlocked
              ? "Notifications are blocked — rest alerts won't ring."
              : "Exact alarms are off — Android may delay alerts when screen is off."}
          </AppText>
          <Pressable
            onPress={() => {
              if (notificationsBlocked) {
                openAndroidNotificationSettings();
              } else {
                openAndroidExactAlarmSettings();
              }
            }}
            style={({ pressed }) => [
              styles.restAlarmNoticeButton,
              {
                borderColor: theme.palette.accent,
                backgroundColor: `${theme.palette.accent}1f`,
                opacity: pressed ? opacity.pressedSoft : 1,
              },
            ]}
          >
            <AppText variant="micro" tone="accent">
              Enable
            </AppText>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
});

export function SessionSummaryCard({
  controller,
}: {
  controller: WorkoutsScreenController;
}) {
  const { activeSession, theme } = controller;

  if (!activeSession) {
    return null;
  }

  return (
    <View
      style={[
        styles.timerCard,
        {
          borderColor: theme.palette.border,
          backgroundColor: theme.palette.panel,
        },
      ]}
    >
      <AppText variant="micro" tone="muted">
        Session Time
      </AppText>
      <View style={styles.timerValueRow}>
        <SessionElapsedText session={activeSession} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={activeSession.isPaused ? "Resume session timer" : "Pause session timer"}
          onPress={() => {
            void controller.toggleSessionPaused();
          }}
          style={({ pressed }) => [
            styles.timerControlButton,
            {
              borderColor: activeSession.isPaused
                ? theme.palette.accent
                : theme.palette.border,
              backgroundColor: activeSession.isPaused
                ? `${theme.palette.accent}24`
                : theme.palette.panelSoft,
              opacity: pressed ? opacity.pressedSoft : 1,
            },
          ]}
        >
          <Ionicons
            name={activeSession.isPaused ? "play" : "pause"}
            size={sizes.iconLarge}
            color={
              activeSession.isPaused
                ? theme.palette.accent
                : theme.palette.textPrimary
            }
          />
        </Pressable>
      </View>

      {controller.activeRestTimer ? (
        <RestTimerSection key={controller.activeRestTimer.notificationId} theme={theme} restTimer={controller.activeRestTimer} />
      ) : null}

      <View style={styles.sessionStatsRow}>
        <StatCell
          label="Completed"
          value={String(controller.completedSetCount)}
        />
        <StatCell
          label="Total Lifted"
          value={formatWeightFromKg(
            controller.totalSessionVolumeKg,
            controller.effectiveWeightUnit
          )}
        />
        <StatCell
          label="Remaining"
          value={String(
            Math.max(
              0,
              activeSession.sets.filter((setEntry) => !setEntry.isWarmup).length -
                controller.completedSetCount
            )
          )}
        />
      </View>

      {activeSession.restoredFromAppClose && activeSession.isPaused ? (
        <View
          style={[styles.recoveryCard, { borderColor: theme.palette.accent }]}
        >
          <AppText tone="accent">
            Session was paused after app relaunch. Tap Resume to continue the
            timer.
          </AppText>
        </View>
      ) : null}
    </View>
  );
}
