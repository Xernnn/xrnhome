// Settings → Appearance → Text only: items show their names, with no photo and
// no category icon anywhere they'd be drawn, and the choice is kept for the next
// start. Pictures, the default, still draws them.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Image } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { ThemeProvider, useTheme } from "../src/context/ThemeContext";
import ItemCard from "../src/components/ItemCard";
import ItemForm from "../src/components/ItemForm";
import DatesSheet from "../src/components/DatesSheet";
import RoomScreen from "../src/screens/RoomScreen";
import ItemDetailScreen from "../src/screens/ItemDetailScreen";
import SettingsScreen from "../src/screens/SettingsScreen";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-haptics", () => ({}));
jest.mock("expo-image-picker", () => ({}));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);
jest.mock("@react-native-community/datetimepicker", () => ({
  __esModule: true,
  default: () => null,
  DateTimePickerAndroid: { open: jest.fn() },
}));
jest.mock("../src/utils/backup", () => ({}));
jest.mock("../src/utils/updates", () => ({
  installedBuild: () => "20",
  installedVersion: () => "1.7.0",
  updatesSupported: false,
}));
jest.mock("../src/context/SyncContext", () => ({
  describeSync: () => "",
  useSync: () => ({
    available: false,
    server: null,
    status: { state: "idle" },
    meta: {},
    update: { state: "idle" },
  }),
}));
jest.mock("../src/context/RemindersContext", () => ({
  useReminders: () => ({ supported: false, enabled: false, time: { hour: 9, minute: 0, daysAhead: 4 } }),
}));

// Soy sauce has a photo and is close to its date; Rice has neither.
const soon = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
const mockItems = [
  {
    id: "1",
    name: "Soy sauce",
    room: "food",
    category: "Spices & Sauces",
    imageUri: "file:///data/photos/soy.jpg",
    quantity: 2,
    unit: "bottles",
    openedPercent: 30,
    expiryDate: soon,
    wanted: true,
    history: [],
    note: "",
  },
  {
    id: "2",
    name: "Rice",
    room: "food",
    category: "Cupboard",
    imageUri: null,
    quantity: 5,
    unit: "kg",
    openedPercent: null,
    history: [],
    note: "",
  },
];
jest.mock("../src/context/InventoryContext", () => ({
  useInventory: () => ({
    items: mockItems,
    categories: [],
    getItemById: (id) => mockItems.find((item) => item.id === id),
    updateItem: jest.fn(),
    stepItem: jest.fn(),
    setLevel: jest.fn(),
    setCount: jest.fn(),
    buyItem: jest.fn(),
    toggleOnList: jest.fn(),
    addCategory: jest.fn(),
    replaceAllItems: jest.fn(),
  }),
}));

// The switches animate; their timers mustn't outlive the test.
jest.useFakeTimers();
const rendered = [];
afterEach(async () => {
  await act(async () => {
    rendered.splice(0).forEach((renderer) => renderer.unmount());
    jest.runOnlyPendingTimers();
  });
  await AsyncStorage.clear();
});

const render = async (element, look) => {
  if (look) {
    await AsyncStorage.setItem("xrnhome_look", look);
  }
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(<ThemeProvider>{element}</ThemeProvider>);
  });
  rendered.push(renderer);
  return renderer;
};

// Each match once, not again for every layer it's drawn with.
const once = { deep: false };
// The items' photos: the page's own tile is a picture too, but the app's, without an address.
const photos = (renderer) => renderer.root.findAll((node) => node.type === Image && !!node.props.source?.uri, once);
// The categories' own icons: Spices & Sauces is a shaker, Cupboard a cupboard.
const categoryIcons = (renderer) =>
  renderer.root.findAll(
    (node) => typeof node.type !== "string" && ["shaker", "cupboard"].includes(node.props.name),
    once
  );
const saying = (renderer, text) =>
  renderer.root.findAll((node) => node.props.children === text && typeof node.type !== "string");

const card = (item) => (
  <ItemCard item={item} width={110} onOpen={jest.fn()} onStep={jest.fn()} onBuy={jest.fn()} />
);

describe("an item's card", () => {
  it("shows its photo with pictures on", async () => {
    const renderer = await render(card(mockItems[0]));
    expect(photos(renderer)).toHaveLength(1);
  });

  it("shows its category's icon with pictures on and no photo", async () => {
    const renderer = await render(card(mockItems[1]));
    expect(categoryIcons(renderer)).toHaveLength(1);
  });

  it("shows only its name, the cart and the date with text only", async () => {
    const renderer = await render(card(mockItems[0]), "text");
    expect(photos(renderer)).toHaveLength(0);
    expect(categoryIcons(renderer)).toHaveLength(0);
    expect(saying(renderer, "Soy sauce").length).toBeGreaterThan(0);
    expect(renderer.root.findAll((node) => node.props.name === "cart").length).toBeGreaterThan(0);
    expect(saying(renderer, "1d").length).toBeGreaterThan(0);
  });

  it("still has its − and +", async () => {
    const renderer = await render(card(mockItems[1]), "text");
    const buttons = renderer.root.findAll(
      (node) =>
        node.props.accessibilityRole === "button" &&
        /^(Use|Add) one Rice/.test(node.props.accessibilityLabel || "")
    );
    expect(buttons.map((node) => node.props.accessibilityLabel)).toEqual(
      expect.arrayContaining(["Use one Rice", "Add one Rice"])
    );
  });
});

describe("a room", () => {
  const room = <RoomScreen navigation={{ navigate: jest.fn() }} route={{ params: { room: "food" } }} />;

  it("draws no photo or category icon with text only, labels included", async () => {
    const renderer = await render(room, "text");
    expect(saying(renderer, "Rice").length).toBeGreaterThan(0);
    expect(photos(renderer)).toHaveLength(0);
    expect(categoryIcons(renderer)).toHaveLength(0);
  });

  it("draws them with pictures on", async () => {
    const renderer = await render(room);
    expect(photos(renderer)).toHaveLength(1);
    // Cupboard's on its label and on Rice's card; Spices & Sauces on its label.
    expect(categoryIcons(renderer).length).toBeGreaterThanOrEqual(3);
  });
});

describe("an item's page", () => {
  const page = (
    <ItemDetailScreen navigation={{ navigate: jest.fn(), goBack: jest.fn() }} route={{ params: { itemId: "1" } }} />
  );

  it("heads with the name alone and where it lives with text only", async () => {
    const renderer = await render(page, "text");
    expect(photos(renderer)).toHaveLength(0);
    expect(categoryIcons(renderer)).toHaveLength(0);
    expect(saying(renderer, "Soy sauce")).not.toHaveLength(0);
    expect(saying(renderer, "Spices & Sauces")).not.toHaveLength(0);
  });

  it("shows the photo with pictures on", async () => {
    const renderer = await render(page);
    expect(photos(renderer)).toHaveLength(1);
  });
});

describe("the item form", () => {
  const navigation = { addListener: jest.fn(() => () => {}), dispatch: jest.fn() };
  const form = (onSave) => (
    <ItemForm
      mode="edit"
      initial={mockItems[0]}
      navigation={navigation}
      onSave={onSave}
      onCancel={jest.fn()}
      onDelete={jest.fn()}
    />
  );
  const photoButton = (renderer) =>
    renderer.root.findAll((node) => /a photo|the photo/.test(node.props.accessibilityLabel || ""), once);

  it("has no photo to change with text only, and keeps the one the item has", async () => {
    const onSave = jest.fn();
    const renderer = await render(form(onSave), "text");
    expect(photoButton(renderer)).toHaveLength(0);
    expect(photos(renderer)).toHaveLength(0);
    expect(categoryIcons(renderer)).toHaveLength(0);
    const save = renderer.root.find((node) => node.props.label === "Save" && "disabled" in node.props);
    await act(async () => {
      await save.props.onPress();
    });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].imageUri).toBe("file:///data/photos/soy.jpg");
  });

  it("has the photo to change with pictures on", async () => {
    const renderer = await render(form(jest.fn()));
    expect(photoButton(renderer)).toHaveLength(1);
  });
});

describe("the expiry dates after a shop", () => {
  it("lists the names alone with text only", async () => {
    const renderer = await render(<DatesSheet ids={["1", "2"]} onClose={jest.fn()} />, "text");
    expect(saying(renderer, "Rice")).not.toHaveLength(0);
    expect(photos(renderer)).toHaveLength(0);
    expect(categoryIcons(renderer)).toHaveLength(0);
  });

  it("puts each one's picture beside it with pictures on", async () => {
    const renderer = await render(<DatesSheet ids={["1", "2"]} onClose={jest.fn()} />);
    expect(photos(renderer)).toHaveLength(1);
    expect(categoryIcons(renderer)).toHaveLength(1);
  });
});

describe("the choice", () => {
  let seen;
  function Look() {
    seen = useTheme().pictures;
    return null;
  }

  it("is pictures until changed", async () => {
    await render(<Look />);
    expect(seen).toBe(true);
  });

  it("is made in Settings and kept for the next start", async () => {
    const renderer = await render(<SettingsScreen navigation={{ navigate: jest.fn() }} />);
    const textOnly = renderer.root.find(
      (node) =>
        node.props.accessibilityRole === "button" &&
        node.findAll((child) => child.props.children === "Text only").length > 0
    );
    await act(async () => {
      textOnly.props.onPress();
    });
    expect(await AsyncStorage.getItem("xrnhome_look")).toBe("text");

    await render(<Look />);
    expect(seen).toBe(false);
  });

  it("is known before anything is drawn, so a start never shows pictures first", async () => {
    const drawn = [];
    function Drawn() {
      drawn.push(useTheme().pictures);
      return null;
    }
    await render(<Drawn />, "text");
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.every((pictures) => pictures === false)).toBe(true);
  });

  it("ignores a stored value it doesn't know", async () => {
    await render(<Look />, "photos");
    expect(seen).toBe(true);
  });
});
