// Whether the phone lets this app set exact alarms: true or false on a build
// that has the module (modules/xrn-exact-alarms/android), null where nobody can
// tell (the laptop version, Expo Go).
import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";

const native =
  Platform.OS === "android" ? requireOptionalNativeModule("XrnExactAlarms") : null;

export function canScheduleExact() {
  if (!native) {
    return null;
  }
  try {
    return !!native.canScheduleExact();
  } catch (error) {
    console.error("Failed to check exact alarms:", error);
    return null;
  }
}
