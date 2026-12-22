package expo.modules.xrnhandnumbers

import android.app.Application
import android.content.Context
import android.graphics.Typeface
import android.graphics.fonts.Font
import android.graphics.fonts.FontFamily
import android.graphics.fonts.FontStyle
import android.os.Build
import android.util.Log
import androidx.annotation.RequiresApi
import com.facebook.react.common.assets.ReactFontManager
import expo.modules.core.interfaces.ApplicationLifecycleListener
import expo.modules.core.interfaces.Package

// The xrn apps' numbers are handwritten and their words are MiSans. The numbers are a font of their own,
// xrn_hand.ttf, asked first; MiSans, as Xiaomi made it, stands behind it for everything else. Its licence
// allows no changed copy, so never merge the two files. Android keeps a comma, full stop or colon in the
// font of the character before it: handwritten after a figure, MiSans after a word.
class XrnHandNumbersPackage : Package {
  override fun createApplicationLifecycleListeners(context: Context): List<ApplicationLifecycleListener> =
    listOf(object : ApplicationLifecycleListener {
      // Runs after expo-font has given React Native its "MiSans", which this one then replaces.
      override fun onCreate(application: Application) {
        if (Build.VERSION.SDK_INT < 29) return
        try {
          ReactFontManager.getInstance().addCustomFont("MiSans", chain(application))
        } catch (error: Exception) {
          Log.w("XrnHandNumbers", "The numbers stay in MiSans", error)
        }
      }
    })
}

// app.json's MiSans files, and the place on the numbers' own weight axis that goes with each.
private val WEIGHTS = listOf(
  Triple("regular", 400, 330),
  Triple("medium", 500, 380),
  Triple("demibold", 600, 450),
  Triple("semibold", 700, 520),
)

@RequiresApi(29)
private fun chain(context: Context): Typeface {
  val resources = context.resources
  fun family(file: (String) -> Int): FontFamily {
    val fonts = WEIGHTS.map { (name, weight, wght) ->
      Font.Builder(resources, file(name)).setFontVariationSettings("'wght' $wght").setWeight(weight).build()
    }
    return FontFamily.Builder(fonts.first()).apply { fonts.drop(1).forEach(::addFont) }.build()
  }
  val words = family { name ->
    resources.getIdentifier("mi_sans_latin_$name", "font", context.packageName).also { check(it != 0) { "no mi_sans_latin_$name" } }
  }
  return Typeface.CustomFallbackBuilder(family { R.font.xrn_hand })
    .addCustomFallback(words)
    .setStyle(FontStyle(400, FontStyle.FONT_SLANT_UPRIGHT))
    .setSystemFallback("sans-serif")
    .build()
}
