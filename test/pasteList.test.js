// A list pasted into the shopping list's box, or shared to the app, one thing to a
// line: the lines are shown to look over, then go on the list with one tap. The box
// took them as one long name.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { ThemeProvider } from "../src/context/ThemeContext";
import ShoppingScreen from "../src/screens/ShoppingScreen";
import { linesOf } from "../src/utils/quickAdd";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-haptics", () => ({}));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);

// The box as a browser gives it: one that can be listened to.
const mockListeners = {};
jest.mock("../src/components/Text", () => {
  const mockReact = require("react");
  const { Text, TextInput } = require("react-native");
  return {
    Text,
    TextInput: mockReact.forwardRef((props, ref) => {
      mockReact.useImperativeHandle(ref, () => ({
        focus: () => {},
        addEventListener: (type, listener) => (mockListeners[type] = listener),
        removeEventListener: () => {},
      }));
      return <TextInput {...props} />;
    }),
  };
});

const mockItem = (id, name, extra) => ({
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
const mockItems = [mockItem("milk", "Milk"), mockItem("oat", "Oat milk", { wanted: true })];
const mockUpdateItem = jest.fn();
const mockAddItem = jest.fn();
jest.mock("../src/context/InventoryContext", () => ({
  useInventory: () => ({
    items: mockItems,
    addItem: mockAddItem,
    updateItem: mockUpdateItem,
    showNotice: jest.fn(),
  }),
}));

describe("the names in a text", () => {
  it.each([
    ["Milk\nEggs\r\n\r\n  Bread  \n", ["Milk", "Eggs", "Bread"]],
    ["- Milk\n* Eggs\n• Bread\n1. Rice\n12) Tea", ["Milk", "Eggs", "Bread", "Rice", "Tea"]],
    ["- [ ] Milk\n- [x] Eggs\n[] Bread\n☐ Rice\n☑ Tea", ["Milk", "Eggs", "Bread", "Rice", "Tea"]],
    ["Milk\nmilk \nMILK", ["Milk"]],
    // A name can begin with a figure or have a comma.
    ["7 Up\n2-ply tissues\nBeans, tinned\nPasta, 500 g pack", ["7 Up", "2-ply tissues", "Beans, tinned", "Pasta, 500 g pack"]],
    ["Phở\nNước mắm", ["Phở", "Nước mắm"]],
    ["", []],
    [" \n-\nMilk\n-----\nEggs", ["Milk", "Eggs"]],
  ])("%j", (text, names) => {
    expect(linesOf(text)).toEqual(names);
  });

  it("are the ones the app's own list was sent with", () => {
    const sent =
      "Shopping list\n\nFood · Fridge\n- Milk, 2 bottles\n- Rice, 1 bag\n\nHousehold · Kitchen\n- Bin bags, 3 rolls\n- Candles";
    expect(linesOf(sent)).toEqual(["Milk", "Rice", "Bin bags", "Candles"]);
  });

  it("stay whole when that's what an item is called", () => {
    expect(linesOf("Juice, 2 L\nMilk, 2 L", [{ name: "juice, 2 L" }])).toEqual(["Juice, 2 L", "Milk"]);
  });

  it("stop at a hundred", () => {
    expect(linesOf(Array.from({ length: 300 }, (_, n) => `Thing ${n}`).join("\n"))).toHaveLength(100);
  });

  it("cuts a long line on a whole emoji, never half way through one", () => {
    expect(linesOf("a".repeat(99) + "\u{1F95B} and more")).toEqual(["a".repeat(99)]);
    expect(linesOf("a".repeat(98) + "\u{1F95B} and more")).toEqual(["a".repeat(98) + "\u{1F95B}"]);
  });
});

describe("on the tab", () => {
  const os = Platform.OS;
  let renderer;
  const setParams = jest.fn();
  const open = async (params) => {
    await AsyncStorage.clear();
    await act(async () => {
      renderer = TestRenderer.create(
        <ThemeProvider>
          <ShoppingScreen navigation={{ navigate: jest.fn(), setParams }} route={{ params }} />
        </ThemeProvider>
      );
    });
  };
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => {
    act(() => renderer.unmount());
    Platform.OS = os;
    delete global.window.addEventListener;
    delete global.window.removeEventListener;
  });

  const box = () =>
    renderer.root.findAll((node) => node.props.accessibilityLabel === "Add to the list" && node.props.onChangeText)[0];
  const type = (text) => act(async () => box().props.onChangeText(text));
  const labelled = (label) =>
    renderer.root.findAll((node) => node.props.accessibilityLabel === label && node.props.onPress)[0];
  const press = (label) => act(async () => labelled(label).props.onPress());
  const leftOut = () =>
    [...new Set(renderer.root.findAll((node) => /^Leave out /.test(node.props.accessibilityLabel || "") && node.props.onPress)
      .map((node) => node.props.accessibilityLabel.slice(10)))];
  const newItem = (name) => ({ name, room: "food", category: "Other", quantity: 0, wanted: true });

  it("shows the lines first, and adds them with one tap", async () => {
    await open();
    await type("Milk\nOat milk\nBread\nJam");
    expect(mockAddItem).not.toHaveBeenCalled();
    expect(leftOut()).toEqual(["Milk", "Oat milk", "Bread", "Jam"]);
    expect(box().props).toMatchObject({ value: "", placeholder: "4 items" });
    await press("Leave out Jam");
    await press("Add to the shopping list");
    // Milk is one they have, Oat milk is on the list already, Bread is new.
    expect(mockUpdateItem.mock.calls).toEqual([
      ["milk", { wanted: true, snoozed: false }, { action: "Added to the shopping list" }],
    ]);
    expect(mockAddItem.mock.calls).toEqual([[newItem("Bread")]]);
    expect(leftOut()).toEqual([]);
    expect(labelled("Add to the shopping list").props.disabled).toBe(true);
  });

  it("keeps the lines while a name is typed, and drops them all on the cross", async () => {
    await open();
    await type("Bread\nJam");
    await type("Tea");
    expect(leftOut()).toEqual([]);
    await press("Add to the shopping list");
    expect(mockAddItem.mock.calls).toEqual([[newItem("Tea")]]);
    expect(leftOut()).toEqual(["Bread", "Jam"]);
    await type("Jam\nHoney");
    expect(leftOut()).toEqual(["Bread", "Jam", "Honey"]);
    await press("Leave them all out");
    expect(leftOut()).toEqual([]);
    expect(mockAddItem).toHaveBeenCalledTimes(1);
  });

  it("only types a text with one name in it", async () => {
    await open();
    await type("- Bread\n");
    expect(box().props.value).toBe("Bread");
    expect(leftOut()).toEqual([]);
  });

  it("takes a text shared to the app, once", async () => {
    await open({ text: "Bread\nJam" });
    expect(leftOut()).toEqual(["Bread", "Jam"]);
    expect(setParams).toHaveBeenCalledWith({ text: undefined });
  });

  // An <input> drops the line breaks of what's pasted into it.
  it("reads the paste itself in the browser, and leaves a single line to it", async () => {
    Platform.OS = "web";
    let ask;
    global.window.addEventListener = (type, listener) => (ask = listener);
    global.window.removeEventListener = () => {};
    // Whether the page asks before its window closes.
    const heldBack = () => {
      const event = { preventDefault: jest.fn() };
      ask(event);
      return event.preventDefault.mock.calls.length > 0;
    };
    await open();
    const paste = async (text) => {
      const event = { clipboardData: { getData: () => text }, preventDefault: jest.fn() };
      await act(async () => mockListeners.paste(event));
      return event.preventDefault.mock.calls.length;
    };
    expect(await paste("Bread")).toBe(0);
    expect(leftOut()).toEqual([]);
    expect(heldBack()).toBe(false);
    expect(await paste("Bread\nJam")).toBe(1);
    expect(leftOut()).toEqual(["Bread", "Jam"]);
    expect(heldBack()).toBe(true);
    await press("Leave them all out");
    expect(heldBack()).toBe(false);
  });
});
