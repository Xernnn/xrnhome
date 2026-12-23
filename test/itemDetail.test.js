// The item's sheet with the real inventory behind it: what each control on it does.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { DateTimePickerAndroid } from "@react-native-community/datetimepicker";
import { Platform } from "react-native";

import { ThemeProvider } from "../src/context/ThemeContext";
import { InventoryProvider, useInventory } from "../src/context/InventoryContext";
import ItemDetailScreen from "../src/screens/ItemDetailScreen";
import { levelAt } from "../src/components/LevelBar";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-haptics", () => ({ NotificationFeedbackType: {}, ImpactFeedbackStyle: {} }));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);
jest.mock("@react-native-community/datetimepicker", () => ({
  __esModule: true,
  default: () => null,
  DateTimePickerAndroid: { open: jest.fn() },
}));

const DAY = 24 * 3600 * 1000;
const inDays = (n) => new Date(Date.now() + n * DAY).toISOString();
const oil = {
  id: "1",
  name: "Olive oil",
  room: "food",
  category: "Spices & Sauces",
  quantity: 2,
  unit: "bottles",
  openedPercent: 60,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  history: [],
};

let renderer;
let inventory;
let navigation;
function Peek() {
  inventory = useInventory();
  return null;
}
const now = () => inventory.items.find((item) => item.id === "1");

const os = Platform.OS;
beforeEach(async () => {
  jest.useFakeTimers();
  Platform.OS = "android";
  navigation = { navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn() };
  await AsyncStorage.clear();
});
afterEach(async () => {
  await act(async () => {
    renderer?.unmount();
    jest.runOnlyPendingTimers();
  });
  renderer = null;
  Platform.OS = os;
  jest.useRealTimers();
});

const show = async (changes = {}, props = {}) => {
  await AsyncStorage.setItem("xrnhome_items", JSON.stringify([{ ...oil, ...changes }]));
  await AsyncStorage.setItem("xrnhome_schema_version", "2");
  await act(async () => {
    renderer = TestRenderer.create(
      <ThemeProvider>
        <InventoryProvider>
          <Peek />
          <ItemDetailScreen navigation={navigation} route={{ params: { itemId: "1" } }} {...props} />
        </InventoryProvider>
      </ThemeProvider>
    );
  });
};
const find = (label, handler = "onPress") =>
  renderer.root.findAll(
    (node) =>
      (node.props.accessibilityLabel === label || node.props.label === label) &&
      typeof node.props[handler] === "function"
  )[0];
const press = async (label) => {
  const node = find(label);
  if (!node) throw new Error(`Nothing says ${label}`);
  await act(async () => node.props.onPress());
};
const says = (text) =>
  renderer.root.findAll((node) => [].concat(node.props.children).join("") === text).length > 0;

describe("the count", () => {
  it("goes by whole units, and leaves the open one as it is", async () => {
    await show();
    await press("Add one");
    expect(now()).toMatchObject({ quantity: 3, openedPercent: 60 });
    await press("Use one");
    await press("Use one");
    expect(now()).toMatchObject({ quantity: 1, openedPercent: 60 });
  });

  it("can be typed, and stays when nothing was", async () => {
    await show();
    await press("2 bottles. Type the count");
    await act(async () => find("How many bottles", "onChangeText").props.onBlur());
    expect(now().quantity).toBe(2);
    await press("2 bottles. Type the count");
    await act(async () => find("How many bottles", "onChangeText").props.onChangeText("1x2"));
    await act(async () => find("How many bottles", "onChangeText").props.onSubmitEditing());
    expect(now().quantity).toBe(12);
    expect(now().history.at(-1).action).toBe("Counted 12 bottles");
    await act(async () => inventory.undoDelete());
    expect(now().quantity).toBe(2);
  });
});

describe("the open one", () => {
  it("is set by the bar in tens, and finished at the far left", async () => {
    expect([levelAt(0, 200), levelAt(97, 200), levelAt(260, 200), levelAt(9, 200)]).toEqual([0, 50, 100, 0]);
    await show();
    const bar = () => renderer.root.findAll((node) => node.props.onSlide)[0];
    await act(async () => bar().props.onChange(20));
    expect(now()).toMatchObject({ quantity: 2, openedPercent: 20 });
    expect(now().history.at(-1).action).toBe("Used 40% (20% left)");
    await act(async () => bar().props.onSlide(0));
    expect(now().openedPercent).toBe(20); // only shown until it's let go
    await act(async () => bar().props.onChange(0));
    expect(now()).toMatchObject({ quantity: 1, openedPercent: 100 });
  });

  it("is finished by its button, which can be undone", async () => {
    await show({ quantity: 1 });
    await press("The open one is finished");
    expect(now().quantity).toBe(0);
    expect(inventory.undo.label).toBe("Olive oil ran out");
    await act(async () => inventory.undoDelete());
    expect(now()).toMatchObject({ quantity: 1, openedPercent: 60 });
  });

  it("isn't there for something counted whole", async () => {
    await show({ openedPercent: null });
    expect(renderer.root.findAll((node) => node.props.onSlide)).toHaveLength(0);
  });
});

describe("the three actions", () => {
  it("Bought offers as many as last time", async () => {
    await show({
      history: [{ date: "2026-12-01T00:00:00.000Z", action: "Bought 6 bottles (8 in stock)", quantityBefore: 2, quantityAfter: 8 }],
    });
    await press("Bought");
    await press("One fewer");
    await press("Add");
    expect(now().quantity).toBe(7);
    expect(find("Bought")).toBeTruthy();
  });

  it("puts it on the shopping list and takes it off", async () => {
    await show();
    await press("Put on the shopping list");
    expect(now().wanted).toBe(true);
    await press("On the shopping list. Take it off");
    expect(now().wanted).toBe(false);
  });

  it("Opened starts its days, remembers how many it keeps, and can be taken back", async () => {
    await show({ expiryDate: inDays(60) });
    await press("Opened one");
    expect(now().keepsOpenDays).toBe(5);
    expect(says("Opened today")).toBe(true);
    await press("Keeps a day less");
    expect(now().keepsOpenDays).toBe(4);
    await press("Opened today. Not open after all");
    expect(now()).toMatchObject({ openedAt: null, keepsOpenDays: 4 });
  });

  it("offers Opened for food, and nothing that's out", async () => {
    await show({ room: "household", category: "Kitchen" });
    expect(find("Opened one")).toBeUndefined();
    await act(async () => renderer.unmount());
    await show({ quantity: 0 });
    expect(find("Opened one")).toBeUndefined();
    expect(find("Set the expiry date")).toBeUndefined();
  });
});

describe("the dates", () => {
  it("are the printed one and the open one's, each on its own line", async () => {
    await show({ expiryDate: inDays(30), openedAt: inDays(-2), keepsOpenDays: 3 });
    expect(says("Open 2 days")).toBe(true);
    expect(says("Expires in 30 days")).toBe(true);
  });

  it("can be set, changed and removed", async () => {
    await show();
    DateTimePickerAndroid.open.mockImplementation(({ onChange }) =>
      onChange({ type: "set" }, new Date(2027, 0, 9))
    );
    await press("Set the expiry date");
    expect(new Date(now().expiryDate).getDate()).toBe(9);
    await press("Remove the date");
    expect(now()).toMatchObject({ expiryDate: null, expiryWanted: false });
    await act(async () => inventory.undoDelete());
    expect(new Date(now().expiryDate).getDate()).toBe(9);
  });
});

describe("the sheet", () => {
  it("closes on a tap above it, and edits on the pencil or the note", async () => {
    await show({ note: "Top shelf" });
    await press("Edit");
    expect(navigation.navigate).toHaveBeenLastCalledWith("EditItem", { itemId: "1" });
    await press("Note: Top shelf. Edit");
    expect(navigation.navigate).toHaveBeenLastCalledWith("EditItem", { itemId: "1", more: true });
    await press("Close");
    expect(navigation.goBack).toHaveBeenCalledTimes(1);
  });

  it("scrolls instead of closing on a drag once it's taller than its room", async () => {
    await show();
    expect(navigation.setOptions).toHaveBeenLastCalledWith({ gestureEnabled: true });
    const inside = renderer.root.findAll((node) => node.props.onContentSizeChange)[0];
    await act(async () => inside.props.onContentSizeChange(400, 5000));
    expect(navigation.setOptions).toHaveBeenLastCalledWith({ gestureEnabled: false });
  });

  it("is a page with Back in the laptop's panel", async () => {
    await show({}, { page: true });
    expect(find("Close")).toBeUndefined();
    await press("Back");
    expect(navigation.goBack).toHaveBeenCalledTimes(1);
  });
});
