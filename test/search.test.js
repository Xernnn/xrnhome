// Search finds things however they're typed: without the accents and tone marks
// that Vietnamese names carry, by category or by note, the words in any order.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

import { ThemeProvider } from "../src/context/ThemeContext";
import RoomScreen from "../src/screens/RoomScreen";
import { foldForSearch, matchesSearch } from "../src/utils/constants";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-haptics", () => ({}));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);

const item = (id, name, extra = {}) => ({
  id,
  name,
  room: "food",
  category: "Spices & Sauces",
  quantity: 1,
  unit: "bottles",
  openedPercent: null,
  expiryDate: null,
  note: "",
  history: [],
  ...extra,
});

const mockItems = [
  item("1", "Nước mắm"),
  item("2", "Phở", { category: "Pantry" }),
  item("3", "Đậu phụ", { category: "Fridge" }),
  item("4", "Soy sauce", { note: "the low-salt one" }),
  item("5", "Dish soap", { room: "household", category: "Cleaning" }),
];
jest.mock("../src/context/InventoryContext", () => ({
  useInventory: () => ({ items: mockItems, stepItem: jest.fn(), buyItem: jest.fn() }),
}));

describe("foldForSearch", () => {
  it.each([
    ["Nước mắm", "nuoc mam"],
    ["Phở", "pho"],
    ["Đậu phụ", "dau phu"],
    ["  Bánh   MÌ ", "banh mi"],
    ["Crème fraîche", "creme fraiche"],
  ])("reads %j as %j", (text, folded) => {
    expect(foldForSearch(text)).toBe(folded);
  });

  it("folds Vietnamese by table where the engine has no normalize", () => {
    const normalize = String.prototype.normalize;
    // eslint-disable-next-line no-extend-native
    String.prototype.normalize = undefined;
    try {
      expect(foldForSearch("Nước mắm")).toBe("nuoc mam");
      expect(foldForSearch("ĐẬU PHỤ")).toBe("dau phu");
    } finally {
      // eslint-disable-next-line no-extend-native
      String.prototype.normalize = normalize;
    }
  });

  it("is empty for anything that isn't text", () => {
    expect(foldForSearch(undefined)).toBe("");
    expect(foldForSearch(null)).toBe("");
  });
});

describe("matchesSearch", () => {
  const names = (query) =>
    mockItems.filter((entry) => matchesSearch(entry, query)).map((entry) => entry.name);

  it.each([
    ["nuoc mam", ["Nước mắm"]],
    ["pho", ["Phở"]],
    ["dau", ["Đậu phụ"]],
    ["Nước", ["Nước mắm"]],
    ["mam nuoc", ["Nước mắm"]],
  ])("finds %j without its marks", (query, found) => {
    expect(names(query)).toEqual(found);
  });

  it("looks in the category and the note too", () => {
    expect(names("fridge")).toEqual(["Đậu phụ"]);
    expect(names("low salt")).toEqual(["Soy sauce"]);
    expect(names("sauces mam")).toEqual(["Nước mắm"]);
  });

  it("wants every word", () => {
    expect(names("nuoc soap")).toEqual([]);
  });
});

it("finds Nước mắm on the room's page when typed without marks, in every room", async () => {
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <ThemeProvider>
        <RoomScreen navigation={{ navigate: jest.fn() }} route={{ params: { room: "food" } }} />
      </ThemeProvider>
    );
  });
  // Each card once: the one node that's handed the item and opens it.
  const shown = () =>
    renderer.root
      .findAll((node) => node.props.item && node.props.onOpen && typeof node.type !== "string")
      .map((card) => card.props.item.name)
      .filter((name, index, all) => all.indexOf(name) === index);
  const press = (label) =>
    renderer.root.find((node) => node.props.label === label && node.props.onPress).props.onPress();

  await act(async () => press("Search"));
  const input = renderer.root.find(
    (node) => node.props.accessibilityLabel === "Search" && node.props.onChangeText
  );
  await act(async () => input.props.onChangeText("nuoc mam"));
  expect(shown()).toEqual(["Nước mắm"]);
  await act(async () => input.props.onChangeText("pho"));
  expect(shown()).toEqual(["Phở"]);
  await act(async () => input.props.onChangeText("cleaning"));
  expect(shown()).toEqual(["Dish soap"]);
  act(() => renderer.unmount());
});
