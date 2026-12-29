package expo.modules.xrngzip

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.ByteArrayOutputStream
import java.util.zip.GZIPOutputStream

// The inventory on its way to the home server (src/utils/sync.js), a tenth of the size.
class XrnGzipModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("XrnGzip")

    AsyncFunction("gzip") { text: String -> gzip(text) }
  }
}

internal fun gzip(text: String): ByteArray {
  val out = ByteArrayOutputStream()
  GZIPOutputStream(out).use { it.write(text.toByteArray()) }
  return out.toByteArray()
}
