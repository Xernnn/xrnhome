package expo.modules.xrnupdates

import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.content.pm.Signature
import android.net.Uri
import android.os.Build
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

// What src/utils/updates.js asks about an update it has downloaded, before Android's installer sees
// it. Both read the whole file, off the JavaScript thread.
class XrnUpdatesModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("XrnUpdates")

    AsyncFunction("sha256") { uri: String ->
      sha256Of(fileOf(uri))
    }

    AsyncFunction("refusal") { uri: String, build: Long ->
      val context = appContext.reactContext ?: throw Exceptions.ReactContextLost()
      val packages = context.packageManager
      val archive = packages.getPackageArchiveInfo(fileOf(uri).path, SIGNATURES)
      val mine = packages.getPackageInfo(context.packageName, SIGNATURES)
      refusal(
        archive?.packageName, archive?.let(::buildOf), archive?.let(::signersOf).orEmpty(),
        context.packageName, signersOf(mine), build,
      )
    }
  }

  private fun fileOf(uri: String) = File(requireNotNull(Uri.parse(uri).path) { "not a file" })

  @Suppress("DEPRECATION") // for Android 8 and older
  private companion object {
    val SIGNATURES =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) PackageManager.GET_SIGNING_CERTIFICATES
      else PackageManager.GET_SIGNATURES

    fun buildOf(info: PackageInfo): Long =
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode else info.versionCode.toLong()

    fun signersOf(info: PackageInfo): Set<Signature> =
      (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.signingInfo?.apkContentsSigners else info.signatures)
        ?.toSet().orEmpty()
  }
}
