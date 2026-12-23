// A tick on the shopping list buys as many as last time. The real provider runs
// underneath, so what one trip writes is what the next one reads.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { InventoryProvider, useInventory } from "../src/context/InventoryContext";
import { ThemeProvider } from "../src/context/ThemeContext";
import ShoppingScreen from "../src/screens/ShoppingScreen";
import { MAX_QUANTITY } from "../src/utils/constants";
import { lastBought } from "../src/utils/inventoryLogic";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-haptics", () => ({
  NotificationFeedbackType: {},
  ImpactFeedbackStyle: {},
  notificationAsync: async () => {},
  impactAsync: async () => {},
  selectionAsync: async () => {},
}));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);

let inventory;
const Grab = () => {
  inventory = useInventory();
  return null;
};

let renderer;
const open = async () => {
  await act(async () => {
    renderer = TestRenderer.create(
      <ThemeProvider>
        <InventoryProvider>
          <Grab />
          <ShoppingScreen navigation={{ navigate: jest.fn() }} />
        </InventoryProvider>
      </ThemeProvider>
    );
  });
  await act(async () => inventory.addItem({ name: "Eggs", room: "food", category: "Fridge", quantity: 0 }));
};
beforeEach(async () => {
  await AsyncStorage.clear();
  await open();
});
afterEach(() => {
  act(() => renderer.unmount());
});

const eggs = () => inventory.items[0];
const press = async (label) => {
  const [node] = renderer.root.findAll(
    (each) => (each.props.accessibilityLabel === label || each.props.label === label) && each.props.onPress
  );
  await act(async () => node.props.onPress());
};
const shopAgain = async () => {
  await press("Done");
  await act(async () => inventory.toggleOnList(eggs().id));
};
const lastLine = () => eggs().history[eggs().history.length - 1];

it("adds one the first time, and then what was bought last time", async () => {
  await press("Bought Eggs");
  expect(eggs().quantity).toBe(1);
  await press("Done");
  await act(async () => inventory.buyItem(eggs().id, 6));
  await act(async () => inventory.toggleOnList(eggs().id));

  await press("Bought Eggs");
  expect(eggs().quantity).toBe(13);
  expect(lastLine()).toMatchObject({
    action: "Bought 6 pcs (13 in stock)",
    quantityBefore: 7,
    quantityAfter: 13,
  });
});

it("adds the corrected count next time, up or down", async () => {
  await press("Bought Eggs");
  await press("Bought one more");
  await press("Bought one more");
  await press("Bought one more");
  await press("Bought one fewer");
  expect(eggs().quantity).toBe(3);
  await shopAgain();
  await press("Bought Eggs");
  expect(eggs().quantity).toBe(6);
  await press("Bought one fewer");
  await shopAgain();
  await press("Bought Eggs");
  expect(eggs().quantity).toBe(7);
});

// Twenty lines of history are kept: here the tick itself is no longer among them.
it("knows the count after more corrections than the history holds", async () => {
  await press("Bought Eggs");
  for (let n = 1; n < 24; n += 1) {
    await press("Bought one more");
  }
  await shopAgain();
  expect(lastBought(eggs())).toBe(24);
});

it("takes back all of it on untick, and offers it again", async () => {
  await act(async () => inventory.buyItem(eggs().id, 6));
  await act(async () => inventory.toggleOnList(eggs().id));
  await press("Bought Eggs");
  await press("Bought one more");
  expect(eggs().quantity).toBe(13);
  await press("Untick Eggs");
  expect(eggs().quantity).toBe(6);
  expect(eggs().wanted).toBe(true);
  await press("Bought Eggs");
  expect(eggs().quantity).toBe(12);
});

it("never counts more than fits, so untick still takes back what went in", async () => {
  await act(async () => inventory.buyItem(eggs().id, 6));
  await act(async () => inventory.setCount(eggs().id, MAX_QUANTITY - 2));
  await act(async () => inventory.toggleOnList(eggs().id));
  await press("Bought Eggs");
  await press("Bought one more");
  expect(eggs().quantity).toBe(MAX_QUANTITY);
  await press("Untick Eggs");
  expect(eggs().quantity).toBe(MAX_QUANTITY - 2);
});

it("reads the corrections written before they carried the count", () => {
  const line = (action, quantityBefore, quantityAfter) => ({ action, quantityBefore, quantityAfter });
  const history = [
    line("Bought 1 pack (1 in stock)", 0, 1),
    line("Bought 1 more pack (2 in stock)", 1, 2),
    line("Bought 1 more pack (3 in stock)", 2, 3),
    line("Used 1 pack (2 left)", 3, 2),
  ];
  expect(lastBought({ history })).toBe(3);
  // A tick taken back isn't a purchase.
  const mistake = [
    ...history,
    line("Bought 1 pack (3 in stock)", 2, 3),
    line("Bought 1 more pack (4 in stock)", 3, 4),
    line("Unticked on the shopping list", 4, 2),
  ];
  expect(lastBought({ history: mistake })).toBe(3);
});
