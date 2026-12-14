package expo.modules.resttimeralarm

import android.Manifest
import android.annotation.SuppressLint
import android.app.AlarmManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import android.os.PowerManager
import android.util.Log
import androidx.core.app.AlarmManagerCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

/**
 * Native Android rest-timer alarm scheduler and synchronous notification poster.
 *
 * Why this exists instead of relying on expo-notifications on Android:
 * 1. expo-notifications dispatches triggered alarms across 3 chained BroadcastReceiver hops
 *    and finally posts the notification inside an unawaited CoroutineScope(Dispatchers.IO).launch.
 *    Under Android Cached App Freezer / Samsung OneUI Freecess, the process is frozen as soon as
 *    onReceive/pendingIntent.finish() returns, so the notification is held until the user opens
 *    the app.
 * 2. expo-notifications uses setExactAndAllowWhileIdle (Doze-throttled to 1/9min per app) or
 *    inexact setAndAllowWhileIdle when SCHEDULE_EXACT_ALARM isn't granted.
 *
 * This scheduler uses AlarmManager.setAlarmClock() (completely exempt from Doze throttling and
 * App Standby on stock Android and Samsung OneUI) and posts NotificationCompat synchronously
 * inside BroadcastReceiver.onReceive() while AlarmManager holds the CPU WakeLock.
 */
internal object RestTimerAlarmScheduler {
  private const val TAG = "RestTimerAlarm"

  const val CHANNEL_ID = "rest-timer-v2"
  private const val LEGACY_CHANNEL_ID = "rest-timer"
  const val ACTION_FIRE_REST_TIMER = "com.neekhar.apex.action.FIRE_REST_TIMER"
  const val ACTION_EXACT_ALARM_PERMISSION_CHANGED =
    "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED"

  private const val PREFS_NAME = "apex_rest_timer_alarm_v1"
  private const val KEY_ID = "id"
  private const val KEY_TITLE = "title"
  private const val KEY_BODY = "body"
  private const val KEY_TRIGGER_AT_MS = "trigger_at_ms"
  private const val KEY_SCHEDULED_EXACT = "scheduled_exact"

  private const val EXTRA_ALARM_ID = "alarm_id"
  private const val EXTRA_TITLE = "title"
  private const val EXTRA_BODY = "body"

  private const val ALARM_REQUEST_CODE = 4201
  private const val SHOW_INTENT_REQUEST_CODE = 4202
  private const val CONTENT_INTENT_REQUEST_CODE = 4203

  private const val NOTIFICATION_TAG = "apex-rest-timer"
  private const val NOTIFICATION_ID = 4201

  // If a reboot or time change occurs just as a rest timer expired, still deliver within 2 minutes.
  private const val MAX_LATE_RECOVERY_WINDOW_MS = 120_000L

  private val VIBRATION_PATTERN = longArrayOf(0L, 220L, 120L, 280L)

  private val immutableFlag: Int =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0

  data class ScheduleResult(
    val scheduled: Boolean,
    val exact: Boolean,
    val mode: String,
  )

  data class AlarmStatus(
    val notificationsEnabled: Boolean,
    val channelEnabled: Boolean,
    val canScheduleExactAlarms: Boolean,
    val isIgnoringBatteryOptimizations: Boolean,
    val scheduledAlarmId: String?,
    val scheduledExact: Boolean,
    val apiLevel: Int,
  )

  private data class StoredAlarm(
    val id: String,
    val title: String,
    val body: String,
    val triggerAtMs: Long,
    val scheduledExact: Boolean,
  )

  fun ensureNotificationChannel(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      return true
    }

    val notificationManager =
      context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return false

    // Remove the old expo-notifications channel so Android Settings doesn't show duplicate channels.
    runCatching {
      if (notificationManager.getNotificationChannel(LEGACY_CHANNEL_ID) != null) {
        notificationManager.deleteNotificationChannel(LEGACY_CHANNEL_ID)
      }
    }

    if (notificationManager.getNotificationChannel(CHANNEL_ID) == null) {
      val soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
      val audioAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .build()

      val channel = NotificationChannel(
        CHANNEL_ID,
        "Rest Timer",
        NotificationManager.IMPORTANCE_HIGH
      ).apply {
        description = "Alerts you immediately when your workout rest timer finishes."
        enableVibration(true)
        vibrationPattern = VIBRATION_PATTERN
        enableLights(true)
        lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        setShowBadge(false)
        setSound(soundUri, audioAttributes)
      }

      notificationManager.createNotificationChannel(channel)
    }

    return true
  }

  fun canScheduleExactAlarms(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
      return true
    }
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return false
    return alarmManager.canScheduleExactAlarms()
  }

  fun isIgnoringBatteryOptimizations(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
      return true
    }
    val powerManager = context.getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return false
    return powerManager.isIgnoringBatteryOptimizations(context.packageName)
  }

  fun areNotificationsEnabled(context: Context): Boolean {
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
      return false
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val permissionState = ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.POST_NOTIFICATIONS
      )
      if (permissionState != PackageManager.PERMISSION_GRANTED) {
        return false
      }
    }
    return true
  }

  fun isChannelEnabled(context: Context): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      return true
    }
    ensureNotificationChannel(context)
    val notificationManager =
      context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return true
    val channel = notificationManager.getNotificationChannel(CHANNEL_ID) ?: return true
    return channel.importance != NotificationManager.IMPORTANCE_NONE
  }

  @Synchronized
  fun getStatus(context: Context): AlarmStatus {
    val appContext = context.applicationContext
    val stored = readStoredAlarm(appContext)
    val pendingExists = findExistingAlarmPendingIntent(appContext) != null
    val activeStored =
      if (stored != null && stored.triggerAtMs > System.currentTimeMillis() && pendingExists) {
        stored
      } else {
        null
      }

    return AlarmStatus(
      notificationsEnabled = areNotificationsEnabled(appContext),
      channelEnabled = isChannelEnabled(appContext),
      canScheduleExactAlarms = canScheduleExactAlarms(appContext),
      isIgnoringBatteryOptimizations = isIgnoringBatteryOptimizations(appContext),
      scheduledAlarmId = activeStored?.id,
      scheduledExact = activeStored?.scheduledExact ?: false,
      apiLevel = Build.VERSION.SDK_INT,
    )
  }

  @Synchronized
  fun schedule(
    context: Context,
    id: String,
    triggerAtMs: Long,
    title: String,
    body: String,
  ): ScheduleResult {
    val appContext = context.applicationContext
    ensureNotificationChannel(appContext)
    dismissDeliveredNotification(appContext)

    if (triggerAtMs <= System.currentTimeMillis()) {
      cancelInternal(appContext)
      return ScheduleResult(scheduled = false, exact = false, mode = "past")
    }

    val scheduleOutcome = scheduleSystemAlarm(appContext, id, triggerAtMs, title, body)
    if (!scheduleOutcome.scheduled) {
      return scheduleOutcome
    }

    saveStoredAlarm(
      appContext,
      StoredAlarm(
        id = id,
        title = title,
        body = body,
        triggerAtMs = triggerAtMs,
        scheduledExact = scheduleOutcome.exact,
      )
    )

    return scheduleOutcome
  }

  @Synchronized
  fun cancel(context: Context, expectedId: String? = null): Boolean {
    val appContext = context.applicationContext
    if (expectedId != null) {
      val stored = readStoredAlarm(appContext)
      // Do not clobber a newer rest timer if an older cancel finishes out of order.
      if (stored != null && stored.id != expectedId) {
        return false
      }
    }

    cancelInternal(appContext)
    dismissDeliveredNotification(appContext)
    return true
  }

  fun dismissDeliveredNotification(context: Context) {
    runCatching {
      NotificationManagerCompat.from(context.applicationContext)
        .cancel(NOTIFICATION_TAG, NOTIFICATION_ID)
    }
  }

  @Synchronized
  fun handleAlarmTriggered(context: Context, intent: Intent) {
    val appContext = context.applicationContext
    val stored = readStoredAlarm(appContext)
    val intentId = intent.getStringExtra(EXTRA_ALARM_ID)

    // Guard against cancelled or superseded alarms.
    if (stored == null) {
      Log.d(TAG, "Ignoring triggered alarm $intentId: no active stored alarm")
      return
    }
    if (intentId != null && stored.id != intentId) {
      Log.d(TAG, "Ignoring stale alarm $intentId: active alarm is ${stored.id}")
      return
    }

    val title = intent.getStringExtra(EXTRA_TITLE) ?: stored.title
    val body = intent.getStringExtra(EXTRA_BODY) ?: stored.body

    clearStoredAlarm(appContext)
    postNotificationSynchronously(appContext, title, body)
  }

  @Synchronized
  fun rescheduleStoredAlarmIfNeeded(context: Context) {
    val appContext = context.applicationContext
    val stored = readStoredAlarm(appContext) ?: return
    val now = System.currentTimeMillis()

    if (stored.triggerAtMs > now) {
      val outcome = scheduleSystemAlarm(
        appContext,
        stored.id,
        stored.triggerAtMs,
        stored.title,
        stored.body
      )
      if (outcome.scheduled) {
        saveStoredAlarm(appContext, stored.copy(scheduledExact = outcome.exact))
      }
      return
    }

    clearStoredAlarm(appContext)
    if (now - stored.triggerAtMs <= MAX_LATE_RECOVERY_WINDOW_MS) {
      postNotificationSynchronously(appContext, stored.title, stored.body)
    }
  }

  private fun scheduleSystemAlarm(
    context: Context,
    id: String,
    triggerAtMs: Long,
    title: String,
    body: String,
  ): ScheduleResult {
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
      ?: return ScheduleResult(scheduled = false, exact = false, mode = "error")

    val alarmPendingIntent = createAlarmPendingIntent(context, id, title, body)

    if (canScheduleExactAlarms(context)) {
      try {
        val showIntent = createLaunchAppPendingIntent(context, SHOW_INTENT_REQUEST_CODE)
        val alarmClockInfo = AlarmManager.AlarmClockInfo(triggerAtMs, showIntent)
        alarmManager.setAlarmClock(alarmClockInfo, alarmPendingIntent)
        return ScheduleResult(scheduled = true, exact = true, mode = "alarm_clock")
      } catch (e: SecurityException) {
        Log.w(TAG, "setAlarmClock rejected by SecurityException, falling back", e)
      } catch (e: Exception) {
        Log.e(TAG, "setAlarmClock failed, falling back", e)
      }
    }

    if (isIgnoringBatteryOptimizations(context)) {
      try {
        AlarmManagerCompat.setExactAndAllowWhileIdle(
          alarmManager,
          AlarmManager.RTC_WAKEUP,
          triggerAtMs,
          alarmPendingIntent
        )
        return ScheduleResult(scheduled = true, exact = true, mode = "exact_allow_while_idle")
      } catch (e: SecurityException) {
        Log.w(TAG, "setExactAndAllowWhileIdle rejected by SecurityException, falling back", e)
      } catch (e: Exception) {
        Log.e(TAG, "setExactAndAllowWhileIdle failed, falling back", e)
      }
    }

    return try {
      AlarmManagerCompat.setAndAllowWhileIdle(
        alarmManager,
        AlarmManager.RTC_WAKEUP,
        triggerAtMs,
        alarmPendingIntent
      )
      ScheduleResult(scheduled = true, exact = false, mode = "inexact_allow_while_idle")
    } catch (e: Exception) {
      Log.e(TAG, "Failed to schedule fallback rest timer alarm", e)
      ScheduleResult(scheduled = false, exact = false, mode = "error")
    }
  }

  private fun cancelInternal(context: Context) {
    val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
    findExistingAlarmPendingIntent(context)?.let { pendingIntent ->
      runCatching { alarmManager?.cancel(pendingIntent) }
      runCatching { pendingIntent.cancel() }
    }
    clearStoredAlarm(context)
  }

  @SuppressLint("MissingPermission")
  private fun postNotificationSynchronously(context: Context, title: String, body: String) {
    if (!areNotificationsEnabled(context)) {
      Log.w(TAG, "Notifications are disabled or POST_NOTIFICATIONS not granted; skipping post")
      return
    }

    ensureNotificationChannel(context)

    val builder = NotificationCompat.Builder(context, CHANNEL_ID)
      .setSmallIcon(R.drawable.ic_rest_timer_notification)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setCategory(NotificationCompat.CATEGORY_ALARM)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setAutoCancel(true)
      .setOnlyAlertOnce(false)
      .setWhen(System.currentTimeMillis())
      .setShowWhen(true)
      .setDefaults(NotificationCompat.DEFAULT_ALL)

    createLaunchAppPendingIntent(context, CONTENT_INTENT_REQUEST_CODE)?.let { contentIntent ->
      builder.setContentIntent(contentIntent)
    }

    try {
      NotificationManagerCompat.from(context).notify(
        NOTIFICATION_TAG,
        NOTIFICATION_ID,
        builder.build()
      )
    } catch (e: SecurityException) {
      Log.e(TAG, "SecurityException posting rest timer notification", e)
    } catch (e: Exception) {
      Log.e(TAG, "Failed to post rest timer notification", e)
    }
  }

  private fun createAlarmPendingIntent(
    context: Context,
    id: String,
    title: String,
    body: String,
  ): PendingIntent {
    val intent = Intent(context, RestTimerAlarmReceiver::class.java).apply {
      action = ACTION_FIRE_REST_TIMER
      putExtra(EXTRA_ALARM_ID, id)
      putExtra(EXTRA_TITLE, title)
      putExtra(EXTRA_BODY, body)
    }
    return PendingIntent.getBroadcast(
      context,
      ALARM_REQUEST_CODE,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or immutableFlag
    )
  }

  private fun findExistingAlarmPendingIntent(context: Context): PendingIntent? {
    val intent = Intent(context, RestTimerAlarmReceiver::class.java).apply {
      action = ACTION_FIRE_REST_TIMER
    }
    return PendingIntent.getBroadcast(
      context,
      ALARM_REQUEST_CODE,
      intent,
      PendingIntent.FLAG_NO_CREATE or immutableFlag
    )
  }

  private fun createLaunchAppPendingIntent(context: Context, requestCode: Int): PendingIntent? {
    val launchIntent = runCatching {
      context.packageManager.getLaunchIntentForPackage(context.packageName)
    }.getOrNull() ?: return null

    launchIntent.addFlags(
      Intent.FLAG_ACTIVITY_NEW_TASK or
        Intent.FLAG_ACTIVITY_SINGLE_TOP or
        Intent.FLAG_ACTIVITY_CLEAR_TOP
    )

    return PendingIntent.getActivity(
      context,
      requestCode,
      launchIntent,
      PendingIntent.FLAG_UPDATE_CURRENT or immutableFlag
    )
  }

  private fun prefs(context: Context) =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  private fun saveStoredAlarm(context: Context, alarm: StoredAlarm) {
    runCatching {
      prefs(context).edit()
        .putString(KEY_ID, alarm.id)
        .putString(KEY_TITLE, alarm.title)
        .putString(KEY_BODY, alarm.body)
        .putLong(KEY_TRIGGER_AT_MS, alarm.triggerAtMs)
        .putBoolean(KEY_SCHEDULED_EXACT, alarm.scheduledExact)
        .commit()
    }
  }

  private fun readStoredAlarm(context: Context): StoredAlarm? {
    return runCatching {
      val p = prefs(context)
      val id = p.getString(KEY_ID, null) ?: return null
      val title = p.getString(KEY_TITLE, null) ?: "Rest complete"
      val body = p.getString(KEY_BODY, null) ?: "You can start your next set now."
      val triggerAtMs = p.getLong(KEY_TRIGGER_AT_MS, 0L)
      val scheduledExact = p.getBoolean(KEY_SCHEDULED_EXACT, false)
      if (triggerAtMs <= 0L) return null
      StoredAlarm(
        id = id,
        title = title,
        body = body,
        triggerAtMs = triggerAtMs,
        scheduledExact = scheduledExact,
      )
    }.getOrNull()
  }

  private fun clearStoredAlarm(context: Context) {
    runCatching {
      prefs(context).edit().clear().commit()
    }
  }
}
