// A long list in storage (src/utils/rows.js), on a stand-in for the phone's
// database as Android keeps it: one table with a row to a name, text kept as
// UTF-8; a row over 2 MB can be written, and reading it fails as Android's cursor
// window does; the whole can't grow past the size the app is built with. The power
// can go after any row. Every launch loads the app's code anew on what is there.
const { MB, setStorageSize } = require("../plugins/withStorageSize");

const WINDOW = 2 * 1024 * 1024;

const mockDb = {
  rows: new Map(),
  // Rows still to be written or removed before the power goes. As one transaction
  // (`whole`), as on the phone, or row by row, as nothing promises here.
  power: Infinity,
  whole: false,
  touch(changes) {
    if (this.whole && changes.length > this.power) {
      this.power = 0;
    }
    for (const [name, value] of changes) {
      if (this.power <= 0) {
        return new Promise(() => {}); // the app is gone: no answer comes
      }
      this.power -= 1;
      if (value == null) this.rows.delete(name);
      else this.rows.set(name, Buffer.from(value, "utf8"));
    }
    return this.size() > MB * 1024 * 1024 ? this.full() : Promise.resolve(null);
  },
  size() {
    return [...this.rows].reduce((sum, [name, value]) => sum + name.length + value.length, 0);
  },
  full: () => Promise.reject(new Error("database or disk is full (code 13 SQLITE_FULL)")),
  read(name) {
    const value = this.rows.get(name);
    if (value && value.length + name.length >= WINDOW) {
      throw new Error("Row too big to fit into CursorWindow requiredPos=0, totalRows=1");
    }
    // As the library does, an empty text is no text.
    return value?.toString("utf8") || null;
  },
};

jest.mock("@react-native-async-storage/async-storage", () => ({
  getItem: jest.fn(async (name) => mockDb.read(name)),
  multiGet: jest.fn(async (names) => names.map((name) => [name, mockDb.read(name)])),
  getAllKeys: jest.fn(async () => [...mockDb.rows.keys()]),
  setItem: jest.fn((name, value) => mockDb.touch([[name, value]])),
  multiSet: jest.fn((pairs) => mockDb.touch(pairs)),
  removeItem: jest.fn((name) => mockDb.touch([[name, null]])),
  multiRemove: jest.fn((names) => mockDb.touch(names.map((name) => [name, null]))),
}));

const ITEMS = "xrnhome_items";
const launch = () => {
  jest.resetModules();
  mockDb.power = Infinity;
  return {
    ...require("../src/utils/storage"),
    ...require("../src/utils/sync"),
    AsyncStorage: require("@react-native-async-storage/async-storage"),
    Platform: require("react-native").Platform,
  };
};

// Items with full histories until their JSON is `mb` long; `mark` tells one list from another.
const listOf = (mb, mark = "") => {
  const items = [];
  for (let size = 0; size < mb * 1024 * 1024; size += JSON.stringify(items.at(-1)).length) {
    const i = items.length;
    items.push({
      id: `${mark}${i}`,
      name: `Nước mắm ${i} 🍜`,
      quantity: i % 7,
      history: Array.from({ length: 20 }, (_, n) => ({
        at: `2026-12-${String(n + 1).padStart(2, "0")}T09:00:00.000Z`,
        type: "used",
        note: `${mark} 🥢 from the shelf by the window, ${n} left of the ones bought together`,
      })),
    });
  }
  return items;
};

const rowNames = () => [...mockDb.rows.keys()];
// As the app before this one stored a text: a row of its own name, however long.
const storeAsBefore = (name, value) => mockDb.rows.set(name, Buffer.from(JSON.stringify(value)));
// What a launch now finds, and that it is one of the lists given, whole.
const foundNow = async (...lists) => {
  const { status, items } = await launch().loadItems();
  expect(status).toBe("ok");
  const which = lists.findIndex((list) => list.length === items.length && list[0]?.id === items[0]?.id);
  expect(which).toBeGreaterThan(-1);
  expect(JSON.stringify(items) === JSON.stringify(lists[which])).toBe(true);
  return which;
};
// Runs `work` in a launch of its own until it ends or the power goes, `steps` rows in.
const runUntil = async (steps, work) => {
  const app = launch();
  mockDb.power = steps;
  let ended = false;
  const running = work(app).then(() => (ended = true));
  for (let i = 0; i < 200 && !ended && mockDb.power > 0; i += 1) await null;
  for (let i = 0; i < 20 && !ended; i += 1) await null;
  running.catch(() => {});
  return ended;
};

beforeEach(() => {
  mockDb.rows = new Map();
  mockDb.power = Infinity;
  mockDb.whole = false;
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe("a list of 5 MB", () => {
  const items = listOf(5);

  it("is whole at the next launch, in rows Android can read", async () => {
    expect(await launch().saveItems(items)).toBe(true);
    await foundNow(items);
    for (const [name, value] of mockDb.rows) {
      expect(name.length + value.length).toBeLessThan(WINDOW);
    }
  });

  it("fits with every copy kept beside it, over and over", async () => {
    const app = launch();
    const base = { items, categories: [{ label: "Tea", room: "food" }] };
    const sent = { id: "write-1", ...base };
    for (let i = 0; i < 2; i += 1) {
      expect(await app.saveItems(items)).toBe(true);
      await app.saveSafeCopy(items);
      await app.saveSyncState({ version: 3 + i, sentId: "write-1" }, base, items);
      await app.saveSyncSent({ version: 3 + i, sentId: "write-1" }, sent);
    }
    expect(console.error).not.toHaveBeenCalled();
    const next = launch();
    expect((await next.loadSyncMeta()).version).toBe(4);
    expect(JSON.stringify(await next.loadSyncBase()) === JSON.stringify(base)).toBe(true);
    expect(JSON.stringify(await next.loadSyncSent()) === JSON.stringify(sent)).toBe(true);
    // The safe copy is read when the items themselves are gone bad.
    mockDb.rows.set(ITEMS, Buffer.from("[{broken"));
    const { status, items: safe } = await launch().loadItems();
    expect(status).toBe("recovered");
    expect(safe).toHaveLength(items.length);
    // What went to the server goes, all of it, once the server has it.
    await launch().saveSyncState({ version: 5 }, base);
    expect(rowNames().filter((name) => name.startsWith("xrnhome_sync_sent"))).toEqual([]);
    await launch().clearSyncMeta();
    expect(rowNames().filter((name) => name.startsWith("xrnhome_sync"))).toEqual([]);
  });

  it("is set aside whole before it is started over", async () => {
    await launch().saveItems(items);
    const app = launch();
    expect(await app.setAsideItems()).toBe(true);
    await app.saveItems([]);
    expect(rowNames().filter((name) => name.startsWith(`${ITEMS}/`))).toEqual([]);
    const { getText } = require("../src/utils/rows");
    const { text, whole } = await getText("xrnhome_items_damaged");
    expect(whole).toBe(true);
    expect(text === JSON.stringify(items)).toBe(true);
  });
});

describe("a list from the app before, in one row", () => {
  const items = listOf(1.4);
  const text = JSON.stringify(items);

  it("is carried over by the first launch that saves it", async () => {
    storeAsBefore(ITEMS, items);
    const app = launch();
    const { status, items: read } = await app.loadItems();
    expect(status).toBe("ok");
    expect(await app.saveItems(read)).toBe(true);
    expect(mockDb.rows.get(ITEMS).length).toBeLessThan(200);
    await foundNow(items);
  });

  it("is whole wherever the carrying over is cut off", async () => {
    let cuts = 0;
    for (let ended = false; !ended; cuts += 1) {
      mockDb.rows = new Map();
      storeAsBefore(ITEMS, items);
      ended = await runUntil(cuts, async (app) => app.saveItems((await app.loadItems()).items));
      await foundNow(items);
      // Until the head goes over it, the single row is as it was.
      const row = mockDb.rows.get(ITEMS).toString();
      expect(row === text || row.startsWith('{"parts":')).toBe(true);
    }
    // Three parts and the head, and then nothing was left to cut.
    expect(cuts).toBe(5);
  });

  it("stays in its row when the parts don't read back the same", async () => {
    storeAsBefore(ITEMS, items);
    const app = launch();
    const { items: read } = await app.loadItems();
    const real = app.AsyncStorage.multiGet.getMockImplementation();
    app.AsyncStorage.multiGet.mockImplementationOnce(async (names) =>
      (await real(names)).map(([name, value], i) => [name, i === 1 ? value.replace("w", "v") : value])
    );
    expect(await app.saveItems(read)).toBe(false);
    expect(mockDb.rows.get(ITEMS).toString() === text).toBe(true);
    // The next save is as good as the first would have been, and clears up after it.
    expect(await app.saveItems(read)).toBe(true);
    await foundNow(items);
    expect(rowNames()).toHaveLength(4);
  });

  it("stays in its row when there is no room for the parts", async () => {
    storeAsBefore(ITEMS, items);
    const app = launch();
    const { items: read } = await app.loadItems();
    app.AsyncStorage.multiSet.mockImplementationOnce(() => mockDb.full());
    expect(await app.saveItems(read)).toBe(false);
    await foundNow(items);
  });
});

describe("a list in parts, saved anew", () => {
  const before = listOf(1.4, "a");
  const after = listOf(1.7, "b");
  const few = after.slice(0, 3);

  it.each([
    ["for a longer one", before, after],
    ["for a shorter one in parts", after, before],
    ["for one that fits a row", after, few],
  ])("is the one or the other, whole, wherever that is cut off: %s", async (_, old, next) => {
    await launch().saveItems(old);
    const start = new Map(mockDb.rows);
    const seen = new Set();
    for (let cuts = 0, ended = false; !ended; cuts += 1) {
      mockDb.rows = new Map(start);
      ended = await runUntil(cuts, (app) => app.saveItems(next));
      const which = await foundNow(old, next);
      seen.add(which);
      if (ended) expect(which).toBe(1);
      // The save after a cut one leaves nothing of it behind.
      const app = launch();
      await app.saveItems(next);
      const parts = rowNames().filter((name) => name.includes("/"));
      const head = mockDb.rows.get(ITEMS).toString();
      expect(parts).toHaveLength(head.startsWith('{"parts":') ? JSON.parse(head).parts.count : 0);
    }
    expect([...seen].sort()).toEqual([0, 1]);
  });

  it("goes with the base it was merged into, or neither does", async () => {
    mockDb.whole = true;
    const meta = (version) => ({ version });
    await launch().saveSyncState(meta(1), { items: before, categories: [] }, before);
    const start = new Map(mockDb.rows);
    for (let cuts = 0, ended = false; !ended; cuts += 1) {
      mockDb.rows = new Map(start);
      ended = await runUntil(cuts, (app) =>
        app.saveSyncState(meta(2), { items: after, categories: [] }, after)
      );
      const which = await foundNow(before, after);
      const app = launch();
      expect((await app.loadSyncMeta()).version).toBe(which + 1);
      expect((await app.loadSyncBase()).items[0].id).toBe([before, after][which][0].id);
    }
  });

  it("is read whole while others are being saved, and the last one stands", async () => {
    const app = launch();
    await app.saveItems(before);
    app.saveItems(after);
    const between = require("../src/utils/rows").getText(ITEMS);
    app.saveItems(before);
    app.saveItems(few);
    const { text, whole } = await between;
    expect(whole && text === JSON.stringify(after)).toBe(true);
    expect(await app.saveItems(after)).toBe(true);
    await foundNow(after);
  });

  it("is damaged, not short, when a part is gone", async () => {
    await launch().saveItems(after);
    await launch().saveSafeCopy(before);
    mockDb.rows.delete(rowNames().find((name) => name.startsWith(`${ITEMS}/`) && name.endsWith("/2")));
    const { status, items } = await launch().loadItems();
    expect(status).toBe("recovered");
    expect(items.length).toBeGreaterThanOrEqual(before.length);
  });
});

it("a text isn't cut inside an emoji, which the database would lose", async () => {
  // Each letter before it moves where the cuts fall by one.
  for (const name of ["", "a"]) {
    const items = [{ id: "1", name: name + "🍜".repeat(600000) }];
    await launch().saveItems(items);
    await foundNow(items);
  }
});

it("a list that fits a row is stored as it always was", async () => {
  const items = listOf(0.3);
  await launch().saveItems(items);
  expect(rowNames()).toEqual([ITEMS]);
  expect(mockDb.rows.get(ITEMS).toString() === JSON.stringify(items)).toBe(true);
  await foundNow(items);
});

it("the laptop's page keeps one row, and has written it before the call returns", async () => {
  const app = launch();
  const { OS } = app.Platform;
  app.Platform.OS = "web";
  try {
    const items = listOf(2.5);
    const saved = app.saveItems(items);
    expect(rowNames()).toEqual([ITEMS]);
    expect(mockDb.rows.get(ITEMS).toString() === JSON.stringify(items)).toBe(true);
    expect(await saved).toBe(true);
  } finally {
    app.Platform.OS = OS;
  }
});

it("the phone's app is built with room for the list and its copies", () => {
  expect(require("../app.json").expo.plugins).toContain("./plugins/withStorageSize");
  const template = [
    { type: "comment", value: "made up" },
    { type: "property", key: "AsyncStorage_db_size_in_MB", value: "6" },
  ];
  const set = setStorageSize(setStorageSize(template));
  expect(set).toEqual([template[0], { ...template[1], value: String(MB) }]);
  // The name the library's own build reads it by.
  const gradle = require("fs").readFileSync(
    require("path").join(
      __dirname,
      "../node_modules/@react-native-async-storage/async-storage/android/config.gradle"
    ),
    "utf8"
  );
  expect(gradle).toContain("'AsyncStorage_db_size_in_MB'");
});
