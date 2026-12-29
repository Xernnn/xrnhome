import React, { Fragment, useEffect, useMemo, useRef, useState } from "react";
import {
  AppState,
  Platform,
  View,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  Share,
} from "react-native";
import { Text, TextInput } from "../components/Text";
import { SafeAreaView } from "react-native-safe-area-context";
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";

import { useInventory } from "../context/InventoryContext";
import { useTheme } from "../context/ThemeContext";
import {
  GroupCard,
  Hairline,
  PageTitle,
  RoundIconButton,
  Segmented,
  TagButton,
  TextButton,
} from "../components/ui";
import { Stepper } from "../components/QuantityControl";
import DatesSheet from "../components/DatesSheet";
import { haptics } from "../utils/haptics";
import { lastBought, listLine, takeOffList, untickChanges } from "../utils/inventoryLogic";
import { linesOf, listOffers } from "../utils/quickAdd";
import { loadCart, saveCart } from "../utils/storage";
import { useUnsaved } from "../utils/unsaved";
import {
  DEFAULT_ROOM,
  FIGURES,
  MAX_QUANTITY,
  ROOMS,
  SPACING,
  RADIUS,
  TYPE,
  countText,
  getRoomCategories,
  getRoomMeta,
  isOnBuyList,
  isPreviouslyHad,
  isStillStocked,
  itemCount,
  needsExpiryDate,
  normalizeName,
  stockText,
  unitFor,
} from "../utils/constants";

const ROOM_OPTIONS = ROOMS.map((room) => ({
  value: room.key,
  label: room.label,
  icon: room.icon,
}));

// A cart nobody touched for this long was a shop that finished long ago.
const CART_KEEP_MS = 24 * 3600 * 1000;

// The list in the order of the rooms and their categories, which is roughly the
// order things are found in.
const inSections = (list) =>
  ROOMS.flatMap((room) =>
    getRoomCategories(room.key).map((category) => ({
      key: `${room.key}:${category.label}`,
      label: `${room.label} · ${category.label}`,
      items: list.filter(
        (item) =>
          item.room === room.key &&
          (item.category === category.label ||
            (category.label === "Other" &&
              !getRoomCategories(room.key).some((c) => c.label === item.category)))
      ),
    }))
  ).filter((section) => section.items.length > 0);

export default function ShoppingScreen({ navigation, route }) {
  const { items, addItem, updateItem, deleteItem, showNotice, undo, clearUndo } =
    useInventory();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [newName, setNewName] = useState("");
  const [newRoom, setNewRoom] = useState(DEFAULT_ROOM);
  const [addFocused, setAddFocused] = useState(false);
  const nameRef = useRef(null);
  // The names in a text pasted into the box or shared to the app, one to a line:
  // shown under the box until they're added or left out.
  const [lines, setLines] = useState([]);
  useUnsaved(!!newName.trim() || lines.length > 0);
  // Items ticked off this trip: id -> { count, before }. They stay on screen,
  // ticked, so a wrong tap can be undone and more can be added. Saved, so the
  // trip survives the app being killed halfway round the shop.
  const [inCart, setInCart] = useState({});
  const [cartLoaded, setCartLoaded] = useState(false);
  const [open, setOpen] = useState({ stocked: false, ranOut: false });
  // What the trip just finished brought home without an expiry date it keeps.
  const [toDate, setToDate] = useState(null);
  // When the cart was last changed, and the cart the tab opened with. Opening the
  // tab isn't touching the cart: saved then with the time it opened, a cart left
  // without Done never ran out while the tab was opened once a day.
  const cartAt = useRef(null);
  const restored = useRef(null);

  useEffect(() => {
    loadCart().then((saved) => {
      if (
        saved &&
        saved.entries &&
        Date.now() - new Date(saved.at).getTime() < CART_KEEP_MS
      ) {
        const known = new Set(items.map((item) => item.id));
        restored.current = Object.fromEntries(
          Object.entries(saved.entries).filter(([id]) => known.has(id))
        );
        cartAt.current = saved.at;
        setInCart(restored.current);
      }
      setCartLoaded(true);
    });
    // Once, with the items as they stand when the tab opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (cartLoaded) {
      if (inCart !== restored.current) {
        cartAt.current = new Date().toISOString();
      }
      saveCart({ at: cartAt.current || new Date().toISOString(), entries: inCart });
    }
  }, [inCart, cartLoaded]);

  // The app can stay open for days (the laptop's basket, a phone that never
  // closes it): a cart past its day goes when the app comes back to the front.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      const at = cartAt.current ? new Date(cartAt.current).getTime() : NaN;
      if (next === "active" && Date.now() - at >= CART_KEEP_MS) {
        setInCart((prev) => (Object.keys(prev).length > 0 ? {} : prev));
      }
    });
    return () => sub.remove();
  }, []);

  const { toBuy, cart, stocked, ranOut } = useMemo(
    () => ({
      toBuy: items.filter((item) => isOnBuyList(item) && !inCart[item.id]),
      cart: items.filter((item) => inCart[item.id]),
      stocked: items.filter(
        (item) => isStillStocked(item) && !inCart[item.id]
      ),
      ranOut: items.filter((item) => isPreviouslyHad(item) && !inCart[item.id]),
    }),
    [items, inCart]
  );
  const sections = useMemo(() => inSections(toBuy), [toBuy]);
  // One card, in the order things are found in; each row names its category.
  const toBuyInOrder = useMemo(
    () => sections.flatMap((section) => section.items),
    [sections]
  );

  // A list becomes lines to look over; a single name is only typed.
  const takeText = (text) => {
    const names = linesOf(text, items);
    if (names.length > 1) {
      setLines((prev) => linesOf([...prev, ...names].join("\n"), items));
    }
    setNewName(names.length === 1 ? names[0] : "");
  };
  const latestTake = useRef(takeText);
  latestTake.current = takeText;

  // On the phone a pasted line break stays in the box's text. A browser's box drops
  // them all, so there the paste itself is read.
  const changeName = (text) => (/[\r\n]/.test(text) ? takeText(text) : setNewName(text));
  useEffect(() => {
    const box = Platform.OS === "web" ? nameRef.current : null;
    const onPaste = (event) => {
      const text = event.clipboardData?.getData("text/plain") || "";
      if (linesOf(text).length > 1) {
        event.preventDefault();
        latestTake.current(text);
      }
    };
    box?.addEventListener?.("paste", onPaste);
    return () => box?.removeEventListener?.("paste", onPaste);
  }, []);

  const shared = route?.params?.text;
  useEffect(() => {
    if (shared) {
      latestTake.current(shared);
      // Taken, so the same text can be shared again.
      navigation.setParams({ text: undefined });
    }
  }, [shared, navigation]);

  const openDetail = (id) => navigation.navigate("ItemDetail", { itemId: id });

  const itemNamed = (name) => {
    const key = normalizeName(name);
    return items.find((item) => normalizeName(item.name) === key);
  };
  const addNew = (name) =>
    addItem({
      name,
      room: newRoom,
      category: "Other",
      quantity: 0,
      wanted: true,
    });

  // What's typed, or the pasted lines while nothing is. A line that's on the list
  // or in the cart already stays as it is.
  const addToList = () => {
    const name = newName.trim();
    if (!name) {
      if (lines.length > 0) {
        lines.forEach((line) => {
          const known = itemNamed(line);
          if (!known) {
            addNew(line);
          } else if (!isDone(known)) {
            markWanted(known);
          }
        });
        haptics.light();
        setLines([]);
      }
      return;
    }
    const existing = itemNamed(name);
    if (existing && isOnBuyList(existing)) {
      showNotice(`${existing.name} is already on the list`);
    } else if (existing) {
      markWanted(existing);
    } else {
      addNew(name);
    }
    haptics.light();
    setNewName("");
  };

  // As many as last time; the row's stepper corrects it.
  const tick = (item) => {
    const count = Math.min(lastBought(item), MAX_QUANTITY - item.quantity);
    const q = item.quantity + count;
    haptics.success();
    setInCart((prev) => ({
      ...prev,
      [item.id]: {
        count,
        before: {
          quantity: item.quantity,
          wanted: !!item.wanted,
          snoozed: !!item.snoozed,
          openCovered: !!item.openCovered,
          expiryDate: item.expiryDate || null,
          openedAt: item.openedAt || null,
        },
      },
    }));
    updateItem(
      item.id,
      { quantity: q },
      {
        action: `Bought ${countText(count, item.unit)} (${q} in stock)`,
        quantityBefore: item.quantity,
        quantityAfter: q,
      }
    );
  };

  // Takes back what the tick added. Anything done to the item since stands.
  const untick = (item) => {
    const entry = inCart[item.id];
    haptics.light();
    setInCart((prev) => {
      const next = { ...prev };
      delete next[item.id];
      return next;
    });
    if (entry) {
      const changes = untickChanges(item, entry);
      updateItem(item.id, changes, {
        action: "Unticked on the shopping list",
        quantityBefore: item.quantity,
        quantityAfter: changes.quantity,
      });
    }
  };

  const changeCount = (item, delta) => {
    const entry = inCart[item.id];
    if (!entry || item.quantity + delta > MAX_QUANTITY) {
      return;
    }
    const count = entry.count + delta;
    if (count <= 0) {
      untick(item);
      return;
    }
    haptics.selection();
    const q = Math.max(0, item.quantity + delta);
    setInCart((prev) => ({ ...prev, [item.id]: { ...entry, count } }));
    updateItem(
      item.id,
      { quantity: q },
      {
        action:
          delta > 0
            ? `Bought 1 more ${unitFor(1, item.unit)} (${q} in stock)`
            : `Put 1 ${unitFor(1, item.unit)} back (${q} in stock)`,
        quantityBefore: item.quantity,
        quantityAfter: q,
        bought: count,
      }
    );
  };

  const skip = (item) => {
    haptics.light();
    updateItem(
      item.id,
      takeOffList(item),
      { action: "Taken off the shopping list" },
      `${item.name} is off the list`
    );
  };

  const markWanted = (item) =>
    updateItem(
      item.id,
      { wanted: true, snoozed: false },
      { action: "Added to the shopping list" }
    );

  const putOnList = (item) => {
    haptics.light();
    markWanted(item);
  };

  // The person's own items while a name is typed. What's on the list, or bought
  // on this trip, is only marked.
  const isDone = (item) => !!inCart[item.id] || isOnBuyList(item);
  const offers = listOffers(items, newName, isDone);
  const statusOf = (item) =>
    inCart[item.id] ? "in the cart" : isOnBuyList(item) ? "on the list" : stockText(item);
  // Set aside while a name is typed, and back once the box is empty.
  const typing = !!newName.trim();
  const shownLines = typing ? [] : lines.map((name) => ({ name, item: itemNamed(name) }));
  const canAdd = typing || lines.length > 0;
  const takeOffer = (item) => {
    putOnList(item);
    setNewName("");
    // The box keeps the keyboard for the next name.
    nameRef.current?.focus();
  };

  const remove = (item) => {
    haptics.warning();
    deleteItem(item.id);
  };

  // The trip is over. Anything bought whose date went with the old stock is
  // asked for in one sheet, rather than one toast at a time.
  const finishTrip = () => {
    const needing = cart.filter(needsExpiryDate).map((item) => item.id);
    haptics.light();
    setInCart({});
    if (needing.length > 0) {
      setToDate(needing);
      // The last tick's "needs a new expiry date" toast asks the same again.
      if (undo?.type === "expiry" && needing.includes(undo.id)) {
        clearUndo();
      }
    }
  };

  const shareList = () => {
    const text = sections
      .map(
        (section) =>
          `${section.label}\n${section.items
            .map((item) => `- ${listLine(item)}`)
            .join("\n")}`
      )
      .join("\n\n");
    Share.share({ message: `Shopping list\n\n${text}` });
  };

  // A section's rows in one card, a hairline between each.
  const renderGroup = (list, renderRow) =>
    list.length > 0 ? (
      <GroupCard style={styles.group}>
        {list.map((item, index) => (
          <Fragment key={item.id}>
            {index > 0 ? <Hairline /> : null}
            {renderRow(item)}
          </Fragment>
        ))}
      </GroupCard>
    ) : null;

  const renderInfo = (item, status, done = false) => (
    <TouchableOpacity
      activeOpacity={0.7}
      style={styles.rowMain}
      onPress={() => openDetail(item.id)}
      accessibilityRole="button"
      accessibilityLabel={`${item.name}, ${status}. Opens the item`}
    >
      <View style={styles.rowInfo}>
        <Text
          style={[styles.rowName, done && styles.rowNameDone]}
          numberOfLines={1}
        >
          {item.name}
        </Text>
        <Text style={styles.rowStatus} numberOfLines={1}>
          {status}
        </Text>
      </View>
    </TouchableOpacity>
  );

  const renderCheckbox = (item, checked) => (
    <TouchableOpacity
      activeOpacity={0.7}
      style={[styles.checkbox, checked && styles.checkboxChecked]}
      onPress={() => (checked ? untick(item) : tick(item))}
      hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={
        checked ? `Untick ${item.name}` : `Bought ${item.name}`
      }
    >
      {checked ? (
        <MaterialCommunityIcons name="check" size={18} color={colors.onAccent} />
      ) : null}
    </TouchableOpacity>
  );

  const renderIconButton = (icon, label, onPress) => (
    <TouchableOpacity
      activeOpacity={0.7}
      style={styles.iconButton}
      onPress={onPress}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <MaterialCommunityIcons name={icon} size={20} color={colors.textSecondary} />
    </TouchableOpacity>
  );

  const renderToBuyRow = (item) => (
    <View style={styles.row}>
      {renderCheckbox(item, false)}
      {renderInfo(item, `${item.category} · ${stockText(item)}`)}
      {renderIconButton("close", `Take ${item.name} off the list`, () => skip(item))}
    </View>
  );

  const renderCartRow = (item) => {
    const count = inCart[item.id].count;
    return (
      <View style={styles.row}>
        {renderCheckbox(item, true)}
        {renderInfo(item, `bought ${countText(count, item.unit)}`, true)}
        <Stepper
          size={30}
          onMinus={() => changeCount(item, -1)}
          onPlus={() => changeCount(item, 1)}
          minusLabel="Bought one fewer"
          plusLabel="Bought one more"
        >
          <Text style={styles.stepValue}>{count}</Text>
        </Stepper>
      </View>
    );
  };

  const renderSectionToggle = (key, title, count) => (
    <TouchableOpacity
      activeOpacity={0.7}
      style={[styles.sectionHeaderRow, styles.sectionSpacer]}
      onPress={() => setOpen((prev) => ({ ...prev, [key]: !prev[key] }))}
      accessibilityRole="button"
      accessibilityState={{ expanded: open[key] }}
    >
      <Text style={styles.sectionTitle}>{title}</Text>
      <Text style={styles.sectionCountText}>{count}</Text>
      <View style={styles.flex} />
      <MaterialCommunityIcons
        name={open[key] ? "chevron-up" : "chevron-down"}
        size={22}
        color={colors.textSecondary}
      />
    </TouchableOpacity>
  );

  const cartCount = cart.length;

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <PageTitle
        title="Shopping"
        icon="cart"
        subtitle={`${toBuy.length} to buy${cartCount > 0 ? ` · ${cartCount} in the cart` : ""}`}
        actions={
          toBuy.length > 0 ? (
            <RoundIconButton
              icon="share-variant-outline"
              label="Share the list"
              outlined
              onPress={shareList}
            />
          ) : null
        }
      />

      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={[styles.addBar, addFocused && { borderColor: colors.accent }]}>
          <TextInput
            ref={nameRef}
            style={styles.addInput}
            value={newName}
            onChangeText={changeName}
            onFocus={() => setAddFocused(true)}
            onBlur={() => setAddFocused(false)}
            placeholder={lines.length > 0 ? itemCount(lines.length) : "Add to the list"}
            placeholderTextColor={colors.textSecondary}
            returnKeyType="done"
            onSubmitEditing={addToList}
            submitBehavior="submit"
            accessibilityLabel="Add to the list"
          />
          {shownLines.length > 0
            ? renderIconButton("close", "Leave them all out", () => setLines([]))
            : null}
          <TouchableOpacity
            activeOpacity={0.7}
            style={[styles.addButton, !canAdd && styles.addButtonOff]}
            onPress={addToList}
            disabled={!canAdd}
            accessibilityRole="button"
            accessibilityLabel="Add to the shopping list"
          >
            <MaterialCommunityIcons name="plus" size={22} color={colors.onAccent} />
          </TouchableOpacity>
        </View>
        {typing || shownLines.some(({ item }) => !item) ? (
          <Segmented
            options={ROOM_OPTIONS}
            value={newRoom}
            onChange={setNewRoom}
            style={styles.roomChoice}
          />
        ) : null}
        {offers.length > 0 ? (
          <GroupCard style={styles.offers}>
            {offers.map((item, index) => {
              const status = statusOf(item);
              return (
                <Fragment key={item.id}>
                  {index > 0 ? <Hairline /> : null}
                  <TouchableOpacity
                    activeOpacity={0.7}
                    style={styles.offer}
                    onPress={() => takeOffer(item)}
                    disabled={isDone(item)}
                    accessibilityRole="button"
                    accessibilityState={{ disabled: isDone(item) }}
                    accessibilityLabel={
                      isDone(item) ? `${item.name}, ${status}` : `Put ${item.name} on the list`
                    }
                  >
                    <Text
                      style={[styles.offerName, isDone(item) && styles.offerDone]}
                      numberOfLines={1}
                    >
                      {item.name}
                    </Text>
                    <Text style={styles.offerStatus} numberOfLines={1}>
                      {`${item.category} · ${status}`}
                    </Text>
                  </TouchableOpacity>
                </Fragment>
              );
            })}
          </GroupCard>
        ) : null}

        {shownLines.length > 0 ? (
          <GroupCard style={styles.offers}>
            {shownLines.map(({ name, item }, index) => (
              <Fragment key={name}>
                {index > 0 ? <Hairline /> : null}
                <View style={styles.offer}>
                  <Text
                    style={[styles.offerName, item && isDone(item) && styles.offerDone]}
                    numberOfLines={1}
                  >
                    {item ? item.name : name}
                  </Text>
                  <Text style={styles.offerStatus} numberOfLines={1}>
                    {item ? statusOf(item) : "new"}
                  </Text>
                  {renderIconButton("close", `Leave out ${name}`, () =>
                    setLines((prev) => prev.filter((line) => line !== name))
                  )}
                </View>
              </Fragment>
            ))}
          </GroupCard>
        ) : null}

        <View style={[styles.sectionHeaderRow, styles.toBuyHeader]}>
          <Text style={styles.sectionTitle}>To buy</Text>
          <Text style={styles.sectionCountText}>{toBuy.length}</Text>
        </View>
        {toBuy.length === 0 && cartCount === 0 ? (
          <Text style={styles.emptySection}>Nothing to buy</Text>
        ) : null}
        {renderGroup(toBuyInOrder, renderToBuyRow)}

        {cartCount > 0 ? (
          <>
            <View style={styles.cartHeader}>
              <Text style={styles.cartTitle}>In the cart</Text>
              <TextButton label="Done" strong onPress={finishTrip} />
            </View>
            {renderGroup(cart, renderCartRow)}
          </>
        ) : null}

        {renderSectionToggle("stocked", "Not needed yet", stocked.length)}
        {open.stocked
          ? renderGroup(stocked, (item) => (
              <View style={styles.row}>
                {renderInfo(
                  item,
                  `${getRoomMeta(item.room).label} · ${stockText(item)}`
                )}
                <TagButton
                  label="Add to list"
                  onPress={() => putOnList(item)}
                  accessibilityLabel={`Add ${item.name} to the list`}
                />
              </View>
            ))
          : null}
        {open.stocked && stocked.length === 0 ? (
          <Text style={styles.emptySection}>None</Text>
        ) : null}

        {renderSectionToggle("ranOut", "Ran out", ranOut.length)}
        {open.ranOut
          ? renderGroup(ranOut, (item) => (
              <View style={styles.row}>
                {renderInfo(
                  item,
                  `${getRoomMeta(item.room).label} · out of stock`
                )}
                <TagButton
                  label="Add to list"
                  onPress={() => putOnList(item)}
                  accessibilityLabel={`Add ${item.name} to the list`}
                />
                {renderIconButton("trash-can-outline", `Delete ${item.name}`, () =>
                  remove(item)
                )}
              </View>
            ))
          : null}
        {open.ranOut && ranOut.length === 0 ? (
          <Text style={styles.emptySection}>None</Text>
        ) : null}

        <View style={styles.bottomSpacer} />
      </ScrollView>
      <DatesSheet ids={toDate} onClose={() => setToDate(null)} />
    </SafeAreaView>
  );
}

const createStyles = (colors) =>
  StyleSheet.create({
    safe: {
      flex: 1,
      backgroundColor: colors.background,
    },
    flex: {
      flex: 1,
    },
    scrollContent: {
      paddingHorizontal: SPACING.screen,
      paddingTop: 8,
    },
    addBar: {
      flexDirection: "row",
      alignItems: "center",
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: RADIUS.pill,
      paddingLeft: 18,
      paddingRight: 6,
      minHeight: 54,
    },
    addInput: {
      ...TYPE.body,
      flex: 1,
      color: colors.textPrimary,
      paddingVertical: 0,
    },
    addButton: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: colors.accent,
      alignItems: "center",
      justifyContent: "center",
    },
    addButtonOff: {
      opacity: 0.4,
    },
    roomChoice: {
      marginTop: 10,
    },
    offers: {
      marginTop: 10,
    },
    offer: {
      flexDirection: "row",
      alignItems: "center",
      gap: 12,
      minHeight: 48,
      paddingHorizontal: 16,
    },
    offerName: {
      ...TYPE.body,
      flex: 1,
      color: colors.textPrimary,
    },
    offerDone: {
      color: colors.textSecondary,
    },
    offerStatus: {
      ...TYPE.bodySmall,
      ...FIGURES,
      flexShrink: 0,
      maxWidth: "60%",
      color: colors.textSecondary,
    },
    toBuyHeader: {
      marginTop: 22,
    },
    sectionHeaderRow: {
      flexDirection: "row",
      alignItems: "center",
      marginBottom: 10,
      marginLeft: 4,
    },
    sectionSpacer: {
      marginTop: 12,
      paddingVertical: 6,
    },
    sectionTitle: {
      ...TYPE.section,
      color: colors.textSecondary,
    },
    sectionCountText: {
      ...FIGURES,
      fontSize: 12,
      color: colors.textSecondary,
      marginLeft: 8,
    },
    emptySection: {
      ...TYPE.bodySmall,
      color: colors.textSecondary,
      lineHeight: 20,
      marginHorizontal: 4,
      marginBottom: 16,
    },
    group: {
      marginBottom: 12,
    },
    cartHeader: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginTop: 10,
      marginBottom: 6,
      marginHorizontal: 4,
    },
    cartTitle: {
      ...TYPE.section,
      color: colors.textSecondary,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      paddingVertical: 10,
      paddingHorizontal: 14,
      minHeight: 64,
    },
    rowMain: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
    },
    checkbox: {
      width: 26,
      height: 26,
      borderRadius: 8,
      borderWidth: 2,
      borderColor: colors.outline,
      alignItems: "center",
      justifyContent: "center",
      marginRight: 14,
    },
    checkboxChecked: {
      backgroundColor: colors.accent,
      borderColor: colors.accent,
    },
    rowInfo: {
      flex: 1,
    },
    rowName: {
      ...TYPE.body,
      fontWeight: "500",
      color: colors.textPrimary,
    },
    rowNameDone: {
      textDecorationLine: "line-through",
      color: colors.textSecondary,
    },
    rowStatus: {
      ...TYPE.caption,
      color: colors.textSecondary,
      marginTop: 2,
    },
    iconButton: {
      width: 34,
      height: 34,
      borderRadius: 17,
      alignItems: "center",
      justifyContent: "center",
      marginLeft: 4,
    },
    stepValue: {
      ...TYPE.figure,
      fontSize: 15,
      color: colors.textPrimary,
    },
    bottomSpacer: {
      height: 24,
    },
  });
