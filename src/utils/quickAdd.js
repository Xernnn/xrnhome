// Adding by name alone, as the laptop's box at the top and the phone's quick-add
// sheet do: type a name, press Enter, type the next. What's typed decides where it
// goes, the same way in both.
import {
  MAX_QUANTITY,
  QUANTITY_UNITS,
  ROOMS,
  foldForSearch,
  normalizeName,
  unitFor,
} from "./constants";

// Where a typed name goes in `room`. A name it already knows goes to where that
// item is, unless a category was picked with this name typed (`insisted`). The
// same name can be in two categories, so the last picked one (`chosen`) comes
// first. `match` is the item it tops up, or null for a new one.
export const quickAddTarget = (items, room, name, chosen, insisted) => {
  const typed = normalizeName(name);
  const sameName = typed
    ? items.filter((item) => item.room === room && normalizeName(item.name) === typed)
    : [];
  const picked = chosen || "Other";
  const target = insisted
    ? picked
    : (sameName.find((item) => item.category === picked) || sameName[0])?.category ||
      picked;
  const match = sameName.find((item) => item.category === target) || null;
  return { typed, target, match };
};

// A typed count as a whole number of 0 to MAX_QUANTITY; an empty box is one.
export const quickAddCount = (text) =>
  text === "" || text == null
    ? 1
    : Math.min(MAX_QUANTITY, Math.max(0, Math.floor(Number(text)))) || 0;

// What addItem is given. An item topped up keeps its own unit.
export const quickAddEntry = ({ name, room, target, match, quantity, unit, expiryDate = null }) => ({
  name: name.trim(),
  room,
  category: target,
  quantity,
  unit: match ? match.unit : unit,
  openedPercent: null,
  expiryDate,
  recurring: false,
});

const MAX_OFFERED = 12;

// Whether what's typed (folded) is in the name, and the names that have it
// earliest first.
const nameHas = (item, query) => foldForSearch(item.name).includes(query);
const byWhere = (query) => (a, b) =>
  foldForSearch(a.name).indexOf(query) - foldForSearch(b.name).indexOf(query);

// What the sheet offers under its box: with nothing typed what ran out here, the
// latest first, since that's what a shop brings back; then whatever in the room
// has what's typed in its name, unless it's all of the name.
export const quickAddOffers = (items, room, name) => {
  const query = foldForSearch(name);
  const here = items.filter((item) => item.room === room);
  if (!query) {
    return here
      .filter((item) => item.quantity <= 0)
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
      .slice(0, MAX_OFFERED);
  }
  return here
    .filter((item) => foldForSearch(item.name) !== query && nameHas(item, query))
    .sort(byWhere(query))
    .slice(0, MAX_OFFERED);
};

// Few enough to leave the list in sight above the keyboard.
const MAX_ON_LIST = 4;

// What the shopping list's box offers while a name is typed: the items of every
// room with it in their name, those that can go on the list first. One named in
// full stays: "pho" is Phở here, where Enter would make a new item of it, and
// two rooms can each have a Soap.
export const listOffers = (items, name, isOn) => {
  const query = foldForSearch(name);
  return query
    ? items
        .filter((item) => nameHas(item, query))
        .sort((a, b) => isOn(a) - isOn(b) || byWhere(query)(a, b))
        .slice(0, MAX_ON_LIST)
    : [];
};

// A list's marks before a line: a bullet, a number, a box, ticked or not.
const MARKS = /^(?:[-*+•·‣◦▪–—]\s+|\d{1,3}[.)]\s+)?(?:\[[ xX✓]?\]\s*|[☐☑☒✓✔✅□]\s*)?/;
// A line drawn between parts of a list, or a bullet with nothing after it.
const RULE = /^[-–—*+_=•·\s]+$/;
// ", 2 bottles", as the app's own shared list says how many (listLine).
const AMOUNT = new RegExp(
  `, \\d+ (?:${[...new Set(QUANTITY_UNITS.flatMap((u) => [unitFor(1, u), u]))].join("|")})$`
);
// More than any shop: a whole page pasted by mistake stays something to look over.
const MAX_LINES = 100;
const MAX_NAME = 100;

// The names in a text with one thing to a line, each once: a list pasted into the
// shopping list's box, or shared to the app. The app's own shared list reads back
// without its title, headings and amounts; a line that is the whole name of one of
// `items` stays whole.
export const linesOf = (text, items = []) => {
  const known = new Set(items.map((item) => normalizeName(item.name)));
  const seen = new Set();
  return String(text || "")
    .split(/[\r\n\u2028\u2029]+/)
    .map((line) => line.trim())
    .filter(
      (line, index) =>
        !(index === 0 && normalizeName(line) === "shopping list") &&
        !RULE.test(line) &&
        !ROOMS.some((room) => line.startsWith(`${room.label} · `))
    )
    .map((line) => {
      const whole = line.replace(MARKS, "").trim();
      return (known.has(normalizeName(whole)) ? whole : whole.replace(AMOUNT, ""))
        .slice(0, MAX_NAME)
        .replace(/[\uD800-\uDBFF]$/, "") // half of an emoji the cut went through
        .trim();
    })
    .filter((name) => {
      const key = normalizeName(name);
      return key && !seen.has(key) && !!seen.add(key);
    })
    .slice(0, MAX_LINES);
};
