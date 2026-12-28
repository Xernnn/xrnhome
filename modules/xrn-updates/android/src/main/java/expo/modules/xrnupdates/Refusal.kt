package expo.modules.xrnupdates

import java.io.File
import java.security.MessageDigest

// Why a downloaded APK mustn't go over this app, as a short label, or null when it may: another app,
// another build than the server named, or another signer. The same test as the family's other phone
// apps make. Android refuses another signer too, but only after the owner has said yes, and another
// app it installs beside this one.
internal fun <Signer> refusal(
  packageName: String?,
  build: Long?,
  signers: Set<Signer>,
  ours: String,
  ourSigners: Set<Signer>,
  named: Long,
): String? = when {
  packageName == null || build == null -> "Not an app"
  packageName != ours -> "Another app"
  build != named -> "Wrong build"
  signers.isEmpty() || signers != ourSigners -> "Wrong signer"
  else -> null
}

// In hex, as app.json gives it.
internal fun sha256Of(file: File): String {
  val digest = MessageDigest.getInstance("SHA-256")
  file.inputStream().use { input ->
    val buffer = ByteArray(64 * 1024)
    while (true) {
      val n = input.read(buffer)
      if (n < 0) break
      digest.update(buffer, 0, n)
    }
  }
  return digest.digest().joinToString("") { "%02x".format(it) }
}
