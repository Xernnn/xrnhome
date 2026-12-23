import { Image } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import * as ImageManipulator from "expo-image-manipulator";

import {
  copyImage,
  deleteImage,
  importedImageUri,
  isPersistedImage,
  persistImage,
  photoFileName,
  sweepPhotos,
} from "../src/utils/images";

jest.mock("expo-secure-store", () => ({}));
jest.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///docs/",
  getInfoAsync: jest.fn(async () => ({ exists: true })),
  makeDirectoryAsync: jest.fn(async () => {}),
  copyAsync: jest.fn(async () => {}),
  deleteAsync: jest.fn(async () => {}),
  readDirectoryAsync: jest.fn(async () => []),
}));
jest.mock("expo-image-manipulator", () => ({
  manipulateAsync: jest.fn(async () => ({ uri: "file:///cache/smaller.jpg" })),
  SaveFormat: { JPEG: "jpeg", PNG: "png" },
}));

// react-native-web's Image.getSize, as in the laptop version: callbacks only, and
// nothing returned. It calls `success` without looking, from a timer that only
// stops once that call has gone through.
const sizeIs = (width, height) =>
  jest.spyOn(Image, "getSize").mockImplementation((uri, success) => {
    setTimeout(() => success(width, height), 0);
  });

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
});

describe("a picked photo", () => {
  it("is shrunk when it's big, where Image.getSize only takes callbacks", async () => {
    sizeIs(4000, 3000);
    const saved = await persistImage("file:///cache/picked.jpg");
    expect(ImageManipulator.manipulateAsync).toHaveBeenCalledWith(
      "file:///cache/picked.jpg",
      [{ resize: { width: 1280 } }],
      { compress: 0.75, format: "jpeg" }
    );
    expect(FileSystem.copyAsync).toHaveBeenCalledWith({
      from: "file:///cache/smaller.jpg",
      to: saved,
    });
    expect(saved).toMatch(/^file:\/\/\/docs\/xrnhome_images\/.+\.jpg$/);
  });

  it("is shrunk by its longer side", async () => {
    sizeIs(1500, 3000);
    await persistImage("file:///cache/tall.jpg");
    expect(ImageManipulator.manipulateAsync.mock.calls[0][1]).toEqual([
      { resize: { height: 1280 } },
    ]);
  });

  // A photo a phone camera took carries EXIF: where it was taken, when, and the
  // camera's serial. Only the big ones were drawn again (and lost it); one of
  // 1280 px or less was kept byte for byte, location and all.
  it("is drawn afresh when it's small too, so nothing the camera wrote in it goes along", async () => {
    sizeIs(800, 600);
    const saved = await persistImage("file:///cache/small.jpg");
    expect(ImageManipulator.manipulateAsync).toHaveBeenCalledWith("file:///cache/small.jpg", [], {
      compress: 0.75,
      format: "jpeg",
    });
    expect(FileSystem.copyAsync).toHaveBeenCalledWith({ from: "file:///cache/smaller.jpg", to: saved });
  });

  it("stays a PNG when it was one, so a clear background stays clear", async () => {
    sizeIs(800, 600);
    await persistImage("file:///cache/small.png");
    expect(ImageManipulator.manipulateAsync.mock.calls[0][2]).toEqual({ compress: 1, format: "png" });
  });

  it("is drawn afresh at its own size when its size can't be read", async () => {
    jest.spyOn(Image, "getSize").mockImplementation((uri, success, failure) => {
      setTimeout(() => failure(), 0);
    });
    await persistImage("file:///cache/odd.heic");
    expect(ImageManipulator.manipulateAsync.mock.calls[0].slice(0, 2)).toEqual(["file:///cache/odd.heic", []]);
    expect(FileSystem.copyAsync.mock.calls[0][0].from).toBe("file:///cache/smaller.jpg");
  });

  it("isn't kept when it can't be drawn again, rather than kept with what the camera wrote", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    sizeIs(800, 600);
    ImageManipulator.manipulateAsync.mockRejectedValueOnce(new Error("can't decode"));
    await expect(persistImage("file:///cache/odd.heic")).rejects.toThrow("couldn't be saved");
    expect(FileSystem.copyAsync).not.toHaveBeenCalled();
  });
});

describe("a photo picked in the laptop version", () => {
  // The browser reads the picked file whole, EXIF included, and the small ones
  // went to the server like that.
  const load = () => {
    let loaded;
    jest.isolateModules(() => {
      jest.doMock("react-native", () => ({
        Platform: { OS: "web" },
        Image: { getSize: (uri, success) => setTimeout(() => success(800, 600), 0) },
      }));
      loaded = {
        images: require("../src/utils/images"),
        manipulator: require("expo-image-manipulator"),
      };
    });
    return loaded;
  };
  const location = global.location;

  beforeEach(() => {
    global.location = { pathname: "/xrnhome/" };
    global.window.location = global.location;
  });
  afterEach(() => {
    global.location = location;
    global.window.location = location;
    delete global.fetch;
  });

  it("goes up drawn afresh when it's small, not as the file was picked", async () => {
    const { images, manipulator } = load();
    manipulator.manipulateAsync.mockResolvedValue({ uri: "blob:drawn" });
    const sent = [];
    global.fetch = jest.fn(async (url, init) => {
      if (!init) {
        return { blob: async () => ({ type: "image/jpeg", from: url }) };
      }
      sent.push({ url, body: init.body, headers: init.headers });
      return { ok: true, status: 201 };
    });
    const picked = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ";
    const saved = await images.persistImage(picked);
    expect(manipulator.manipulateAsync).toHaveBeenCalledWith(picked, [], { compress: 0.75, format: "jpeg" });
    expect(sent).toHaveLength(1);
    expect(sent[0].body.from).toBe("blob:drawn");
    // With the header that makes the server take the page's cookie for a write.
    expect(sent[0].headers["X-Xrn-Client"]).toBe("xrnhome");
    expect(saved).toBe(sent[0].url);
    expect(saved).toMatch(/^\/xrnhome\/photos\/.+\.jpg$/);
  });

  it("isn't sent at all when it can't be drawn again", async () => {
    const { images, manipulator } = load();
    manipulator.manipulateAsync.mockRejectedValue(new Error("can't decode"));
    global.fetch = jest.fn(async () => ({ ok: true, status: 201, blob: async () => ({ type: "image/heic" }) }));
    await expect(images.persistImage("data:image/heic;base64,AAAA")).rejects.toThrow();
    expect(global.fetch.mock.calls.filter(([, init]) => init && init.method === "PUT")).toHaveLength(0);
  });
});

describe("a picked photo that can't be copied", () => {
  it("fails the save instead of leaving the item on the picker's passing copy", async () => {
    jest.spyOn(console, "error").mockImplementation(() => {});
    sizeIs(800, 600);
    FileSystem.copyAsync.mockRejectedValueOnce(new Error("no space"));
    await expect(persistImage("file:///cache/ImagePicker/picked.jpg")).rejects.toThrow("couldn't be saved");
  });
});

describe("a photo path from a backup file", () => {
  const climbing = [
    "file:///docs/xrnhome_images/../../databases/RKStorage",
    "file:///docs/xrnhome_images/%2e%2e/%2e%2e/databases/RKStorage",
    "file:///docs/xrnhome_images/sub/a.jpg",
    "file:///docs/pantrypal_images/../xrnhome_images/a.jpg",
  ];

  it.each(climbing)("isn't ours when it leaves our folder: %s", async (uri) => {
    expect(isPersistedImage(uri)).toBe(false);
    expect(photoFileName(uri)).toBeNull();
    await deleteImage(uri);
    expect(FileSystem.deleteAsync).not.toHaveBeenCalled();
    expect(importedImageUri(uri)).toBeNull();
  });

  it("is kept when it's a photo straight inside our folder", async () => {
    const ours = "file:///docs/xrnhome_images/1731-abc.jpg";
    expect(photoFileName(ours)).toBe("1731-abc.jpg");
    expect(importedImageUri(ours)).toBe(ours);
    await deleteImage(ours);
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(ours, { idempotent: true });
  });

  it("is dropped when it names any other file on the phone", () => {
    expect(importedImageUri("file:///docs/notes.jpg")).toBeNull();
    expect(importedImageUri("file:///data/somewhere/else.jpg")).toBeNull();
    expect(importedImageUri("content://media/external/images/1")).toBe(
      "content://media/external/images/1"
    );
  });
});

describe("the photo folder", () => {
  const now = Date.parse("2026-11-18T12:00:00Z");
  const daysAgo = (days) => (now - days * 86400000) / 1000;

  it("loses the photos nothing names that aren't new, and keeps the rest", async () => {
    const dir = "file:///docs/xrnhome_images/";
    const ages = { "kept.jpg": 30, "gone.jpg": 30, "gone.jpg.part": 3, "fresh.jpg": 0.1 };
    FileSystem.readDirectoryAsync.mockResolvedValue(Object.keys(ages));
    FileSystem.getInfoAsync.mockImplementation(async (uri) => ({
      exists: true,
      isDirectory: false,
      modificationTime: daysAgo(ages[uri.slice(dir.length)]),
    }));
    expect(await sweepPhotos(new Set([`${dir}kept.jpg`]), now)).toBe(2);
    expect(FileSystem.deleteAsync.mock.calls.map(([uri]) => uri).sort()).toEqual([
      `${dir}gone.jpg`,
      `${dir}gone.jpg.part`,
    ]);
  });
});

describe("the photo of a copied item", () => {
  beforeEach(() => FileSystem.copyAsync.mockReset());

  it("is a file of its own, as good as the first", async () => {
    const uri = "file:///docs/xrnhome_images/shampoo.png";
    const copy = await copyImage(uri);
    expect(copy).not.toBe(uri);
    expect(copy).toMatch(/^file:\/\/\/docs\/xrnhome_images\/[^/]+\.png$/);
    expect(isPersistedImage(copy)).toBe(true);
    expect(FileSystem.copyAsync).toHaveBeenCalledWith({ from: uri, to: copy });
    expect(ImageManipulator.manipulateAsync).not.toHaveBeenCalled();
  });

  it("is left out when the first has gone", async () => {
    FileSystem.getInfoAsync.mockResolvedValueOnce({ exists: false });
    expect(await copyImage("file:///docs/xrnhome_images/shampoo.jpg")).toBeNull();
    expect(FileSystem.copyAsync).not.toHaveBeenCalled();
  });

  it("is nothing for an item without one", async () => {
    expect(await copyImage(null)).toBeNull();
  });
});
