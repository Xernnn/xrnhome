// Done on the shopping list: what was just bought and keeps an expiry date, but
// lost it with the old stock, comes up in one sheet with its date buttons.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Modal } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { ThemeProvider } from "../src/context/ThemeContext";
import ShoppingScreen from "../src/screens/ShoppingScreen";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-haptics", () => ({}));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);
let mockPicked = null;
jest.mock("../src/utils/datePicker", () => ({
  pickDate: jest.fn(async () => mockPicked),
}));

const item = (id, name, extra) => ({
  id,
  name,
  room: "food",
  category: "Fridge",
  quantity: 1,
  unit: "pcs",
  openedPercent: null,
  recurring: false,
  neverRecommend: false,
  wanted: false,
  snoozed: false,
  expiryDate: null,
  expiryWanted: false,
  note: "",
  history: [],
  ...extra,
});
// Milk ran out and was bought: its date went with the old stock. Yogurt's
// earlier date still stands for what's left. Rice never had a date.
const mockItems = [
  item("milk", "Milk", { expiryWanted: true }),
  item("yogurt", "Yogurt", { expiryWanted: true, expiryDate: "2026-03-14T12:00:00.000Z" }),
  item("rice", "Rice", { category: "Pantry" }),
  item("eggs", "Eggs", { expiryWanted: true }), // dated, but not bought this trip
];
const mockUpdateItem = jest.fn();
const mockClearUndo = jest.fn();
let mockUndo = null;
jest.mock("../src/context/InventoryContext", () => ({
  useInventory: () => ({
    items: mockItems,
    addItem: jest.fn(),
    updateItem: mockUpdateItem,
    deleteItem: jest.fn(),
    showNotice: jest.fn(),
    undo: mockUndo,
    clearUndo: mockClearUndo,
  }),
}));

const entry = { count: 1, before: { quantity: 0, wanted: true } };
let renderer;
const openWithCart = async (ids) => {
  await AsyncStorage.setItem(
    "xrnhome_cart",
    JSON.stringify({
      at: new Date().toISOString(),
      entries: Object.fromEntries(ids.map((id) => [id, entry])),
    })
  );
  await act(async () => {
    renderer = TestRenderer.create(
      <ThemeProvider>
        <ShoppingScreen navigation={{ navigate: jest.fn() }} />
      </ThemeProvider>
    );
  });
};
const done = async () => {
  const button = renderer.root.find(
    (node) => node.props.label === "Done" && node.props.strong && node.props.onPress
  );
  await act(async () => button.props.onPress());
};
const sheet = () => renderer.root.findByType(Modal);
const datedNames = () =>
  sheet()
    .findAll((node) => typeof node.props.accessibilityLabel === "string" && node.props.onPress)
    .map((node) => node.props.accessibilityLabel)
    .filter((label, index, all) => label.startsWith("Set the expiry date of ") && all.indexOf(label) === index);

beforeEach(async () => {
  await AsyncStorage.clear();
  mockUpdateItem.mockClear();
  mockClearUndo.mockClear();
  mockUndo = null;
  mockPicked = null;
});
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
});

it("lists what was bought without a date it keeps, once the trip is Done", async () => {
  await openWithCart(["milk", "yogurt", "rice"]);
  expect(sheet().props.visible).toBe(false);
  await done();
  expect(sheet().props.visible).toBe(true);
  expect(datedNames()).toEqual(["Set the expiry date of Milk"]);
});

it("sets the date picked for that item, and closes on Done", async () => {
  await openWithCart(["milk", "rice"]);
  await done();
  mockPicked = new Date(2026, 2, 20, 12);
  const [setDate] = sheet().findAll(
    (node) => node.props.accessibilityLabel === "Set the expiry date of Milk" && node.props.onPress
  );
  await act(async () => setDate.props.onPress());
  expect(mockUpdateItem).toHaveBeenCalledWith(
    "milk",
    { expiryDate: new Date(2026, 2, 20, 12).toISOString() },
    { action: "Set the expiry date" }
  );
  const [close] = sheet().findAll((node) => node.props.label === "Done" && node.props.onPress);
  await act(async () => close.props.onPress());
  expect(sheet().props.visible).toBe(false);
});

it("leaves the date alone when the picker is dismissed", async () => {
  await openWithCart(["milk"]);
  await done();
  const [setDate] = sheet().findAll(
    (node) => node.props.accessibilityLabel === "Set the expiry date of Milk" && node.props.onPress
  );
  await act(async () => setDate.props.onPress());
  expect(mockUpdateItem).not.toHaveBeenCalled();
});

it("asks nothing when nothing bought needs a date", async () => {
  await openWithCart(["yogurt", "rice"]);
  await done();
  expect(sheet().props.visible).toBe(false);
});

// Ticking Milk off brought up its "needs a new expiry date" toast; the sheet asks
// the same, so the toast goes when the sheet comes.
it("takes away the last tick's date toast that the sheet asks again", async () => {
  mockUndo = { type: "expiry", id: "milk", label: "Milk needs a new expiry date" };
  await openWithCart(["milk", "rice"]);
  await done();
  expect(sheet().props.visible).toBe(true);
  expect(mockClearUndo).toHaveBeenCalledTimes(1);
});

it("leaves a toast about anything else alone", async () => {
  mockUndo = { type: "change", id: "milk", label: "Milk: 1 pc now" };
  await openWithCart(["milk"]);
  await done();
  act(() => renderer.unmount());
  mockUndo = { type: "expiry", id: "milk", label: "Milk needs a new expiry date" };
  await openWithCart(["yogurt", "rice"]);
  await done();
  expect(mockClearUndo).not.toHaveBeenCalled();
});
