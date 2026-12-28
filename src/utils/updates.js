// New builds of the app from the home server, as xrnrule gets its own: the
// release script (scripts/release.mjs) puts an APK and app.json under
// /update/, the app sees a higher build number there, downloads the APK and
// hands it to Android's installer once its SHA-256 is the one app.json gives
// and the phone says it is this app, that build and signed with this app's key
// (modules/xrn-updates).
import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";
import * as FileSystem from "expo-file-system/legacy";
import * as IntentLauncher from "expo-intent-launcher";
import * as Network from "expo-network";

import { ServerError, authHeaders, call, errorFrom, failureText } from "./homeServer";
import updater from "../../modules/xrn-updates";

const UPDATE_DIR = FileSystem.cacheDirectory
  ? `${FileSystem.cacheDirectory}update/`
  : null;
const APK_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.apk$/;
const SHA256 = /^[0-9a-f]{64}$/;
// { sha256, message }: the last release that failed its checks, and how.
const REFUSED_KEY = "xrnhome_update_refused";

// An APK only means something to Android.
export const updatesSupported = Platform.OS === "android";

export const onMobileData = async () => {
  try {
    const state = await Network.getNetworkStateAsync();
    return state.type === Network.NetworkStateType.CELLULAR;
  } catch (error) {
    return false;
  }
};

export const installedBuild = () => Number(Application.nativeBuildVersion) || 0;
export const installedVersion = () => Application.nativeApplicationVersion || "";

// The server's latest release, or null when it has none yet:
// { versionCode, versionName, apk, size, sha256, md5 }. Without a SHA-256 there's
// nothing to check the download against, so it isn't one.
export async function fetchRelease(server) {
  const res = await call(server, "/update/app.json");
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw errorFrom(res);
  }
  const info = await res.json();
  if (
    !Number.isInteger(info?.versionCode) ||
    !APK_NAME.test(info?.apk || "") ||
    !SHA256.test(info?.sha256 || "")
  ) {
    throw new Error("The home server's app.json isn't one this app understands.");
  }
  return info;
}

// What a release was turned down for, or null: one that failed its checks isn't
// downloaded again until the person asks, or every look for updates would fetch
// tens of megabytes to refuse them.
export async function refusedBefore(info) {
  try {
    const note = JSON.parse(await AsyncStorage.getItem(REFUSED_KEY));
    return note?.sha256 === info.sha256 ? note.message : null;
  } catch (error) {
    return null;
  }
}

// Why the file mustn't go to Android's installer, or null when it may: it has to be
// the APK app.json names, by its SHA-256, and what Android reads in it has to be
// this app, that build and the installed app's key. The server's word alone isn't
// enough: any file put there with an app.json to match was offered as this app's
// update, and Android installs another app beside this one without a word about it.
const problemWith = async (file, info) =>
  (await updater.sha256(file).catch(() => null)) === info.sha256
    ? updater.refusal(file, info.versionCode)
    : "The download came out wrong. Try again.";

// Downloads the release's APK (or finds it already downloaded) and checks it.
// Returns the file.
export async function downloadRelease(server, info, onProgress) {
  if (!UPDATE_DIR || !updater) {
    throw new Error("Updates only work in the phone app.");
  }
  await FileSystem.makeDirectoryAsync(UPDATE_DIR, { intermediates: true }).catch(() => {});
  const file = `${UPDATE_DIR}${info.apk}`;
  if ((await FileSystem.getInfoAsync(file)).exists && !(await problemWith(file, info))) {
    return file;
  }
  // Only this release's APK is worth keeping.
  await FileSystem.deleteAsync(UPDATE_DIR, { idempotent: true });
  await FileSystem.makeDirectoryAsync(UPDATE_DIR, { intermediates: true });

  const task = FileSystem.createDownloadResumable(
    `${server.url}/update/${info.apk}`,
    file,
    { headers: authHeaders(server) },
    (p) => {
      if (onProgress && p.totalBytesExpectedToWrite > 0) {
        onProgress(p.totalBytesWritten / p.totalBytesExpectedToWrite);
      }
    }
  );
  let result;
  try {
    result = await task.downloadAsync();
  } catch (error) {
    await FileSystem.deleteAsync(file, { idempotent: true });
    throw new ServerError(0, failureText(0));
  }
  if (!result || result.status !== 200) {
    await FileSystem.deleteAsync(file, { idempotent: true });
    throw new ServerError(result?.status || 0, failureText(result?.status || 0));
  }
  const problem = await problemWith(file, info);
  if (problem) {
    await FileSystem.deleteAsync(file, { idempotent: true });
    await AsyncStorage.setItem(
      REFUSED_KEY,
      JSON.stringify({ sha256: info.sha256, message: problem })
    ).catch(() => {});
    throw new Error(problem);
  }
  await AsyncStorage.removeItem(REFUSED_KEY).catch(() => {});
  return file;
}

// Opens Android's "update this app?" screen for the downloaded APK, checked once
// more: it may have waited days for the tap. The first time, Android asks to allow
// installs from xrnhome.
export async function openInstaller(file, info) {
  const problem = await problemWith(file, info);
  if (problem) {
    throw new Error(problem);
  }
  const uri = await FileSystem.getContentUriAsync(file);
  await IntentLauncher.startActivityAsync("android.intent.action.VIEW", {
    data: uri,
    flags: 1, // FLAG_GRANT_READ_URI_PERMISSION
    type: "application/vnd.android.package-archive",
  });
}

// Drops downloads the installed app has caught up with.
export async function clearOldDownloads() {
  if (UPDATE_DIR) {
    await FileSystem.deleteAsync(UPDATE_DIR, { idempotent: true }).catch(() => {});
  }
}
