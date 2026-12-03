package expo.modules.xrnexactalarms

import android.app.AlarmManager
import android.content.Context
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Whether this app may set exact alarms, the same test expo-notifications makes
// when it sets one. checkSelfPermission can't answer it: SCHEDULE_EXACT_ALARM is
// granted at install and allowed or not through an app op.
class XrnExactAlarmsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("XrnExactAlarms")

    Function("canScheduleExact") {
      canScheduleExact()
    }
  }

  private fun canScheduleExact(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
      return true
    }
    val context = appContext.reactContext ?: return false
    val alarms = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
    return alarms.canScheduleExactAlarms()
  }
}
