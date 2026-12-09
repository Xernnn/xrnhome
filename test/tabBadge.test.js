// A sync that fails or waits for a choice shows on the Settings tab, as an update
// ready to install does, so it isn't found days later by chance.
import "react-native-gesture-handler/jestSetup";
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

import { RootNavigation } from "../App";
import { ThemeProvider } from "../src/context/ThemeContext";
import { LIGHT_COLORS } from "../src/utils/constants";
import { settingsDot } from "../src/utils/tabBadge";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-haptics", () => ({}));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);
jest.mock("expo-splash-screen", () => ({
  preventAutoHideAsync: () => Promise.resolve(),
  hideAsync: () => Promise.resolve(),
}));
jest.mock("../src/context/InventoryContext", () => ({
  InventoryProvider: ({ children }) => children,
  useInventory: () => ({
    items: [],
    problem: null,
    clearProblem: jest.fn(),
    stepItem: jest.fn(),
    buyItem: jest.fn(),
    undo: null,
    clearUndo: jest.fn(),
  }),
}));
let mockSync;
jest.mock("../src/context/SyncContext", () => ({
  SyncProvider: ({ children }) => children,
  useSync: () => mockSync,
}));
jest.mock("../src/context/RemindersContext", () => ({
  RemindersProvider: ({ children }) => children,
}));

const SERVER = { url: "https://example.test/xrnhome", user: "alex" };
const sync = (status, update = { state: "idle" }, server = SERVER) => ({
  available: true,
  server,
  status,
  meta: {},
  update,
});

const colors = LIGHT_COLORS;

describe("settingsDot", () => {
  it.each([
    ["a failing sync", sync({ state: "error", message: "Wrong password" }), colors.danger],
    ["a copy to pick", sync({ state: "conflict", reason: "other" }), colors.warning],
    ["an update ready", sync({ state: "idle" }, { state: "ready" }), colors.accent],
    [
      "a failing sync over an update",
      sync({ state: "error" }, { state: "ready" }),
      colors.danger,
    ],
  ])("is there for %s", (_name, state, color) => {
    expect(settingsDot(state, colors)).toBe(color);
  });

  it.each([
    ["a sync that went through", sync({ state: "idle" })],
    ["a sync on its way", sync({ state: "syncing" })],
    ["no server", sync({ state: "off" }, { state: "idle" }, null)],
    ["an update still downloading", sync({ state: "idle" }, { state: "downloading" })],
  ])("isn't there for %s", (_name, state) => {
    expect(settingsDot(state, colors)).toBeNull();
  });
});

// The tab bar's badge on the Settings tab, or null.
const settingsTabBadge = async (state) => {
  mockSync = state;
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <ThemeProvider>
        <RootNavigation />
      </ThemeProvider>
    );
  });
  const badges = renderer.root.findAll(
    (node) => node.props.badge !== undefined && node.props.route?.name === "Settings"
  );
  const badge = badges.length > 0 ? badges[0].props : null;
  act(() => renderer.unmount());
  return badge && badge.badge !== undefined ? badge.badgeStyle : null;
};

it("puts a red dot on the Settings tab while sync fails", async () => {
  const style = await settingsTabBadge(sync({ state: "error", message: "Wrong password" }));
  expect(style).toEqual(expect.objectContaining({ backgroundColor: colors.danger }));
});

it("puts an amber dot on the Settings tab while a copy waits to be picked", async () => {
  const style = await settingsTabBadge(sync({ state: "conflict", reason: "other" }));
  expect(style).toEqual(expect.objectContaining({ backgroundColor: colors.warning }));
});

it("keeps the Settings tab plain while sync is fine", async () => {
  expect(await settingsTabBadge(sync({ state: "idle" }))).toBeNull();
});

it("keeps the green dot for an update ready to install", async () => {
  const style = await settingsTabBadge(sync({ state: "idle" }, { state: "ready" }));
  expect(style).toEqual(expect.objectContaining({ backgroundColor: colors.accent }));
});
