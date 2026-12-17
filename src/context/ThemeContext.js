import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useCallback,
} from "react";
import { useColorScheme } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { LIGHT_COLORS, DARK_COLORS } from "../utils/constants";
import { LOOK_KEY, THEME_KEY, moveLegacyKeys } from "../utils/storage";

const ThemeContext = createContext(null);

export function ThemeProvider({ children }) {
  const systemScheme = useColorScheme();
  const [mode, setModeState] = useState("system");
  // "pictures": items show their photo, or their category's icon; "text": only
  // their names, so a room fits twice as many.
  const [look, setLookState] = useState("pictures");
  // Nothing is drawn until both are read, so a start never shows a moment of
  // the other theme, or of pictures where the choice is text only.
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await moveLegacyKeys();
        const [[, stored], [, storedLook]] = await AsyncStorage.multiGet([
          THEME_KEY,
          LOOK_KEY,
        ]);
        if (
          mounted &&
          (stored === "light" || stored === "dark" || stored === "system")
        ) {
          setModeState(stored);
        }
        if (mounted && (storedLook === "pictures" || storedLook === "text")) {
          setLookState(storedLook);
        }
      } catch (error) {
        console.error("Failed to load theme mode:", error);
      } finally {
        if (mounted) {
          setLoaded(true);
        }
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const persistMode = useCallback(async (nextMode) => {
    try {
      await AsyncStorage.setItem(THEME_KEY, nextMode);
    } catch (error) {
      console.error("Failed to save theme mode:", error);
    }
  }, []);

  const setMode = useCallback(
    (nextMode) => {
      setModeState(nextMode);
      persistMode(nextMode);
    },
    [persistMode]
  );

  const setLook = useCallback((nextLook) => {
    setLookState(nextLook);
    AsyncStorage.setItem(LOOK_KEY, nextLook).catch((error) => {
      console.error("Failed to save the look:", error);
    });
  }, []);

  const isDark =
    mode === "system" ? systemScheme === "dark" : mode === "dark";

  const colors = isDark ? DARK_COLORS : LIGHT_COLORS;

  const pictures = look === "pictures";

  const value = useMemo(
    () => ({ mode, isDark, colors, setMode, look, pictures, setLook }),
    [mode, isDark, colors, setMode, look, pictures, setLook]
  );

  return (
    <ThemeContext.Provider value={value}>{loaded ? children : null}</ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return ctx;
}

export default ThemeContext;
