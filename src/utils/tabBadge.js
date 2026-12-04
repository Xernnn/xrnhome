// The dot on the Settings tab: something there wants the person. A sync that is
// failing or waiting for a choice comes first, in the colour Settings gives it
// (red for failing, amber for a copy to pick), so a wrong password or a conflict
// isn't found days later; then an update ready to install, in the app's green.
// The laptop has its sync line in the header instead.
export const settingsDot = ({ server, status, update }, colors) => {
  if (server && status?.state === "error") {
    return colors.danger;
  }
  if (server && status?.state === "conflict") {
    return colors.warning;
  }
  if (update?.state === "ready") {
    return colors.accent;
  }
  return null;
};

// React Navigation's badge as that dot: no number, 10 across.
export const settingsBadge = (sync, colors) => {
  const color = settingsDot(sync, colors);
  return color
    ? {
        tabBarBadge: "",
        tabBarBadgeStyle: {
          backgroundColor: color,
          minWidth: 10,
          height: 10,
          borderRadius: 5,
          top: 2,
          end: -13, // its left edge 3 right of the middle
        },
      }
    : undefined;
};
