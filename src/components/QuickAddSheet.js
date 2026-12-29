// The laptop's box at the top, as a sheet on the phone: type a name, press Enter,
// type the next, so unpacking a shop is ten quick names instead of ten forms.
// Where each goes is decided as on the laptop (utils/quickAdd.js); More takes the
// name to the whole form. Done, Back and a tap above it close it.
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";

import { Text, TextInput } from "./Text";
import { ItemThumb, TextButton, ValuePill } from "./ui";
import { Stepper } from "./QuantityControl";
import { useInventory } from "../context/InventoryContext";
import { useTheme } from "../context/ThemeContext";
import { haptics } from "../utils/haptics";
import { pickDate } from "../utils/datePicker";
import { lastBought } from "../utils/inventoryLogic";
import { quickAddEntry, quickAddOffers, quickAddTarget } from "../utils/quickAdd";
import {
  FIGURES,
  MAX_QUANTITY,
  QUANTITY_UNITS,
  RADIUS,
  SPACING,
  TYPE,
  categoryColor,
  countText,
  getRoomCategories,
  getRoomMeta,
  hexToRgba,
  mixHex,
  shortDate,
} from "../utils/constants";

// How long after the sheet shows its window has the focus.
const KEYBOARD_AFTER = 120;

export default function QuickAddSheet({ visible, room, onClose, onMore }) {
  const { items, addItem } = useInventory();
  const { colors, isDark, pictures } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const roomMeta = getRoomMeta(room);
  const categories = getRoomCategories(room);

  const [name, setName] = useState("");
  const [chosen, setChosen] = useState(null); // the last category picked here
  const [insisted, setInsisted] = useState(false); // picked with this name typed
  const [quantity, setQuantity] = useState(1);
  const [unit, setUnit] = useState(QUANTITY_UNITS[0]);
  const [expiryDate, setExpiryDate] = useState(null);
  const [added, setAdded] = useState([]); // this time round, newest first
  const nameRef = useRef(null);
  // The category row scrolls to where the name goes, which can be past the
  // screen's edge (Other comes last): each chip's x, by label.
  const chipRow = useRef(null);
  const chipX = useRef({});

  // Every opening starts afresh; the category and unit picked last stay.
  useEffect(() => {
    if (visible) {
      setName("");
      setInsisted(false);
      setQuantity(1);
      setExpiryDate(null);
      setAdded([]);
    }
  }, [visible]);

  const { typed, target, match } = quickAddTarget(items, room, name, chosen, insisted);

  const showChip = (label, animated) => {
    const x = chipX.current[label];
    if (x != null) {
      chipRow.current?.scrollTo({ x: Math.max(0, x - CHIP_LEAD), animated });
    }
  };
  // A name typed or changed can move it to another category. One tapped is in
  // view already.
  useEffect(() => {
    if (typed && !insisted) {
      showChip(target, true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed ? target : null]);

  const submit = () => {
    const clean = name.trim();
    if (!clean) {
      return;
    }
    addItem(quickAddEntry({ name: clean, room, target, match, quantity, unit, expiryDate }));
    haptics.light();
    setAdded((prev) => [{ key: `${Date.now()}:${prev.length}`, name: clean }, ...prev]);
    setName("");
    setInsisted(false);
    setQuantity(1);
    setExpiryDate(null);
    nameRef.current?.focus();
  };

  // One it knows: its name in the box, as many as were bought last time.
  const offers = useMemo(
    () => (visible ? quickAddOffers(items, room, name) : []),
    [visible, items, room, name]
  );
  const take = (item) => {
    haptics.selection();
    setName(item.name);
    setChosen(item.category);
    setInsisted(false);
    setQuantity(lastBought(item));
    // The box keeps the keyboard, so Enter adds it and the next name can follow.
    nameRef.current?.focus();
  };

  // Android gives the keyboard only to a window that already has the focus: a box
  // focused as it's made (autoFocus) gets the cursor and no keyboard.
  const openKeyboard = () => {
    if (Platform.OS !== "web") {
      setTimeout(() => nameRef.current?.focus(), KEYBOARD_AFTER);
    }
  };

  const setDate = () => {
    pickDate(expiryDate ? new Date(expiryDate) : new Date()).then((picked) => {
      if (picked) {
        setExpiryDate(picked.toISOString());
      }
    });
  };

  const pickCategory = (label) => {
    haptics.selection();
    setChosen(label);
    setInsisted(true);
  };

  const more = () => {
    const params = { room, category: target, name: name.trim(), quantity, unit, expiryDate };
    onClose();
    onMore(params);
  };

  const chip = (key, label, picked, onPress, tint, accessibilityLabel, onLayout) => (
    <TouchableOpacity
      key={key}
      activeOpacity={0.7}
      onPress={onPress}
      onLayout={onLayout}
      style={[
        styles.chip,
        picked && {
          backgroundColor: mixHex(tint, colors.surface, isDark ? 0.28 : 0.18),
          borderColor: tint,
        },
      ]}
      accessibilityRole="radio"
      accessibilityState={{ selected: picked }}
      accessibilityLabel={accessibilityLabel || label}
    >
      <Text style={[styles.chipText, picked && styles.chipTextPicked]}>{label}</Text>
    </TouchableOpacity>
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
      onShow={openKeyboard}
    >
      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <Pressable
          style={[styles.scrim, { backgroundColor: hexToRgba(colors.shadow, 0.45) }]}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel="Close"
        >
          <Pressable style={styles.sheet}>
            <View style={styles.titleRow}>
              <Text style={styles.title}>{roomMeta.label}</Text>
              {added.length > 0 ? (
                <Text style={styles.addedCount}>{added.length}</Text>
              ) : null}
              <View style={styles.flex} />
              <TextButton label="Done" strong onPress={onClose} />
            </View>

            <View style={styles.addBar}>
              <TextInput
                ref={nameRef}
                style={styles.addInput}
                value={name}
                onChangeText={setName}
                placeholder={`Add to ${roomMeta.label.toLowerCase()}…`}
                placeholderTextColor={colors.textSecondary}
                autoFocus={Platform.OS === "web"}
                autoCorrect={false}
                returnKeyType="done"
                submitBehavior="submit"
                // The browser's TextInput reads only this, and blurs on Enter
                // without it. On the phone submitBehavior wins.
                blurOnSubmit={false}
                onSubmitEditing={submit}
                accessibilityLabel="Item name"
              />
              <TouchableOpacity
                activeOpacity={0.7}
                style={[styles.addButton, !typed && styles.addButtonOff]}
                onPress={submit}
                disabled={!typed}
                accessibilityRole="button"
                accessibilityLabel={match ? `Top up ${match.name}` : "Add"}
              >
                <MaterialCommunityIcons name="plus" size={22} color={colors.onAccent} />
              </TouchableOpacity>
            </View>

            {offers.length > 0 ? (
              <>
                {typed ? null : <Text style={styles.offersTitle}>Ran out</Text>}
                <ScrollView
                  horizontal
                  keyboardShouldPersistTaps="handled"
                  showsHorizontalScrollIndicator={false}
                  style={typed ? styles.chipScroll : styles.offersScroll}
                  contentContainerStyle={styles.chips}
                >
                  {offers.map((item) => (
                    <TouchableOpacity
                      key={item.id}
                      activeOpacity={0.7}
                      onPress={() => take(item)}
                      style={[styles.offer, !pictures && styles.offerPlain]}
                      accessibilityRole="button"
                      accessibilityLabel={`${item.name}, ${item.category}`}
                    >
                      {pictures ? (
                        <ItemThumb item={item} size={30} radius={9} iconSize={17} />
                      ) : null}
                      <Text style={styles.offerText} numberOfLines={1}>
                        {item.name}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </>
            ) : null}

            {typed ? (
              <>
                <ScrollView
                  horizontal
                  keyboardShouldPersistTaps="handled"
                  showsHorizontalScrollIndicator={false}
                  ref={chipRow}
                  style={styles.chipScroll}
                  contentContainerStyle={styles.chips}
                  accessibilityRole="radiogroup"
                  accessibilityLabel="Category"
                >
                  {categories.map((category) =>
                    chip(
                      category.label,
                      category.label,
                      category.label === target,
                      () => pickCategory(category.label),
                      categoryColor(category, isDark),
                      undefined,
                      (event) => {
                        chipX.current[category.label] = event.nativeEvent.layout.x;
                        // The row has just come up with the first letter typed.
                        if (category.label === target) {
                          showChip(category.label, false);
                        }
                      }
                    )
                  )}
                </ScrollView>

                <View style={styles.countRow}>
                  <Stepper
                    size={34}
                    onMinus={() => setQuantity((n) => Math.max(0, n - 1))}
                    onPlus={() => setQuantity((n) => Math.min(MAX_QUANTITY, n + 1))}
                    minusDisabled={quantity <= 0}
                    minusLabel="One fewer"
                    plusLabel="One more"
                    valueWidth={40}
                  >
                    <Text style={styles.count}>{quantity}</Text>
                  </Stepper>
                  {match ? (
                    <Text style={styles.have} numberOfLines={1}>
                      {match.quantity > 0
                        ? `You have ${countText(match.quantity, match.unit)}`
                        : "None left"}
                    </Text>
                  ) : (
                    <ScrollView
                      horizontal
                      keyboardShouldPersistTaps="handled"
                      showsHorizontalScrollIndicator={false}
                      style={styles.unitScroll}
                      contentContainerStyle={styles.chips}
                      accessibilityRole="radiogroup"
                      accessibilityLabel="Unit"
                    >
                      {QUANTITY_UNITS.map((u) =>
                        chip(`unit:${u}`, u, u === unit, () => setUnit(u), colors.accent)
                      )}
                    </ScrollView>
                  )}
                </View>

                <View style={styles.moreRow}>
                  <ValuePill
                    icon="calendar-blank-outline"
                    label={expiryDate ? shortDate(expiryDate) : "Expiry date"}
                    onPress={setDate}
                    accessibilityLabel={
                      expiryDate ? `Expires ${shortDate(expiryDate)}. Change the date` : "Set the expiry date"
                    }
                  />
                  <TextButton label="All details" onPress={more} flush />
                </View>
              </>
            ) : null}

            {added.length > 0 ? (
              <ScrollView
                horizontal
                keyboardShouldPersistTaps="handled"
                showsHorizontalScrollIndicator={false}
                style={styles.addedScroll}
                contentContainerStyle={styles.chips}
              >
                {added.map((entry) => (
                  <View key={entry.key} style={styles.addedChip}>
                    <MaterialCommunityIcons name="check" size={14} color={colors.accent} />
                    <Text style={styles.addedText} numberOfLines={1}>
                      {entry.name}
                    </Text>
                  </View>
                ))}
              </ScrollView>
            ) : null}
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// How much of the chip before the picked one stays in view.
const CHIP_LEAD = 24;

const createStyles = (colors) =>
  StyleSheet.create({
    flex: {
      flex: 1,
    },
    scrim: {
      flex: 1,
      justifyContent: "flex-end",
    },
    sheet: {
      backgroundColor: colors.background,
      borderTopLeftRadius: RADIUS.card,
      borderTopRightRadius: RADIUS.card,
      paddingHorizontal: SPACING.screen,
      paddingTop: 10,
      paddingBottom: 20,
      // A phone's width in the laptop's window too.
      width: "100%",
      maxWidth: 560,
      alignSelf: "center",
    },
    titleRow: {
      flexDirection: "row",
      alignItems: "center",
      marginBottom: 8,
      marginLeft: 4,
    },
    title: {
      ...TYPE.question,
      color: colors.textSecondary,
    },
    addedCount: {
      ...FIGURES,
      fontSize: 12,
      color: colors.textSecondary,
      marginLeft: 8,
    },
    addBar: {
      flexDirection: "row",
      alignItems: "center",
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.accent,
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
    offersTitle: {
      ...TYPE.bodySmall,
      marginTop: 16,
      marginLeft: 4,
      color: colors.textSecondary,
    },
    offersScroll: {
      marginTop: 8,
      flexGrow: 0,
    },
    offer: {
      flexDirection: "row",
      alignItems: "center",
      gap: 9,
      height: 42,
      paddingLeft: 6,
      paddingRight: 14,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    offerPlain: {
      paddingLeft: 14,
    },
    offerText: {
      ...TYPE.bodySmall,
      maxWidth: 170,
      fontWeight: "600",
      color: colors.textPrimary,
    },
    chipScroll: {
      marginTop: 12,
      flexGrow: 0,
    },
    unitScroll: {
      flex: 1,
      marginLeft: 12,
    },
    chips: {
      gap: 8,
      paddingRight: 4,
    },
    chip: {
      height: 34,
      paddingHorizontal: 14,
      borderRadius: RADIUS.pill,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      justifyContent: "center",
    },
    chipText: {
      ...TYPE.bodySmall,
      color: colors.textSecondary,
    },
    chipTextPicked: {
      color: colors.textPrimary,
      fontWeight: "600",
    },
    countRow: {
      flexDirection: "row",
      alignItems: "center",
      marginTop: 12,
    },
    count: {
      ...TYPE.figure,
      fontSize: 16,
      textAlign: "center",
      color: colors.textPrimary,
    },
    have: {
      ...TYPE.bodySmall,
      ...FIGURES,
      flex: 1,
      marginLeft: 14,
      color: colors.textSecondary,
    },
    moreRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      marginTop: 12,
    },
    addedScroll: {
      marginTop: 10,
      flexGrow: 0,
    },
    addedChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      height: 28,
      paddingHorizontal: 10,
      borderRadius: RADIUS.pill,
      backgroundColor: colors.surfaceAlt,
    },
    addedText: {
      ...TYPE.caption,
      color: colors.textPrimary,
      maxWidth: 160,
    },
  });
