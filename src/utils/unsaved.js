import { useEffect, useRef } from "react";
import { Platform } from "react-native";

// While `held`, the laptop's page asks before it's closed or loaded anew: with the
// browser's own question, or that of the window it's shown in (xrnhub's), which puts
// the same one to it before it drops a page long out of sight. It asks nothing
// otherwise. The phone has no such thing: leaving the app keeps what's typed.
export function useUnsaved(held) {
  const now = useRef(held);
  now.current = held;
  useEffect(() => {
    if (Platform.OS !== "web") {
      return undefined;
    }
    const ask = (event) => {
      if (now.current) {
        event.preventDefault();
      }
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, []);
}
