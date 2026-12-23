// The shopping list's box offers the person's own items while a name is typed.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { ThemeProvider } from "../src/context/ThemeContext";
import ShoppingScreen from "../src/screens/ShoppingScreen";
import { listOffers } from "../src/utils/quickAdd";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-haptics", () => ({}));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);

const item = (id, name, extra) => ({
  id,
  name,
  room: "food",
  category: "Fridge",
  quantity: 2,
  unit: "packs",
  openedPercent: null,
  recurring: false,
  neverRecommend: false,
  wanted: false,
  snoozed: false,
  history: [],
  ...extra,
});
const mockItems = [
  item("oat", "Oat milk", { wanted: true }),
  item("coconut", "Coconut milk"),
  item("milk", "Milk"),
  item("pho", "Phở"),
  item("wipes", "Milk bottle brush", { room: "household", category: "Kitchen" }),
];
const mockUpdateItem = jest.fn();
const mockAddItem = jest.fn();
const mockShowNotice = jest.fn();
jest.mock("../src/context/InventoryContext", () => ({
  useInventory: () => ({
    items: mockItems,
    addItem: mockAddItem,
    updateItem: mockUpdateItem,
    deleteItem: jest.fn(),
    showNotice: mockShowNotice,
  }),
}));

const isOn = (each) => each.wanted;
const names = (typed, items = mockItems) => listOffers(items, typed, isOn).map((each) => each.name);

it("offers items of every room, accents or not, those on the list last", () => {
  expect(names("milk")).toEqual(["Milk", "Milk bottle brush", "Coconut milk", "Oat milk"]);
  expect(names("pho")).toEqual(["Phở"]);
  expect(names("tea")).toEqual([]);
  expect(names("  ")).toEqual([]);
});

it("offers four at most", () => {
  const many = Array.from({ length: 9 }, (_, n) => item(`t${n}`, `Tea ${n}`));
  expect(names("tea", many)).toHaveLength(4);
});

describe("on the tab", () => {
  let renderer;
  beforeEach(async () => {
    await AsyncStorage.clear();
    [mockUpdateItem, mockAddItem, mockShowNotice].forEach((mock) => mock.mockClear());
    await act(async () => {
      renderer = TestRenderer.create(
        <ThemeProvider>
          <ShoppingScreen navigation={{ navigate: jest.fn() }} />
        </ThemeProvider>
      );
    });
  });
  afterEach(() => {
    act(() => renderer.unmount());
  });

  const box = () =>
    renderer.root.findAll((node) => node.props.accessibilityLabel === "Add to the list" && node.props.onChangeText)[0];
  const type = (text) => act(async () => box().props.onChangeText(text));
  const labelled = (label) =>
    renderer.root.findAll((node) => node.props.accessibilityLabel === label && node.props.onPress)[0];

  it("puts the tapped item on the list and empties the box", async () => {
    expect(labelled("Put Milk on the list")).toBeUndefined();
    await type("mil");
    await act(async () => labelled("Put Milk on the list").props.onPress());
    expect(mockUpdateItem.mock.calls).toEqual([
      ["milk", { wanted: true, snoozed: false }, { action: "Added to the shopping list" }],
    ]);
    expect(mockAddItem).not.toHaveBeenCalled();
    expect(box().props.value).toBe("");
  });

  it("marks one already on the list, with nothing to tap", async () => {
    await type("oat");
    expect(labelled("Oat milk, on the list").props.disabled).toBe(true);
  });

  it("still adds what was typed on Enter", async () => {
    await type("mil");
    await act(async () => box().props.onSubmitEditing());
    expect(mockAddItem).toHaveBeenCalledWith({
      name: "mil",
      room: "food",
      category: "Other",
      quantity: 0,
      wanted: true,
    });
    expect(mockUpdateItem).not.toHaveBeenCalled();
  });
});
