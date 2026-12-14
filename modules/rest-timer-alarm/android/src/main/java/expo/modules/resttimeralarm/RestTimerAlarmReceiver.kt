package expo.modules.resttimeralarm

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

/**
 * Receives rest-timer alarms and system lifecycle broadcasts.
 *
 * Intentionally executes synchronously on the receiver thread (completing in a few milliseconds)
 * with no chained broadcasts or background coroutines, so AlarmManager's CPU WakeLock stays
 * held through NotificationManagerCompat.notify() and Android's Cached App Freezer / Samsung
 * Freecess cannot freeze the process before the notification is posted.
 */
class RestTimerAlarmReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    val action = intent?.action ?: return

    try {
      when (action) {
        RestTimerAlarmScheduler.ACTION_FIRE_REST_TIMER -> {
          RestTimerAlarmScheduler.handleAlarmTriggered(context, intent)
        }
        Intent.ACTION_BOOT_COMPLETED,
        Intent.ACTION_MY_PACKAGE_REPLACED,
        RestTimerAlarmScheduler.ACTION_EXACT_ALARM_PERMISSION_CHANGED,
        Intent.ACTION_TIME_CHANGED,
        Intent.ACTION_TIMEZONE_CHANGED -> {
          RestTimerAlarmScheduler.rescheduleStoredAlarmIfNeeded(context)
        }
      }
    } catch (e: Exception) {
      Log.e("RestTimerAlarmReceiver", "Unhandled error processing action $action", e)
    }
  }
}
