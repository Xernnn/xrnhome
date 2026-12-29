// Links to one item, which xrnhub's search opens: xrnhome://item/<id> on the phone,
// #/item/<id> in the laptop version. They show the item's page; an id that isn't here
// opens the first room. xrnhome://shopping, which a sticker by the door opens
// (xrntool), shows the shopping list.
import "react-native-gesture-handler/jestSetup";
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Linking, Platform } from "react-native";
import { NavigationContainer } from "@react-navigation/native";

import { RootNavigation } from "../App";
import DesktopApp from "../src/desktop/DesktopApp.web";
import { ThemeProvider } from "../src/context/ThemeContext";
import { generateId } from "../src/utils/inventoryLogic";
import { linkedItemId } from "../src/utils/itemLinks";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-haptics", () => ({}));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);
jest.mock("expo-splash-screen", () => ({
  preventAutoHideAsync: () => Promise.resolve(),
  hideAsync: () => Promise.resolve(),
}));
jest.mock("../src/desktop/fonts.css", () => ({}), { virtual: true });
jest.mock("../src/desktop/desktop.css", () => ({}), { virtual: true });
jest.mock("../src/desktop/QuickAdd", () => () => null);
jest.mock("../src/desktop/parts", () => ({ Icon: () => null }));

// A declaration, so it is there when the mocks below are hoisted over the imports.
function mockPage(name) {
  const { Text } = require("react-native");
  return function MockPage({ navigation, route }) {
    const React_ = require("react");
    React_.useEffect(() => {
      if (name !== "edit") return undefined;
      return navigation.addListener("beforeRemove", (event) => mockLeaving(event));
    }, [navigation]);
    mockNavigation = navigation;
    const page = [name, route?.params?.room || route?.params?.itemId].filter(Boolean).join(" ");
    React_.useEffect(() => {
      const open = { page, navigation };
      mockOpen.add(open);
      return () => mockOpen.delete(open);
    }, [page, navigation]);
    return <Text>{page}</Text>;
  };
}
let mockNavigation; // the page drawn last
let mockShared; // the text the shopping list was given
const mockOpen = new Set();
let mockLeaving = () => {};
jest.mock("../src/screens/RoomScreen", () => mockPage("room"));
jest.mock("../src/screens/ShoppingScreen", () => {
  const Page = mockPage("shopping");
  return function MockShopping(props) {
    mockShared = props.route?.params?.text;
    return <Page {...props} />;
  };
});
jest.mock("../src/screens/SettingsScreen", () => mockPage("settings"));
jest.mock("../src/screens/ItemDetailScreen", () => mockPage("item"));
jest.mock("../src/screens/EditItemScreen", () => mockPage("edit"));
jest.mock("../src/screens/AddItemScreen", () => mockPage("add"));
jest.mock("../src/components/UndoToast", () => () => null);

const mockItems = [
  { id: "1733800000000-abc123def", name: "Olive oil", room: "food" },
  { id: "1733800000001-xyz", name: "Bin bags", room: "household" },
];
const OIL = mockItems[0].id;
const BAGS = mockItems[1].id;
jest.mock("../src/context/InventoryContext", () => ({
  InventoryProvider: ({ children }) => children,
  // Nothing that changes an item is here: a link that tried would fail.
  useInventory: () => ({
    items: mockItems,
    problem: null,
    clearProblem: jest.fn(),
    getItemById: (id) => mockItems.find((item) => item.id === id) || null,
  }),
}));
jest.mock("../src/context/SyncContext", () => ({
  SyncProvider: ({ children }) => children,
  describeSync: () => "",
  useSync: () => ({ available: false, server: null, status: { state: "off" }, meta: {}, update: { state: "idle" } }),
}));
jest.mock("../src/context/RemindersContext", () => ({
  RemindersProvider: ({ children }) => children,
}));

let renderer;
let opened; // what a link opened while the app runs goes to
beforeEach(() => {
  mockLeaving = () => {};
  jest.spyOn(Linking, "addEventListener").mockImplementation((type, listener) => {
    opened = (url) => listener({ url });
    return { remove: () => {} };
  });
});
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
  jest.restoreAllMocks();
});

const start = async (app, link = null) => {
  jest.spyOn(Linking, "getInitialURL").mockResolvedValue(link);
  await act(async () => {
    renderer = TestRenderer.create(<ThemeProvider>{app}</ThemeProvider>);
  });
};
const pages = () =>
  renderer.root
    .findAll((node) => node.type === "Text")
    .map((node) => [node.props.children].flat().join(""))
    .filter((text) => /^(room|item|edit|shopping|settings)\b/.test(text));
// The phone's page in front. A closed one stays drawn until it has slid away.
const front = () => [...mockOpen].find(({ navigation }) => navigation.isFocused());
const goBack = () => act(async () => (Platform.OS === "web" ? mockNavigation : front().navigation).goBack());

describe("the pages' frame", () => {
  it("isn't drawn again when only the items or the sync have changed", async () => {
    let again;
    function Changing() {
      const [times, setTimes] = React.useState(0);
      again = () => setTimes(times + 1);
      return <RootNavigation times={times} />;
    }
    await start(<Changing />);
    const theme = () => renderer.root.findByType(NavigationContainer).props.theme;
    const first = theme();
    await act(async () => again());
    expect(theme()).toBe(first);
  });
});

describe("the id in a link", () => {
  it("is read from both kinds, and is one the app makes", () => {
    const id = generateId();
    expect(linkedItemId(`xrnhome://item/${id}`)).toBe(id);
    expect(linkedItemId(`#/item/${encodeURIComponent(id)}`)).toBe(id);
  });

  it.each([
    null,
    "",
    "#/food",
    "xrnhome://item/",
    "xrnhome://item/1/delete",
    "xrnhome://item/1?delete=1",
    "xrnhome://add/1",
    "#/item/%",
    "#/item/a%2Fb",
    `#/item/${"a".repeat(65)}`,
    "https://example.test/#/item/1",
  ])("isn't there in %s", (link) => {
    expect(linkedItemId(link)).toBeNull();
  });
});

describe("on the phone", () => {
  it("opens the item over its room when a link starts the app", async () => {
    await start(<RootNavigation />, `xrnhome://item/${BAGS}`);
    expect(front().page).toBe(`item ${BAGS}`);
    await goBack();
    expect(front().page).toBe("room household");
  });

  it("opens the item while the app runs, over a form that stays", async () => {
    mockLeaving = jest.fn();
    await start(<RootNavigation />, `xrnhome://item/${OIL}`);
    await act(async () => front().navigation.navigate("EditItem", { itemId: OIL }));
    await act(async () => opened(`xrnhome://item/${OIL}`));
    expect(mockLeaving).not.toHaveBeenCalled();
    expect(front().page).toBe(`item ${OIL}`);
    await goBack();
    expect(front().page).toBe(`edit ${OIL}`);
  });

  it.each(["xrnhome://item/gone", "xrnhome://item/a/b"])("opens the first room for %s", async (link) => {
    await start(<RootNavigation />, link);
    expect(front().page).toBe("room food");
    await act(async () => opened(`xrnhome://item/${OIL}`));
    expect(front().page).toBe(`item ${OIL}`);
    await act(async () => opened(link));
    expect(front().page).toBe("room food");
  });

  it.each(["xrnhome://shopping", "xrnhome://shopping/"])("opens the shopping list when %s starts the app", async (link) => {
    await start(<RootNavigation />, link);
    expect(front().page).toBe("shopping");
  });

  it("opens the shopping list while the app runs, over nothing", async () => {
    await start(<RootNavigation />, `xrnhome://item/${OIL}`);
    await act(async () => opened("xrnhome://shopping"));
    expect(front().page).toBe("shopping");
    await act(async () => opened("xrnhome://shopping"));
    expect(front().page).toBe("shopping");
  });

  it("asks before the shopping list takes the place of a form with changes", async () => {
    await start(<RootNavigation />, `xrnhome://item/${OIL}`);
    await act(async () => front().navigation.navigate("EditItem", { itemId: OIL }));
    mockLeaving = jest.fn((event) => event.preventDefault());
    await act(async () => opened("xrnhome://shopping"));
    expect(mockLeaving).toHaveBeenCalledTimes(1);
    expect(front().page).toBe(`edit ${OIL}`);
  });

  it.each(["xrnhome://shopping/clear", "xrnhome://shopping?clear=1", "xrnhome://shoppings"])("does nothing for %s", async (link) => {
    await start(<RootNavigation />, link);
    expect(front().page).toBe("room food");
  });

  it("gives a text shared to the app to the shopping list, once", async () => {
    await start(<RootNavigation />, `xrnhome://shopping?at=${Date.now()}&text=Milk%0AEggs`);
    expect(front().page).toBe("shopping");
    expect(mockShared).toBe("Milk\nEggs");
    await act(async () => front().navigation.setParams({ text: undefined }));
    await act(async () => opened("xrnhome://shopping"));
    expect(mockShared).toBeUndefined();
    await act(async () => opened(`xrnhome://shopping?at=${Date.now()}&text=Milk%0AEggs`));
    expect(mockShared).toBe("Milk\nEggs");
  });

  it("opens a new item from the app icon's menu, over nothing", async () => {
    await start(<RootNavigation />, `xrnhome://add?at=${Date.now()}`);
    expect(front().page).toBe("add");
    await goBack();
    expect(front().page).toBe("room food");
    await act(async () => opened(`xrnhome://item/${OIL}`));
    await act(async () => opened(`xrnhome://add?at=${Date.now()}`));
    expect(front().page).toBe("add");
    await goBack();
    expect(front().page).toBe("room food");
  });

  it("leaves a form that's being filled in where it is", async () => {
    await start(<RootNavigation />, `xrnhome://item/${OIL}`);
    await act(async () => front().navigation.navigate("EditItem", { itemId: OIL }));
    mockLeaving = jest.fn();
    await act(async () => opened(`xrnhome://add?at=${Date.now()}`));
    expect(front().page).toBe(`edit ${OIL}`);
    expect(mockLeaving).not.toHaveBeenCalled();
  });

  // Android hands an app it had stopped the link it was first opened with.
  it.each(["add", "shopping"])("doesn't open %s again when the app is started days later", async (place) => {
    await start(<RootNavigation />, `xrnhome://${place}?at=${Date.now() - 2 * 24 * 3600 * 1000}`);
    expect(front().page).toBe("room food");
    await act(async () => opened(`xrnhome://${place}?at=${Date.now()}`));
    expect(front().page).toBe(place);
  });

  it("leaves other links alone", async () => {
    await start(<RootNavigation />, "exp://127.0.0.1:8081");
    expect(front().page).toBe("room food");
  });
});

describe("in the laptop version", () => {
  const os = Platform.OS;
  const real = global.window;
  let hash;
  let listeners;
  beforeEach(() => {
    Platform.OS = "web";
    listeners = {};
    hash = "";
    const put = (state, title, address) => {
      hash = address.includes("#") ? address.slice(address.indexOf("#")) : "";
    };
    real.location = {
      pathname: "/",
      search: "",
      get hash() {
        return hash;
      },
      set hash(value) {
        goTo(`#${value}`);
      },
    };
    real.history = { state: null, replaceState: put };
    real.addEventListener = (type, listener) => (listeners[type] ||= new Set()).add(listener);
    real.removeEventListener = (type, listener) => listeners[type]?.delete(listener);
  });
  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = null;
    Platform.OS = os;
    for (const name of ["location", "history", "addEventListener", "removeEventListener"]) delete real[name];
  });
  const goTo = (address) => {
    hash = address;
    listeners.hashchange?.forEach((listener) => listener());
  };

  it("opens the item beside its room, from a cold start and while open", async () => {
    hash = `#/item/${BAGS}`;
    await start(<DesktopApp />);
    expect(pages()).toEqual(["room household", `item ${BAGS}`]);
    expect(hash).toBe("#/household");
    await act(async () => goTo(`#/item/${OIL}`));
    expect(pages()).toEqual(["room food", `item ${OIL}`]);
    await goBack();
    expect(pages()).toEqual(["room food", "shopping"]);
  });

  it("opens the first room for an item that isn't here", async () => {
    hash = "#/household";
    await start(<DesktopApp />);
    await act(async () => goTo("#/item/gone"));
    expect(pages()).toEqual(["room food", "shopping"]);
    expect(hash).toBe("#/food");
  });

  it("keeps a form with changes, and the page it's on, unless it's given up", async () => {
    hash = `#/item/${BAGS}`;
    await start(<DesktopApp />);
    await act(async () => mockNavigation.navigate("EditItem", { itemId: BAGS }));
    let leave;
    mockLeaving = jest.fn((event) => {
      event.preventDefault();
      leave = event.data.action;
    });
    await act(async () => goTo(`#/item/${OIL}`));
    expect(pages()).toEqual(["room household", `edit ${BAGS}`]);
    expect(hash).toBe("#/household");
    await act(async () => leave());
    expect(mockLeaving).toHaveBeenCalledTimes(1);
    expect(pages()).toEqual(["room food", `item ${OIL}`]);
  });
});

describe("the phone app's manifest", () => {
  it("takes links to items and to the shopping list, and not from web pages", () => {
    const { AndroidConfig } = require("expo/config-plugins");
    const { expo } = require("../app.json");
    const manifest = AndroidConfig.IntentFilters.setAndroidIntentFilters(expo, {
      manifest: { application: [{ $: {}, activity: [{ $: { "android:name": ".MainActivity" }, "intent-filter": [] }] }] },
    });
    const [filter] = manifest.manifest.application[0].activity[0]["intent-filter"];
    expect(filter.action).toEqual([{ $: { "android:name": "android.intent.action.VIEW" } }]);
    expect(filter.category).toEqual([{ $: { "android:name": "android.intent.category.DEFAULT" } }]);
    expect(filter.data).toEqual([
      { $: { "android:scheme": "xrnhome", "android:host": "item" } },
      { $: { "android:scheme": "xrnhome", "android:host": "shopping" } },
    ]);
  });
});
