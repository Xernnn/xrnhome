package expo.modules.xrnlauncher

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.os.Bundle

// Where the app icon's long-press menu comes in (res/xml/xrn_shortcuts.xml): it
// shows nothing and opens the app with the link in its place, which
// src/utils/itemLinks.js follows. The link gets the time (`at`), because Android
// hands an app it had stopped the link it was first opened with: without the time,
// opening the app from its icon days later would bring up a new item again.
class LinkActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    linkOf(intent)?.let(::open)
    finish()
  }

  // Any app can start this one, so only the links the menu has go further.
  private fun linkOf(intent: Intent): Uri? =
    intent.data?.takeIf { intent.action == Intent.ACTION_VIEW && it.toString() in LINKS }

  private fun open(link: Uri) {
    val app = packageManager.getLaunchIntentForPackage(packageName)?.component ?: return
    val stamped = link.buildUpon()
      .appendQueryParameter("at", System.currentTimeMillis().toString())
      .build()
    try {
      startActivity(
        Intent(Intent.ACTION_VIEW, stamped).setComponent(app).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      )
    } catch (_: ActivityNotFoundException) {
      // no app to open: nothing to show either
    }
  }

  private companion object {
    val LINKS = setOf("xrnhome://shopping", "xrnhome://add")
  }
}
