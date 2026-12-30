// The texts that grow with the inventory (the items, and the copies of them kept
// beside), stored so that Android can read them back. AsyncStorage there is one
// SQLite table with a row to a name, and a row over 2 MB can be written but never
// read again: about 700 items with full histories. So a text longer than ROW goes
// in parts, a row each, and under its own name stands a head that says which parts
// it has. A shorter one is a single row of its own name, as it always was.
//
// The parts are written first, under names no other text ever had, and the head
// after them, in one write with whatever has to change together. Whenever the app
// is killed, the head names a text that is all there: the old one or the new one.
// Rows no head names any more go last.
//
// A browser has no such limit, and everything a page stores has to fit in some
// 5 MB, which an old and a new list side by side would halve. There a text is one
// row, written before the call returns: the page may be closing.
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";

import { generateId } from "./inventoryLogic";

// Characters to a row. In the database one takes three bytes at most (an emoji is
// two characters and four bytes), so a full row is 1.5 MB at most.
const ROW = 500000;
const HEAD = '{"parts":';

const oneRow = () => Platform.OS === "web";

// One reading or writing at a time, in the order asked for: a reading must not
// find the parts of the text before gone, nor an older text land on a newer one.
let last = Promise.resolve();
const inTurn = (work) => {
  const done = last.then(work);
  last = done.catch(() => {});
  return done;
};

// The names in parts already: for one that isn't, a single row is about to go.
const inParts = new Set();
// Every row that holds a part, as far as this launch knows; `looked` once those
// from before it are in.
const partRows = new Set();
let looked = false;

const rowsOf = (name, { id, count }) =>
  Array.from({ length: count }, (_, i) => `${name}/${id}/${i}`);

const cut = (text) => {
  const parts = [];
  for (let at = 0; at < text.length; ) {
    let end = Math.min(at + ROW, text.length);
    // Not between the two halves of an emoji: the database would store each as "?".
    if (end < text.length && (text.charCodeAt(end - 1) & 0xfc00) === 0xd800) {
      end -= 1;
    }
    parts.push(text.slice(at, end));
    at = end;
  }
  return parts;
};

const headOf = (row) => {
  if (!row?.startsWith(HEAD)) {
    return null;
  }
  try {
    const { parts } = JSON.parse(row);
    return Number.isInteger(parts.count) && typeof parts.id === "string" ? parts : null;
  } catch (error) {
    return null;
  }
};

const readParts = async (name, head) => {
  const rows = rowsOf(name, head);
  const found = new Map(await AsyncStorage.multiGet(rows));
  const gone = rows.findIndex((row) => found.get(row) == null);
  const there = gone < 0 ? rows : rows.slice(0, gone);
  const text = there.map((row) => found.get(row)).join("");
  return { text, whole: gone < 0 && text.length === head.length };
};

// { text, whole }. The text is null when nothing is stored under the name. `whole`
// is false when a part is missing, and then the text ends where it would begin.
export const getText = (name) =>
  oneRow()
    ? AsyncStorage.getItem(name).then((text) => ({ text, whole: true }))
    : inTurn(async () => {
        const row = await AsyncStorage.getItem(name);
        const head = headOf(row);
        if (!head) {
          return { text: row, whole: true };
        }
        inParts.add(name);
        return readParts(name, head);
      });

// Takes away the parts of `names` that aren't in `kept`: those of the texts just
// replaced, and any a killed write left. What is stored doesn't hang on it.
const sweep = async (names, kept) => {
  try {
    if (!looked) {
      const rows = await AsyncStorage.getAllKeys();
      rows.filter((row) => row.includes("/")).forEach((row) => partRows.add(row));
      looked = true;
    }
    const old = [...partRows].filter(
      (row) => !kept.has(row) && names.includes(row.slice(0, row.indexOf("/")))
    );
    if (old.length > 0) {
      await AsyncStorage.multiRemove(old);
      old.forEach((row) => partRows.delete(row));
    }
  } catch (error) {
    console.error("Failed to take away old parts:", error);
  }
};

const write = async (pairs) => {
  const heads = [];
  const parts = new Map();
  const carriedOver = [];
  for (const [name, text] of pairs) {
    if (text.length <= ROW) {
      heads.push([name, text]);
      continue;
    }
    const pieces = cut(text);
    const head = { id: generateId(), count: pieces.length, length: text.length };
    rowsOf(name, head).forEach((row, i) => parts.set(row, pieces[i]));
    heads.push([name, JSON.stringify({ parts: head })]);
    if (!inParts.has(name)) {
      carriedOver.push([name, head, text]);
    }
  }
  if (parts.size > 0) {
    parts.forEach((_, row) => partRows.add(row));
    await AsyncStorage.multiSet([...parts]);
    // The head goes over a single row that holds a whole text: not before the parts
    // have been read back and are the same.
    for (const [name, head, text] of carriedOver) {
      const back = await readParts(name, head);
      if (back.text !== text) {
        throw new Error(`The parts of ${name} don't read back as they were written`);
      }
    }
  }
  await AsyncStorage.multiSet(heads);
  heads.forEach(([name, row]) => (headOf(row) ? inParts.add(name) : inParts.delete(name)));
  await sweep(pairs.map(([name]) => name), parts);
};

// Stores [name, text] pairs as one: all of them or, when it rejects, none.
export const putTexts = (pairs) =>
  oneRow() ? AsyncStorage.multiSet(pairs) : inTurn(() => write(pairs));

export const removeTexts = (names) =>
  oneRow()
    ? AsyncStorage.multiRemove(names)
    : inTurn(async () => {
        await AsyncStorage.multiRemove(names);
        names.forEach((name) => inParts.delete(name));
        await sweep(names, new Map());
      });
