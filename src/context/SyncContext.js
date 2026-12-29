// The home server, seen from the app: whether one is connected, how the last
// sync went, and whether a newer build is waiting. Changes go up on their own
// once they settle, and right away when the app is put away, and
// the other device's come down while the app is open. Updates are looked for
// when the app opens and every few hours after; one
// that's found downloads by itself on Wi-Fi and then asks to be installed; on
// mobile data it waits to be asked.
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Alert, AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";

import { useInventory } from "./InventoryContext";
import {
  ServerError,
  call,
  clearServer,
  deviceName,
  failureText,
  isValidUrl,
  loadServer,
  normalizeUrl,
  saveServer,
  syncAvailable,
} from "../utils/homeServer";
import {
  categoryList,
  clearSyncMeta,
  fetchServerCopy,
  itemsHash,
  loadSyncBase,
  loadSyncMeta,
  loadSyncSent,
  pushItems,
  saveSyncMeta,
  saveSyncSent,
  saveSyncState,
  withLocalPhotos,
} from "../utils/sync";
import {
  generateId,
  mergeCategories,
  mergeCopies,
  prepareItems,
  tooManyGone,
} from "../utils/inventoryLogic";
import { CURRENT_SCHEMA_VERSION } from "../utils/storage";
import {
  clearOldDownloads,
  downloadRelease,
  fetchRelease,
  installedBuild,
  onMobileData,
  openInstaller,
  refusedBefore,
  updatesSupported,
} from "../utils/updates";

// How long the items are still before they go up. A laptop's page is shut at any
// moment and its connection is free to use; a phone sends the whole list each time,
// often on mobile data, and has the time to send as it's put away.
const PUSH_DELAY_MS = 15000;
const BROWSER_PUSH_DELAY_MS = 2000;
const CHECK_EVERY_MS = 30000; // for the other device's changes, while the app is open
// Rounds of "fetch, merge, send" before giving up until the next check: more than
// that means the other device is writing just as fast.
const MAX_ROUNDS = 5;
const UPDATE_EVERY_MS = 6 * 3600 * 1000;
const ASKED_KEY = "xrnhome_update_asked"; // the build we last offered to install
// How long the server keeps an address locked out after too many wrong passwords
// (FAIL_WINDOW_S in server/xrnhome-sync.py), as its 429 says.
const LOCKOUT_MS = 15 * 60 * 1000;

const SyncContext = createContext(null);

const messageOf = (error) =>
  error instanceof ServerError ? error.message : error?.message || failureText(0);

// A login the server turned down isn't tried again by a timer: every try is one
// more wrong password against the address, which the server then locks out, and
// behind Tailscale Funnel that address can be the whole household's. After a 401
// it waits for the person (Sync now, connecting again), and so after a 403, a
// device login made for other services, which no timer will change; after a 429
// it waits for the lockout to pass. `refusalOf` is what a failed request says
// about that, or null; `heldBack`, whether a timer must leave the server alone.
const refusalOf = (error) => {
  const code = error instanceof ServerError ? error.status : 0;
  return code === 401 || code === 403 || code === 429
    ? { code, until: Date.now() + LOCKOUT_MS }
    : null;
};
const heldBack = (refusal) =>
  !!refusal && (refusal.code !== 429 || Date.now() < refusal.until);

const ago = (iso) => {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return "";
  const min = Math.round(ms / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const hours = Math.round(min / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(iso).toLocaleDateString();
};

// What a failed sync leaves the status as. `away`: nothing is wrong here, the
// server just isn't answering (a proxy in front of it says so with a 5xx).
const failed = (error) => {
  const code = error instanceof ServerError ? error.status : null;
  return { state: "error", message: messageOf(error), away: code === 0 || code >= 500 };
};

// One line on how syncing is going, for Settings. `waiting`: there are changes
// here the server hasn't got.
export const describeSync = (status, meta, waiting = false) => {
  switch (status.state) {
    case "off":
      return "Not connected";
    case "syncing":
      return "Syncing…";
    case "error":
      return status.message || "Couldn't sync";
    case "conflict":
      return "Waiting for you to pick a copy";
    default:
      if (waiting) {
        return "Not sent";
      }
      return meta && meta.syncedAt ? `Synced ${ago(meta.syncedAt)}` : "Connected";
  }
};

export function SyncProvider({ children }) {
  const {
    items,
    categories,
    problem,
    replaceAllItems,
    mergeServerItems,
    applyCategories,
    clearProblem,
  } = useInventory();
  const [server, setServer] = useState(null);
  const [ready, setReady] = useState(false);
  const [meta, setMeta] = useState({ version: null, syncedAt: null, hash: null });
  // off | idle | syncing | error | conflict. A conflict has a `reason`: "other"
  // (the server holds a copy this device isn't built on), "empty" (this device has
  // no items left but the server does), "damaged" (this device's list had to be
  // recovered, so it may be short) or "shrink" (merging would take away most of
  // the items here). None of them send anything until the person picks.
  const [status, setStatus] = useState({ state: "off" });
  // idle | checking | none | available | downloading | ready | error
  const [update, setUpdate] = useState({ state: "idle" });

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const categoriesRef = useRef(categories);
  categoriesRef.current = categories;
  const problemRef = useRef(problem);
  problemRef.current = problem;
  const serverRef = useRef(server);
  serverRef.current = server;
  const metaRef = useRef(meta);
  metaRef.current = meta;
  // The server copy `meta.version` names: { items, categories }, or null.
  const baseRef = useRef(null);
  // What went with write `meta.sentId`: { id, items, categories }, or null.
  const sentRef = useRef(null);
  const statusRef = useRef(status);
  statusRef.current = status;
  const timer = useRef(null);
  const restoreRef = useRef(null);
  const pushing = useRef(false);
  const restoring = useRef(false);
  const again = useRef(false);
  const refused = useRef(null); // see refusalOf
  const skipNext = useRef(false);
  const lastUpdateCheck = useRef(0);
  const updateBusy = useRef(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const [saved, savedMeta, savedBase, savedSent] = await Promise.all([
        loadServer(),
        loadSyncMeta(),
        loadSyncBase(),
        loadSyncSent(),
      ]);
      if (!mounted) return;
      baseRef.current = savedBase;
      sentRef.current = savedSent;
      setServer(saved);
      setMeta(savedMeta);
      setStatus({ state: saved ? "idle" : "off" });
      setReady(true);
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const storeMeta = useCallback((next) => {
    setMeta(next);
    saveSyncMeta(next);
  }, []);

  // What this device now stands on, with the items a merge with it made. The
  // refs change at once, not on the next render, because the round that called
  // this reads them straight after.
  const storeSynced = useCallback(async (next, base, items) => {
    metaRef.current = next;
    baseRef.current = base;
    if (!next.sentId) {
      sentRef.current = null;
    }
    setMeta(next);
    await saveSyncState(next, base, items);
  }, []);

  // Sends `list`, noting first what's on its way: the list, its hash, and the id
  // the write goes with. The server can take a write and its answer still never
  // get here: the connection drops, or the app is put away. The note is how
  // takeServerCopy knows that write when it comes back down, and it goes with the
  // next sync that works (storeSynced).
  const send = useCallback(async (target, list, base, own, leaving) => {
    const id = generateId();
    const sending = { ...metaRef.current, sent: itemsHash(list, own), sentId: id };
    metaRef.current = sending;
    sentRef.current = { id, items: list, categories: own };
    setMeta(sending);
    await saveSyncSent(sending, sentRef.current);
    return pushItems(target, list, base, own, id, leaving);
  }, []);

  // The server has a copy this device's items aren't built on: say what it holds.
  const enterConflict = useCallback(async (target, reason = "other") => {
    try {
      const copy = await fetchServerCopy(target);
      setStatus({
        state: "conflict",
        reason,
        serverCount: copy.items.length,
        serverSavedAt: copy.savedAt,
      });
    } catch (error) {
      refused.current = refusalOf(error) || refused.current;
      setStatus((prev) => ({ ...prev, state: "conflict", reason }));
    }
  }, []);

  // A question waiting for the person stays true to what the server holds now,
  // because the choices it offers depend on that. Only ever updates the counts:
  // an answer given while this was on its way stands.
  const refreshConflict = useCallback(async (target) => {
    try {
      const copy = await fetchServerCopy(target);
      setStatus((prev) =>
        prev.state === "conflict"
          ? { ...prev, serverCount: copy.items.length, serverSavedAt: copy.savedAt }
          : prev
      );
    } catch (error) {
      // Offline: what's on screen is the best there is.
      refused.current = refusalOf(error) || refused.current;
    }
  }, []);

  // Merges the server's copy into this device's items. Returns false if it didn't
  // because that's for the person to decide (the status says so by then).
  //
  // From here on this device stands on `copy`, whether or not sending the merged
  // list then works. Otherwise a retry would merge the same changes a second time,
  // and quantities, which add up, would count them twice. For the same reason the
  // merged items and the new base are saved in one write: dying between two would
  // leave the merged items on the old base, and the next launch would merge the
  // same changes into them again.
  const takeServerCopy = useCallback(
    async (target, copy) => {
      const known = metaRef.current;
      const mine = itemsRef.current;
      const refuse = (reason) =>
        setStatus({
          state: "conflict",
          reason,
          serverCount: copy.items.length,
          serverSavedAt: copy.savedAt,
        });
      // A copy older than the one this device saw, or an empty one, isn't anyone
      // editing. The server was reset or put back, and that's not to be followed.
      if (
        (known.version !== null && copy.version < known.version) ||
        (copy.items.length === 0 && mine.length > 0)
      ) {
        refuse("other");
        return false;
      }
      setStatus((prev) => ({ ...prev, state: "syncing" }));
      const { items: withPhotos } = await withLocalPhotos(target, copy.items);
      const migrate = copy.schemaVersion < CURRENT_SCHEMA_VERSION;
      let base = baseRef.current;
      const mineCategories = categoryList(categoriesRef.current);
      const theirCategories = copy.categories
        ? categoryList(copy.categories)
        : mineCategories;
      // This device's own write, whose answer never got here (see `send`). It's
      // what this device stands on now, not another device's changes: merged as
      // those, the stock it added or used would be counted again on top of
      // whatever has been done to the same items here since. The server names
      // the version each write made by the id it came with, so the write is known
      // even under another device's on top of it, whose changes are then the ones
      // to merge. A server too old for that leaves the hash, which knows the write
      // only while it's the copy there.
      const own = sentRef.current;
      const ownAt =
        known.sentId && own?.id === known.sentId ? copy.writes?.get(own.id) : undefined;
      if (ownAt !== undefined) {
        const sent = { items: own.items, categories: own.categories };
        if (ownAt === copy.version) {
          await storeSynced(
            { version: ownAt, syncedAt: new Date().toISOString(), hash: known.sent },
            sent
          );
          return true;
        }
        base = sent;
      } else if (known.sent) {
        const sent = prepareItems(withPhotos, migrate);
        if (itemsHash(sent, theirCategories) === known.sent) {
          await storeSynced(
            {
              version: copy.version,
              syncedAt: new Date().toISOString(),
              hash: known.sent,
            },
            { items: sent, categories: theirCategories }
          );
          return true;
        }
      }
      const nextCategories = mergeCategories(
        base?.categories,
        mineCategories,
        theirCategories
      );
      // First: an item in a category that isn't known yet would be filed under Other.
      const nextList = applyCategories(nextCategories);
      const theirs = prepareItems(withPhotos, migrate);
      const merged = mergeCopies(base?.items, mine, theirs);
      if (tooManyGone(mine, merged)) {
        refuse("shrink");
        return false;
      }
      mergeServerItems(base?.items, theirs);
      itemsRef.current = merged;
      categoriesRef.current = nextList;
      await storeSynced(
        {
          version: copy.version,
          syncedAt: new Date().toISOString(),
          hash: itemsHash(theirs, theirCategories),
        },
        { items: theirs, categories: theirCategories },
        merged
      );
      return true;
    },
    [applyCategories, mergeServerItems, storeSynced]
  );

  // Brings this device and the server level: takes whatever the server has that's
  // new, then sends whatever this device has that's new, and starts over if
  // another device got its write in first.
  // `leaving`: the page may be gone before an answer comes, so what's here goes
  // first, on the version last seen. The server turns it down if there's a newer
  // one, and then it's merged as ever, now or the next time the page opens.
  const exchange = useCallback(
    async (target, leaving = false) => {
      for (let round = 0; round < MAX_ROUNDS; round += 1) {
        if (!leaving || round > 0) {
          const copy = await fetchServerCopy(target, metaRef.current.version);
          if (copy && !(await takeServerCopy(target, copy))) {
            return;
          }
        }
        const list = itemsRef.current;
        const own = categoryList(categoriesRef.current);
        const hash = itemsHash(list, own);
        if (metaRef.current.hash === hash) {
          if (!baseRef.current) {
            await storeSynced(metaRef.current, { items: list, categories: own });
          }
          const syncedAt = new Date().toISOString();
          metaRef.current = { ...metaRef.current, syncedAt };
          setMeta(metaRef.current);
          setStatus((prev) => (prev.state === "idle" ? prev : { state: "idle" }));
          return;
        }
        setStatus((prev) => ({ ...prev, state: "syncing" }));
        const result = await send(target, list, metaRef.current.version, own, leaving && round === 0);
        if (!result.conflict) {
          await storeSynced(
            {
              version: result.version,
              syncedAt: new Date().toISOString(),
              hash: result.hash,
            },
            { items: list, categories: own }
          );
          setStatus({ state: "idle" });
          return;
        }
      }
      throw new Error("The other device keeps changing things. Trying again soon.");
    },
    [send, storeSynced, takeServerCopy]
  );

  // `base`: nothing for a routine sync, null to send this device's items as a
  // first sync, "*" to replace the server's copy, "merge" to keep both sides.
  // `asked`: the person asked for this routine sync (Sync now), so a login the
  // server turned down gets another try, as it does for every other `base`.
  // `leaving`: see exchange.
  const push = useCallback(
    async (base, asked = false, leaving = false) => {
      const target = serverRef.current;
      if (!target) return;
      if (asked || base !== undefined) {
        refused.current = null;
      } else if (heldBack(refused.current)) {
        return;
      }
      if (base === undefined && statusRef.current.state === "conflict") return;
      if (pushing.current || restoring.current) {
        again.current = true;
        return;
      }
      const replacing = base === "*";
      // A list that had to be recovered may be missing items. It doesn't go over
      // the server's copy unless the person says so.
      if (problemRef.current && !replacing) {
        await enterConflict(target, "damaged");
        return;
      }
      // Nothing that merely happened to this phone may empty the server's copy:
      // losing everything at once looks just like deleting everything.
      if (itemsRef.current.length === 0 && !replacing) {
        try {
          const copy = await fetchServerCopy(target);
          const fresh = metaRef.current.version === null;
          if (fresh && target.browser && copy.items.length > 0) {
            // A browser opening for the first time has nothing of its own to lose.
            await restoreRef.current();
            return;
          }
          setStatus(
            copy.items.length === 0
              ? { state: "idle" }
              : {
                  state: "conflict",
                  // Never synced: a new or reinstalled phone, come to restore.
                  reason: fresh ? "other" : "empty",
                  serverCount: copy.items.length,
                  serverSavedAt: copy.savedAt,
                }
          );
        } catch (error) {
          refused.current = refusalOf(error) || refused.current;
          setStatus(failed(error));
        }
        return;
      }
      pushing.current = true;
      try {
        if (base === "merge" || (base === undefined && metaRef.current.version !== null)) {
          await exchange(target, leaving);
          return;
        }
        setStatus((prev) => ({ ...prev, state: "syncing" }));
        const list = itemsRef.current;
        const own = categoryList(categoriesRef.current);
        const result = await send(
          target,
          list,
          base !== undefined ? base : metaRef.current.version,
          own
        );
        if (result.conflict) {
          again.current = false;
          await enterConflict(target);
          return;
        }
        await storeSynced(
          {
            version: result.version,
            syncedAt: new Date().toISOString(),
            hash: result.hash,
          },
          { items: list, categories: own }
        );
        setStatus({ state: "idle" });
        if (replacing && problemRef.current) {
          clearProblem();
        }
      } catch (error) {
        refused.current = refusalOf(error) || refused.current;
        setStatus(failed(error));
      } finally {
        pushing.current = false;
        if (again.current) {
          again.current = false;
          push();
        }
      }
    },
    [clearProblem, enterConflict, exchange, send, storeSynced]
  );

  const schedulePush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      push();
    }, serverRef.current?.browser ? BROWSER_PUSH_DELAY_MS : PUSH_DELAY_MS);
  }, [push]);

  // Every change to the items, once they've been still for a moment.
  useEffect(() => {
    if (!ready || !server) return;
    const current = statusRef.current;
    if (current.state === "conflict") {
      // Items are back, so "this phone is empty" no longer stands in the way.
      if (current.reason === "empty" && items.length > 0) {
        setStatus({ state: "idle" });
        schedulePush();
      }
      return;
    }
    if (skipNext.current) {
      skipNext.current = false;
      return;
    }
    schedulePush();
  }, [items, categories, ready, server, schedulePush]);

  // A damaged list on a connected phone: ask before anything else happens.
  useEffect(() => {
    if (ready && server && problem) {
      enterConflict(server, "damaged");
    }
  }, [ready, server, problem, enterConflict]);

  // --- updates -------------------------------------------------------------

  const offerInstall = useCallback(async (info, file) => {
    try {
      const asked = Number(await AsyncStorage.getItem(ASKED_KEY));
      if (asked === info.versionCode) return;
      await AsyncStorage.setItem(ASKED_KEY, String(info.versionCode));
    } catch (error) {
      // ask anyway
    }
    Alert.alert(
      "Update ready",
      `xrnhome ${info.versionName || ""} (build ${info.versionCode}) has downloaded. Install it now?`,
      [
        { text: "Later", style: "cancel" },
        {
          text: "Install",
          onPress: () =>
            openInstaller(file, info).catch((error) =>
              setUpdate({ state: "error", message: messageOf(error) })
            ),
        },
      ]
    );
  }, []);

  const checkForUpdate = useCallback(
    async ({ manual = false } = {}) => {
      const target = serverRef.current;
      if (!target || !updatesSupported || updateBusy.current) return;
      if (manual) {
        refused.current = null;
      } else if (heldBack(refused.current)) {
        return;
      }
      updateBusy.current = true;
      lastUpdateCheck.current = Date.now();
      setUpdate({ state: "checking" });
      try {
        const info = await fetchRelease(target);
        if (!info || info.versionCode <= installedBuild()) {
          setUpdate({ state: "none", checkedAt: new Date().toISOString() });
          clearOldDownloads();
          return;
        }
        const refusal = manual ? null : await refusedBefore(info);
        if (refusal) {
          setUpdate({ state: "error", message: refusal });
          return;
        }
        // An update runs to tens of megabytes, which isn't for the phone to spend
        // on its own on mobile data.
        if (!manual && (await onMobileData())) {
          setUpdate({ state: "available", info });
          return;
        }
        setUpdate({ state: "downloading", info, progress: 0 });
        const file = await downloadRelease(target, info, (progress) =>
          setUpdate({ state: "downloading", info, progress })
        );
        setUpdate({ state: "ready", info, file });
        if (manual) {
          await openInstaller(file, info);
        } else {
          offerInstall(info, file);
        }
      } catch (error) {
        refused.current = refusalOf(error) || refused.current;
        setUpdate({ state: "error", message: messageOf(error) });
      } finally {
        updateBusy.current = false;
      }
    },
    [offerInstall]
  );

  const installUpdate = useCallback(async () => {
    if (update.state === "ready") {
      try {
        await openInstaller(update.file, update.info);
      } catch (error) {
        setUpdate({ state: "error", message: messageOf(error) });
      }
    } else {
      checkForUpdate({ manual: true });
    }
  }, [update, checkForUpdate]);

  // On open, and when the app comes back after a while.
  useEffect(() => {
    if (!ready || !server || !updatesSupported) return undefined;
    const first = setTimeout(() => checkForUpdate(), 4000);
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active" && Date.now() - lastUpdateCheck.current > UPDATE_EVERY_MS) {
        checkForUpdate();
      }
    });
    return () => {
      clearTimeout(first);
      sub.remove();
    };
  }, [ready, server, checkForUpdate]);

  // The other device's changes: on opening, on coming back, and every so often
  // while the app is in front. An unchanged server answers in a few bytes. A
  // change still waiting to go up goes as soon as the app is put away, on every
  // platform: a laptop's lid can shut before the delay is up, and its photo is on
  // the server already, unnamed, until the item that names it gets there.
  useEffect(() => {
    if (!ready || !server) return undefined;
    const check = () => {
      if (AppState.currentState !== "active" || heldBack(refused.current)) return;
      if (statusRef.current.state === "conflict") {
        refreshConflict(serverRef.current);
      } else {
        push();
      }
    };
    const first = setTimeout(check, 1000);
    const every = setInterval(check, CHECK_EVERY_MS);
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") {
        check();
      } else if (next === "background" && timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
        push(undefined, false, !!serverRef.current?.browser);
      }
    });
    return () => {
      clearTimeout(first);
      clearInterval(every);
      sub.remove();
    };
  }, [ready, server, push, refreshConflict]);

  // --- what Settings does ----------------------------------------------------

  // Once no sync is on its way.
  const syncsSettled = useCallback(async () => {
    while (pushing.current) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }, []);

  // Checks the login, saves it, and makes the first sync: straight up when the
  // server is empty, else it stops and asks (restore, or replace).
  const connect = useCallback(
    async ({ url, user, password }) => {
      const target = { url: normalizeUrl(url), user: user.trim(), password };
      if (!isValidUrl(target.url)) {
        throw new Error("The address has to start with https://");
      }
      if (!target.user || !target.password) {
        throw new Error("Enter the user name and the password.");
      }
      const res = await call(target, "/state");
      if (!res.ok) {
        throw new ServerError(res.status, failureText(res.status));
      }
      if (res.status === 200 && !res.headers.get("ETag")) {
        throw new Error("That address answers, but it isn't an xrnhome server.");
      }
      // Not under a sync with the server before, which would store that one's state over this.
      await syncsSettled();
      await saveServer(target);
      const fresh = { version: null, syncedAt: null, hash: null };
      storeMeta(fresh);
      metaRef.current = fresh;
      baseRef.current = null;
      serverRef.current = target;
      // The push below is the first sync; the change of server needn't add one.
      skipNext.current = true;
      setServer(target);
      setStatus({ state: "idle" });
      await push(null);
    },
    [push, storeMeta, syncsSettled]
  );

  const disconnect = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    await clearServer();
    refused.current = null;
    setServer(null);
    setStatus({ state: "off" });
    setUpdate({ state: "idle" });
    // A sync on its way goes on to its end with what it knows, and stores what
    // it got then. Forgotten under it, the server's state came back once it
    // ended; and the sync went on from nothing, as if it had never synced.
    await syncsSettled();
    if (serverRef.current) {
      return; // another server, connected meanwhile, has its own
    }
    const fresh = { version: null, syncedAt: null, hash: null };
    await clearSyncMeta();
    metaRef.current = fresh;
    baseRef.current = null;
    sentRef.current = null;
    setMeta(fresh);
    setStatus({ state: "off" });
  }, [syncsSettled]);

  const syncNow = useCallback(() => push(undefined, true), [push]);

  // Keeps everything from both sides, for a device whose items aren't built on the
  // server's copy (a phone connecting with items of its own, say). With no base,
  // nothing can be read as deleted, so nothing goes.
  const keepBoth = useCallback(async () => {
    // In the state as well as the ref: the next render puts the ref back to
    // whatever the state holds, and the server's answer comes after that render.
    const fresh = { ...metaRef.current, version: null, hash: null };
    metaRef.current = fresh;
    setMeta(fresh);
    baseRef.current = null;
    setStatus({ state: "idle" });
    statusRef.current = { state: "idle" };
    await push("merge");
  }, [push]);

  // Puts the server's copy on this device, photos and all, in place of what's
  // here. All or nothing: the photos come first, and the items are only swapped
  // once they're all here. Returns { count, missing }.
  //
  // Nothing of what it replaces may reach the server once it has read the copy,
  // or the next sync would bring that back. So a push waiting to go is called
  // off, one under way is waited for, and none starts until this is done: one
  // asked for meanwhile goes after, with the restored items.
  const restore = useCallback(async () => {
    const target = serverRef.current;
    if (!target) return { count: 0, missing: 0 };
    const before = statusRef.current;
    setStatus((prev) => ({ ...prev, state: "syncing" }));
    restoring.current = true;
    refused.current = null;
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    try {
      while (pushing.current) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      let copy;
      try {
        copy = await fetchServerCopy(target);
      } catch (error) {
        refused.current = refusalOf(error) || refused.current;
        setStatus(failed(error));
        throw error;
      }
      // An empty copy would only empty this device.
      if (copy.items.length === 0) {
        setStatus(before);
        throw new Error("The home server has no items to restore.");
      }
      try {
        const local = await withLocalPhotos(target, copy.items);
        skipNext.current = true;
        const count = replaceAllItems(local.items, copy.schemaVersion, copy.categories);
        const restored = prepareItems(
          local.items,
          copy.schemaVersion < CURRENT_SCHEMA_VERSION
        );
        const own = categoryList(copy.categories);
        await storeSynced(
          {
            version: copy.version,
            syncedAt: new Date().toISOString(),
            hash: itemsHash(restored, own),
          },
          { items: restored, categories: own }
        );
        setStatus({ state: "idle" });
        return { count, missing: local.missing };
      } catch (error) {
        refused.current = refusalOf(error) || refused.current;
        setStatus(before);
        throw new Error(
          `${messageOf(error)} Nothing on this ${deviceName} changed, so you can try again.`
        );
      }
    } finally {
      restoring.current = false;
      if (again.current) {
        again.current = false;
        push();
      }
    }
  }, [push, replaceAllItems, storeSynced]);
  restoreRef.current = restore;

  // Sends this device's items over whatever the server has. `allowEmpty` is for
  // the one case that means it: the person deleted everything and says so.
  const replaceServer = useCallback(
    async ({ allowEmpty = false } = {}) => {
      if (itemsRef.current.length === 0 && !allowEmpty) {
        throw new Error(`This ${deviceName} has no items to send.`);
      }
      if (problemRef.current?.type === "unreadable") {
        throw new Error(
          `This ${deviceName}'s items couldn't be read, so there's nothing safe to send.`
        );
      }
      await push("*");
    },
    [push]
  );

  // Changes here that aren't in the copy the server is known to hold.
  const waiting = useMemo(
    () => !!server && !!meta.hash && itemsHash(items, categoryList(categories)) !== meta.hash,
    [server, meta.hash, items, categories]
  );

  const value = useMemo(
    () => ({
      available: syncAvailable,
      server,
      status,
      meta,
      waiting,
      update,
      connect,
      disconnect,
      syncNow,
      restore,
      keepBoth,
      replaceServer,
      checkForUpdate,
      installUpdate,
    }),
    [server, status, meta, waiting, update, connect, disconnect, syncNow, restore, keepBoth, replaceServer, checkForUpdate, installUpdate]
  );

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSync() {
  const ctx = useContext(SyncContext);
  if (!ctx) {
    throw new Error("useSync must be used within a SyncProvider");
  }
  return ctx;
}
