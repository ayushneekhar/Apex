package expo.modules.resttimeralarm

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class RestTimerAlarmModule : Module() {
  private val context: Context?
    get() = appContext.reactContext?.applicationContext

  override fun definition() = ModuleDefinition {
    Name("RestTimerAlarm")

    Function("ensureChannel") {
      ensureChannel()
    }

    Function("schedule") { id: String, triggerAtMs: Double, title: String, body: String ->
      scheduleAlarm(id, triggerAtMs, title, body)
    }

    Function("cancel") { expectedId: String? ->
      cancelAlarm(expectedId)
    }

    Function("dismissDelivered") {
      dismissDelivered()
    }

    Function("getStatus") {
      getStatus()
    }

    Function("openExactAlarmSettings") {
      openExactAlarmSettings()
    }

    Function("openNotificationSettings") {
      openNotificationSettings()
    }

    Function("openAppSettings") {
      openAppSettings()
    }
  }

  private fun ensureChannel(): Boolean {
    val ctx = context ?: return false
    return RestTimerAlarmScheduler.ensureNotificationChannel(ctx)
  }

  private fun scheduleAlarm(
    id: String,
    triggerAtMs: Double,
    title: String,
    body: String,
  ): Map<String, Any?> {
    val ctx = context
      ?: return mapOf(
        "scheduled" to false,
        "exact" to false,
        "mode" to "error",
      )
    val result = RestTimerAlarmScheduler.schedule(
      context = ctx,
      id = id,
      triggerAtMs = triggerAtMs.toLong(),
      title = title,
      body = body,
    )
    return mapOf(
      "scheduled" to result.scheduled,
      "exact" to result.exact,
      "mode" to result.mode,
    )
  }

  private fun cancelAlarm(expectedId: String?): Boolean {
    val ctx = context ?: return false
    return RestTimerAlarmScheduler.cancel(ctx, expectedId)
  }

  private fun dismissDelivered() {
    val ctx = context ?: return
    RestTimerAlarmScheduler.dismissDeliveredNotification(ctx)
  }

  private fun getStatus(): Map<String, Any?> {
    val ctx = context
      ?: return mapOf(
        "notificationsEnabled" to false,
        "channelEnabled" to false,
        "canScheduleExactAlarms" to false,
        "isIgnoringBatteryOptimizations" to false,
        "scheduledAlarmId" to null,
        "scheduledExact" to false,
        "apiLevel" to Build.VERSION.SDK_INT,
      )
    val status = RestTimerAlarmScheduler.getStatus(ctx)
    return mapOf(
      "notificationsEnabled" to status.notificationsEnabled,
      "channelEnabled" to status.channelEnabled,
      "canScheduleExactAlarms" to status.canScheduleExactAlarms,
      "isIgnoringBatteryOptimizations" to status.isIgnoringBatteryOptimizations,
      "scheduledAlarmId" to status.scheduledAlarmId,
      "scheduledExact" to status.scheduledExact,
      "apiLevel" to status.apiLevel,
    )
  }

  private fun openExactAlarmSettings(): Boolean {
    val ctx = context ?: return false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val exactAlarmIntent = Intent(
        Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
        Uri.parse("package:${ctx.packageName}")
      )
      if (launchSettingsIntent(ctx, exactAlarmIntent)) {
        return true
      }
    }
    return launchAppDetailsSettings(ctx)
  }

  private fun openNotificationSettings(): Boolean {
    val ctx = context ?: return false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val notifIntent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
        putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
      }
      if (launchSettingsIntent(ctx, notifIntent)) {
        return true
      }
    }
    return launchAppDetailsSettings(ctx)
  }

  private fun openAppSettings(): Boolean {
    val ctx = context ?: return false
    return launchAppDetailsSettings(ctx)
  }

  private fun launchAppDetailsSettings(context: Context): Boolean {
    val intent = Intent(
      Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
      Uri.parse("package:${context.packageName}")
    )
    return launchSettingsIntent(context, intent)
  }

  private fun launchSettingsIntent(context: Context, intent: Intent): Boolean {
    return try {
      val activity = appContext.currentActivity
      if (activity != null) {
        activity.startActivity(intent)
      } else {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(intent)
      }
      true
    } catch (e: Exception) {
      Log.w("RestTimerAlarmModule", "Failed to launch settings intent ${intent.action}", e)
      false
    }
  }
}
