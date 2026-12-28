import {
  ACTIONS,
  computeLevel,
  computeStep,
  findDuplicate,
  formChanges,
  initialState,
  mergeDuplicates,
  normalizeItem,
  prepareItems,
  reducer,
  reminderPlan,
  REMINDER_DEFAULTS,
  cleanReminderTime,
  reminderTimeText,
  salvageItems,
  untickChanges,
} from "../src/utils/inventoryLogic";
import {
  countText,
  getRoomCategories,
  isOnBuyList,
  isPreviouslyHad,
  getExpiryStatus,
  isStillStocked,
  openUseBy,
  useByDate,
  needsExpiryDate,
  setCustomCategories,
  categoryExists,
  getCategoryMeta,
} from "../src/utils/constants";

const NOW = "2026-11-05T10:00:00.000Z";
const dayFromNow = (days) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString();
};

const make = (over = {}) =>
  normalizeItem({
    id: "a",
    name: "Milk",
    room: "food",
    category: "Fridge",
    quantity: 2,
    unit: "bottles",
    openedPercent: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...over,
  });

const start = (...items) => ({ ...initialState, items, loading: false });
const update = (state, id, changes, extra = {}) =>
  reducer(state, {
    type: ACTIONS.UPDATE_ITEM,
    payload: { id, changes, now: NOW, ...extra },
  });
const step = (state, id, dir) =>
  reducer(state, { type: ACTIONS.STEP_ITEM, payload: { id, dir, now: NOW } });

describe("counting", () => {
  it("counts every tap, even when they come faster than a render", () => {
    let state = start(make({ quantity: 50 }));
    for (let i = 0; i < 8; i++) state = step(state, "a", 1);
    expect(state.items[0].quantity).toBe(58);
    expect(state.items[0].history).toHaveLength(8);
  });

  it("writes history in the item's own unit, singular when it's one", () => {
    const { historyEntry } = computeStep(make({ quantity: 2 }), 1);
    expect(historyEntry.action).toBe("Added 1 bottle (3 total)");
    expect(countText(1, "boxes")).toBe("1 box");
    expect(countText(2, "boxes")).toBe("2 boxes");
    expect(countText(1, "kg")).toBe("1 kg");
  });

  it("repairs a fractional quantity instead of going negative", () => {
    const item = make({ quantity: 0.5 });
    expect(item.quantity).toBe(1);
    expect(step(start(item), "a", -1).items[0].quantity).toBe(0);
  });

  it("offers Undo when minus finishes the last unit, and Undo brings it all back", () => {
    const expiry = dayFromNow(10);
    let state = start(make({ quantity: 1, expiryDate: expiry, wanted: false }));
    state = step(state, "a", -1);
    expect(state.items[0].quantity).toBe(0);
    expect(state.items[0].expiryDate).toBeNull();
    expect(state.undo.type).toBe("change");
    state = reducer(state, { type: ACTIONS.RESTORE_ITEM });
    expect(state.items[0].quantity).toBe(1);
    expect(state.items[0].expiryDate).toBe(new Date(expiry).toISOString());
  });

  it("offers Undo when minus finishes an open unit, so 10% isn't lost to a slip", () => {
    let state = start(make({ quantity: 2, openedPercent: 10 }));
    state = step(state, "a", -1);
    expect(state.items[0]).toMatchObject({ quantity: 1, openedPercent: 100 });
    state = reducer(state, { type: ACTIONS.RESTORE_ITEM });
    expect(state.items[0]).toMatchObject({ quantity: 2, openedPercent: 10 });
  });

  it("Undo after a sync puts back what the change did, onto what the other device did", () => {
    const expiry = dayFromNow(10);
    const milk = make({ quantity: 1, expiryDate: expiry, updatedAt: "2026-11-05T09:00:00.000Z" });
    let state = start(milk);
    state = step(state, "a", -1);
    expect(state.undo.type).toBe("change");
    // Before Undo is tapped, the laptop's "bought 3", with a note, comes down.
    const theirs = [{ ...milk, quantity: 4, note: "top shelf", updatedAt: "2026-11-05T10:00:01.000Z" }];
    state = reducer(state, { type: ACTIONS.MERGE_SERVER, payload: { base: [milk], theirs } });
    expect(state.items[0]).toMatchObject({ quantity: 3, note: "top shelf" });
    const later = "2026-11-05T10:00:03.000Z";
    state = reducer(state, { type: ACTIONS.RESTORE_ITEM, payload: { now: later } });
    expect(state.items[0]).toMatchObject({
      quantity: 4,
      note: "top shelf",
      expiryDate: new Date(expiry).toISOString(),
      updatedAt: later,
    });
    expect(state.items[0].history.map((entry) => entry.action)).not.toContain("Used the last unit");
    expect(state.undo).toBeNull();
  });

  it("doesn't let Undo bring back a second copy of an item a sync brought back", () => {
    const milk = make({ quantity: 3 });
    let state = start(milk);
    state = reducer(state, { type: ACTIONS.DELETE_ITEM, payload: "a" });
    // The laptop had used one meanwhile, and that edit outlives the deletion.
    const theirs = [{ ...milk, quantity: 2, updatedAt: NOW }];
    state = reducer(state, { type: ACTIONS.MERGE_SERVER, payload: { base: [milk], theirs } });
    state = reducer(state, { type: ACTIONS.RESTORE_ITEM });
    expect(state.items).toHaveLength(1);
    expect(state.items[0].quantity).toBe(2);
    expect(state.undo).toBeNull();
    expect(prepareItems(state.items, false)[0].quantity).toBe(2);
  });

  it("nor one that's back folded into another record", () => {
    let state = start(make({ quantity: 3 }));
    state = reducer(state, { type: ACTIONS.DELETE_ITEM, payload: "a" });
    state = { ...state, items: [make({ id: "b", quantity: 5, mergedFrom: ["a"] })] };
    state = reducer(state, { type: ACTIONS.RESTORE_ITEM });
    expect(state.items.map((item) => item.id)).toEqual(["b"]);
  });
});

describe("a new item", () => {
  const added = (payload) =>
    reducer(start(make({ id: "b", name: "Rice" })), {
      type: ACTIONS.ADD_ITEM,
      payload: {
        candidate: make({ id: "new", name: "Yoghurt", category: "Other", quantity: 1 }),
        now: NOW,
        announce: true,
        ...payload,
      },
    });

  it("says where it went on the laptop, and Undo takes it away again", () => {
    let state = added({ place: true });
    expect(state.undo).toEqual({ type: "add", id: "new", label: "Yoghurt · Other" });
    state = reducer(state, { type: ACTIONS.RESTORE_ITEM, payload: { now: NOW } });
    expect(state.items.map((item) => item.name)).toEqual(["Rice"]);
    expect(state.undo).toBeNull();
  });

  it("says nothing on the phone, where the form it came from closes on its page", () => {
    expect(added({ place: false }).undo).toBeNull();
  });
});

describe("a stored photo path", () => {
  it.each([
    "file:///docs/xrnhome_images/../../databases/RKStorage",
    "file:///docs/xrnhome_images/%2E%2E/x.jpg",
    "/xrnhome/photos/a/../../state",
  ])("that climbs out of its folder is dropped: %s", (imageUri) => {
    expect(make({ imageUri }).imageUri).toBeNull();
  });

  it.each([
    "file:///docs/xrnhome_images/1731-abc.jpg",
    "content://com.android.providers.media.documents/document/image%3A12",
    "/xrnhome/photos/1731-abc.jpg",
  ])("that stays put is kept: %s", (imageUri) => {
    expect(make({ imageUri }).imageUri).toBe(imageUri);
  });
});

describe("restock rule", () => {
  const sauce = () =>
    make({
      quantity: 1,
      openedPercent: 10,
      recurring: true,
      restockUnits: 1,
      restockPercent: 20,
      restockMatch: "any",
    });

  it("takes an Either item off the list once more has been bought", () => {
    let state = start(sauce());
    expect(isOnBuyList(state.items[0])).toBe(true);
    state = reducer(state, {
      type: ACTIONS.BUY_ITEM,
      payload: { id: "a", amount: 1, now: NOW },
    });
    expect(state.items[0].quantity).toBe(2);
    expect(isOnBuyList(state.items[0])).toBe(false);
  });

  it("puts it back when the next open unit gets low", () => {
    let state = start(sauce());
    state = reducer(state, {
      type: ACTIONS.BUY_ITEM,
      payload: { id: "a", amount: 3, now: NOW },
    });
    expect(isOnBuyList(state.items[0])).toBe(false);
    state = step(state, "a", -1); // the open one is finished, the next opens
    expect(state.items[0]).toMatchObject({ quantity: 3, openedPercent: 100 });
    for (let i = 0; i < 8; i++) state = step(state, "a", -1);
    expect(state.items[0].openedPercent).toBe(20);
    expect(isOnBuyList(state.items[0])).toBe(true);
  });

  it("keeps a Both item on the list while both are still true", () => {
    let state = start({ ...sauce(), restockUnits: 5, restockMatch: "all" });
    state = reducer(state, {
      type: ACTIONS.BUY_ITEM,
      payload: { id: "a", amount: 1, now: NOW },
    });
    expect(isOnBuyList(state.items[0])).toBe(true);
  });

  it("keeps an existing rule when the Add form tops the item up", () => {
    let state = start(make({ recurring: true, restockUnits: 5 }));
    const candidate = make({
      id: "b",
      quantity: 1,
      recurring: true,
      restockUnits: 0,
    });
    state = reducer(state, {
      type: ACTIONS.ADD_ITEM,
      payload: { candidate, now: NOW },
    });
    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({ quantity: 3, restockUnits: 5 });
    expect(state.items[0].history.pop().action).toBe("Added 1 bottle (3 total)");
    expect(state.undo.type).toBe("change");
  });

  it("puts a re-buy item with expired stock on the list", () => {
    const off = make({ recurring: true, quantity: 3, expiryDate: dayFromNow(-2) });
    expect(isOnBuyList(off)).toBe(true);
    expect(isOnBuyList({ ...off, recurring: false })).toBe(false);
  });
});

describe("expiry dates", () => {
  it("asks for a new date when stock that had one is bought again", () => {
    let state = start(make({ quantity: 1, expiryDate: dayFromNow(5) }));
    state = step(state, "a", -1);
    expect(state.items[0].expiryWanted).toBe(true);
    state = step(state, "a", 1);
    expect(needsExpiryDate(state.items[0])).toBe(true);
    expect(state.undo.type).toBe("expiry");
    state = update(state, "a", { expiryDate: dayFromNow(9) });
    expect(needsExpiryDate(state.items[0])).toBe(false);
  });

  it("drops a date that has passed once more is bought", () => {
    let state = start(make({ quantity: 1, expiryDate: dayFromNow(-3) }));
    state = reducer(state, {
      type: ACTIONS.BUY_ITEM,
      payload: { id: "a", amount: 1, now: NOW },
    });
    expect(state.items[0].expiryDate).toBeNull();
    expect(needsExpiryDate(state.items[0])).toBe(true);
  });

  // Adding by name (the laptop's box, or the Add form landing on an item you
  // have) is buying more too. It kept the date that had passed, so a re-buy item
  // just topped up still read "Expired" and stayed under To buy, where "Bought
  // more", + and a tick on the list all drop that date.
  it("drops a date that has passed when more is added by name", () => {
    const add = (state, over) =>
      reducer(state, {
        type: ACTIONS.ADD_ITEM,
        payload: { candidate: make({ id: "b", quantity: 1, expiryDate: null, ...over }), now: NOW },
      });
    let state = add(start(make({ quantity: 2, recurring: true, expiryDate: dayFromNow(-1) })), {});
    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({ quantity: 3, expiryDate: null, expiryWanted: true });
    expect(isOnBuyList(state.items[0])).toBe(false);
    expect(state.undo.type).toBe("expiry");

    // With a date of its own, that's the one it keeps.
    const later = dayFromNow(6);
    state = add(start(make({ quantity: 2, expiryDate: dayFromNow(-1) })), { expiryDate: later });
    expect(state.items[0].expiryDate).toBe(new Date(later).toISOString());
    expect(needsExpiryDate(state.items[0])).toBe(false);

    // A date still ahead stays when the new stock has none: the older stock is
    // still there and goes first.
    const soon = dayFromNow(2);
    state = add(start(make({ quantity: 2, expiryDate: soon })), {});
    expect(state.items[0].expiryDate).toBe(new Date(soon).toISOString());
    expect(state.undo.type).toBe("change");
  });

  it("makes one notification per day, naming everything due", () => {
    const now = new Date();
    now.setHours(6, 0, 0, 0);
    const plan = reminderPlan(
      [
        make({ id: "1", name: "Milk", expiryDate: dayFromNow(1) }),
        make({ id: "2", name: "Eggs", expiryDate: dayFromNow(1) }),
        make({ id: "3", name: "Gone", quantity: 0, expiryDate: dayFromNow(1) }),
      ],
      now
    );
    expect(plan).toHaveLength(1);
    expect(plan[0].title).toBe("Expires today");
    expect(plan[0].body).toBe("Milk, Eggs");
  });

  it("comes at the time and that many days ahead when they're chosen", () => {
    const now = new Date();
    now.setHours(6, 0, 0, 0);
    const expiry = dayFromNow(10);
    const plan = reminderPlan([make({ expiryDate: expiry })], now, {
      hour: 18,
      minute: 30,
      daysAhead: 2,
    });
    const day = (offset) => {
      const at = new Date(expiry);
      at.setDate(at.getDate() - offset);
      at.setHours(18, 30, 0, 0);
      return at.toISOString();
    };
    expect(plan.map((p) => [p.title, p.at])).toEqual([
      ["Expiring soon", day(2)],
      ["Expires today", day(0)],
    ]);
  });

  it("keeps 9:00 and four days ahead for a choice it can't read", () => {
    expect(cleanReminderTime({ hour: 24, minute: -1, daysAhead: 9 })).toEqual({
      hour: 9,
      minute: 0,
      daysAhead: 4,
    });
    expect(cleanReminderTime(null)).toEqual(REMINDER_DEFAULTS);
    expect(reminderTimeText({ hour: 7, minute: 5 })).toBe("7:05");
  });

  it("warns ahead of time as well as on the day", () => {
    const now = new Date();
    now.setHours(6, 0, 0, 0);
    const plan = reminderPlan([make({ expiryDate: dayFromNow(10) })], now);
    expect(plan.map((p) => p.title)).toEqual(["Expiring soon", "Expires today"]);
  });
});

describe("shopping list", () => {
  it("every out-of-stock item stays reachable", () => {
    [
      make({ quantity: 0 }),
      make({ quantity: 0, wanted: true }),
      make({ quantity: 0, recurring: true }),
      make({ quantity: 0, recurring: true, snoozed: true }),
    ].forEach((item) => {
      expect(
        isOnBuyList(item) || isStillStocked(item) || isPreviouslyHad(item)
      ).toBe(true);
    });
  });

  it("a skipped item keeps its re-buy setting and comes back after buying", () => {
    let state = start(make({ quantity: 0, recurring: true }));
    state = update(state, "a", { snoozed: true, wanted: false }, { undoLabel: "x" });
    expect(isOnBuyList(state.items[0])).toBe(false);
    expect(state.items[0].recurring).toBe(true);
    state = reducer(state, { type: ACTIONS.RESTORE_ITEM });
    expect(isOnBuyList(state.items[0])).toBe(true);

    state = update(state, "a", { snoozed: true });
    state = update(state, "a", { quantity: 1 });
    expect(state.items[0].snoozed).toBe(false);
  });

  it("unticking leaves a later restock alone", () => {
    const item = make({ quantity: 0, wanted: true });
    const entry = {
      count: 1,
      before: { quantity: 0, wanted: true, snoozed: false, openCovered: false },
    };
    let state = start(item);
    state = update(state, "a", { quantity: 1 }); // the tick
    state = update(state, "a", { quantity: 7 }); // Restock 6 on its page
    state = update(state, "a", untickChanges(state.items[0], entry));
    expect(state.items[0].quantity).toBe(6);
  });

  it("unticking right away puts the item back exactly", () => {
    const expiry = dayFromNow(-1);
    const item = make({ quantity: 1, wanted: true, expiryDate: expiry });
    const entry = {
      count: 1,
      before: {
        quantity: 1,
        wanted: true,
        snoozed: false,
        openCovered: false,
        expiryDate: item.expiryDate,
      },
    };
    let state = start(item);
    state = update(state, "a", { quantity: 2 });
    expect(state.items[0].expiryDate).toBeNull();
    state = update(state, "a", untickChanges(state.items[0], entry));
    expect(state.items[0]).toMatchObject({
      quantity: 1,
      wanted: true,
      expiryDate: item.expiryDate,
    });
  });
});

describe("merging", () => {
  const first = () => make({ id: "a", quantity: 2, note: "top shelf", imageUri: "file:///a.jpg" });
  const second = () =>
    make({
      id: "b",
      quantity: 3,
      note: "from the market",
      imageUri: "file:///b.jpg",
      createdAt: "2026-02-01T00:00:00.000Z",
    });

  it("keeps both notes when two records of an item merge on load", () => {
    const [merged, ...rest] = mergeDuplicates([first(), second()]);
    expect(rest).toHaveLength(0);
    expect(merged.quantity).toBe(5);
    expect(merged.note).toBe("top shelf\nfrom the market");
    expect(merged.imageUri).toBe("file:///a.jpg");
  });

  it("finds the record an edit would collide with", () => {
    const items = [first(), make({ id: "c", name: "Oats", category: "Cereal" })];
    expect(findDuplicate(items, { ...items[1], name: " milk ", category: "Fridge" }, "c").id).toBe("a");
    expect(findDuplicate(items, items[1], "c")).toBeNull();
  });

  it("merges on request and keeps the target's id", () => {
    let state = start(first(), { ...second(), name: "Whole milk" });
    state = reducer(state, {
      type: ACTIONS.MERGE_ITEMS,
      payload: { sourceId: "b", targetId: "a", changes: { name: "Milk" }, now: NOW },
    });
    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({ id: "a", quantity: 5 });
    expect(state.items[0].note).toContain("from the market");
  });
});

describe("saving the Edit form", () => {
  // What ItemForm starts out holding for an item.
  const formOf = (item) => ({
    imageUri: item.imageUri,
    name: item.name,
    room: item.room,
    category: item.category,
    quantity: item.quantity,
    unit: item.unit,
    openedPercent: item.openedPercent,
    expiryDate: item.expiryDate,
    recurring: item.recurring,
    restockUnits: 0,
    restockPercent: null,
    restockMatch: "all",
    note: item.note,
  });

  it("writes only what was changed in it, over whatever happened meanwhile", () => {
    let state = start(make({ quantity: 3 }));
    const started = formOf(state.items[0]);
    // While the form is open the laptop sets a date and uses one.
    const expiryDate = dayFromNow(6);
    state = update(state, "a", { expiryDate, expiryWanted: true, quantity: 2 });
    const changes = formChanges(started, { ...started, note: "top shelf" }, state.items[0]);
    expect(changes).toEqual({ note: "top shelf" });
    state = update(state, "a", changes);
    expect(state.items[0]).toMatchObject({ note: "top shelf", quantity: 2, expiryWanted: true });
    expect(state.items[0].expiryDate).toBe(new Date(expiryDate).toISOString());
  });

  it("writes a group whole when one of its fields changed", () => {
    const item = make({ recurring: true });
    const started = { ...formOf(item), recurring: true };
    expect(formChanges(started, { ...started, restockUnits: 2 }, item)).toEqual({
      recurring: true,
      restockUnits: 2,
      restockPercent: null,
      restockMatch: "all",
    });
    expect(
      formChanges(started, { ...started, category: "Drinks" }, item)
    ).toEqual({ room: "food", category: "Drinks" });
  });

  it("forgets a date turned off in it, and keeps 'needs a new date' when not touched", () => {
    const dated = make({ expiryDate: dayFromNow(3) });
    const started = formOf(dated);
    expect(formChanges(started, { ...started, expiryDate: null }, dated)).toEqual({
      expiryDate: null,
      expiryWanted: false,
    });
    const ranOut = make({ quantity: 0, expiryWanted: true });
    expect(formChanges(formOf(ranOut), { ...formOf(ranOut), note: "x" }, ranOut)).toEqual({
      note: "x",
    });
  });
});

describe("custom categories", () => {
  afterEach(() => setCustomCategories([]));

  it("files items under the person's own category", () => {
    setCustomCategories([{ label: "Baby", room: "household" }]);
    expect(categoryExists("Baby", "household")).toBe(true);
    expect(categoryExists("Baby", "food")).toBe(false);
    expect(getCategoryMeta("Baby").icon).toBe("tag-outline");
    expect(make({ room: "household", category: "Baby" }).category).toBe("Baby");
    expect(getRoomCategories("household").pop().label).toBe("Other");
  });

  it("ignores duplicates and names of built-in categories", () => {
    const list = setCustomCategories([
      { label: "Baby", room: "household" },
      { label: " baby ", room: "food" },
      { label: "fridge", room: "food" },
      { label: "", room: "food" },
      { label: "Nowhere", room: "garage" },
    ]);
    expect(list.map((c) => c.label)).toEqual(["Baby"]);
  });
});

describe("damaged storage", () => {
  it("gets back every complete item from cut-off text", () => {
    const items = [make({ id: "1" }), make({ id: "2", name: 'Tricky "}{" name' }), make({ id: "3" })];
    const text = JSON.stringify(items);
    const found = salvageItems(text.slice(0, text.length - 40));
    expect(found.map((i) => i.id)).toEqual(["1", "2"]);
    expect(prepareItems(found, false).length).toBeGreaterThan(0);
  });

  it("finds nothing in rubbish", () => {
    expect(salvageItems("not json at all")).toEqual([]);
    expect(salvageItems(null)).toEqual([]);
  });
});

describe("something opened", () => {
  const open = (over) => make({ openedAt: dayFromNow(-3), keepsOpenDays: 5, ...over });

  it("goes by whichever date comes first", () => {
    const soon = open({ expiryDate: dayFromNow(40) });
    expect(useByDate(soon)).toBe(openUseBy(soon));
    expect(getExpiryStatus(soon)).toBe("soon");
    const printed = open({ expiryDate: dayFromNow(1) });
    expect(useByDate(printed)).toBe(printed.expiryDate);
    expect(openUseBy(open({ keepsOpenDays: null }))).toBeNull();
    expect(openUseBy(open({ quantity: 0 }))).toBeNull();
  });

  it("is reminded of by that date", () => {
    const at = new Date();
    at.setHours(8, 0, 0, 0);
    const [first] = reminderPlan([open({ openedAt: at.toISOString(), expiryDate: dayFromNow(60) })], at);
    const day = new Date(at);
    day.setDate(day.getDate() + 5 - REMINDER_DEFAULTS.daysAhead);
    expect(new Date(first.at).toDateString()).toBe(day.toDateString());
  });

  it("is gone with the unit it was, but not with a sealed one", () => {
    expect(step(start(open()), "a", -1).items[0].openedAt).toBeNull();
    const percent = start(open({ openedPercent: 10 }));
    expect(step(percent, "a", -1).items[0]).toMatchObject({ quantity: 1, openedAt: null, keepsOpenDays: 5 });
    const whole = reducer(percent, {
      type: ACTIONS.STEP_ITEM,
      payload: { id: "a", dir: -1, whole: true, now: NOW },
    });
    expect(whole.items[0]).toMatchObject({ quantity: 1, openedPercent: 10 });
    expect(whole.items[0].openedAt).toBeTruthy();
  });

  // What was open went off, not the sealed ones: their printed date is still good.
  it("past its days, more stock closes it and keeps the printed date", () => {
    const off = open({ openedAt: dayFromNow(-9), expiryDate: dayFromNow(40) });
    const { items, undo } = reducer(start(off), {
      type: ACTIONS.BUY_ITEM,
      payload: { id: "a", amount: 1, now: NOW },
    });
    expect(items[0]).toMatchObject({ openedAt: null, expiryDate: off.expiryDate });
    expect(undo.type).toBe("change");
  });

  it("keeps a sensible number of days, whatever was stored", () => {
    expect(make({ keepsOpenDays: 9999 }).keepsOpenDays).toBe(365);
    expect(make({ keepsOpenDays: "4" }).keepsOpenDays).toBeNull();
    expect(make({ openedAt: "never" }).openedAt).toBeNull();
  });
});

describe("the open one's level set at once", () => {
  it("changes nothing where it already is, or when it isn't counted in %", () => {
    expect(computeLevel(make({ openedPercent: 40 }), 42).changes).toBeNull();
    expect(computeLevel(make(), 40).changes).toBeNull();
    expect(computeLevel(make({ quantity: 0, openedPercent: 100 }), 40).changes).toBeNull();
  });

  it("goes up as well as down, and ends the unit at nothing", () => {
    expect(computeLevel(make({ openedPercent: 40 }), 70).historyEntry.action).toBe("Set the open one to 70%");
    expect(computeLevel(make({ openedPercent: 40 }), 0)).toMatchObject({
      changes: { quantity: 1, openedPercent: 100 },
      finishedUnit: true,
    });
  });
});
