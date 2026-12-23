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
let mockPickedTime = null;
jest.mock("../src/utils/datePicker", () => ({
  pickTime: jest.fn(async () => mockPickedTime),
}));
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
  time: { hour: 9, minute: 0, daysAhead: 4 },
  setTime: jest.fn(),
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
const rowsSaying = (renderer, text) =>
  renderer.root.findAll(
    (node) => node.props.accessibilityRole === "button" && JSON.stringify(
      node.findAll((child) => typeof child.props.children === "string").map((child) => child.props.children)
    ).includes(text)
  );
const exactRow = (renderer) => rowsSaying(renderer, "Allow exact time");

afterEach(() => {
  act(() => renderer.unmount());
  mockReminders.enabled = true;
  mockReminders.exactBlocked = true;
  mockPickedTime = null;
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

// Settings → Items: the time the reminders come and how many days ahead.
const texts = (node) =>
  node.findAll((child) => typeof child.props.children === "string").map((child) => child.props.children);

it("shows the reminder time and days ahead while reminders are on", async () => {
  const renderer = await open();
  expect(texts(rowsSaying(renderer, "Time")[0])).toEqual(expect.arrayContaining(["Time", "9:00"]));
  expect(texts(rowsSaying(renderer, "Expiring soon")[0])).toEqual(
    expect.arrayContaining(["Expiring soon", "4 days"])
  );
});

it("sets the time picked on the clock, and nothing when it's dismissed", async () => {
  const renderer = await open();
  mockPickedTime = { hour: 18, minute: 30 };
  await act(async () => {
    rowsSaying(renderer, "Time")[0].props.onPress();
  });
  expect(mockReminders.setTime).toHaveBeenCalledWith({ hour: 18, minute: 30 });
  mockReminders.setTime.mockClear();
  mockPickedTime = null;
  await act(async () => {
    rowsSaying(renderer, "Time")[0].props.onPress();
  });
  expect(mockReminders.setTime).not.toHaveBeenCalled();
});

it("offers 1 to 7 days ahead, the one set marked, and sets the one picked", async () => {
  const renderer = await open();
  await act(async () => {
    rowsSaying(renderer, "Expiring soon")[0].props.onPress();
  });
  const sheet = renderer.root.find((node) => node.props.title === "Expiring soon" && node.props.options);
  expect(sheet.props.visible).toBe(true);
  expect(sheet.props.options.map((option) => option.label)).toEqual([
    "1 day", "2 days", "3 days", "4 days", "5 days", "6 days", "7 days",
  ]);
  expect(sheet.props.options.find((option) => option.icon === "radiobox-marked").label).toBe("4 days");
  await act(async () => {
    sheet.props.options[1].onPress();
  });
  expect(mockReminders.setTime).toHaveBeenCalledWith({ daysAhead: 2 });
});

it("has no time row while reminders are off, but still the days the cards go by", async () => {
  mockReminders.enabled = false;
  mockReminders.exactBlocked = false;
  const renderer = await open();
  expect(texts(rowsSaying(renderer, "Expiring soon")[0])).toContain("4 days");
  expect(rowsSaying(renderer, "9:00")).toHaveLength(0);
});
