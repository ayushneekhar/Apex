import { useNavigation } from "@react-navigation/native";
import { useCallback, useEffect, useState } from "react";
import { AppState, Platform, View } from "react-native";

import { AppText } from "@/components/ui/app-text";
import { NeonButton } from "@/components/ui/neon-button";
import { useAppTheme } from "@/hooks/use-app-theme";
import {
  getAndroidRestAlarmStatus,
  openAndroidAppSettings,
  openAndroidExactAlarmSettings,
  openAndroidNotificationSettings,
  requestRestNotificationPermission,
  scheduleTestRestNotification,
} from "@/lib/rest-notifications";
import type { AndroidRestAlarmStatus } from "@/modules/rest-timer-alarm";
import { useAppStore } from "@/store/use-app-store";

import { styles } from "../SettingsScreen.styles";

export function RestTimerAlertsSection() {
  const theme = useAppTheme();
  const navigation = useNavigation();
  const [status, setStatus] = useState<AndroidRestAlarmStatus | null>(() =>
    Platform.OS === "android" ? getAndroidRestAlarmStatus() : null
  );
  const [testBusy, setTestBusy] = useState(false);
  const [testMessage, setTestMessage] = useState<string | null>(null);

  const refreshStatus = useCallback(() => {
    if (Platform.OS !== "android") {
      return;
    }
    setStatus(getAndroidRestAlarmStatus());
  }, []);

  useEffect(() => {
    if (Platform.OS !== "android") {
      return;
    }

    const unsubscribeFocus = navigation.addListener("focus", refreshStatus);
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        refreshStatus();
      }
    });

    return () => {
      unsubscribeFocus();
      subscription.remove();
    };
  }, [navigation, refreshStatus]);

  const handleEnableNotifications = useCallback(async () => {
    const granted = await requestRestNotificationPermission();
    refreshStatus();
    if (!granted) {
      openAndroidNotificationSettings();
    }
  }, [refreshStatus]);

  const handleSendTestAlert = useCallback(async () => {
    const activeRestTimer = useAppStore.getState().activeSession?.restTimer ?? null;
    if (activeRestTimer && activeRestTimer.endsAt > Date.now()) {
      setTestMessage("Wait for your active rest timer to finish before running a test alert.");
      return;
    }

    setTestBusy(true);
    setTestMessage(null);

    try {
      const result = await scheduleTestRestNotification(5_000);
      refreshStatus();

      if (!result || !result.scheduled) {
        setTestMessage("Notifications are blocked — allow notifications first.");
      } else if (result.exact) {
        setTestMessage("Test alert scheduled in 5s (exact alarm) — lock your screen now to verify.");
      } else {
        setTestMessage(
          "Test alert scheduled in 5s (inexact fallback) — enable Exact Alarms above for on-time delivery."
        );
      }
    } catch (error) {
      setTestMessage(
        error instanceof Error ? error.message : "Could not schedule test alert."
      );
    } finally {
      setTestBusy(false);
    }
  }, [refreshStatus]);

  if (Platform.OS !== "android" || !status) {
    return null;
  }

  const notificationsOk = status.notificationsEnabled && status.channelEnabled;
  const exactAlarmsOk = status.canScheduleExactAlarms;
  const batteryUnrestricted = status.isIgnoringBatteryOptimizations;

  return (
    <View
      style={[
        styles.card,
        {
          borderColor:
            !notificationsOk || !exactAlarmsOk
              ? `${theme.palette.danger}55`
              : theme.palette.border,
          backgroundColor: theme.palette.panel,
        },
      ]}
    >
      <AppText variant="heading">Rest Timer Alerts</AppText>
      <AppText tone="muted">
        Uses native Android alarm scheduling so rest notifications fire on time
        even when your screen is locked or Apex is in the background.
      </AppText>

      <View style={styles.infoList}>
        <View
          style={[
            styles.infoRow,
            {
              borderColor: theme.palette.border,
              backgroundColor: theme.palette.panelSoft,
            },
          ]}
        >
          <AppText variant="micro" tone="muted">
            Notifications
          </AppText>
          <AppText tone={notificationsOk ? "accent" : "danger"}>
            {notificationsOk
              ? "Allowed"
              : !status.notificationsEnabled
                ? "Blocked"
                : "Channel muted"}
          </AppText>
        </View>

        <View
          style={[
            styles.infoRow,
            {
              borderColor: theme.palette.border,
              backgroundColor: theme.palette.panelSoft,
            },
          ]}
        >
          <AppText variant="micro" tone="muted">
            Exact alarms
          </AppText>
          <AppText tone={exactAlarmsOk ? "accent" : "danger"}>
            {exactAlarmsOk ? "Allowed" : "Off (delayed)"}
          </AppText>
        </View>

        <View
          style={[
            styles.infoRow,
            {
              borderColor: theme.palette.border,
              backgroundColor: theme.palette.panelSoft,
            },
          ]}
        >
          <AppText variant="micro" tone="muted">
            Battery mode
          </AppText>
          <AppText tone={batteryUnrestricted ? "accent" : "muted"}>
            {batteryUnrestricted ? "Unrestricted" : "Optimized"}
          </AppText>
        </View>
      </View>

      <View style={styles.backupActions}>
        {!notificationsOk ? (
          <NeonButton
            title="Enable Notifications"
            onPress={() => {
              void handleEnableNotifications();
            }}
          />
        ) : null}

        {!exactAlarmsOk ? (
          <NeonButton
            title="Allow Exact Alarms"
            onPress={() => {
              openAndroidExactAlarmSettings();
            }}
          />
        ) : null}

        {!batteryUnrestricted ? (
          <NeonButton
            title="Open App Battery Settings"
            variant="ghost"
            onPress={() => {
              openAndroidAppSettings();
            }}
          />
        ) : null}

        <NeonButton
          title={testBusy ? "Scheduling..." : "Test Alert (5s)"}
          variant="ghost"
          onPress={() => {
            void handleSendTestAlert();
          }}
          disabled={testBusy}
        />
      </View>

      {testMessage ? <AppText tone="muted">{testMessage}</AppText> : null}
    </View>
  );
}
