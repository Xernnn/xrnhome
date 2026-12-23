// Copy item, on the Edit form: a second size of something starts with its photo,
// unit and buying rule, and none of its stock, dates or note.
import "react-native-gesture-handler/jestSetup";
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Text } from "react-native";
import { NavigationContainer, createNavigationContainerRef } from "@react-navigation/native";
import { createStackNavigator } from "@react-navigation/stack";

import { ThemeProvider } from "../src/context/ThemeContext";
import AddItemScreen from "../src/screens/AddItemScreen";
import EditItemScreen from "../src/screens/EditItemScreen";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("../src/utils/haptics", () => ({ haptics: { success: () => {} } }));
jest.mock("expo-image-picker", () => ({}));
jest.mock("@react-native-community/datetimepicker", () => ({
  __esModule: true,
  default: () => null,
  DateTimePickerAndroid: { open: jest.fn() },
}));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);
jest.mock("../src/utils/images", () => ({
  copyImage: jest.fn(async () => "file:///docs/second.jpg"),
  persistImage: jest.fn(async (uri) => uri),
  deleteImage: jest.fn(),
}));

const mockShampoo = {
  id: "1",
  name: "Shampoo",
  room: "household",
  category: "Bedroom",
  imageUri: "file:///docs/first.jpg",
  quantity: 3,
  unit: "bottles",
  openedPercent: 40,
  recurring: true,
  restockUnits: 1,
  restockPercent: 30,
  restockMatch: "any",
  keepsOpenDays: 90,
  openedAt: "2026-03-01T09:00:00.000Z",
  expiryDate: "2026-12-01T12:00:00.000Z",
  note: "from the corner shop",
  history: [],
};
const mockAddItem = jest.fn();
jest.mock("../src/context/InventoryContext", () => ({
  useInventory: () => ({
    items: [mockShampoo],
    getItemById: (id) => (id === "1" ? mockShampoo : null),
    addItem: mockAddItem,
    addCategory: jest.fn(),
  }),
}));

const Stack = createStackNavigator();
const Page = () => <Text>page</Text>;
let renderer;
jest.useFakeTimers();
afterEach(async () => {
  await act(async () => {
    renderer.unmount();
    jest.runOnlyPendingTimers();
  });
});

const pressed = (label) =>
  renderer.root.findAll((node) => node.props.label === label && node.props.onPress)[0];

it("adds a second item like the first, with a photo of its own", async () => {
  const nav = createNavigationContainerRef();
  await act(async () => {
    renderer = TestRenderer.create(
      <ThemeProvider>
        <NavigationContainer ref={nav}>
          <Stack.Navigator screenOptions={{ headerShown: false, animation: "none" }}>
            <Stack.Screen name="Tabs" component={Page} />
            <Stack.Screen name="ItemDetail" component={Page} />
            <Stack.Screen name="EditItem" component={EditItemScreen} />
            <Stack.Screen name="AddItem" component={AddItemScreen} />
          </Stack.Navigator>
        </NavigationContainer>
      </ThemeProvider>
    );
  });
  await act(async () => nav.navigate("ItemDetail", { itemId: "1" }));
  await act(async () => nav.navigate("EditItem", { itemId: "1" }));
  await act(async () => pressed("Copy item").props.onPress());
  expect(nav.getRootState().routes.map((route) => route.name)).toEqual(["Tabs", "ItemDetail", "AddItem"]);

  const [box] = renderer.root.findAll(
    (node) => node.props.accessibilityLabel === "Item name" && node.props.onChangeText
  );
  expect(box.props.value).toBe("Shampoo");
  await act(async () => box.props.onChangeText("Shampoo 1 L"));
  await act(async () => pressed("Save").props.onPress());

  expect(mockAddItem).toHaveBeenCalledTimes(1);
  expect(mockAddItem.mock.calls[0][0]).toEqual({
    name: "Shampoo 1 L",
    room: "household",
    category: "Bedroom",
    imageUri: "file:///docs/second.jpg",
    quantity: 1,
    unit: "bottles",
    openedPercent: 100,
    recurring: true,
    restockUnits: 1,
    restockPercent: 30,
    restockMatch: "any",
    keepsOpenDays: 90,
    expiryDate: null,
    note: "",
  });
  // To the cards, where the new one is, not the first one's page.
  expect(nav.getRootState().routes.map((route) => route.name)).toEqual(["Tabs"]);
});
