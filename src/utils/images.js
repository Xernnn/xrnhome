import { Image, Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import * as ImageManipulator from "expo-image-manipulator";

import { WEB_ROOT, authHeaders, syncAvailable } from "./homeServer";

// A card shows a photo at a few hundred pixels, and every byte also goes to the
// home server, so a 12 megapixel original isn't worth keeping.
const MAX_PHOTO_SIDE = 1280;

const IN_BROWSER = Platform.OS === "web";

// Picked images live in a temporary cache that the OS can purge. We copy them
// into a persistent app directory and store that stable path instead. A browser
// has no such folder: its photos live on the home server that served the page.
const IMAGE_DIR = IN_BROWSER
  ? `${WEB_ROOT}/photos/`
  : FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}xrnhome_images/`
  : null;

// Where photos went before the app was renamed. They stay where they are (items
// keep their full path) but still count as ours when it is time to delete them.
const LEGACY_IMAGE_DIR = FileSystem.documentDirectory
  ? `${FileSystem.documentDirectory}pantrypal_images/`
  : null;

const ensureDir = async () => {
  if (!IMAGE_DIR || IN_BROWSER) {
    return;
  }
  try {
    const info = await FileSystem.getInfoAsync(IMAGE_DIR);
    if (!info.exists) {
      await FileSystem.makeDirectoryAsync(IMAGE_DIR, { intermediates: true });
    }
  } catch (e) {
    // best effort
  }
};

// A photo file of ours: one plain name straight inside our folder. A prefix
// alone would let ".../xrnhome_images/../../databases/RKStorage" (from a backup
// file made to do it) count as ours, to be deleted with its item and uploaded
// as a photo.
export const isPersistedImage = (uri) =>
  typeof uri === "string" &&
  !!IMAGE_DIR &&
  [IMAGE_DIR, LEGACY_IMAGE_DIR].some(
    (dir) => !!dir && uri.startsWith(dir) && isSafePhotoName(uri.slice(dir.length))
  );

// An imported backup's photo path, if it's one of ours: anything else on the
// phone isn't the backup's to point at. Other kinds of address are left to
// normalizeItem.
export const importedImageUri = (uri) =>
  typeof uri === "string" && /^file:/i.test(uri) && !isPersistedImage(uri) ? null : uri;

// The picked image's size. Asked for with callbacks, which every platform takes:
// in the browser Image.getSize returns nothing to wait for, and calls its
// success callback whether or not there is one, from a timer that only stops
// once that call has gone through.
const imageSize = (uri) =>
  new Promise((resolve, reject) => {
    Image.getSize(uri, (width, height) => resolve({ width, height }), reject);
  });

// Pictures that may have a clear background, which a JPEG would fill in black.
const KEEPS_CLEAR = /^data:image\/(?:png|gif|webp)[;,]|\.(?:png|gif|webp)(?:[?#]|$)/i;

// The picked image drawn again, as a JPEG (a PNG when it may have a clear
// background) no bigger than MAX_PHOTO_SIDE on its longer side. Every photo is,
// whatever its size: drawn again, nothing the camera wrote into the file comes
// along, such as EXIF's location, time and camera serial. Small ones used to go
// as they were picked, EXIF and all. Throws when the image can't be read: kept
// as it is, it would be kept with all of that.
const redrawn = async (uri) => {
  let actions = [];
  try {
    const { width, height } = await imageSize(uri);
    if (Math.max(width, height) > MAX_PHOTO_SIDE) {
      actions = [
        { resize: width >= height ? { width: MAX_PHOTO_SIDE } : { height: MAX_PHOTO_SIDE } },
      ];
    }
  } catch (e) {
    // drawn at its own size
  }
  const png = KEEPS_CLEAR.test(uri);
  const result = await ImageManipulator.manipulateAsync(uri, actions, {
    compress: png ? 1 : 0.75,
    format: png ? ImageManipulator.SaveFormat.PNG : ImageManipulator.SaveFormat.JPEG,
  });
  return result.uri;
};

const newPhotoName = (ext) =>
  `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;

const WEB_EXTENSIONS = {
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

// Sends an image to the home server and returns where it now lives. Throws
// when that fails, so the form stays open with the photo instead of saving an
// item whose photo exists only in this tab.
const uploadFromBrowser = async (blob) => {
  const name = newPhotoName(WEB_EXTENSIONS[blob.type] || "jpg");
  const res = await fetch(`${IMAGE_DIR}${name}`, {
    method: "PUT",
    headers: { ...authHeaders({ browser: true }), "Content-Type": "application/octet-stream" },
    body: blob,
  });
  if (!res.ok) {
    throw new Error(`The home server didn't take the photo (${res.status}).`);
  }
  return `${IMAGE_DIR}${name}`;
};

// Copies a picked image URI into persistent storage, drawn again (see redrawn);
// returns the new stable URI. Throws when the copy fails, so the form stays open
// with the photo: the picker's own copy sits in a cache the system empties, and
// the server never gets it.
export const persistImage = async (uri) => {
  if (!uri || !IMAGE_DIR) {
    return uri ?? null;
  }
  if (isPersistedImage(uri)) {
    return uri;
  }
  if (IN_BROWSER) {
    return syncAvailable
      ? uploadFromBrowser(await (await fetch(await redrawn(uri))).blob())
      : uri;
  }
  try {
    await ensureDir();
    const source = await redrawn(uri);
    const rawExt = source.split(".").pop() || "jpg";
    const ext =
      rawExt.split("?")[0].slice(0, 4).replace(/[^a-zA-Z0-9]/g, "") || "jpg";
    const dest = `${IMAGE_DIR}${newPhotoName(ext)}`;
    await FileSystem.copyAsync({ from: source, to: dest });
    return dest;
  } catch (e) {
    console.error("Failed to persist image:", e);
    throw new Error("The photo couldn't be saved.");
  }
};

// A second file of a photo that is ours already, for a copy of its item: with one
// file between them, deleting either item, or giving it another photo, would take
// the other's. Null when the photo is gone, and throws like persistImage.
export const copyImage = async (uri) => {
  if (!isPersistedImage(uri)) {
    return persistImage(uri);
  }
  if (IN_BROWSER) {
    const kept = await fetch(uri);
    if (kept.status === 404) {
      return null;
    }
    if (!kept.ok) {
      throw new Error(`The home server didn't give the photo (${kept.status}).`);
    }
    return uploadFromBrowser(await kept.blob());
  }
  const info = await FileSystem.getInfoAsync(uri);
  if (!info.exists) {
    return null;
  }
  await ensureDir();
  const [, ext = "jpg"] = /\.([A-Za-z0-9]{1,4})$/.exec(uri) || [];
  const dest = `${IMAGE_DIR}${newPhotoName(ext)}`;
  await FileSystem.copyAsync({ from: uri, to: dest });
  return dest;
};

// A name from the server's copy is untrusted: it becomes a path on this phone.
export const isSafePhotoName = (name) =>
  typeof name === "string" &&
  /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(name) &&
  !name.includes("..");

// A photo's file name, which is how the home server knows it. Only for files in
// our own folders; anything else isn't ours to send.
export const photoFileName = (uri) => {
  const name = isPersistedImage(uri) ? uri.split("/").pop() : null;
  return isSafePhotoName(name) ? name : null;
};

// Where a photo with this name lives on this phone (null on web).
export const photoPath = (name) =>
  IMAGE_DIR && isSafePhotoName(name) ? `${IMAGE_DIR}${name}` : null;

export const ensureImageDir = ensureDir;

// A photo file this new is never swept: it may be one just picked in a form
// that isn't saved yet, or one a restore is still fetching.
const SWEEP_AFTER_MS = 24 * 3600 * 1000;

// Deletes the photos in our folder that nothing names any more (`named`, a Set
// of paths): a sync, a restore or an import drops an item's record, not its
// file, and without this the file stayed for good. Returns how many went.
export const sweepPhotos = async (named, now = Date.now()) => {
  if (IN_BROWSER || !IMAGE_DIR) {
    return 0;
  }
  let removed = 0;
  try {
    for (const name of await FileSystem.readDirectoryAsync(IMAGE_DIR)) {
      const uri = `${IMAGE_DIR}${name}`;
      if (named.has(uri)) {
        continue;
      }
      const info = await FileSystem.getInfoAsync(uri);
      // Seconds, in this API.
      if (info.exists && !info.isDirectory && now - info.modificationTime * 1000 > SWEEP_AFTER_MS) {
        await FileSystem.deleteAsync(uri, { idempotent: true });
        removed += 1;
      }
    }
  } catch (e) {
    // best effort: what's left goes next time
  }
  return removed;
};

// Best-effort delete of a persisted image (ignores anything we don't own). The
// server sweeps its own photos once no kept copy names them.
export const deleteImage = async (uri) => {
  if (IN_BROWSER || !isPersistedImage(uri)) {
    return;
  }
  try {
    await FileSystem.deleteAsync(uri, { idempotent: true });
  } catch (e) {
    // best effort
  }
};
