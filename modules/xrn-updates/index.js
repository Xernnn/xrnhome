// What the phone itself can say about a downloaded update (src/utils/updates.js):
// its SHA-256, and whether it is this app, that build and signed with the same key
// as the installed one. Null where there's nothing to update (the laptop version,
// Expo Go).
import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";

export default Platform.OS === "android" ? requireOptionalNativeModule("XrnUpdates") : null;
