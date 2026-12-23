package expo.modules.xrnlauncher

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Nothing to call: it is here so that autolinking brings in LinkActivity and the
// shortcuts' resources.
class XrnLauncherModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("XrnLauncher")
  }
}
