// The item's own page: what its switches write into the item's history.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";

import { ThemeProvider } from "../src/context/ThemeContext";
import ItemDetailScreen from "../src/screens/ItemDetailScreen";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-haptics", () => ({}));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);
jest.mock("@react-native-community/datetimepicker", () => ({
  __esModule: true,
  default: () => null,
  DateTimePickerAndroid: { open: jest.fn() },
}));

const mockUpdateItem = jest.fn();
const mockToggleOnList = jest.fn();
let mockItem;
jest.mock("../src/context/InventoryContext", () => ({
  useInventory: () => ({
    getItemById: () => mockItem,
    updateItem: mockUpdateItem,
    stepItem: jest.fn(),
    buyItem: jest.fn(),
    toggleOnList: mockToggleOnList,
  }),
}));

let renderer;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
});

const render = async () => {
  await act(async () => {
    renderer = TestRenderer.create(
      <ThemeProvider>
        <ItemDetailScreen navigation={{ navigate: jest.fn(), goBack: jest.fn() }} route={{ params: { itemId: "1" } }} />
      </ThemeProvider>
    );
  });
  return renderer;
};

const row = (renderer, title) =>
  renderer.root.find((node) => node.props.title === title && typeof node.props.onValueChange === "function");

beforeEach(() => {
  mockUpdateItem.mockClear();
  mockToggleOnList.mockClear();
  mockItem = {
    id: "1",
    name: "Olive oil",
    room: "food",
    category: "Spices & Sauces",
    quantity: 2,
    unit: "bottles",
    openedPercent: 60,
    recurring: false,
    neverRecommend: false,
    wanted: false,
    history: [],
  };
});

describe("the When it's running low switch", () => {
  // It sets when the item goes on the list by itself; it doesn't put the item on
  // the list. Its history line said "Added to shopping list", the same words the
  // list's own button writes, so the history told of a trip to the list that
  // never happened.
  it("is written down as the rule it is, not as adding to the list", async () => {
    const renderer = await render();
    await act(async () => {
      row(renderer, "When it's running low").props.onValueChange(true);
    });
    expect(mockToggleOnList).not.toHaveBeenCalled();
    const [, changes, entry] = mockUpdateItem.mock.calls[0];
    expect(changes).toMatchObject({ recurring: true });
    expect(entry.action).not.toMatch(/added to (the )?shopping list/i);
    expect(entry.action).toBe("Goes on the list when low");
  });

  it("is written down as the rule going when turned off", async () => {
    mockItem = { ...mockItem, recurring: true };
    const renderer = await render();
    await act(async () => {
      row(renderer, "When it's running low").props.onValueChange(false);
    });
    const [, changes, entry] = mockUpdateItem.mock.calls[0];
    expect(changes).toMatchObject({ recurring: false });
    expect(entry.action).not.toMatch(/removed from (the )?shopping list/i);
    expect(entry.action).toBe("No longer goes on the list when low");
  });
});
