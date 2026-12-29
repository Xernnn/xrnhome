// Keeping this device and the home server's copy of the inventory level. The
// phone and the laptop both write: each sends all its items (and, from the phone,
// any photo the server hasn't got yet). The server only takes a write made on top
// of the copy the device last saw (If-Match). So a device that loses that race
// fetches what's there, merges it into its own items (mergeCopies) and tries
// again, and a phone that never synced, or was reinstalled, can't wipe what's
// there: it has to restore it, merge with it, or say on purpose that its own
// items replace it.
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";

import {
  ServerError,
  authHeaders,
  call,
  errorFrom,
  etagVersion,
  failureText,
} from "./homeServer";
import { gzip } from "../../modules/xrn-gzip";
import { canonical } from "./inventoryLogic";
import { CURRENT_SCHEMA_VERSION, itemsEntry } from "./storage";
import {
  ensureImageDir,
  isSafePhotoName,
  photoFileName,
  photoPath,
} from "./images";

const META_KEY = "xrnhome_sync_meta";
// The server copy `version` names, in this device's own shape: what a merge
// compares both sides against to tell who changed what.
const BASE_KEY = "xrnhome_sync_base";
// { id, items, categories }: the list that went to the server with write `id`,
// whose answer hasn't come back. See takeServerCopy in SyncContext.
const SENT_KEY = "xrnhome_sync_sent";
// A photo that takes longer than this isn't coming. Without a limit a dead
// connection would leave the app saying "Syncing…" for good.
const PHOTO_TIMEOUT_MS = 90000;
// What a browser still sends for a page that has been shut: 64 KB, and it refuses
// to start on more. A longer list goes as an ordinary request.
const LEAVING_BYTES = 60000;

const withinTime = (work, ms = PHOTO_TIMEOUT_MS) => {
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new ServerError(0, failureText(0))), ms);
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
};

// { version: the server copy this phone's items match, or null; syncedAt;
//   hash: of the items that copy holds, so an unchanged list isn't sent again;
//   sent: the hash of a list that went to the server with no answer back yet, so
//   this device knows its own write when it's the copy that comes down next;
//   sentId: the id that write went with, which the server names for it under the
//   writes that come after it }.
export async function loadSyncMeta() {
  try {
    const raw = await AsyncStorage.getItem(META_KEY);
    const meta = raw ? JSON.parse(raw) : null;
    return {
      version: Number.isFinite(meta?.version) ? meta.version : null,
      syncedAt: typeof meta?.syncedAt === "string" ? meta.syncedAt : null,
      hash: typeof meta?.hash === "string" ? meta.hash : null,
      sent: typeof meta?.sent === "string" ? meta.sent : null,
      sentId: typeof meta?.sentId === "string" ? meta.sentId : null,
    };
  } catch (error) {
    return { version: null, syncedAt: null, hash: null, sent: null, sentId: null };
  }
}

export async function saveSyncMeta(meta) {
  try {
    await AsyncStorage.setItem(META_KEY, JSON.stringify(meta));
  } catch (error) {
    console.error("Failed to save the sync state:", error);
  }
}

// { items, categories }, or null: a merge without one keeps everything.
export async function loadSyncBase() {
  try {
    const raw = await AsyncStorage.getItem(BASE_KEY);
    const base = raw ? JSON.parse(raw) : null;
    return Array.isArray(base?.items) ? base : null;
  } catch (error) {
    return null;
  }
}

// Saved as one, so the version never names a different copy from the base; with
// `items` when a merge made them, so the base never stands under items it wasn't
// merged into either. What was on its way has arrived once the meta no longer
// names it, and goes: it's a whole copy of the inventory, read at every launch.
export async function saveSyncState(meta, base, items) {
  try {
    await AsyncStorage.multiSet([
      [META_KEY, JSON.stringify(meta)],
      [BASE_KEY, JSON.stringify(base)],
      ...(items ? [itemsEntry(items)] : []),
    ]);
    if (!meta.sentId) {
      await AsyncStorage.removeItem(SENT_KEY);
    }
  } catch (error) {
    console.error("Failed to save the sync state:", error);
  }
}

// What's on its way to the server, saved with the meta that names it before it goes.
export async function saveSyncSent(meta, sent) {
  try {
    await AsyncStorage.multiSet([
      [META_KEY, JSON.stringify(meta)],
      [SENT_KEY, JSON.stringify(sent)],
    ]);
  } catch (error) {
    console.error("Failed to save the sync state:", error);
  }
}

export async function loadSyncSent() {
  try {
    const raw = await AsyncStorage.getItem(SENT_KEY);
    const sent = raw ? JSON.parse(raw) : null;
    return typeof sent?.id === "string" && Array.isArray(sent.items) ? sent : null;
  } catch (error) {
    return null;
  }
}

export async function clearSyncMeta() {
  try {
    await AsyncStorage.multiRemove([META_KEY, BASE_KEY, SENT_KEY]);
  } catch (error) {
    // nothing to forget
  }
}

const forServer = (items) =>
  items.map(({ imageUri, ...rest }) => ({
    ...rest,
    photo: photoFileName(imageUri),
  }));

export const categoryList = (categories) =>
  (categories || []).map(({ label, room }) => ({ label, room }));

// The backup file's shape, with each photo named by its file instead of this
// phone's path to it.
export const snapshot = (items, categories) => ({
  app: "xrnhome",
  schemaVersion: CURRENT_SCHEMA_VERSION,
  savedAt: new Date().toISOString(),
  categories: categoryList(categories),
  items: forServer(items),
});

// The last fingerprint of each list. A list is never changed in place, so the
// same one has the same fingerprint.
const hashes = new WeakMap();

// A short fingerprint of what would be sent (FNV-1a over the JSON). The order of
// the list and of an item's fields don't count: two devices that hold the same
// items would otherwise each keep sending them to the other. It's asked for at
// every look at the server, and goes over every character of the inventory, so
// it's only worked out again for another list.
export const itemsHash = (items, categories) => {
  const own = JSON.stringify(categoryList(categories));
  const known = hashes.get(items);
  if (known && known.own === own) {
    return known.hash;
  }
  const byId = (a, b) => String(a.id).localeCompare(String(b.id));
  const text = JSON.stringify(
    canonical([[...forServer(items)].sort(byId), categoryList(categories)])
  );
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  const hash = `${text.length}-${(h >>> 0).toString(16)}`;
  hashes.set(items, { own, hash });
  return hash;
};

async function uploadPhotos(server, items) {
  const res = await call(server, "/photos");
  if (!res.ok) {
    throw errorFrom(res);
  }
  const have = new Set(await res.json());
  for (const item of items) {
    const name = photoFileName(item.imageUri);
    if (!name || have.has(name)) {
      continue;
    }
    const info = await FileSystem.getInfoAsync(item.imageUri);
    if (!info.exists) {
      continue;
    }
    let up;
    try {
      up = await withinTime(
        FileSystem.uploadAsync(`${server.url}/photos/${name}`, item.imageUri, {
          httpMethod: "PUT",
          uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
          headers: { ...authHeaders(server), "Content-Type": "application/octet-stream" },
        })
      );
    } catch (error) {
      throw new ServerError(0, failureText(0));
    }
    // A photo the server won't take (too big, or no room left for this user's
    // photos) stays off it; the items still go.
    if (up.status === 400 || up.status === 413 || up.status === 507) {
      console.warn(`The home server didn't take photo ${name} (${up.status}).`);
      continue;
    }
    if (up.status < 200 || up.status >= 300) {
      throw new ServerError(up.status, failureText(up.status));
    }
    have.add(name);
  }
}

// Whether the server last asked takes the list gzipped, which its /state answers
// say. One from before that says nothing, and would refuse it.
const takesGzip = new Map(); // by its address

const noteGzip = (server, res) =>
  takesGzip.set(server.url, /\bgzip\b/i.test(res.headers.get("Accept-Encoding") || ""));

// `text` gzipped, for a server that takes it; null sends it as it is.
const packedFor = async (server, text) => {
  if (!takesGzip.get(server.url)) {
    return null;
  }
  try {
    const packed = await gzip(text);
    // Nothing but gzip goes out under its name.
    return packed?.[0] === 0x1f && packed[1] === 0x8b ? packed : null;
  } catch (error) {
    return null;
  }
};

// Sends this phone's items on top of server copy `base` (null: this phone
// never synced, which only goes through while the server is empty; "*":
// replace whatever is there), as write `writeId`, which the server names in the
// copies after it (see fetchServerCopy). `leaving`: the page may be shut before
// the answer, and the browser is to send it all the same. Returns
// { version, hash } or { conflict: true }.
export async function pushItems(server, items, base, categories, writeId, leaving = false) {
  // A browser's photos went to the server the moment they were picked.
  if (!server.browser) {
    await uploadPhotos(server, items);
  }
  const text = JSON.stringify(snapshot(items, categories));
  const fits = (body) => leaving && new Blob([body]).size < LEAVING_BYTES;
  const put = async (body, headers) => {
    const keepalive = fits(body);
    const answer = await call(server, "/state", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "If-Match": base === "*" ? "*" : `"${base ?? 0}"`,
        ...(writeId ? { "X-Write-Id": writeId } : {}),
        ...headers,
      },
      body,
      timeoutMs: 60000,
      keepalive,
    });
    if (keepalive) {
      // The 64 KB are shared, and this keeps its part until its answer is read.
      await answer.text().catch(() => {});
    }
    return answer;
  };
  // One that fits as it is goes at once: gzipping takes a moment the page may not have.
  const packed = fits(text) ? null : await packedFor(server, text);
  let res = packed && (await put(packed, { "Content-Encoding": "gzip" }));
  // Refused before anything was written: by an older server put back since it was
  // asked, or for something the plain list is refused for too.
  if (!res || res.status === 400 || res.status === 415) {
    res = await put(text);
  }
  if (res.status === 412) {
    return { conflict: true };
  }
  if (!res.ok) {
    throw errorFrom(res);
  }
  return {
    version: etagVersion(res.headers.get("ETag")),
    hash: itemsHash(items, categories),
    count: items.length,
  };
}

// "41:<id>, 42:<id>" → Map { <id> → 41, <id> → 42 }.
const writesOf = (header) =>
  new Map(
    String(header || "")
      .split(",")
      .map((entry) => entry.trim().split(":"))
      .filter(([version, id]) => id && /^\d+$/.test(version))
      .map(([version, id]) => [id, Number(version)])
  );

// The server's copy: { version (0 when it has none), items, categories,
// schemaVersion, savedAt, writes }. The body is the snapshot; the version comes
// in the ETag, and `writes`, the version each recent write made by the id it
// came with, in X-Writes (empty from a server too old to keep them). With
// `known`, returns null if that's still the version it holds, which costs next
// to nothing and so can be asked often.
export async function fetchServerCopy(server, known) {
  const res = await call(server, "/state", {
    timeoutMs: 60000,
    headers: Number.isFinite(known) ? { "If-None-Match": `"${known}"` } : {},
  });
  noteGzip(server, res);
  if (res.status === 304) {
    return null;
  }
  if (!res.ok) {
    throw errorFrom(res);
  }
  const data = await res.json();
  const doc = data && typeof data === "object" ? data : {};
  return {
    version: etagVersion(res.headers.get("ETag")) ?? 0,
    items: Array.isArray(doc.items) ? doc.items : [],
    categories: Array.isArray(doc.categories) ? doc.categories : null,
    schemaVersion: Number.isFinite(doc.schemaVersion) ? doc.schemaVersion : 1,
    savedAt:
      typeof doc.savedAt === "string" ? doc.savedAt : res.headers.get("X-Updated") || null,
    writes: writesOf(res.headers.get("X-Writes")),
  };
}

// Fetches one photo, through a temporary name so that a download cut short
// never passes for the photo. Returns false when the server doesn't have it.
async function fetchPhoto(server, name, path) {
  const part = `${path}.part`;
  let got;
  try {
    got = await withinTime(
      FileSystem.downloadAsync(`${server.url}/photos/${name}`, part, {
        headers: authHeaders(server),
      })
    );
  } catch (error) {
    await FileSystem.deleteAsync(part, { idempotent: true }).catch(() => {});
    throw new ServerError(0, failureText(0));
  }
  if (got.status === 404) {
    await FileSystem.deleteAsync(part, { idempotent: true }).catch(() => {});
    return false;
  }
  if (got.status !== 200) {
    await FileSystem.deleteAsync(part, { idempotent: true }).catch(() => {});
    throw new ServerError(got.status, failureText(got.status));
  }
  await FileSystem.moveAsync({ from: part, to: path });
  return true;
}

// Fetches the photos the server copy's items name and points each item at its
// local file. Returns { items, missing }, where `missing` counts photos the
// server doesn't have. Throws if a photo it does have can't be fetched, before
// anything on the phone has changed: going on would leave those items without
// their photo, and the next sync would tell the server to forget it too. What
// did download stays in the folder, so trying again picks up where this stopped.
export async function withLocalPhotos(server, items) {
  // A browser shows them straight from the server.
  if (server.browser) {
    return {
      items: (items || []).map(({ photo, ...rest }) => ({
        ...rest,
        imageUri: photoPath(photo),
      })),
      missing: 0,
    };
  }
  await ensureImageDir();
  const out = [];
  let missing = 0;
  for (const item of items) {
    const { photo, ...rest } = item || {};
    const path = isSafePhotoName(photo) ? photoPath(photo) : null;
    if (!path) {
      out.push({ ...rest, imageUri: null });
      continue;
    }
    const info = await FileSystem.getInfoAsync(path);
    if (!info.exists && !(await fetchPhoto(server, photo, path))) {
      missing += 1;
      out.push({ ...rest, imageUri: null });
      continue;
    }
    out.push({ ...rest, imageUri: path });
  }
  return { items: out, missing };
}
