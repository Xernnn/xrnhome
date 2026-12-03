// Settings asks for exact reminders in one row, and only while they're on and
// the phone holds them back.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

import { ThemeProvider } from "../src/context/ThemeContext";
import SettingsScreen from "../src/screens/SettingsScreen";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-haptics", () => ({}));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);
jest.mock("../src/utils/backup", () => ({}));
jest.mock("../src/utils/updates", () => ({
  installedBuild: () => "15",
  installedVersion: () => "1.4.0",
  updatesSupported: false,
}));
jest.mock("../src/context/InventoryContext", () => ({
  useInventory: () => ({ items: [], categories: [], replaceAllItems: jest.fn() }),
}));
jest.mock("../src/context/SyncContext", () => ({
  describeSync: () => "",
  useSync: () => ({
    available: false,
    server: null,
    status: { state: "idle" },
    meta: {},
    update: { state: "idle" },
  }),
}));
const mockReminders = {
  supported: true,
  enabled: true,
  setEnabled: jest.fn(),
  exactBlocked: true,
  allowExact: jest.fn(),
};
jest.mock("../src/context/RemindersContext", () => ({
  useReminders: () => mockReminders,
}));

let renderer;
const open = async () => {
  await act(async () => {
    renderer = TestRenderer.create(
      <ThemeProvider>
        <SettingsScreen navigation={{ navigate: jest.fn() }} />
      </ThemeProvider>
    );
  });
  return renderer;
};
const exactRow = (renderer) =>
  renderer.root.findAll(
    (node) => node.props.accessibilityRole === "button" && JSON.stringify(
      node.findAll((child) => typeof child.props.children === "string").map((child) => child.props.children)
    ).includes("Allow exact time")
  );

afterEach(() => {
  act(() => renderer.unmount());
  mockReminders.enabled = true;
  mockReminders.exactBlocked = true;
  jest.clearAllMocks();
});

it("shows Allow exact time while the phone holds reminders back, and opens the phone's page", async () => {
  const renderer = await open();
  const rows = exactRow(renderer);
  expect(rows.length).toBeGreaterThan(0);
  await act(async () => {
    rows[0].props.onPress();
  });
  expect(mockReminders.allowExact).toHaveBeenCalledTimes(1);
});

it.each([
  ["once exact alarms are allowed", true, false],
  ["while reminders are off", false, true],
])("has no such row %s", async (_name, enabled, blocked) => {
  mockReminders.enabled = enabled;
  mockReminders.exactBlocked = blocked;
  const renderer = await open();
  expect(exactRow(renderer)).toHaveLength(0);
});
