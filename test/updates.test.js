// A new build from the home server (src/utils/updates.js): what has to hold before
// the downloaded APK goes to Android's installer.
import { createHash } from "crypto";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import * as IntentLauncher from "expo-intent-launcher";

import updater from "../modules/xrn-updates";
import {
  downloadRelease,
  fetchRelease,
  openInstaller,
  refusedBefore,
} from "../src/utils/updates";

// The files the test has "on the phone", by path: the bytes, and what Android reads
// in them as an APK.
const mockDisk = new Map();

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-secure-store", () => ({}));
jest.mock("expo-application", () => ({ nativeBuildVersion: "1" }));
jest.mock("expo-intent-launcher", () => ({ startActivityAsync: jest.fn(async () => {}) }));
jest.mock("expo-network", () => ({}));
jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  getInfoAsync: jest.fn(),
  makeDirectoryAsync: jest.fn(async () => {}),
  deleteAsync: jest.fn(async () => {}),
  createDownloadResumable: jest.fn(),
  getContentUriAsync: jest.fn(async (file) => `content://${file}`),
}));
// The phone's own answers: modules/xrn-updates, whose Kotlin compares the package,
// the build and the signer with the installed app's.
jest.mock("../modules/xrn-updates", () => ({
  __esModule: true,
  default: {
    sha256: jest.fn(async (file) => {
      if (!mockDisk.has(file)) throw new Error("no such file");
      return require("crypto").createHash("sha256").update(mockDisk.get(file).bytes).digest("hex");
    }),
    refusal: jest.fn(async (file, build) => {
      const apk = mockDisk.get(file);
      if (apk.name !== "com.xern.xrnhome") return "Another app";
      if (apk.build !== build) return "Wrong build";
      return apk.signer === "ours" ? null : "Wrong signer";
    }),
  },
}));

const server = { url: "https://example.test/xrnhome", user: "u", password: "p" };
const hex = (algorithm, bytes) => createHash(algorithm).update(bytes).digest("hex");

describe("a release on the home server", () => {
  const good = new Uint8Array(3000).map((_, i) => i & 0xff);
  const info = {
    versionCode: 9,
    versionName: "1.2.1",
    apk: "xrnhome-9.apk",
    size: good.length,
    sha256: hex("sha256", good),
    md5: hex("md5", good),
  };
  const path = "file:///cache/update/xrnhome-9.apk";

  const apk = (bytes, is = {}) => ({
    bytes,
    name: "com.xern.xrnhome",
    build: 9,
    signer: "ours",
    ...is,
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    mockDisk.clear();
    await AsyncStorage.clear();
    FileSystem.getInfoAsync.mockImplementation(async (file) =>
      mockDisk.has(file)
        ? { exists: true, size: mockDisk.get(file).bytes.length, md5: info.md5 }
        : { exists: false }
    );
    FileSystem.deleteAsync.mockImplementation(async (gone) => {
      [...mockDisk.keys()].filter((file) => file.startsWith(gone)).forEach((file) => mockDisk.delete(file));
    });
  });

  // What the server sends: `bytes` that Android reads as the app `is` says.
  const downloads = (bytes, is) =>
    FileSystem.createDownloadResumable.mockImplementation((url, file) => ({
      downloadAsync: async () => {
        mockDisk.set(file, apk(bytes, is));
        return { status: 200 };
      },
    }));

  it("is handed over when its SHA-256 is the one app.json gives", async () => {
    downloads(good);
    expect(await downloadRelease(server, info)).toBe(path);
    await openInstaller(path, info);
    expect(IntentLauncher.startActivityAsync).toHaveBeenCalledTimes(1);
  });

  // app.json comes from the same server as the file, so it can name any file's hash.
  it.each([
    ["another app", { name: "com.example.other" }, "Another app"],
    ["another build than app.json names", { build: 4 }, "Wrong build"],
    ["signed with another key", { signer: "theirs" }, "Wrong signer"],
  ])("isn't, when it is %s, whatever its hash", async (_, is, message) => {
    downloads(good, is);
    await expect(downloadRelease(server, info)).rejects.toThrow(message);
    expect(mockDisk.has(path)).toBe(false);
  });

  it("is looked at again when it goes to the installer", async () => {
    downloads(good);
    await downloadRelease(server, info);
    mockDisk.set(path, apk(good, { signer: "theirs" }));
    await expect(openInstaller(path, info)).rejects.toThrow("Wrong signer");
    mockDisk.delete(path);
    await expect(openInstaller(path, info)).rejects.toThrow("came out wrong");
    expect(IntentLauncher.startActivityAsync).not.toHaveBeenCalled();
  });

  it("turned down once isn't fetched again until it's asked for", async () => {
    expect(await refusedBefore(info)).toBeNull();
    downloads(good, { signer: "theirs" });
    await downloadRelease(server, info).catch(() => {});
    expect(await refusedBefore(info)).toBe("Wrong signer");
    expect(await refusedBefore({ ...info, sha256: hex("sha256", "next") })).toBeNull();
    // Asked for, and right this time.
    downloads(good);
    await downloadRelease(server, info);
    expect(await refusedBefore(info)).toBeNull();
  });

  it("isn't, when only its size and MD5 match", async () => {
    const other = good.map((b, i) => (i === 100 ? b ^ 1 : b));
    downloads(other);
    await expect(downloadRelease(server, info)).rejects.toThrow("came out wrong");
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith(path, { idempotent: true });
  });

  it("downloaded earlier isn't taken on its MD5 either", async () => {
    mockDisk.set(path, apk(good.map((b, i) => (i === 7 ? b ^ 1 : b))));
    downloads(good);
    expect(await downloadRelease(server, info)).toBe(path);
    expect(FileSystem.createDownloadResumable).toHaveBeenCalledTimes(1);
  });

  it("downloaded earlier and still right isn't downloaded again", async () => {
    mockDisk.set(path, apk(good));
    expect(await downloadRelease(server, info)).toBe(path);
    expect(FileSystem.createDownloadResumable).not.toHaveBeenCalled();
    expect(updater.refusal).toHaveBeenCalledWith(path, 9);
  });

  it("whose app.json gives no SHA-256 isn't one", async () => {
    const { sha256, ...withoutIt } = info;
    global.fetch = jest.fn(async () => ({ status: 200, ok: true, json: async () => withoutIt }));
    await expect(fetchRelease(server)).rejects.toThrow("app.json");
    global.fetch = jest.fn(async () => ({ status: 200, ok: true, json: async () => info }));
    expect(await fetchRelease(server)).toEqual(info);
  });
});
