// Settings → Expiring soon: the days that say when a reminder comes also say what
// the cards and the banner flag, which was four whatever was chosen.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { RemindersProvider, useReminders } from "../src/context/RemindersContext";
import { ThemeProvider } from "../src/context/ThemeContext";
import RoomScreen from "../src/screens/RoomScreen";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-haptics", () => ({}));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);
jest.mock("../src/utils/reminders", () => ({
  remindersSupported: false,
  exactRemindersBlocked: () => false,
}));
const mockItem = (id, name, day) => ({
  id,
  name,
  room: "food",
  category: "Fridge",
  quantity: 1,
  unit: "pcs",
  openedPercent: null,
  expiryDate: new Date(2026, 2, day, 12).toISOString(),
});
const mockItems = [mockItem("milk", "Milk", 12), mockItem("tofu", "Tofu", 14), mockItem("ham", "Ham", 16)];
jest.mock("../src/context/InventoryContext", () => ({
  useInventory: () => ({ items: mockItems, stepItem: jest.fn(), buyItem: jest.fn() }),
}));

let renderer;
let reminders;
const Probe = () => {
  reminders = useReminders();
  return null;
};
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 2, 10, 8));
});
afterEach(() => {
  act(() => renderer.unmount());
  jest.useRealTimers();
});

const open = async (daysAhead) => {
  await AsyncStorage.clear();
  if (daysAhead) {
    await AsyncStorage.setItem("xrnhome_reminder_time", JSON.stringify({ hour: 9, minute: 0, daysAhead }));
  }
  await act(async () => {
    renderer = TestRenderer.create(
      <ThemeProvider>
        <RemindersProvider>
          <Probe />
          <RoomScreen navigation={{ navigate: jest.fn() }} route={{ params: { room: "food" } }} />
        </RemindersProvider>
      </ThemeProvider>
    );
  });
};
const texts = () =>
  renderer.root.findAll((node) => node.type === "Text").map((node) => [node.props.children].flat().join(""));
const flagged = () => texts().filter((text) => /^\dd$/.test(text));

it("flags four days ahead until another number is chosen", async () => {
  await open();
  expect(flagged()).toEqual(["2d", "4d"]);
  expect(texts()).toContain("2 expiring soon");
});

it("flags as many days ahead as were chosen, and changes with the choice", async () => {
  await open(2);
  expect(flagged()).toEqual(["2d"]);
  expect(texts()).toContain("1 expiring soon");
  await act(async () => reminders.setTime({ daysAhead: 7 }));
  expect(flagged()).toEqual(["2d", "4d", "6d"]);
  expect(texts()).toContain("3 expiring soon");
});
