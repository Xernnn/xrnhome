// Text gzipped off the JavaScript thread, by the phone or, for the laptop version,
// the browser. Null where neither can (Expo Go, an old browser).
import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";

const native = Platform.OS === "android" ? requireOptionalNativeModule("XrnGzip") : null;

export const gzip = async (text) => {
  if (native) {
    return native.gzip(text);
  }
  if (Platform.OS === "web" && typeof CompressionStream === "function") {
    const packed = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
    return new Uint8Array(await new Response(packed).arrayBuffer());
  }
  return null;
};
