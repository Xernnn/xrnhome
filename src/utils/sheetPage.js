// The stack options for the item's sheet: it slides up over a dimmed page, follows
// a finger down and closes when let go far enough. The page under it stays drawn.
export const sheetPage = {
  presentation: "transparentModal",
  cardStyle: { backgroundColor: "transparent" },
  cardOverlayEnabled: true,
  gestureEnabled: true,
  gestureDirection: "vertical",
  // From anywhere on the sheet, not only its top edge.
  gestureResponseDistance: 2000,
  cardStyleInterpolator: ({ current, layouts }) => ({
    cardStyle: {
      transform: [
        {
          translateY: current.progress.interpolate({
            inputRange: [0, 1],
            outputRange: [layouts.screen.height, 0],
            extrapolate: "clamp",
          }),
        },
      ],
    },
    overlayStyle: {
      opacity: current.progress.interpolate({
        inputRange: [0, 1],
        outputRange: [0, 0.45],
        extrapolate: "clamp",
      }),
    },
  }),
};
