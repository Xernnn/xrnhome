import * as FileSystem from "expo-file-system/legacy";

import { gunzipSync, gzipSync } from "zlib";

import { gzip } from "../modules/xrn-gzip";
import {
  fetchServerCopy,
  itemsHash,
  pushItems,
  snapshot,
  withLocalPhotos,
} from "../src/utils/sync";

jest.mock("expo-secure-store", () => ({}));
jest.mock("../modules/xrn-gzip", () => ({ gzip: jest.fn() }));
jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-image-manipulator", () => ({}));
jest.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///docs/",
  cacheDirectory: "file:///cache/",
  getInfoAsync: jest.fn(),
  makeDirectoryAsync: jest.fn(async () => {}),
  downloadAsync: jest.fn(),
  moveAsync: jest.fn(async () => {}),
  deleteAsync: jest.fn(async () => {}),
  uploadAsync: jest.fn(),
  FileSystemUploadType: { BINARY_CONTENT: 0 },
}));

const server = { url: "https://example.test/xrnhome", user: "u", password: "p" };
const items = [
  { id: "1", name: "A", photo: "a.jpg" },
  { id: "2", name: "B", photo: "b.jpg" },
  { id: "3", name: "C", photo: null },
];

beforeEach(() => {
  jest.clearAllMocks();
  FileSystem.getInfoAsync.mockResolvedValue({ exists: false });
});

describe("bringing the photos back", () => {
  it("points every item at its downloaded photo", async () => {
    FileSystem.downloadAsync.mockResolvedValue({ status: 200 });
    const result = await withLocalPhotos(server, items);
    expect(result.missing).toBe(0);
    expect(result.items.map((i) => i.imageUri)).toEqual([
      "file:///docs/xrnhome_images/a.jpg",
      "file:///docs/xrnhome_images/b.jpg",
      null,
    ]);
    expect(FileSystem.moveAsync).toHaveBeenCalledTimes(2);
  });

  it("stops the whole restore when the network drops", async () => {
    FileSystem.downloadAsync
      .mockResolvedValueOnce({ status: 200 })
      .mockRejectedValueOnce(new Error("connection lost"));
    await expect(withLocalPhotos(server, items)).rejects.toThrow(
      "Can't reach the home server"
    );
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(
      "file:///docs/xrnhome_images/b.jpg.part",
      { idempotent: true }
    );
  });

  it("stops when the server has trouble", async () => {
    FileSystem.downloadAsync.mockResolvedValue({ status: 503 });
    await expect(withLocalPhotos(server, items)).rejects.toThrow("had a problem");
  });

  it("carries on past a photo the server truly doesn't have, and counts it", async () => {
    FileSystem.downloadAsync
      .mockResolvedValueOnce({ status: 404 })
      .mockResolvedValueOnce({ status: 200 });
    const result = await withLocalPhotos(server, items);
    expect(result.missing).toBe(1);
    expect(result.items[0].imageUri).toBeNull();
    expect(result.items[1].imageUri).toContain("b.jpg");
  });

  it("doesn't fetch what's already here, so a retry picks up where it stopped", async () => {
    FileSystem.getInfoAsync.mockResolvedValue({ exists: true });
    await withLocalPhotos(server, items);
    expect(FileSystem.downloadAsync).not.toHaveBeenCalled();
  });

  it("refuses an unsafe photo name from the server", async () => {
    const result = await withLocalPhotos(server, [
      { id: "1", photo: "../../evil.jpg" },
    ]);
    expect(result.items[0].imageUri).toBeNull();
    expect(FileSystem.downloadAsync).not.toHaveBeenCalled();
  });
});

describe("what goes to the server", () => {
  it("carries the person's categories", () => {
    const doc = snapshot([], [{ label: "Baby", room: "household", icon: "x" }]);
    expect(doc.categories).toEqual([{ label: "Baby", room: "household" }]);
  });

  it("counts a new category as a change worth sending", () => {
    expect(itemsHash([], [])).not.toBe(
      itemsHash([], [{ label: "Baby", room: "household" }])
    );
  });

  it("is worked out again only for the items that changed", () => {
    const reads = {};
    const item = (id, name) => ({
      id,
      imageUri: null,
      get name() {
        reads[name] = (reads[name] || 0) + 1;
        return name;
      },
    });
    const [rice, milk, eggs] = [item("1", "Rice"), item("2", "Milk"), item("3", "Eggs")];
    const baby = [{ label: "Baby", room: "household" }];
    const first = itemsHash([rice, milk], []);
    expect(itemsHash([rice, milk], [])).toBe(first);
    expect(itemsHash([rice, milk], baby)).not.toBe(first);
    // A tap makes a new list, with one new item in it.
    expect(itemsHash([rice, eggs], [])).not.toBe(first);
    expect(reads).toEqual({ Rice: 1, Milk: 1, Eggs: 1 });
  });

  it("has one fingerprint whatever order the list and an item's fields are in", () => {
    const history = [{ date: "2026-12-01T10:00:00.000Z", action: "Item added" }];
    const here = [
      { id: "1", name: "Rice", imageUri: null, history },
      { id: "2", name: "Milk", imageUri: null, history },
    ];
    const there = [
      { history: [{ action: "Item added", date: history[0].date }], id: "2", imageUri: null, name: "Milk" },
      { name: "Rice", id: "1", history, imageUri: null },
    ];
    expect(itemsHash(there, [])).toBe(itemsHash(here, []));
    expect(itemsHash([here[0]], [])).not.toBe(itemsHash(here, []));
    expect(itemsHash([here[0], { ...here[1], history: [] }], [])).not.toBe(itemsHash(here, []));
  });
});

describe("sending the items", () => {
  it("still sends them when the server has no room left for a photo", async () => {
    jest.spyOn(console, "warn").mockImplementation(() => {});
    FileSystem.getInfoAsync.mockResolvedValue({ exists: true });
    FileSystem.uploadAsync.mockResolvedValue({ status: 507 });
    const sent = [];
    global.fetch = jest.fn(async (url, { method = "GET", body } = {}) => {
      if (url.endsWith("/photos")) {
        return { status: 200, ok: true, json: async () => [] };
      }
      sent.push([method, JSON.parse(body)]);
      return { status: 200, ok: true, headers: { get: () => '"5"' } };
    });
    const mine = [{ id: "1", name: "A", imageUri: "file:///docs/xrnhome_images/a.jpg" }];
    const result = await pushItems(server, mine, 4, [], "w1");
    expect(result.version).toBe(5);
    expect(sent.map(([method, doc]) => [method, doc.items[0].photo])).toEqual([["PUT", "a.jpg"]]);
  });

  describe("gzipped", () => {
    const mine = [{ id: "1", name: "Oat milk", imageUri: null }];
    let puts;

    // A server that says it takes gzip, or doesn't, and answers a gzipped list
    // with `answer`.
    const serve = async (says, answer = 200) => {
      puts = [];
      global.fetch = jest.fn(async (url, { method = "GET", headers, body } = {}) => {
        if (url.endsWith("/photos")) {
          return { status: 200, ok: true, json: async () => [] };
        }
        const get = (name) =>
          name === "ETag" ? '"5"' : name === "Accept-Encoding" && says ? "gzip" : null;
        if (method === "GET") {
          return { status: 304, ok: false, headers: { get } };
        }
        const coding = headers["Content-Encoding"] || null;
        puts.push([coding, JSON.parse(coding ? gunzipSync(body).toString() : body)]);
        const status = coding ? answer : 200;
        return { status, ok: status === 200, headers: { get } };
      });
      await fetchServerCopy(server, 4);
      return pushItems(server, mine, 4, [], "w1");
    };

    beforeEach(() => {
      gzip.mockImplementation(async (text) => new Uint8Array(gzipSync(text)));
    });

    const names = () => puts.map(([coding, doc]) => [coding, doc.items[0].name]);

    it("goes gzipped to a server that says it takes that", async () => {
      expect((await serve(true)).version).toBe(5);
      expect(names()).toEqual([["gzip", "Oat milk"]]);
    });

    it("goes as it is to a server from before that", async () => {
      expect((await serve(false)).version).toBe(5);
      expect(names()).toEqual([[null, "Oat milk"]]);
    });

    it("goes again as it is when the server won't have it gzipped after all", async () => {
      expect((await serve(true, 400)).version).toBe(5);
      expect(names()).toEqual([["gzip", "Oat milk"], [null, "Oat milk"]]);
    });

    it("isn't sent twice when another device got in first", async () => {
      expect(await serve(true, 412)).toEqual({ conflict: true });
      expect(names()).toEqual([["gzip", "Oat milk"]]);
    });

    it.each([
      ["can't", async () => null],
      ["fails to", async () => Promise.reject(new Error("no"))],
      ["gives something else", async () => "x"],
    ])("goes as it is when the device %s", async (_, work) => {
      gzip.mockImplementation(work);
      expect((await serve(true)).version).toBe(5);
      expect(names()).toEqual([[null, "Oat milk"]]);
    });
  });
});
