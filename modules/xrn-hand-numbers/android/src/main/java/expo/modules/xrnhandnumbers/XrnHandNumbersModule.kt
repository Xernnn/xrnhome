package expo.modules.xrnhandnumbers

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

// Nothing to call: it is here so that autolinking brings in XrnHandNumbersPackage.
class XrnHandNumbersModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("XrnHandNumbers")
  }
}
