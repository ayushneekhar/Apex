import { requireOptionalNativeModule } from "expo";

export type AndroidRestAlarmMode =
  | "alarm_clock"
  | "exact_allow_while_idle"
  | "inexact_allow_while_idle"
  | "past"
  | "error";

export type AndroidRestAlarmScheduleResult = {
  scheduled: boolean;
  exact: boolean;
  mode: AndroidRestAlarmMode;
};

export type AndroidRestAlarmStatus = {
  notificationsEnabled: boolean;
  channelEnabled: boolean;
  canScheduleExactAlarms: boolean;
  isIgnoringBatteryOptimizations: boolean;
  scheduledAlarmId: string | null;
  scheduledExact: boolean;
  apiLevel: number;
};

type RestTimerAlarmNativeModule = {
  ensureChannel(): boolean;
  schedule(
    id: string,
    triggerAtMs: number,
    title: string,
    body: string
  ): AndroidRestAlarmScheduleResult;
  cancel(expectedId: string | null): boolean;
  dismissDelivered(): void;
  getStatus(): AndroidRestAlarmStatus;
  openExactAlarmSettings(): boolean;
  openNotificationSettings(): boolean;
  openAppSettings(): boolean;
};

// Optional so JS running on an older binary degrades cleanly to expo-notifications
// instead of throwing at startup.
export const RestTimerAlarm =
  requireOptionalNativeModule<RestTimerAlarmNativeModule>("RestTimerAlarm");
