// The Shopping tab's cart: what was ticked off on this trip, kept until Done or
// until a day has gone by since it was last touched.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { AppState } from "react-native";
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

const mockItems = [
  {
    id: "milk",
    name: "Milk",
    room: "food",
    category: "Fridge",
    quantity: 2,
    unit: "bottles",
    openedPercent: null,
    recurring: true,
    neverRecommend: false,
    wanted: false,
    snoozed: false,
    history: [],
  },
];
const mockUpdateItem = jest.fn();
jest.mock("../src/context/InventoryContext", () => ({
  useInventory: () => ({
    items: mockItems,
    addItem: jest.fn(),
    updateItem: mockUpdateItem,
    deleteItem: jest.fn(),
    showNotice: jest.fn(),
  }),
}));

const CART_KEY = "xrnhome_cart";
const HOUR = 3600 * 1000;
const START = new Date("2026-03-10T08:00:00Z").getTime();

// The clock, moved by hand; timers and promises run as usual.
let now = START;
const setNow = (time) => {
  now = time;
  jest.setSystemTime(now);
};
let renderer;
beforeEach(async () => {
  jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  setNow(START);
  await AsyncStorage.clear();
  mockUpdateItem.mockClear();
});
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const open = async () => {
  await act(async () => {
    renderer = TestRenderer.create(
      <ThemeProvider>
        <ShoppingScreen navigation={{ navigate: jest.fn() }} />
      </ThemeProvider>
    );
  });
};
const close = () => {
  act(() => renderer.unmount());
  renderer = null;
};
const savedCart = async () => JSON.parse(await AsyncStorage.getItem(CART_KEY));
const cartRows = () => renderer.root.findAll((node) => node.props.accessibilityLabel === "Untick Milk");

// A trip whose cart was last changed `hoursAgo` before now.
const tickedEarlier = async (hoursAgo) => {
  await AsyncStorage.setItem(
    CART_KEY,
    JSON.stringify({
      at: new Date(now - hoursAgo * HOUR).toISOString(),
      entries: { milk: { count: 1, before: { quantity: 1, wanted: true } } },
    })
  );
};

describe("the cart", () => {
  it("comes back when the tab opens within a day of the last tick", async () => {
    await tickedEarlier(20);
    await open();
    expect(cartRows().length).toBeGreaterThan(0);
  });

  // Opening the tab saved the cart again with the time it was opened, so a cart
  // left without Done never ran out while the tab was opened once a day, and the
  // laptop's basket opens again each time an item beside it closes. Its items
  // stayed in the cart and out of To buy however long ago they were bought.
  it("is kept with the time it was last touched, not when the tab last opened", async () => {
    await tickedEarlier(20);
    const before = (await savedCart()).at;
    await open();
    expect((await savedCart()).at).toBe(before);
    close();

    setNow(now + 5 * HOUR); // 25 hours after the tick
    await open();
    expect(cartRows()).toHaveLength(0);
  });

  it("is touched again by a change in it", async () => {
    await tickedEarlier(20);
    await open();
    const plus = renderer.root.find((node) => node.props.accessibilityLabel === "Bought one more" && node.props.onPress);
    await act(async () => {
      plus.props.onPress();
    });
    expect((await savedCart()).at).toBe(new Date(now).toISOString());
  });

  it("goes once a day has passed while the app stayed open", async () => {
    await tickedEarlier(20);
    let onChange;
    jest.spyOn(AppState, "addEventListener").mockImplementation((type, listener) => {
      onChange = listener;
      return { remove: () => {} };
    });
    await open();
    expect(cartRows().length).toBeGreaterThan(0);
    setNow(now + 5 * HOUR);
    await act(async () => {
      onChange("active");
    });
    expect(cartRows()).toHaveLength(0);
    expect((await savedCart()).entries).toEqual({});
  });
});
