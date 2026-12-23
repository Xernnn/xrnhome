// The shopping list as text for someone else says how many of each to bring.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Share } from "react-native";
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

const bought = (count, unit) => ({
  date: "2026-03-01T09:00:00.000Z",
  action: `Bought ${count} ${unit} (${count} in stock)`,
  quantityBefore: 0,
  quantityAfter: count,
});
const item = (id, name, unit, extra) => ({
  id,
  name,
  room: "food",
  category: "Fridge",
  quantity: 0,
  unit,
  openedPercent: null,
  recurring: false,
  wanted: true,
  history: [],
  ...extra,
});
const mockItems = [
  item("milk", "Milk", "bottles", { history: [bought(2, "bottles")] }),
  item("rice", "Rice", "bags"),
  item("candles", "Birthday candles", "pcs"),
  item("eggs", "Eggs", "pcs", { category: "Cupboard", history: [bought(12, "pcs")] }),
];
jest.mock("../src/context/InventoryContext", () => ({
  useInventory: () => ({ items: mockItems, updateItem: jest.fn() }),
}));

it("names as many of each as a tick would buy, and only the thing when it's one piece", async () => {
  await AsyncStorage.clear();
  const share = jest.spyOn(Share, "share").mockResolvedValue({});
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <ThemeProvider>
        <ShoppingScreen navigation={{ navigate: jest.fn() }} />
      </ThemeProvider>
    );
  });
  const [button] = renderer.root.findAll((node) => node.props.label === "Share the list" && node.props.onPress);
  await act(async () => button.props.onPress());
  expect(share.mock.calls[0][0].message).toBe(
    "Shopping list\n\n" +
      "Food · Fridge\n- Milk, 2 bottles\n- Rice, 1 bag\n- Birthday candles\n\n" +
      "Food · Cupboard\n- Eggs, 12 pcs"
  );
  act(() => renderer.unmount());
});
