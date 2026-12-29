// The app's own providers (InventoryProvider and SyncProvider) against a home
// server made up here: what goes up and what comes down across launches, with
// the clock run by Jest so the sync's timers can be stepped through.
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { Alert, AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import * as SecureStore from "expo-secure-store";

import { ThemeProvider } from "../src/context/ThemeContext";
import { InventoryProvider, useInventory } from "../src/context/InventoryContext";
import { SyncProvider, describeSync, useSync } from "../src/context/SyncContext";
import EditItemScreen from "../src/screens/EditItemScreen";
import DataProblemScreen from "../src/screens/DataProblemScreen";
import * as homeServer from "../src/utils/homeServer";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-secure-store", () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(async () => {}),
  deleteItemAsync: jest.fn(async () => {}),
}));
jest.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///docs/",
  cacheDirectory: "file:///cache/",
  getInfoAsync: jest.fn(async () => ({ exists: false })),
  makeDirectoryAsync: jest.fn(async () => {}),
  deleteAsync: jest.fn(async () => {}),
  copyAsync: jest.fn(async () => {}),
  moveAsync: jest.fn(async () => {}),
  uploadAsync: jest.fn(async () => ({ status: 201 })),
  downloadAsync: jest.fn(async () => ({ status: 404 })),
  readDirectoryAsync: jest.fn(async () => []),
  FileSystemUploadType: { BINARY_CONTENT: 0 },
}));
jest.mock("expo-image-manipulator", () => ({}));
jest.mock("expo-application", () => ({ nativeBuildVersion: "1" }));
jest.mock("expo-intent-launcher", () => ({}));
jest.mock("expo-network", () => ({}));
jest.mock("expo-image-picker", () => ({}));
jest.mock("expo-haptics", () => ({
  impactAsync: jest.fn(async () => {}),
  notificationAsync: jest.fn(async () => {}),
  selectionAsync: jest.fn(async () => {}),
  ImpactFeedbackStyle: {},
  NotificationFeedbackType: {},
}));
jest.mock("@react-native-community/datetimepicker", () => ({
  __esModule: true,
  default: () => null,
  DateTimePickerAndroid: { open: jest.fn() },
}));
jest.mock("react-native-safe-area-context", () =>
  require("react-native-safe-area-context/jest/mock").default
);

const URL = "https://home.test/xrnhome";
const ITEMS_KEY = "xrnhome_items";

// The parts of server/xrnhome-sync.py the app talks to. `refuse` answers every
// request with that status instead; with `dropAnswer` a write is taken and the
// connection then fails before the answer; `delay` makes every answer take that
// many milliseconds, as a real connection does. `writes` are the ids writes
// came with, as X-Writes names them; with `keepsIds` off it's a server from
// before those, which ignores them.
const makeServer = () => {
  const s = {
    version: 0,
    doc: {},
    puts: 0,
    refuse: 0,
    dropAnswer: false,
    delay: 0,
    keepsIds: true,
    writes: [],
  };
  const reply = (status, json, headers = {}) => ({
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (key) => headers[key] ?? null },
    json: async () => json,
    text: async () => JSON.stringify(json),
  });
  s.fetch = jest.fn(async (url, { method = "GET", headers = {}, body } = {}) => {
    const path = url.slice(URL.length);
    if (s.delay) {
      await new Promise((resolve) => setTimeout(resolve, s.delay));
    }
    if (s.refuse) {
      return reply(s.refuse);
    }
    const etag = { ETag: `"${s.version}"` };
    if (path === "/photos") {
      return reply(200, []);
    }
    if (path === "/state" && method === "GET") {
      return headers["If-None-Match"] === `"${s.version}"`
        ? reply(304, null, etag)
        : reply(200, s.doc, s.writes.length ? { ...etag, "X-Writes": s.writes.join(", ") } : etag);
    }
    if (path === "/state" && method === "PUT") {
      const want = headers["If-Match"];
      if (want !== "*" && want !== `"${s.version}"`) {
        return reply(412, null, etag);
      }
      s.puts += 1;
      s.version += 1;
      s.doc = JSON.parse(body);
      if (s.keepsIds && headers["X-Write-Id"]) {
        s.writes.push(`${s.version}:${headers["X-Write-Id"]}`);
      }
      if (s.dropAnswer) {
        throw new TypeError("Network request failed");
      }
      return reply(200, { ok: true }, { ETag: `"${s.version}"` });
    }
    return reply(404);
  });
  return s;
};

let app;
let showScreen;
// Reads both providers for the tests, and shows whatever screen a test puts up.
function Probe() {
  app = { inventory: useInventory(), sync: useSync() };
  const [screen, setScreen] = React.useState(null);
  showScreen = setScreen;
  return screen;
}

let renderer = null;
const wait = async (ms) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};
// Opens the app as a launch would, on whatever is in storage by then.
const launch = async () => {
  await act(async () => {
    renderer = TestRenderer.create(
      <ThemeProvider>
        <InventoryProvider>
          <SyncProvider>
            <Probe />
          </SyncProvider>
        </InventoryProvider>
      </ThemeProvider>
    );
  });
  await wait(0);
};
// Closed as the system closes an app: a timer it had set (a change waiting to go
// up) doesn't go off later on top of the next launch.
const quit = async () => {
  await act(async () => renderer.unmount());
  jest.clearAllTimers();
  renderer = null;
};
const add = (name) =>
  act(async () => {
    app.inventory.addItem({ name, room: "food", category: "Cupboard", quantity: 1 });
  });
// The app put away (another app, a laptop's lid or its tab hidden) or brought back.
let appStateListeners;
const appState = async (next) => {
  AppState.currentState = next;
  await act(async () => appStateListeners.forEach((listener) => listener(next)));
};

let server;
beforeEach(async () => {
  jest.useFakeTimers();
  await AsyncStorage.clear();
  server = makeServer();
  global.fetch = server.fetch;
  SecureStore.getItemAsync.mockResolvedValue(
    JSON.stringify({ url: URL, user: "alex", password: "secret" })
  );
  AppState.currentState = "active";
  FileSystem.downloadAsync.mockImplementation(async () => ({ status: 404 }));
  FileSystem.getInfoAsync.mockImplementation(async () => ({ exists: false }));
  FileSystem.readDirectoryAsync.mockImplementation(async () => []);
  appStateListeners = new Set();
  AppState.addEventListener.mockImplementation((type, listener) => {
    appStateListeners.add(listener);
    return { remove: () => appStateListeners.delete(listener) };
  });
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  if (renderer) {
    await quit();
  }
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe("a list that had to be recovered", () => {
  // Ten items on the phone and the server, of which the safe copy (written when
  // the app opened) knows five, and then the saved list gets cut off after six.
  const damageAfterSix = async () => {
    await launch();
    for (let i = 0; i < 5; i++) await add(`Item ${i}`);
    await wait(16000);
    await quit();
    await launch();
    for (let i = 5; i < 10; i++) await add(`Item ${i}`);
    await wait(16000);
    await quit();
    const saved = JSON.parse(await AsyncStorage.getItem(ITEMS_KEY));
    expect(saved).toHaveLength(10);
    await AsyncStorage.setItem(
      ITEMS_KEY,
      `${JSON.stringify(saved.slice(0, 6)).slice(0, -1)},{"id":"cut off`
    );
  };

  it("is still waiting for the person on the next launch, and sends nothing", async () => {
    await damageAfterSix();
    expect(server.doc.items).toHaveLength(10);
    await launch();
    expect(app.inventory.problem).toEqual({ type: "recovered", count: 6 });
    await wait(40000);
    await quit();

    // Nobody answered the question. The list now reads fine, but it's the same six.
    await launch();
    await wait(40000);
    expect(app.inventory.problem?.type).toBe("recovered");
    expect(app.sync.status).toMatchObject({ state: "conflict", reason: "damaged" });
    expect(server.doc.items).toHaveLength(10);
  });

  it("syncs as before once the person has answered", async () => {
    await damageAfterSix();
    await launch();
    await act(async () => {
      await app.sync.restore();
    });
    expect(app.inventory.problem).toBeNull();
    await wait(0);
    await quit();

    await launch();
    expect(app.inventory.problem).toBeNull();
    expect(app.inventory.items).toHaveLength(10);
    await add("Item 10");
    await wait(16000);
    expect(server.doc.items).toHaveLength(11);
  });

  it("stops asking once it's been looked at on a phone with no server", async () => {
    SecureStore.getItemAsync.mockResolvedValue(null);
    await damageAfterSix();
    await launch();
    expect(app.inventory.problem?.type).toBe("recovered");
    await act(async () => app.inventory.clearProblem());
    await wait(0);
    await quit();

    await launch();
    expect(app.inventory.problem).toBeNull();
    expect(app.inventory.items).toHaveLength(6);
  });
});

describe("a list that couldn't be read at all", () => {
  const DAMAGED_KEY = "xrnhome_items_damaged";
  const saved = JSON.stringify([{ id: "a", name: "Milk" }, { id: "b", name: "Rice" }]);

  // The read of the items fails (`failing()` says whether it does now), then
  // Start over is picked on the screen that shows.
  const startOverWhile = async (failing) => {
    SecureStore.getItemAsync.mockResolvedValue(null);
    await AsyncStorage.setItem(ITEMS_KEY, saved);
    const read = AsyncStorage.getItem.getMockImplementation();
    AsyncStorage.getItem.mockImplementation((key, ...rest) =>
      key === ITEMS_KEY && failing() ? Promise.reject(new Error("busy")) : read(key, ...rest)
    );
    try {
      await launch();
      expect(app.inventory.problem).toEqual({ type: "unreadable" });
      await act(async () => {
        showScreen(<DataProblemScreen />);
      });
      const [startOver] = renderer.root.findAll(
        (node) => node.props.label === "Start over" && typeof node.props.onPress === "function"
      );
      await act(async () => startOver.props.onPress());
      const [, , choices] = Alert.alert.mock.calls.at(-1);
      await act(async () => {
        await choices.find((choice) => choice.text === "Start over").onPress();
      });
      await wait(0);
    } finally {
      AsyncStorage.getItem.mockImplementation(read);
    }
  };

  it("sets the saved text aside before starting over, as the question says", async () => {
    let reads = 0;
    await startOverWhile(() => (reads += 1) === 1);
    expect(app.inventory.problem).toBeNull();
    expect(await AsyncStorage.getItem(DAMAGED_KEY)).toBe(saved);
    expect(await AsyncStorage.getItem(ITEMS_KEY)).toBe("[]");
  });

  it("writes nothing over the items while they still can't be read", async () => {
    await startOverWhile(() => true);
    expect(app.inventory.problem).toEqual({ type: "unreadable" });
    expect(await AsyncStorage.getItem(ITEMS_KEY)).toBe(saved);
  });
});

describe("photos of items a sync took away", () => {
  it("go from the phone at the next launch", async () => {
    const dir = "file:///docs/xrnhome_images/";
    await launch();
    await act(async () => {
      app.inventory.addItem({ name: "Milk", room: "food", category: "Cupboard", quantity: 1, imageUri: `${dir}milk.jpg` });
      app.inventory.addItem({ name: "Rice", room: "food", category: "Cupboard", quantity: 1, imageUri: `${dir}rice.jpg` });
    });
    await wait(16000);
    // The laptop deletes the rice, and that comes down here.
    server.doc = { ...server.doc, items: server.doc.items.filter((item) => item.name !== "Rice") };
    server.version += 1;
    FileSystem.getInfoAsync.mockImplementation(async (uri) =>
      uri.startsWith(dir)
        ? { exists: true, isDirectory: false, modificationTime: (Date.now() - 3 * 86400000) / 1000 }
        : { exists: false }
    );
    await wait(31000);
    expect(app.inventory.items.map((item) => item.name)).toEqual(["Milk"]);
    await quit();

    FileSystem.readDirectoryAsync.mockResolvedValue(["milk.jpg", "rice.jpg"]);
    FileSystem.deleteAsync.mockClear();
    await launch();
    await wait(0);
    expect(FileSystem.deleteAsync.mock.calls.map(([uri]) => uri)).toEqual([`${dir}rice.jpg`]);
  });
});

describe("the person's own categories", () => {
  const baby = { label: "Baby", room: "household" };
  const pets = { label: "Pets", room: "household" };

  it("aren't sent back only to put them in this device's order", async () => {
    await launch();
    await act(async () => {
      app.inventory.addCategory("Baby", "household");
    });
    await add("Milk");
    await wait(16000);
    expect(server.doc.categories).toEqual([baby]);

    // The laptop made Pets before Baby reached it, so its list starts with Pets.
    server.doc = { ...server.doc, categories: [pets, baby] };
    server.version += 1;
    const puts = server.puts;
    await wait(5 * 30000);
    expect(server.puts).toBe(puts);
    expect(app.inventory.categories.map(({ label, room }) => ({ label, room }))).toEqual([
      pets,
      baby,
    ]);
  });
});


describe("the Edit form", () => {
  it("keeps a date the laptop set while it was open, here and on the server", async () => {
    await launch();
    await add("Milk");
    await wait(16000);
    const navigation = {
      goBack: jest.fn(),
      navigate: jest.fn(),
      popToTop: jest.fn(),
      dispatch: jest.fn(),
      addListener: jest.fn(() => () => {}),
    };
    const itemId = app.inventory.items[0].id;
    await act(async () => {
      showScreen(<EditItemScreen navigation={navigation} route={{ params: { itemId } }} />);
    });

    // The laptop gives Milk an expiry date, which comes down while the form is open.
    const expiryDate = "2026-12-01T12:00:00.000Z";
    const updatedAt = new Date(Date.now() + 1000).toISOString();
    server.doc = {
      ...server.doc,
      items: server.doc.items.map((item) => ({ ...item, expiryDate, expiryWanted: true, updatedAt })),
    };
    server.version += 1;
    await wait(31000);
    expect(app.inventory.items[0].expiryDate).toBe(expiryDate);

    // Here only the note changes.
    const [more] = renderer.root.findAll((node) => node.props.label === "More" && node.props.onPress);
    await act(async () => more.props.onPress());
    const note = renderer.root.findByProps({ accessibilityLabel: "Note" });
    await act(async () => note.props.onChangeText("top shelf"));
    const [save] = renderer.root.findAll(
      (node) => node.props.label === "Save" && typeof node.props.onPress === "function"
    );
    await act(async () => {
      await save.props.onPress();
    });
    expect(navigation.goBack).toHaveBeenCalled();
    await wait(16000);
    expect(app.inventory.items[0]).toMatchObject({ note: "top shelf", expiryDate, expiryWanted: true });
    expect(server.doc.items[0]).toMatchObject({ note: "top shelf", expiryDate, expiryWanted: true });
  });
});

describe("the Edit form of an item a sync took away", () => {
  it("says so on Save instead of closing as if it had saved", async () => {
    await launch();
    await add("Bread");
    await add("Milk");
    await wait(16000);
    const navigation = {
      goBack: jest.fn(),
      navigate: jest.fn(),
      popToTop: jest.fn(),
      dispatch: jest.fn(),
      addListener: jest.fn(() => () => {}),
    };
    const itemId = app.inventory.items.find((item) => item.name === "Milk").id;
    await act(async () => {
      showScreen(<EditItemScreen navigation={navigation} route={{ params: { itemId } }} />);
    });
    // The laptop deletes Milk, and that comes down while the form is open.
    server.doc = { ...server.doc, items: server.doc.items.filter((item) => item.id !== itemId) };
    server.version += 1;
    await wait(31000);
    expect(app.inventory.items.map((item) => item.name)).toEqual(["Bread"]);

    const [more] = renderer.root.findAll((node) => node.props.label === "More" && node.props.onPress);
    await act(async () => more.props.onPress());
    const note = renderer.root.findByProps({ accessibilityLabel: "Note" });
    await act(async () => note.props.onChangeText("top shelf"));
    const [save] = renderer.root.findAll(
      (node) => node.props.label === "Save" && typeof node.props.onPress === "function"
    );
    await act(async () => {
      await save.props.onPress();
    });
    expect(Alert.alert).toHaveBeenCalledWith("Item not found");
    expect(navigation.goBack).not.toHaveBeenCalled();
  });
});

describe("disconnecting", () => {
  it("forgets the server's state, even with a sync still on its way", async () => {
    await launch();
    await add("Milk");
    await wait(16000);
    // Bread goes up over a slow connection, and Disconnect is tapped meanwhile.
    server.delay = 5000;
    await add("Bread");
    const asked = server.fetch.mock.calls.length;
    await wait(15500);
    expect(server.fetch.mock.calls.length).toBe(asked + 1);
    await act(async () => {
      app.sync.disconnect();
    });
    expect(app.sync.status.state).toBe("off");
    await wait(20000);
    expect(server.doc.items.map((item) => item.name).sort()).toEqual(["Bread", "Milk"]);
    const kept = await AsyncStorage.multiGet(["xrnhome_sync_meta", "xrnhome_sync_base", "xrnhome_sync_sent"]);
    expect(kept).toEqual([
      ["xrnhome_sync_meta", null],
      ["xrnhome_sync_base", null],
      ["xrnhome_sync_sent", null],
    ]);
    expect(app.sync.meta.version).toBeNull();
  });
});

describe("leaving the app", () => {
  // Jest runs as iOS, which like the laptop isn't Android.
  it("sends a change that was waiting straight away, on any platform", async () => {
    await launch();
    await wait(2000);
    await add("Milk");
    await wait(1000);
    expect(server.puts).toBe(0);
    await appState("background");
    await wait(0);
    expect(server.puts).toBe(1);
    expect(server.doc.items.map((item) => item.name)).toEqual(["Milk"]);
  });
});

describe("a change that hasn't been sent", () => {
  const line = () => describeSync(app.sync.status, app.sync.meta, app.sync.waiting);
  // The laptop version: the page comes from the server and carries its cookie.
  const inBrowser = () =>
    jest.spyOn(homeServer, "loadServer").mockResolvedValue({ url: URL, browser: true });

  it("reads Not sent, not Synced, until the server has it", async () => {
    await launch();
    await add("Milk");
    await wait(16000);
    expect(line()).toBe("Synced just now");
    await act(async () => app.inventory.stepItem(app.inventory.items[0].id, 1));
    expect(line()).toBe("Not sent");
    await wait(10000);
    expect(server.puts).toBe(1);
    expect(line()).toBe("Not sent");
    await wait(6000);
    expect(server.puts).toBe(2);
    expect(line()).toBe("Synced just now");
  });

  it("isn't what another device's change is when it comes down", async () => {
    await launch();
    await add("Milk");
    await wait(16000);
    const updatedAt = new Date(Date.now() + 1000).toISOString();
    server.doc = {
      ...server.doc,
      items: server.doc.items.map((item) => ({ ...item, quantity: 5, updatedAt })),
    };
    server.version += 1;
    for (let i = 0; i < 60 && app.inventory.items[0].quantity !== 5; i++) await wait(500);
    expect(app.inventory.items[0].quantity).toBe(5);
    expect(line()).toBe("Synced just now");
  });

  it("goes two seconds after the last one on the laptop", async () => {
    inBrowser();
    await launch();
    await wait(1500); // past the check on opening
    await add("Milk");
    await wait(1500);
    await add("Eggs");
    await wait(1500);
    expect(server.puts).toBe(0);
    await wait(600);
    expect(server.puts).toBe(1);
    expect(server.doc.items.map((item) => item.name).sort()).toEqual(["Eggs", "Milk"]);
  });

  it("goes first of all, and by itself, as the laptop's page is shut", async () => {
    inBrowser();
    await launch();
    await add("Milk");
    await wait(3000);
    // An ordinary write isn't one of those: the browser allows a page only so much of them.
    const puts = server.fetch.mock.calls.filter(([, options]) => options.method === "PUT");
    expect(puts.map(([, options]) => options.keepalive)).toEqual([undefined]);
    const { id } = app.inventory.items[0];
    await act(async () => app.inventory.buyItem(id, 3));
    server.fetch.mockClear();
    server.dropAnswer = true; // nobody is there to hear it
    await appState("background");
    const [[, first]] = server.fetch.mock.calls;
    expect(first.method).toBe("PUT");
    expect(first.keepalive).toBe(true);
    expect(server.doc.items[0].quantity).toBe(4);
    await quit();
    // Opened again, it knows that write for its own.
    server.dropAnswer = false;
    AppState.currentState = "active";
    await launch();
    await wait(3000);
    expect(app.inventory.items[0].quantity).toBe(4);
    expect(server.doc.items[0].quantity).toBe(4);
    expect(line()).toBe("Synced just now");
  });

  it("is still merged when another device wrote before the laptop was put away", async () => {
    inBrowser();
    await launch();
    await add("Milk");
    await wait(3000);
    const { id } = app.inventory.items[0];
    const updatedAt = new Date(Date.now() + 1000).toISOString();
    server.doc = {
      ...server.doc,
      items: server.doc.items.map((item) => ({ ...item, quantity: 5, updatedAt })),
    };
    server.version += 1;
    await act(async () => app.inventory.buyItem(id, 3));
    await appState("background");
    await wait(100);
    expect(app.inventory.items[0].quantity).toBe(8);
    expect(server.doc.items[0].quantity).toBe(8);
  });
});

describe("a sync that failed", () => {
  it("says whether the server was only away", async () => {
    await launch();
    await add("Milk");
    await wait(16000);
    server.refuse = 502;
    await wait(31000);
    expect(app.sync.status).toMatchObject({ state: "error", away: true });
    server.refuse = 0;
    await wait(31000);
    expect(app.sync.status).toEqual({ state: "idle" });
    server.refuse = 401;
    await wait(31000);
    expect(app.sync.status).toMatchObject({ state: "error", away: false });
  });
});

describe("a write the server took but whose answer never arrived", () => {
  // Milk, one of it, on the phone and the server. Three more are bought: the
  // server takes that, and the connection drops before it can say so.
  const buyThreeUnanswered = async () => {
    await launch();
    await add("Milk");
    await wait(16000);
    const { id } = app.inventory.items[0];
    server.dropAnswer = true;
    await act(async () => app.inventory.buyItem(id, 3));
    for (let i = 0; i < 40 && server.puts < 2; i++) await wait(500);
    expect(server.doc.items[0].quantity).toBe(4);
    expect(app.sync.status.state).toBe("error");
    server.dropAnswer = false;
    return id;
  };

  it("isn't merged back in as another device's, counting its stock twice", async () => {
    const id = await buyThreeUnanswered();
    // One is used before the next sync, which finds this device's own four.
    await act(async () => app.inventory.stepItem(id, -1));
    await wait(31000);
    expect(app.inventory.items[0].quantity).toBe(3);
    expect(server.doc.items[0].quantity).toBe(3);
    expect(app.sync.status.state).toBe("idle");
  });

  it("is kept only until the server is known to have it", async () => {
    const kept = async () => JSON.parse(await AsyncStorage.getItem("xrnhome_sync_sent"));
    await launch();
    await add("Rice");
    await wait(16000);
    expect(server.doc.items).toHaveLength(1);
    expect(await kept()).toBeNull();
    server.dropAnswer = true;
    await add("Pasta");
    while (server.puts < 2) await wait(100);
    expect((await kept()).items).toHaveLength(2);
    server.dropAnswer = false;
    await wait(40000);
    expect(app.sync.status.state).toBe("idle");
    expect(await kept()).toBeNull();
    expect(app.inventory.items).toHaveLength(2);
  });

  it("is still known for this device's own after the app was closed", async () => {
    const id = await buyThreeUnanswered();
    await quit();
    await launch();
    await act(async () => app.inventory.stepItem(id, -1));
    await wait(31000);
    expect(app.inventory.items[0].quantity).toBe(3);
    expect(server.doc.items[0].quantity).toBe(3);
  });

  it("doesn't bring back what was undone since", async () => {
    await buyThreeUnanswered();
    await act(async () => app.inventory.undoDelete());
    expect(app.inventory.items[0].quantity).toBe(1);
    await wait(31000);
    expect(app.inventory.items[0].quantity).toBe(1);
    expect(server.doc.items[0].quantity).toBe(1);
  });

  // The laptop takes the four and uses two of them before this phone gets through.
  const laptopUsesTwo = () => {
    const updatedAt = new Date(Date.now() + 1000).toISOString();
    server.doc = {
      ...server.doc,
      items: server.doc.items.map((item) => ({ ...item, quantity: 2, updatedAt })),
    };
    server.version += 1;
    server.writes.push(`${server.version}:laptop-${server.version}`);
  };

  it("is still merged with what the other device did on top of it", async () => {
    const id = await buyThreeUnanswered();
    laptopUsesTwo();
    await wait(31000);
    expect(app.inventory.items[0].id).toBe(id);
    expect(server.doc.items).toHaveLength(1);
  });

  it("is known under the other device's write on top, so its stock counts once", async () => {
    const id = await buyThreeUnanswered();
    laptopUsesTwo();
    // And one is used here: 1 + 3 - 2 - 1.
    await act(async () => app.inventory.stepItem(id, -1));
    await wait(31000);
    expect(app.inventory.items[0].quantity).toBe(1);
    expect(server.doc.items[0].quantity).toBe(1);
    expect(app.sync.status.state).toBe("idle");
  });

  it("is known under the other device's write after the app was closed, too", async () => {
    const id = await buyThreeUnanswered();
    await quit();
    laptopUsesTwo();
    await launch();
    await act(async () => app.inventory.stepItem(id, -1));
    await wait(31000);
    expect(app.inventory.items[0].quantity).toBe(1);
    expect(server.doc.items[0].quantity).toBe(1);
  });

  it("is still known by what it held on a server too old to keep write ids", async () => {
    server.keepsIds = false;
    const id = await buyThreeUnanswered();
    await act(async () => app.inventory.stepItem(id, -1));
    await wait(31000);
    expect(server.writes).toEqual([]);
    expect(app.inventory.items[0].quantity).toBe(3);
    expect(server.doc.items[0].quantity).toBe(3);
  });
});

describe("a merge the app died in the middle of", () => {
  it("is made once on the next launch, not again on top of itself", async () => {
    await launch();
    await add("Milk");
    await wait(16000);
    const { id } = app.inventory.items[0];
    // The laptop buys two, and one is bought here before that comes down: 1 + 2 + 1.
    const updatedAt = new Date(Date.now() + 1000).toISOString();
    server.doc = {
      ...server.doc,
      items: server.doc.items.map((item) => ({ ...item, quantity: 3, updatedAt })),
    };
    server.version += 1;
    await act(async () => app.inventory.buyItem(id, 1));

    // The app dies as the merge's new base is being saved: the next launch has
    // what was saved before that, and nothing after it reaches the server.
    const store = AsyncStorage.__INTERNAL_MOCK_STORAGE__;
    const save = AsyncStorage.multiSet.getMockImplementation();
    let disk = null;
    AsyncStorage.multiSet.mockImplementation((pairs, ...rest) => {
      if (!disk && pairs.some(([key]) => key === "xrnhome_sync_base")) {
        disk = { ...store };
        server.refuse = 503;
      }
      return save(pairs, ...rest);
    });
    try {
      await wait(16000);
    } finally {
      AsyncStorage.multiSet.mockImplementation(save);
    }
    expect(disk).not.toBeNull();
    await quit();
    Object.keys(store).forEach((key) => delete store[key]);
    Object.assign(store, disk);
    server.refuse = 0;

    await launch();
    await wait(16000);
    expect(app.inventory.items[0].quantity).toBe(4);
    expect(server.doc.items[0].quantity).toBe(4);
  });
});

describe("a server that was put back to an older copy", () => {
  it("is merged with once the person says to keep both", async () => {
    await launch();
    await add("Milk");
    await wait(16000);
    await add("Bread");
    await wait(16000);
    expect(server.version).toBe(2);

    // The server starts again from a copy that only has Eggs, under an older number.
    server.doc = {
      ...server.doc,
      items: [{ ...server.doc.items[0], id: "eggs", name: "Eggs" }],
    };
    server.version = 1;
    await wait(31000);
    expect(app.sync.status).toMatchObject({ state: "conflict", reason: "other", serverCount: 1 });

    // The answer comes after the screen has drawn again, as it does on a phone.
    server.delay = 200;
    let keeping;
    await act(async () => {
      keeping = app.sync.keepBoth();
    });
    await wait(2000);
    await act(async () => {
      await keeping;
    });
    const names = (list) => list.map((item) => item.name).sort();
    expect(app.sync.status.state).toBe("idle");
    expect(names(app.inventory.items)).toEqual(["Bread", "Eggs", "Milk"]);
    expect(names(server.doc.items)).toEqual(["Bread", "Eggs", "Milk"]);
  });
});

describe("restoring the server's copy", () => {
  it("isn't undone by a push that was waiting when it began", async () => {
    await launch();
    await add("Milk");
    await wait(16000);
    // The laptop gives Milk a photo, and that copy comes down here.
    server.doc = {
      ...server.doc,
      items: server.doc.items.map((item) => ({ ...item, photo: "milk.jpg" })),
    };
    server.version += 1;
    await wait(31000);

    // Bread is added here, and then the person picks the server's copy instead,
    // whose photo is slow to download.
    await add("Bread");
    FileSystem.downloadAsync.mockImplementation(
      () => new Promise((resolve) => setTimeout(() => resolve({ status: 200 }), 30000))
    );
    const puts = server.puts;
    let restoring;
    await act(async () => {
      restoring = app.sync.restore();
    });
    await wait(20000);
    expect(server.puts).toBe(puts);
    await wait(20000);
    await act(async () => {
      await restoring;
    });
    await wait(2 * 60000);
    expect(server.doc.items.map((item) => item.name)).toEqual(["Milk"]);
    expect(app.inventory.items.map((item) => item.name)).toEqual(["Milk"]);
  });
});

// Moving to the owner's release key costs one uninstall: Android won't install
// an update signed with another key, and the uninstall takes everything the
// phone kept. What comes back is what the server holds: every item with every
// field, the person's own categories and every photo.
describe("a phone reinstalled and signed in again", () => {
  it("gets every item, category and photo back from the server", async () => {
    const dir = "file:///docs/xrnhome_images/";
    const uploaded = new Map(); // the server's photos: name -> the file sent
    const serverFetch = server.fetch;
    global.fetch = jest.fn(async (url, init = {}) =>
      url === `${URL}/photos` ? { status: 200, ok: true, json: async () => [...uploaded.keys()] } : serverFetch(url, init)
    );
    FileSystem.uploadAsync.mockImplementation(async (url, file) => {
      uploaded.set(url.slice(`${URL}/photos/`.length), file);
      return { status: 201 };
    });
    FileSystem.getInfoAsync.mockImplementation(async (uri) => ({ exists: uri.startsWith(dir) }));

    await launch();
    await act(async () => {
      app.inventory.addCategory("Baby", "household");
    });
    await act(async () => {
      app.inventory.addItem({
        name: "Milk", room: "food", category: "Fridge", quantity: 2, unit: "L",
        expiryDate: new Date(2027, 0, 10, 12).toISOString(), note: "the green one", recurring: true,
        restockUnits: 1, restockPercent: 20, restockMatch: "any", imageUri: `${dir}milk.jpg`,
      });
      app.inventory.addItem({ name: "Wipes", room: "household", category: "Baby", quantity: 3, imageUri: `${dir}wipes.jpg` });
      app.inventory.addItem({ name: "Rice", room: "food", category: "Cupboard", quantity: 1 });
    });
    const milk = app.inventory.items.find((item) => item.name === "Milk");
    await act(async () => {
      app.inventory.updateItem(milk.id, { quantity: 1, openedPercent: 50 }, { action: "Used some", quantityChange: -1 });
    });
    await wait(16000);
    const before = app.inventory.items;
    const categories = app.inventory.categories;
    expect(server.doc.items).toHaveLength(3);
    expect([...uploaded.keys()].sort()).toEqual(["milk.jpg", "wipes.jpg"]);
    expect(before.find((item) => item.name === "Milk").history.length).toBeGreaterThan(0);
    await quit();

    // Uninstalled: nothing of the phone's is left, the login included.
    await AsyncStorage.clear();
    SecureStore.getItemAsync.mockResolvedValue(null);
    FileSystem.getInfoAsync.mockImplementation(async () => ({ exists: false }));
    FileSystem.uploadAsync.mockClear();
    const downloaded = [];
    FileSystem.downloadAsync.mockImplementation(async (url, to) => {
      const name = url.slice(`${URL}/photos/`.length);
      if (!uploaded.has(name)) return { status: 404 };
      downloaded.push([name, to]);
      return { status: 200 };
    });

    await launch();
    expect(app.inventory.items).toEqual([]);
    expect(app.sync.server).toBeNull();
    await act(async () => {
      await app.sync.connect({ url: URL, user: "alex", password: "secret" });
    });
    // A phone that never synced is asked first; it never sends its empty list.
    expect(app.sync.status).toMatchObject({ state: "conflict", reason: "other", serverCount: 3 });
    const puts = server.puts;
    let result;
    await act(async () => {
      result = await app.sync.restore();
    });
    expect(result).toEqual({ count: 3, missing: 0 });
    const sorted = (items) => [...items].sort((a, b) => a.id.localeCompare(b.id));
    expect(sorted(app.inventory.items)).toEqual(sorted(before));
    expect(app.inventory.categories).toEqual(categories);
    expect(downloaded.sort()).toEqual([
      ["milk.jpg", `${dir}milk.jpg.part`],
      ["wipes.jpg", `${dir}wipes.jpg.part`],
    ]);
    // And nothing is sent back for it, nor the photos again.
    await wait(2 * 60000);
    expect(server.puts).toBe(puts);
    expect(FileSystem.uploadAsync).not.toHaveBeenCalled();
  });
});

describe("a login the server turns down", () => {
  it("isn't tried again on a timer, only when the person asks", async () => {
    server.refuse = 401;
    await launch();
    await wait(5 * 60000);
    expect(server.fetch).toHaveBeenCalledTimes(1);
    expect(app.sync.status).toMatchObject({
      state: "error",
      message: "Wrong user name or password.",
    });
    // A change made meanwhile waits as well.
    await add("Milk");
    await wait(60000);
    expect(server.fetch).toHaveBeenCalledTimes(1);

    // The login is put right on the server, and the person taps Sync now.
    server.refuse = 0;
    await act(async () => {
      await app.sync.syncNow();
    });
    expect(server.doc.items.map((item) => item.name)).toEqual(["Milk"]);
    expect(app.sync.status.state).toBe("idle");
  });

  it("waits out a lockout before trying again by itself", async () => {
    server.refuse = 429;
    await launch();
    await wait(10 * 60000);
    expect(server.fetch).toHaveBeenCalledTimes(1);
    server.refuse = 0;
    await wait(6 * 60000);
    expect(server.fetch.mock.calls.length).toBeGreaterThan(1);
    expect(app.sync.status.state).toBe("idle");
  });

  // A device login made for other services only is answered 403. It's no wrong
  // password, but no timer will change it either: asking every 30 s all day only
  // fills the server's log.
  it("leaves a device login for other services alone until the person asks", async () => {
    server.refuse = 403;
    await launch();
    await wait(5 * 60000);
    expect(server.fetch).toHaveBeenCalledTimes(1);
    expect(app.sync.status).toMatchObject({
      state: "error",
      message: "This device's login doesn't reach xrnhome.",
    });
    server.refuse = 0;
    await act(async () => {
      await app.sync.syncNow();
    });
    expect(app.sync.status.state).toBe("idle");
  });
});
