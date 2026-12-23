// How much is left of the open one, as a bar to drag or tap in steps of ten: the
// further left, the emptier. It follows the finger and says where it is
// (`onSlide`); letting go sets it (`onChange`), and all the way left finishes it.
import React, { useMemo, useRef, useState } from "react";
import { PanResponder, StyleSheet, View } from "react-native";

import { useTheme } from "../context/ThemeContext";
import { haptics } from "../utils/haptics";
import { OPENED_STEP, mixHex, roundPercent } from "../utils/constants";

const HEIGHT = 40;

// The level at `x` on a bar `width` wide.
export const levelAt = (x, width) => (width > 0 ? roundPercent((x / width) * 100) : 0);

export default function LevelBar({ value, color, onSlide, onChange }) {
  const { colors, isDark } = useTheme();
  const [slid, setSlid] = useState(null);
  const width = useRef(0);
  const start = useRef(0);
  // The handlers are made once, so what they call is kept up to date here.
  const live = useRef({});
  live.current = { onSlide, onChange };
  const at = useRef(null);

  const slide = (level) => {
    if (level !== at.current) {
      if (at.current !== null) {
        haptics.selection();
      }
      at.current = level;
      setSlid(level);
      live.current.onSlide?.(level);
    }
  };
  const end = (level) => {
    at.current = null;
    setSlid(null);
    live.current.onSlide?.(null);
    if (level !== null) {
      live.current.onChange(level);
    }
  };

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: (event) => {
          start.current = event.nativeEvent.locationX;
          slide(levelAt(start.current, width.current));
        },
        onPanResponderMove: (event, { dx }) =>
          slide(levelAt(start.current + dx, width.current)),
        onPanResponderRelease: () => end(at.current),
        // The sheet took the finger over: it was a drag down, not a new level.
        onPanResponderTerminate: () => end(null),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const shown = slid === null ? value : slid;
  const step = (dir) => onChange(Math.max(0, Math.min(100, value + dir * OPENED_STEP)));

  return (
    <View
      {...responder.panHandlers}
      onLayout={(event) => {
        width.current = event.nativeEvent.layout.width;
      }}
      style={[
        styles.track,
        { backgroundColor: mixHex(color, colors.surface, isDark ? 0.2 : 0.14) },
      ]}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="Left in the open one"
      accessibilityValue={{ min: 0, max: 100, now: shown, text: `${shown}%` }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => step(event.nativeEvent.actionName === "increment" ? 1 : -1)}
    >
      {/* Touches are measured on the bar, so nothing inside it may take them. */}
      <View
        pointerEvents="none"
        style={[styles.fill, { width: `${shown}%`, backgroundColor: color }]}
      >
        {shown > 0 ? (
          <View style={[styles.grip, { backgroundColor: colors.surface }]} />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    height: HEIGHT,
    borderRadius: 14,
    overflow: "hidden",
  },
  fill: {
    height: HEIGHT,
    borderRadius: 14,
    alignItems: "flex-end",
    justifyContent: "center",
  },
  grip: {
    width: 4,
    height: 18,
    borderRadius: 2,
    marginRight: 9,
    opacity: 0.9,
  },
});
