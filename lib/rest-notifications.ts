import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';

import {
  RestTimerAlarm,
  type AndroidRestAlarmScheduleResult,
  type AndroidRestAlarmStatus,
} from '@/modules/rest-timer-alarm';
import type { ActiveRestTimer } from '@/types/workout';

const REST_TIMER_CHANNEL_ID = 'rest-timer';

let notificationHandlerConfigured = false;
let restChannelConfigured = false;
let legacyExpoNotificationsCleared = false;
let notificationOpChain: Promise<unknown> = Promise.resolve();

function isNativeAndroidAlarmAvailable(): boolean {
  return Platform.OS === 'android' && RestTimerAlarm !== null;
}

function enqueueNotificationOp<T>(operation: () => Promise<T>): Promise<T> {
  const next = notificationOpChain.then(operation, operation);
  notificationOpChain = next.catch(() => undefined);
  return next;
}

export function createRestNotificationId(setId: string, endsAt: number): string {
  return `rest-timer:${setId}:${endsAt}`;
}

function configureNotificationHandler() {
  if (notificationHandlerConfigured) {
    return;
  }

  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });

  notificationHandlerConfigured = true;
}

function isIosStatusGranted(status: Notifications.NotificationPermissionsStatus): boolean {
  const iosStatus = status.ios?.status;

  return (
    iosStatus === Notifications.IosAuthorizationStatus.AUTHORIZED ||
    iosStatus === Notifications.IosAuthorizationStatus.PROVISIONAL ||
    iosStatus === Notifications.IosAuthorizationStatus.EPHEMERAL
  );
}

async function ensureRestNotificationChannel() {
  if (Platform.OS !== 'android' || restChannelConfigured) {
    return;
  }

  if (RestTimerAlarm) {
    RestTimerAlarm.ensureChannel();
    restChannelConfigured = true;
    return;
  }

  await Notifications.setNotificationChannelAsync(REST_TIMER_CHANNEL_ID, {
    name: 'Rest Timer',
    description: 'Alerts you when your rest timer is complete.',
    importance: Notifications.AndroidImportance.HIGH,
    sound: 'default',
  });

  restChannelConfigured = true;
}

async function clearLegacyExpoScheduledRestNotificationsOnce(): Promise<void> {
  if (!isNativeAndroidAlarmAvailable() || legacyExpoNotificationsCleared) {
    return;
  }

  legacyExpoNotificationsCleared = true;

  try {
    const scheduled = await Notifications.getAllScheduledNotificationsAsync();
    const restIds = scheduled
      .map((req) => req.identifier)
      .filter((id) => id.startsWith('rest-timer:'));

    await Promise.all(
      restIds.map((id) =>
        Notifications.cancelScheduledNotificationAsync(id).catch(() => undefined)
      )
    );
  } catch {
    // Best-effort cleanup for upgrades from older binaries.
  }
}

async function hasNotificationPermission(requestIfNeeded: boolean): Promise<boolean> {
  if (Platform.OS === 'web') {
    return false;
  }

  const current = await Notifications.getPermissionsAsync();

  if (isNativeAndroidAlarmAvailable()) {
    const nativeEnabled = RestTimerAlarm?.getStatus().notificationsEnabled ?? false;
    if (current.granted && nativeEnabled) {
      return true;
    }

    if (!requestIfNeeded || !current.canAskAgain) {
      return false;
    }

    const requested = await Notifications.requestPermissionsAsync();
    const nativeEnabledAfter = RestTimerAlarm?.getStatus().notificationsEnabled ?? false;
    return requested.granted && nativeEnabledAfter;
  }

  if (current.granted || isIosStatusGranted(current)) {
    return true;
  }

  if (!requestIfNeeded || !current.canAskAgain) {
    return false;
  }

  const requested = await Notifications.requestPermissionsAsync();
  return requested.granted || isIosStatusGranted(requested);
}

export function getAndroidRestAlarmStatus(): AndroidRestAlarmStatus | null {
  if (!isNativeAndroidAlarmAvailable() || !RestTimerAlarm) {
    return null;
  }

  return RestTimerAlarm.getStatus();
}

export function openAndroidExactAlarmSettings(): boolean {
  if (!isNativeAndroidAlarmAvailable() || !RestTimerAlarm) {
    return false;
  }

  return RestTimerAlarm.openExactAlarmSettings();
}

export function openAndroidNotificationSettings(): boolean {
  if (!isNativeAndroidAlarmAvailable() || !RestTimerAlarm) {
    return false;
  }

  return RestTimerAlarm.openNotificationSettings();
}

export function openAndroidAppSettings(): boolean {
  if (!isNativeAndroidAlarmAvailable() || !RestTimerAlarm) {
    return false;
  }

  return RestTimerAlarm.openAppSettings();
}

export async function configureRestNotifications(): Promise<void> {
  if (Platform.OS === 'web') {
    return;
  }

  configureNotificationHandler();
  await ensureRestNotificationChannel();
}

export async function requestRestNotificationPermission(): Promise<boolean> {
  await configureRestNotifications();
  return hasNotificationPermission(true);
}

export async function isRestNotificationScheduled(notificationId: string): Promise<boolean> {
  if (Platform.OS === 'web') {
    return false;
  }

  if (isNativeAndroidAlarmAvailable() && RestTimerAlarm) {
    return RestTimerAlarm.getStatus().scheduledAlarmId === notificationId;
  }

  const requests = await Notifications.getAllScheduledNotificationsAsync();
  return requests.some((request) => request.identifier === notificationId);
}

async function scheduleRestCompleteNotificationInternal(
  restTimer: ActiveRestTimer,
  requestPermission: boolean
): Promise<string | null> {
  await configureRestNotifications();

  const hasPermission = await hasNotificationPermission(requestPermission);

  if (!hasPermission || restTimer.endsAt <= Date.now()) {
    return null;
  }

  if (isNativeAndroidAlarmAvailable() && RestTimerAlarm) {
    await clearLegacyExpoScheduledRestNotificationsOnce();

    const result = RestTimerAlarm.schedule(
      restTimer.notificationId,
      restTimer.endsAt,
      'Rest complete',
      `${restTimer.exerciseName}: You can start your next set now.`
    );

    return result.scheduled ? restTimer.notificationId : null;
  }

  const notificationId = await Notifications.scheduleNotificationAsync({
    identifier: restTimer.notificationId,
    content: {
      title: 'Rest complete',
      body: `${restTimer.exerciseName}: You can start your next set now.`,
      sound: 'default',
      data: {
        type: 'rest-complete',
        setId: restTimer.setId,
        endsAt: restTimer.endsAt,
      },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: new Date(restTimer.endsAt),
      ...(Platform.OS === 'android' ? { channelId: REST_TIMER_CHANNEL_ID } : {}),
    },
  });

  return notificationId;
}

export function scheduleRestCompleteNotification(
  restTimer: ActiveRestTimer,
  requestPermission = true
): Promise<string | null> {
  return enqueueNotificationOp(() =>
    scheduleRestCompleteNotificationInternal(restTimer, requestPermission)
  );
}

export function syncRestCompleteNotification(
  restTimer: ActiveRestTimer | null
): Promise<string | null> {
  return enqueueNotificationOp(async () => {
    if (!restTimer || restTimer.endsAt <= Date.now()) {
      return null;
    }

    await configureRestNotifications();

    if (!(await hasNotificationPermission(false))) {
      return null;
    }

    if (isNativeAndroidAlarmAvailable() && RestTimerAlarm) {
      const status = RestTimerAlarm.getStatus();
      const alreadyScheduled = status.scheduledAlarmId === restTimer.notificationId;
      const needsExactUpgrade = status.canScheduleExactAlarms && !status.scheduledExact;

      if (alreadyScheduled && !needsExactUpgrade) {
        return restTimer.notificationId;
      }

      return scheduleRestCompleteNotificationInternal(restTimer, false);
    }

    if (await isRestNotificationScheduled(restTimer.notificationId)) {
      return restTimer.notificationId;
    }

    return scheduleRestCompleteNotificationInternal(restTimer, false);
  });
}

export function cancelScheduledNotification(notificationId: string | null): Promise<void> {
  return enqueueNotificationOp(async () => {
    if (!notificationId || Platform.OS === 'web') {
      return;
    }

    if (isNativeAndroidAlarmAvailable() && RestTimerAlarm) {
      RestTimerAlarm.cancel(notificationId);
      await Notifications.cancelScheduledNotificationAsync(notificationId).catch(() => undefined);
      return;
    }

    await Notifications.cancelScheduledNotificationAsync(notificationId);
  });
}

export async function dismissDeliveredRestNotification(): Promise<void> {
  if (Platform.OS === 'web') {
    return;
  }

  if (isNativeAndroidAlarmAvailable() && RestTimerAlarm) {
    RestTimerAlarm.dismissDelivered();
  }
}

export function scheduleTestRestNotification(
  delayMs = 5_000
): Promise<AndroidRestAlarmScheduleResult | null> {
  return enqueueNotificationOp(async () => {
    if (!isNativeAndroidAlarmAvailable() || !RestTimerAlarm) {
      return null;
    }

    await configureRestNotifications();
    const hasPermission = await hasNotificationPermission(true);
    if (!hasPermission) {
      return { scheduled: false, exact: false, mode: 'error' };
    }

    const triggerAtMs = Date.now() + Math.max(1_000, delayMs);
    return RestTimerAlarm.schedule(
      `rest-timer:test:${triggerAtMs}`,
      triggerAtMs,
      'Rest complete (Test)',
      'Background rest timer alerts are working on time.'
    );
  });
}
