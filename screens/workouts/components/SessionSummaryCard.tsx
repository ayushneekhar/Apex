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
import { RestProgressBar, type RestPhase } from "./RestProgressBar";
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

/** Isolated 1Hz leaf timer so only this text node re-renders every second. */
const SessionElapsedText = memo(function SessionElapsedText({
  session,
}: {
  session: ActiveWorkoutSession;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const tick = () => {
      setNow(Date.now());
    };
    const immediateId = setTimeout(tick, 0);
    if (session.isPaused) {
      return () => {
        clearTimeout(immediateId);
      };
    }

    const intervalId = setInterval(tick, 1000);

    return () => {
      clearTimeout(immediateId);
      clearInterval(intervalId);
    };
  }, [session.isPaused, session.pauseStartedAt, session.startedAt, session.totalPausedMs]);

  return (
    <AppText variant="display">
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
  const [now, setNow] = useState(() => Date.now());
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

  useEffect(() => {
    const tick = () => {
      setNow(Date.now());
    };
    const immediateId = setTimeout(tick, 0);
    const intervalId = setInterval(tick, 1000);

    return () => {
      clearTimeout(immediateId);
      clearInterval(intervalId);
    };
  }, [restTimer.endsAt, restTimer.setId]);

  const restRemainingMs = Math.max(0, restTimer.endsAt - now);
  const restOvertimeMs = Math.max(0, now - restTimer.endsAt);
  const restIsComplete = restRemainingMs === 0;
  const restPhase: RestPhase =
    restOvertimeMs > 0 ? "overtime" : restIsComplete ? "ready" : "counting";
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
            restOvertimeMs > 0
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
          tone={
            restOvertimeMs > 0
              ? "danger"
              : restIsComplete
              ? "success"
              : "accent"
          }
        >
          {restIsComplete
            ? restOvertimeMs > 0
              ? `+${formatDuration(restOvertimeMs)}`
              : "Ready"
            : formatDuration(restRemainingMs)}
        </AppText>
      </View>
      <AppText tone="muted">
        {restOvertimeMs > 0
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
        <RestTimerSection theme={theme} restTimer={controller.activeRestTimer} />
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
