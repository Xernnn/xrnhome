// Where the screens go, on the phone's real stack and on the laptop's side panel.
// React Navigation 7's navigate() no longer goes back to a screen already in the
// stack: it opens another on top. A merge from the Edit form has to go back.
// Gesture Handler has no native side under Jest: its mocks go in before the stack loads it.
import "react-native-gesture-handler/jestSetup";
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Alert, Text } from "react-native";
import { NavigationContainer, createNavigationContainerRef } from "@react-navigation/native";
import { createStackNavigator } from "@react-navigation/stack";

import { ThemeProvider } from "../src/context/ThemeContext";
import EditItemScreen from "../src/screens/EditItemScreen";
import { useScreenStack } from "../src/desktop/useScreenStack";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("../src/utils/haptics", () => ({ haptics: { success: () => {}, warning: () => {} } }));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);

// The form itself is tested elsewhere; here it only hands its Save to the test.
let mockSave;
jest.mock("../src/components/ItemForm", () => {
  const { Text: MockText } = require("react-native");
  return function MockItemForm({ onSave }) {
    mockSave = onSave;
    return <MockText>form</MockText>;
  };
});

const mockOil = {
  id: "1",
  name: "Olive oil",
  room: "food",
  category: "Cupboard",
  quantity: 1,
  unit: "bottles",
  openedPercent: null,
};
const mockOtherOil = { ...mockOil, id: "2", name: "Olive oil 1L", quantity: 2 };
const mockMergeItems = jest.fn();
jest.mock("../src/context/InventoryContext", () => ({
  useInventory: () => ({
    items: [mockOil, mockOtherOil],
    getItemById: (id) => [mockOil, mockOtherOil].find((item) => item.id === id),
    updateItem: jest.fn(),
    deleteItem: jest.fn(),
    mergeItems: mockMergeItems,
  }),
}));

const Stack = createStackNavigator();
const Main = () => <Text>main</Text>;
const Detail = ({ route }) => <Text>{`detail ${route.params.itemId}`}</Text>;

let renderer;
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
  jest.restoreAllMocks();
});

describe("saving an edit that merges into another item", () => {
  it("goes back to the item's page, now showing the one it was merged into", async () => {
    // "Merge" is pressed on the question.
    jest.spyOn(Alert, "alert").mockImplementation((title, message, buttons) => {
      buttons.find((button) => button.text === "Merge").onPress();
    });
    const nav = createNavigationContainerRef();
    await act(async () => {
      renderer = TestRenderer.create(
        <ThemeProvider>
          <NavigationContainer ref={nav}>
            <Stack.Navigator screenOptions={{ headerShown: false, animation: "none" }}>
              <Stack.Screen name="Main" component={Main} />
              <Stack.Screen name="ItemDetail" component={Detail} />
              <Stack.Screen name="EditItem" component={EditItemScreen} />
            </Stack.Navigator>
          </NavigationContainer>
        </ThemeProvider>
      );
    });
    await act(async () => nav.navigate("ItemDetail", { itemId: "1" }));
    await act(async () => nav.navigate("EditItem", { itemId: "1" }));

    // Renamed to the other's name: the two are one item now.
    const started = { ...mockOil };
    await act(async () => mockSave({ ...mockOil, name: "Olive oil 1L" }, true, started));

    const { routes } = nav.getRootState();
    expect(routes.map((route) => [route.name, route.params?.itemId])).toEqual([
      ["Main", undefined],
      ["ItemDetail", "2"],
    ]);
    expect(mockMergeItems).toHaveBeenCalledWith("1", "2", { name: "Olive oil 1L" });
  });
});

describe("the laptop's side panel", () => {
  const usePanel = () => {
    const box = {};
    function Probe() {
      Object.assign(box, useScreenStack());
      return null;
    }
    return [box, Probe];
  };

  it("goes back to a screen further down with popTo, with the new item", async () => {
    const [panel, Probe] = usePanel();
    await act(async () => {
      renderer = TestRenderer.create(<Probe />);
    });
    await act(async () => panel.show(["ItemDetail", { itemId: "1" }], ["EditItem", { itemId: "1" }]));
    await act(async () => panel.navigation.popTo("ItemDetail", { itemId: "2" }));
    expect(panel.top).toMatchObject({ name: "ItemDetail", params: { itemId: "2" } });
    expect(panel.itemId).toBe("2");
  });

  it("puts a screen that isn't there in place of the top one", async () => {
    const [panel, Probe] = usePanel();
    await act(async () => {
      renderer = TestRenderer.create(<Probe />);
    });
    await act(async () => panel.show(["ItemDetail", { itemId: "1" }], ["EditItem", { itemId: "1" }]));
    await act(async () => panel.navigation.popTo("HomeServer"));
    expect(panel.top).toMatchObject({ name: "HomeServer" });
    expect(panel.itemId).toBe("1");
  });
});
