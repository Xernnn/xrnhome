// The laptop version's keys: / searches and n adds, as on the other xrn pages.
// And its sync line, which has to fit at the top of a narrow window.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Platform } from "react-native";

import DesktopApp from "../src/desktop/DesktopApp.web";
import SearchBar from "../src/components/SearchBar";
import { ThemeProvider } from "../src/context/ThemeContext";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-haptics", () => ({}));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);
jest.mock("../src/desktop/fonts.css", () => ({}), { virtual: true });
jest.mock("../src/desktop/desktop.css", () => ({}), { virtual: true });
jest.mock("../src/desktop/parts", () => ({ Icon: () => null }));
jest.mock("../src/screens/ShoppingScreen", () => () => null);
jest.mock("../src/screens/SettingsScreen", () => () => null);
jest.mock("../src/screens/HomeServerScreen", () => () => null);
jest.mock("../src/screens/CategoriesScreen", () => () => null);
jest.mock("../src/screens/ItemDetailScreen", () => () => null);
jest.mock("../src/screens/EditItemScreen", () => () => null);
jest.mock("../src/screens/AddItemScreen", () => () => null);
jest.mock("../src/components/UndoToast", () => () => null);
jest.mock("../src/context/InventoryContext", () => ({
  useInventory: () => ({ items: [], getItemById: () => null }),
}));
let mockStatus = { state: "idle" };
jest.mock("../src/context/SyncContext", () => ({
  ...jest.requireActual("../src/context/SyncContext"),
  useSync: () => ({ available: true, status: mockStatus, meta: {}, waiting: false }),
}));

let renderer;
let focused; // the last element of the page given the keyboard
let keydown;
const os = Platform.OS;
const real = global.window;
beforeEach(async () => {
  Platform.OS = "web";
  focused = null;
  real.location = { pathname: "/", search: "", hash: "" };
  real.history = { state: null, replaceState: () => {} };
  real.addEventListener = (type, listener) => {
    if (type === "keydown") keydown = listener;
  };
  real.removeEventListener = () => {};
  global.document = { querySelector: () => null };
});
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
  Platform.OS = os;
  mockStatus = { state: "idle" };
  for (const name of ["location", "history", "addEventListener", "removeEventListener"]) delete real[name];
  delete global.document;
});

const open = () =>
  act(async () => {
    renderer = TestRenderer.create(
      <ThemeProvider>
        <DesktopApp />
      </ThemeProvider>,
      { createNodeMock: (element) => ({ focus: () => (focused = element.props["aria-label"]) }) }
    );
  });
const press = async (key, more = {}) => {
  const event = { key, target: { tagName: "BODY" }, preventDefault: jest.fn(), ...more };
  await act(async () => keydown(event));
  return event;
};
const searching = () => renderer.root.findAllByType(SearchBar).length > 0;

it("/ opens the search, and n goes to the box that adds", async () => {
  await open();
  expect(searching()).toBe(false);
  const slash = await press("/");
  expect(searching()).toBe(true);
  expect(slash.preventDefault).toHaveBeenCalled(); // or the / is typed in it
  expect(focused).toBeNull();
  await press("n");
  expect(focused).toBe("Item name");
});

it("leaves the keys alone while typing, and the browser's own", async () => {
  await open();
  await press("/", { target: { tagName: "INPUT" } });
  await press("n", { target: { tagName: "INPUT" } });
  await press("n", { ctrlKey: true });
  expect(searching()).toBe(false);
  expect(focused).toBeNull();
});

it("says Offline, whole, when the server can't be reached", async () => {
  const message = "The home server had a problem. Try again later.";
  mockStatus = { state: "error", message, away: true };
  await open();
  const line = renderer.root.findByProps({ className: "dk-sync" });
  expect(line.findByType("span").children).toEqual(["Offline"]);
  expect(line.props.title).toBe(message);
});
