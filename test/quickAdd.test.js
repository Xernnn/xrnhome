// Quick add on the phone: the laptop's "type a name, Enter, next" box as a sheet,
// so unpacking a shop is ten quick names instead of ten full forms. Where each
// name goes is decided the same way on both (utils/quickAdd.js).
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Modal } from "react-native";

import { ThemeProvider } from "../src/context/ThemeContext";
import RoomScreen from "../src/screens/RoomScreen";
import { quickAddCount, quickAddEntry, quickAddTarget, quickAddOffers } from "../src/utils/quickAdd";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-haptics", () => ({}));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);

const item = (id, name, category, extra) => ({
  id,
  name,
  room: "food",
  category,
  quantity: 2,
  unit: "bags",
  openedPercent: null,
  expiryDate: null,
  note: "",
  history: [],
  ...extra,
});
const mockItems = [
  item("rice", "Rice", "Cupboard"),
  item("tofu-fridge", "Tofu", "Fridge", { unit: "packs", quantity: 1 }),
  item("tofu-cupboard", "Tofu", "Cupboard", { unit: "boxes", quantity: 3 }),
  item("soap", "Soap", "Kitchen", { room: "household" }),
];
const mockAddItem = jest.fn();
jest.mock("../src/context/InventoryContext", () => ({
  useInventory: () => ({
    items: mockItems,
    addItem: mockAddItem,
    stepItem: jest.fn(),
    buyItem: jest.fn(),
  }),
}));

describe("where a typed name goes", () => {
  it("is Other, or the last category picked, for a name it doesn't know", () => {
    expect(quickAddTarget(mockItems, "food", "Milk", null, false)).toEqual({
      typed: "milk",
      target: "Other",
      match: null,
    });
    expect(quickAddTarget(mockItems, "food", "Milk", "Fridge", false).target).toBe("Fridge");
  });

  it("is the category of the item by that name, any case, in this room only", () => {
    const { target, match } = quickAddTarget(mockItems, "food", " rice ", "Fridge", false);
    expect([target, match.id]).toEqual(["Cupboard", "rice"]);
    expect(quickAddTarget(mockItems, "food", "Soap", null, false).match).toBeNull();
  });

  it("is the last category picked when the name is in two", () => {
    expect(quickAddTarget(mockItems, "food", "Tofu", "Cupboard", false).match.id).toBe(
      "tofu-cupboard"
    );
    expect(quickAddTarget(mockItems, "food", "Tofu", null, false).match.id).toBe("tofu-fridge");
  });

  it("is the category picked with the name typed, as a new item there", () => {
    expect(quickAddTarget(mockItems, "food", "Rice", "Fridge", true)).toEqual({
      typed: "rice",
      target: "Fridge",
      match: null,
    });
  });

  it("counts an empty box as one, and keeps a count whole and in range", () => {
    expect([quickAddCount(""), quickAddCount("3"), quickAddCount("2.7"), quickAddCount("-4")]).toEqual(
      [1, 3, 2, 0]
    );
    expect(quickAddCount("2000000")).toBe(1000000);
  });

  it("tops an item up in its own unit", () => {
    const entry = quickAddEntry({
      name: " Rice ",
      room: "food",
      target: "Cupboard",
      match: mockItems[0],
      quantity: 2,
      unit: "pcs",
    });
    expect(entry).toEqual({
      name: "Rice",
      room: "food",
      category: "Cupboard",
      quantity: 2,
      unit: "bags",
      openedPercent: null,
      expiryDate: null,
      recurring: false,
    });
  });
});

describe("what the sheet offers", () => {
  const item = (name, quantity, more) => ({ id: name, name, room: "food", quantity, updatedAt: "2026-12-01", ...more });
  const items = [
    item("Milk", 0),
    item("Oat milk", 3),
    item("Eggs", 0, { updatedAt: "2026-12-20" }),
    item("Bin bags", 0, { room: "household" }),
    item("Phở", 1),
  ];
  const names = (typed) => quickAddOffers(items, "food", typed).map((offer) => offer.name);

  it("is what ran out in this room before anything's typed, the latest first", () => {
    expect(names("")).toEqual(["Eggs", "Milk"]);
  });

  it("is what has the letters typed, but not the item that's named in full", () => {
    expect(names("mil")).toEqual(["Milk", "Oat milk"]);
    expect(names("milk")).toEqual(["Oat milk"]);
    expect(names("ph")).toEqual(["Phở"]);
    expect(names("tea")).toEqual([]);
  });
});

describe("the phone's sheet", () => {
  let renderer;
  let navigation;
  beforeEach(async () => {
    mockAddItem.mockClear();
    navigation = { navigate: jest.fn() };
    await act(async () => {
      renderer = TestRenderer.create(
        <ThemeProvider>
          <RoomScreen navigation={navigation} route={{ params: { room: "food" } }} />
        </ThemeProvider>
      );
    });
  });
  afterEach(() => {
    act(() => renderer.unmount());
  });

  const sheet = () => renderer.root.findByType(Modal);
  const pressable = (root, test) =>
    root.findAll((node) => test(node.props) && typeof node.props.onPress === "function")[0];
  const press = async (root, test) => {
    const node = pressable(root, test);
    if (!node) {
      throw new Error("Nothing to press");
    }
    await act(async () => node.props.onPress());
  };
  const nameBox = () =>
    sheet().findAll((node) => node.props.accessibilityLabel === "Item name" && node.props.onChangeText)[0];
  const type = async (text) => act(async () => nameBox().props.onChangeText(text));
  const enter = async () => act(async () => nameBox().props.onSubmitEditing());
  // What the sheet reads, figures included.
  const texts = () =>
    sheet()
      .findAll((node) => ["string", "number"].includes(typeof node.props.children))
      .map((node) => String(node.props.children));

  it("opens from the room's one +", async () => {
    expect(sheet().props.visible).toBe(false);
    await press(renderer.root, (p) => p.label === "Add to Food");
    expect(sheet().props.visible).toBe(true);
    // Not as it's made, when Android would leave the keyboard down: once it shows.
    expect(nameBox().props.autoFocus).toBe(false);
    expect(typeof sheet().props.onShow).toBe("function");
    // Enter adds and keeps the keyboard up for the next name.
    expect(nameBox().props.submitBehavior).toBe("submit");
  });

  // react-native-web (the laptop version in a narrow window) reads only
  // blurOnSubmit, and blurs the box after Enter unless it is false.
  it("keeps the box focused after Enter in the browser too", async () => {
    await press(renderer.root, (p) => p.label === "Add to Food");
    expect(nameBox().props.blurOnSubmit).toBe(false);
  });

  it("adds each name on Enter, empties the box and stays open for the next", async () => {
    await press(renderer.root, (p) => p.label === "Add to Food");
    await type("Milk");
    await enter();
    await type("Eggs");
    await enter();
    expect(mockAddItem.mock.calls.map(([entry]) => entry)).toEqual([
      expect.objectContaining({ name: "Milk", room: "food", category: "Other", quantity: 1, unit: "pcs" }),
      expect.objectContaining({ name: "Eggs", room: "food", category: "Other", quantity: 1, unit: "pcs" }),
    ]);
    expect(nameBox().props.value).toBe("");
    expect(sheet().props.visible).toBe(true);
    expect(texts()).toEqual(expect.arrayContaining(["Eggs", "Milk", "2"]));
  });

  it("adds nothing for an empty name", async () => {
    await press(renderer.root, (p) => p.label === "Add to Food");
    await type("   ");
    await enter();
    expect(mockAddItem).not.toHaveBeenCalled();
  });

  it("tops up an item it knows, in its category and unit", async () => {
    await press(renderer.root, (p) => p.label === "Add to Food");
    await type("rice");
    expect(texts()).toContain("You have 2 bags");
    await press(sheet(), (p) => p.accessibilityLabel === "One more");
    await press(sheet(), (p) => p.accessibilityLabel === "Top up Rice");
    expect(mockAddItem).toHaveBeenCalledWith(
      expect.objectContaining({ name: "rice", category: "Cupboard", quantity: 2, unit: "bags" })
    );
  });

  it("puts a new name in the category and unit picked, and keeps them for the next", async () => {
    await press(renderer.root, (p) => p.label === "Add to Food");
    await type("Yogurt");
    await press(sheet(), (p) => p.accessibilityLabel === "Fridge" && p.accessibilityRole === "radio");
    await press(sheet(), (p) => p.accessibilityLabel === "bottles" && p.accessibilityRole === "radio");
    await enter();
    await type("Butter");
    await enter();
    expect(mockAddItem.mock.calls.map(([entry]) => [entry.name, entry.category, entry.unit])).toEqual([
      ["Yogurt", "Fridge", "bottles"],
      ["Butter", "Fridge", "bottles"],
    ]);
  });

  // Other comes last, past the screen's edge on a phone: without this the
  // category a new name goes to couldn't be seen.
  it("scrolls the categories to where the name goes, not to one tapped", async () => {
    await press(renderer.root, (p) => p.label === "Add to Food");
    await type("Pho");
    const row = sheet().find((node) => node.props.accessibilityLabel === "Category" && node.instance?.scrollTo);
    const scrollTo = jest.spyOn(row.instance, "scrollTo").mockImplementation(() => {});
    const chips = sheet().findAll(
      (node) => node.props.accessibilityRole === "radio" && typeof node.props.onLayout === "function"
    );
    const xOf = {};
    act(() =>
      chips.forEach((chip, index) => {
        xOf[chip.props.accessibilityLabel] = 100 * index;
        chip.props.onLayout({ nativeEvent: { layout: { x: 100 * index, y: 0, width: 90, height: 34 } } });
      })
    );
    expect(scrollTo).toHaveBeenLastCalledWith({ x: xOf.Other - 24, animated: false });
    await type("rice");
    expect(scrollTo).toHaveBeenLastCalledWith({ x: xOf.Cupboard - 24, animated: true });
    scrollTo.mockClear();
    await press(sheet(), (p) => p.accessibilityLabel === "Fridge" && p.accessibilityRole === "radio");
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("takes what was typed and picked to the whole form", async () => {
    await press(renderer.root, (p) => p.label === "Add to Food");
    await type("Chicken");
    await press(sheet(), (p) => p.accessibilityLabel === "Fridge" && p.accessibilityRole === "radio");
    await press(sheet(), (p) => p.label === "All details");
    expect(navigation.navigate).toHaveBeenCalledWith("AddItem", {
      room: "food",
      category: "Fridge",
      name: "Chicken",
      quantity: 1,
      unit: "pcs",
      expiryDate: null,
    });
    expect(sheet().props.visible).toBe(false);
    expect(mockAddItem).not.toHaveBeenCalled();
  });

  it("puts a known item in the box on a tap, ready for Enter", async () => {
    await press(renderer.root, (p) => p.label === "Add to Food");
    await type("ri");
    await press(sheet(), (p) => p.accessibilityLabel === "Rice, Cupboard");
    expect(nameBox().props.value).toBe("Rice");
    expect(texts()).toContain("You have 2 bags");
    await enter();
    expect(mockAddItem).toHaveBeenCalledWith(expect.objectContaining({ name: "Rice", category: "Cupboard", unit: "bags" }));
  });

  it("closes on Done", async () => {
    await press(renderer.root, (p) => p.label === "Add to Food");
    await press(sheet(), (p) => p.label === "Done");
    expect(sheet().props.visible).toBe(false);
  });
});

it("isn't on the laptop's page, which has its box at the top", async () => {
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <ThemeProvider>
        <RoomScreen navigation={{ navigate: jest.fn() }} route={{ params: { room: "food", quickAdd: true } }} />
      </ThemeProvider>
    );
  });
  expect(renderer.root.findAll((node) => node.props.label === "Add to Food")).toHaveLength(0);
  expect(renderer.root.findAllByType(Modal)).toHaveLength(0);
  act(() => renderer.unmount());
});
