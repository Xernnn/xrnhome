// The Add and Edit item page. Cancel, the title and Save sit in the bar (Save
// waits for a name). First the photo beside the name, then one card with what an
// item always has: its category, how many, and when it expires. More holds the
// rest (counting in %, how long it keeps open, the shopping list, a note) and says
// what's set in it while it's closed. On Edit the history, Copy and Delete come last.
// Leaving with unsaved changes asks first, whichever way the person leaves.
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  ScrollView,
  TouchableOpacity,
  Image,
  Keyboard,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  Alert,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import * as ImagePicker from "expo-image-picker";
import DateTimePicker from "@react-native-community/datetimepicker";

import { useInventory } from "../context/InventoryContext";
import { useTheme } from "../context/ThemeContext";
import QuantityControl from "./QuantityControl";
import { Text, TextInput } from "./Text";
import {
  BarButton,
  ChoiceSheet,
  FieldRow,
  GroupCard,
  GroupRow,
  Hairline,
  OutlinePill,
  RoundIconButton,
  Segmented,
  SwitchField,
  TagButton,
  TextButton,
  TopBar,
  ValuePill,
} from "./ui";
import { middayOf, pickDate } from "../utils/datePicker";
import { useUnsaved } from "../utils/unsaved";
import {
  MAX_OPEN_DAYS,
  OPENED_STEP,
  QUANTITY_UNITS,
  RADIUS,
  ROOMS,
  SPACING,
  TYPE,
  categoryColor,
  categoryExists,
  foldForSearch,
  getCategoryMeta,
  getRestockRule,
  getRoomCategories,
  getRoomMeta,
  isTrackingOpened,
  mixHex,
  restockFigures,
  shortDate,
  stockText,
} from "../utils/constants";

const ROOM_OPTIONS = ROOMS.map((room) => ({
  value: room.key,
  label: room.label,
  icon: room.icon,
}));

const MATCH_OPTIONS = [
  { value: "all", label: "Both are true" },
  { value: "any", label: "Either is true" },
];

const MAX_SUGGESTIONS = 3;

// When a line of the history was: "21 Dec, 14:05".
const historyTime = (iso) => {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? ""
    : `${shortDate(iso)}, ${at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}`;
};

const HISTORY_SHOWN = 10;

// Every stepper on the page is this wide between its buttons, so they line up.
const STEPPER = { size: 34, valueWidth: 64 };

export default function ItemForm({
  mode,
  initial,
  navigation,
  onSave,
  onCancel,
  onCopy,
  onDelete,
  onOpenExisting,
  startMore = false,
}) {
  const { colors, isDark, pictures } = useTheme();
  const { items, addCategory } = useInventory();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const startRule = getRestockRule(initial);
  const [imageUri, setImageUri] = useState(initial.imageUri || null);
  const [name, setName] = useState(initial.name || "");
  const [room, setRoom] = useState(initial.room);
  const [category, setCategory] = useState(initial.category || "Other");
  const [quantity, setQuantity] = useState(
    Number.isFinite(initial.quantity) ? initial.quantity : 1
  );
  const [unit, setUnit] = useState(initial.unit || QUANTITY_UNITS[0]);
  const [unitOpen, setUnitOpen] = useState(false);
  const [openedEnabled, setOpenedEnabled] = useState(isTrackingOpened(initial));
  const [openedPercent, setOpenedPercent] = useState(
    isTrackingOpened(initial) ? initial.openedPercent : 100
  );
  const [recurring, setRecurring] = useState(!!initial.recurring);
  const [restockUnits, setRestockUnits] = useState(startRule.units);
  const [watchOpen, setWatchOpen] = useState(startRule.percent !== null);
  const [restockPercent, setRestockPercent] = useState(
    startRule.percent !== null ? startRule.percent : 20
  );
  const [restockMatch, setRestockMatch] = useState(startRule.match);
  const [keepsOpenDays, setKeepsOpenDays] = useState(initial.keepsOpenDays || 0);
  const [note, setNote] = useState(initial.note || "");
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(startMore);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [expiryEnabled, setExpiryEnabled] = useState(!!initial.expiryDate);
  // A new date is a day, kept at midday (see middayOf); one the item has stays.
  const [expiryDate, setExpiryDate] = useState(
    initial.expiryDate ? new Date(initial.expiryDate) : middayOf(new Date())
  );
  const [iosPickerOpen, setIosPickerOpen] = useState(false);
  const [photoSheet, setPhotoSheet] = useState(false);
  const [newCategory, setNewCategory] = useState(null);
  const [saving, setSaving] = useState(false);

  const named = name.trim().length > 0;
  const [nameFocused, setNameFocused] = useState(false);
  const selectedMeta = getCategoryMeta(category);
  const tint = categoryColor(selectedMeta, isDark);
  const rule = {
    units: restockUnits,
    percent: openedEnabled && watchOpen ? restockPercent : null,
    match: restockMatch,
  };

  const values = {
    imageUri,
    name: name.trim(),
    room,
    category,
    quantity,
    unit,
    openedPercent: openedEnabled ? openedPercent : null,
    expiryDate: expiryEnabled ? expiryDate.toISOString() : null,
    keepsOpenDays: keepsOpenDays || null,
    recurring,
    restockUnits: rule.units,
    restockPercent: rule.percent,
    restockMatch: rule.match,
    note: note.trim(),
  };

  // Compared with how the form started rather than with the item: an item with
  // no rule of its own opens showing the default one, which isn't a change.
  // Saving gets the starting values too, so it can write only what was changed.
  const startValues = useRef(values);
  const current = JSON.stringify(values);
  const started = useRef(current);
  const dirty = useRef(false);
  dirty.current = current !== started.current;
  const leaving = useRef(false);
  useUnsaved(dirty.current);

  useEffect(
    () =>
      navigation.addListener("beforeRemove", (event) => {
        if (!dirty.current || leaving.current) {
          return;
        }
        event.preventDefault();
        Alert.alert(
          mode === "add" ? "Discard this item?" : "Discard your changes?",
          undefined,
          [
            { text: "Keep editing", style: "cancel" },
            {
              text: "Discard",
              style: "destructive",
              onPress: () => {
                leaving.current = true;
                navigation.dispatch(event.data.action);
              },
            },
          ]
        );
      }),
    [navigation, mode]
  );

  // Android doesn't bring a field back into view when the keyboard opens over it.
  const scroll = useRef(null);
  const noteFocused = useRef(false);
  // The page is still shrinking for the keyboard when it reports itself open.
  const showNote = () =>
    setTimeout(() => scroll.current?.scrollToEnd({ animated: true }), 150);
  useEffect(() => {
    const sub = Keyboard.addListener("keyboardDidShow", () => {
      if (noteFocused.current) {
        showNote();
      }
    });
    return () => sub.remove();
  }, []);

  // Typing the name of something already tracked: offer that instead of a twin.
  const suggestions = useMemo(() => {
    const query = foldForSearch(name);
    if (mode !== "add" || query.length < 2) {
      return [];
    }
    return items
      .filter((item) => foldForSearch(item.name).includes(query))
      .slice(0, MAX_SUGGESTIONS);
  }, [items, name, mode]);

  const changeRoom = (nextRoom) => {
    setRoom(nextRoom);
    if (!categoryExists(category, nextRoom)) {
      setCategory("Other");
    }
  };

  const submitCategory = () => {
    const label = addCategory(newCategory || "", room);
    if (label) {
      setCategory(label);
      setNewCategory(null);
      setCategoryOpen(false);
    } else {
      Alert.alert(
        "Can't use that name",
        "It's empty, too long, or there's a category called that already."
      );
    }
  };

  const onIosDate = (event, selected) => {
    if (selected) {
      setExpiryDate(middayOf(selected));
    }
  };

  // Android and the browser ask in a dialog: backing out of it changes nothing.
  const chooseDate = async () => {
    if (Platform.OS === "ios") {
      setExpiryEnabled(true);
      setIosPickerOpen(true);
      return;
    }
    const picked = await pickDate(expiryEnabled ? expiryDate : new Date());
    if (picked) {
      setExpiryDate(picked);
      setExpiryEnabled(true);
    }
  };

  const clearDate = () => {
    setExpiryEnabled(false);
    setIosPickerOpen(false);
  };

  const pick = async (fromCamera) => {
    try {
      if (fromCamera) {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) {
          Alert.alert(
            "Permission needed",
            "Please allow camera access to take a photo."
          );
          return;
        }
      }
      const options = { allowsEditing: true, aspect: [1, 1], quality: 0.7 };
      // The system's photo picker hands back only what's chosen, so the library
      // needs no permission.
      const result = fromCamera
        ? await ImagePicker.launchCameraAsync(options)
        : await ImagePicker.launchImageLibraryAsync({
            ...options,
            mediaTypes: ["images"],
          });
      if (!result.canceled && result.assets && result.assets.length > 0) {
        setImageUri(result.assets[0].uri);
      }
    } catch (error) {
      console.error("Error picking an image:", error);
      Alert.alert("Error", "Something went wrong with the photo.");
    }
  };

  const photoOptions = [
    ...(Platform.OS === "web"
      ? []
      : [{ label: "Take a photo", icon: "camera-outline", onPress: () => pick(true) }]),
    {
      label: "Choose from your photos",
      icon: "image-outline",
      onPress: () => pick(false),
    },
    ...(imageUri
      ? [
          {
            label: "Remove the photo",
            icon: "trash-can-outline",
            danger: true,
            onPress: () => setImageUri(null),
          },
        ]
      : []),
  ];

  const save = async () => {
    if (!named || saving) {
      return;
    }
    Keyboard.dismiss();
    setSaving(true);
    leaving.current = true;
    try {
      // false: the person backed out, as from the question about merging.
      if ((await onSave(values, dirty.current, startValues.current)) === false) {
        leaving.current = false;
        setSaving(false);
      }
    } catch (error) {
      console.error("Failed to save the item:", error);
      Alert.alert("Error", "Something went wrong while saving.");
      leaving.current = false;
      setSaving(false);
    }
  };

  const confirmDelete = () => {
    Alert.alert(
      `Delete ${initial.name}?`,
      undefined,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete item",
          style: "destructive",
          onPress: () => {
            leaving.current = true;
            onDelete();
          },
        },
      ]
    );
  };

  const openExisting = (item) => {
    leaving.current = true;
    onOpenExisting(item);
  };

  const dateText = shortDate(expiryDate.toISOString());
  // What's set under More, for while it's closed.
  const moreSet = [
    recurring ? `List at ${restockFigures(rule)}` : null,
    keepsOpenDays ? `${keepsOpenDays}d open` : null,
    note.trim() ? "Note" : null,
  ].filter(Boolean);
  const history = (initial.history || []).slice(-HISTORY_SHOWN).reverse();

  return (
    <SafeAreaView style={styles.safe} edges={["top"]}>
      <TopBar
        left={<TextButton label="Cancel" flush onPress={onCancel} />}
        title={mode === "add" ? "New item" : "Edit item"}
        right={<BarButton label="Save" onPress={save} disabled={!named || saving} />}
      />

      <KeyboardAvoidingView style={styles.flex} behavior="padding">
        <ScrollView
          ref={scroll}
          style={styles.flex}
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={[styles.card, nameFocused && styles.cardFocused]}>
            <View style={styles.nameRow}>
          {/* Without pictures there's no photo to show or pick; one the item
              already has is kept as it is. */}
          {pictures ? (
            <View style={styles.photoWrap}>
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() => setPhotoSheet(true)}
                style={[
                  styles.photoTile,
                  { backgroundColor: mixHex(tint, colors.surface, isDark ? 0.16 : 0.1) },
                ]}
                accessibilityRole="button"
                accessibilityLabel={imageUri ? "Change the photo" : "Add a photo"}
              >
                {imageUri ? (
                  <Image source={{ uri: imageUri }} style={styles.photo} />
                ) : (
                  <MaterialCommunityIcons name={selectedMeta.icon} size={30} color={tint} />
                )}
              </TouchableOpacity>
              <View style={styles.photoBadge} pointerEvents="none">
                <MaterialCommunityIcons
                  name={imageUri ? "pencil" : "camera-plus-outline"}
                  size={13}
                  color={colors.textPrimary}
                />
              </View>
            </View>
          ) : null}
            <TextInput
              style={styles.nameInput}
              value={name}
              onChangeText={setName}
              onFocus={() => setNameFocused(true)}
              onBlur={() => setNameFocused(false)}
              placeholder="Name"
              placeholderTextColor={colors.textSecondary}
              returnKeyType="done"
              // A long name wraps on the phone; in a browser the box is one line
              // and Enter saves, so adding several things is quick.
              multiline={Platform.OS !== "web"}
              submitBehavior="blurAndSubmit"
              autoFocus={mode === "add"}
              accessibilityLabel="Item name"
              {...(Platform.OS === "web" ? { onSubmitEditing: save } : {})}
            />
            </View>
            {suggestions.map((item) => (
              <React.Fragment key={item.id}>
                <Hairline />
                <TouchableOpacity
                  activeOpacity={0.7}
                  style={styles.suggestion}
                  onPress={() => openExisting(item)}
                  accessibilityRole="button"
                  accessibilityLabel={`Open ${item.name}`}
                >
                  <MaterialCommunityIcons
                    name="arrow-top-right"
                    size={18}
                    color={colors.textSecondary}
                    style={styles.suggestionIcon}
                  />
                  <View style={styles.flex}>
                    <Text style={styles.suggestionName} numberOfLines={1}>
                      {item.name}
                    </Text>
                    <Text style={styles.suggestionWhere} numberOfLines={1}>
                      {getRoomMeta(item.room).label} · {item.category} · {stockText(item)}
                    </Text>
                  </View>
                  <MaterialCommunityIcons
                    name="chevron-right"
                    size={20}
                    color={colors.textSecondary}
                  />
                </TouchableOpacity>
              </React.Fragment>
            ))}
          </View>

          <GroupCard style={styles.section}>
            <FieldRow label="Category" first>
              <ValuePill
                label={category}
                open={categoryOpen}
                onPress={() => setCategoryOpen((prev) => !prev)}
                accessibilityLabel={`Category, ${category}`}
              />
            </FieldRow>
            {categoryOpen ? (
              <View style={styles.choices}>
            <Segmented options={ROOM_OPTIONS} value={room} onChange={changeRoom} />
            <View style={styles.chips}>
              {getRoomCategories(room).map((cat) => {
                const active = category === cat.label;
                const color = categoryColor(cat, isDark);
                return (
                  <TouchableOpacity
                    key={cat.label}
                    activeOpacity={0.7}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      setCategory(cat.label);
                      setCategoryOpen(false);
                    }}
                    style={[
                      styles.chip,
                      active && {
                        backgroundColor: mixHex(color, colors.surface, isDark ? 0.18 : 0.12),
                        borderColor: color,
                      },
                    ]}
                  >
                    {pictures ? (
                      <MaterialCommunityIcons name={cat.icon} size={16} color={color} />
                    ) : (
                      <View style={[styles.chipDot, { backgroundColor: color }]} />
                    )}
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>
                      {cat.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
              {newCategory === null ? (
                <TouchableOpacity
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityLabel="New category"
                  onPress={() => setNewCategory("")}
                  style={[styles.chip, styles.chipNew]}
                >
                  <MaterialCommunityIcons name="plus" size={16} color={colors.textSecondary} />
                  <Text style={styles.chipText}>New</Text>
                </TouchableOpacity>
              ) : null}
            </View>
            {newCategory !== null ? (
              <View style={styles.newCategory}>
                <TextInput
                  style={styles.newCategoryInput}
                  value={newCategory}
                  onChangeText={setNewCategory}
                  placeholder="New category"
                  placeholderTextColor={colors.textSecondary}
                  maxLength={24}
                  autoFocus
                  returnKeyType="done"
                  onSubmitEditing={submitCategory}
                  accessibilityLabel="New category"
                />
                <TextButton label="Add" strong onPress={submitCategory} />
                <TextButton label="Cancel" onPress={() => setNewCategory(null)} />
              </View>
            ) : null}
              </View>
            ) : null}
            {/* The unit is this row's label: "bottles − 2 +". */}
            <Hairline />
            <View style={styles.countRow}>
              <ValuePill
                label={unit}
                open={unitOpen}
                onPress={() => setUnitOpen((prev) => !prev)}
                accessibilityLabel={`Unit, ${unit}`}
              />
              <QuantityControl
                value={quantity}
                onChange={setQuantity}
                min={0}
                label="Count"
                {...STEPPER}
              />
            </View>
            {unitOpen ? (
              <View style={[styles.chips, styles.unitChips]}>
                {QUANTITY_UNITS.map((u) => (
                  <TouchableOpacity
                    key={u}
                    activeOpacity={0.7}
                    accessibilityRole="button"
                    accessibilityState={{ selected: unit === u }}
                    onPress={() => {
                      setUnit(u);
                      setUnitOpen(false);
                    }}
                    style={[styles.chip, unit === u && styles.unitChipActive]}
                  >
                    <Text style={[styles.chipText, unit === u && styles.chipTextActive]}>
                      {u}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            ) : null}
            <FieldRow label="Expires">
              {expiryEnabled ? (
                <>
                  <ValuePill
                    label={dateText}
                    icon="calendar-blank-outline"
                    open={iosPickerOpen}
                    onPress={chooseDate}
                    accessibilityLabel={`Expiry date, ${dateText}`}
                  />
                  <View style={styles.between} />
                  <RoundIconButton icon="close" label="Remove the date" size={34} onPress={clearDate} />
                </>
              ) : (
                <TagButton label="Set" accessibilityLabel="Set the expiry date" onPress={chooseDate} />
              )}
            </FieldRow>
            {expiryEnabled && iosPickerOpen ? (
              <DateTimePicker
                value={expiryDate}
                mode="date"
                display="inline"
                onChange={onIosDate}
                themeVariant={isDark ? "dark" : "light"}
              />
            ) : null}
          </GroupCard>

          <GroupCard style={styles.section}>
            <Disclosure
              label="More"
              detail={moreOpen ? "" : moreSet.join(" · ")}
              open={moreOpen}
              onPress={() => setMoreOpen((prev) => !prev)}
            />
            {moreOpen ? (
              <>
            <SwitchField
              label="Buy when low"
              value={recurring}
              onValueChange={setRecurring}
            />
            {recurring ? (
              <FieldRow label="Down to">
                <QuantityControl
                  value={restockUnits}
                  onChange={setRestockUnits}
                  min={0}
                  max={999}
                  label="Down to"
                  {...STEPPER}
                />
              </FieldRow>
            ) : null}
            {recurring && openedEnabled ? (
              <SwitchField
                label="Watch the open one"
                value={watchOpen}
                onValueChange={setWatchOpen}
              />
            ) : null}
            {recurring && openedEnabled && watchOpen ? (
              <>
                <FieldRow label="Open one at">
                  <QuantityControl
                    value={restockPercent}
                    onChange={setRestockPercent}
                    min={0}
                    max={90}
                    step={OPENED_STEP}
                    unitLabel="%"
                    label="Open one at"
                    {...STEPPER}
                  />
                </FieldRow>
                <Hairline />
                <View style={styles.matchRow}>
                  <Segmented
                    options={MATCH_OPTIONS}
                    value={restockMatch}
                    onChange={setRestockMatch}
                  />
                </View>
              </>
            ) : null}
            <SwitchField label="Track in %" value={openedEnabled} onValueChange={setOpenedEnabled} />
            {openedEnabled ? (
              <FieldRow label="Open one">
                <QuantityControl
                  value={openedPercent}
                  onChange={setOpenedPercent}
                  min={0}
                  max={100}
                  step={OPENED_STEP}
                  unitLabel="%"
                  label="Open one"
                  {...STEPPER}
                />
              </FieldRow>
            ) : null}
            <FieldRow label="Days once open">
              <QuantityControl
                value={keepsOpenDays}
                onChange={setKeepsOpenDays}
                min={0}
                max={MAX_OPEN_DAYS}
                label="Days it keeps once open"
                {...STEPPER}
              />
            </FieldRow>
            <Hairline />
            <TextInput
              style={styles.noteInput}
              value={note}
              onChangeText={setNote}
              onFocus={() => {
                noteFocused.current = true;
                showNote();
              }}
              onBlur={() => {
                noteFocused.current = false;
              }}
              onContentSizeChange={() => {
                if (noteFocused.current) {
                  showNote();
                }
              }}
              multiline
              placeholder="Note"
              placeholderTextColor={colors.textSecondary}
              textAlignVertical="top"
              accessibilityLabel="Note"
            />
              </>
            ) : null}
          </GroupCard>

          {mode === "edit" && history.length > 0 ? (
            <GroupCard style={styles.section}>
              <Disclosure
                label="History"
                detail={historyOpen ? "" : historyTime(history[0].date)}
                open={historyOpen}
                onPress={() => setHistoryOpen((prev) => !prev)}
              />
              {historyOpen
                ? history.map((entry, index) => (
                    <GroupRow
                      key={`${entry.date}-${index}`}
                      title={entry.action}
                      subtitle={historyTime(entry.date)}
                    />
                  ))
                : null}
            </GroupCard>
          ) : null}

          {mode === "edit" && onCopy ? (
            <OutlinePill
              label="Copy item"
              icon="content-copy"
              onPress={onCopy}
              style={styles.copy}
            />
          ) : null}
          {mode === "edit" && onDelete ? (
            <OutlinePill
              label="Delete item"
              icon="trash-can-outline"
              danger
              onPress={confirmDelete}
              style={styles.delete}
            />
          ) : null}
          <View style={styles.bottomSpacer} />
        </ScrollView>
      </KeyboardAvoidingView>

      <ChoiceSheet
        visible={photoSheet}
        title="Photo"
        options={photoOptions}
        onClose={() => setPhotoSheet(false)}
      />
    </SafeAreaView>
  );
}

// A card's first line that opens the rest of it, with what's inside in a few words.
function Disclosure({ label, detail, open, onPress }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <TouchableOpacity
      activeOpacity={0.6}
      onPress={onPress}
      style={styles.disclosure}
      accessibilityRole="button"
      accessibilityLabel={detail ? `${label}, ${detail}` : label}
      accessibilityState={{ expanded: open }}
    >
      <Text style={styles.disclosureLabel}>{label}</Text>
      <Text style={styles.disclosureDetail} numberOfLines={1}>
        {detail}
      </Text>
      <MaterialCommunityIcons
        name={open ? "chevron-up" : "chevron-down"}
        size={22}
        color={colors.textSecondary}
      />
    </TouchableOpacity>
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
    card: {
      backgroundColor: colors.surface,
      borderRadius: RADIUS.card,
      borderWidth: 1,
      borderColor: colors.border,
      overflow: "hidden",
    },
    cardFocused: {
      borderColor: colors.accent,
    },
    section: {
      marginTop: 14,
    },
    between: {
      width: 10,
    },
    countRow: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      minHeight: 58,
      paddingHorizontal: 16,
      paddingVertical: 8,
    },
    choices: {
      paddingHorizontal: 16,
      paddingBottom: 16,
    },
    disclosure: {
      flexDirection: "row",
      alignItems: "center",
      minHeight: 58,
      paddingLeft: 16,
      paddingRight: 14,
    },
    disclosureLabel: {
      ...TYPE.body,
      color: colors.textPrimary,
    },
    disclosureDetail: {
      ...TYPE.bodySmall,
      flex: 1,
      marginLeft: 16,
      marginRight: 6,
      textAlign: "right",
      color: colors.textSecondary,
    },
    nameRow: {
      flexDirection: "row",
      alignItems: "center",
    },
    photoWrap: {
      margin: 12,
      marginRight: 4,
    },
    photoTile: {
      width: 68,
      height: 68,
      borderRadius: RADIUS.tile,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: "center",
      justifyContent: "center",
      overflow: "hidden",
    },
    photo: {
      width: "100%",
      height: "100%",
    },
    photoBadge: {
      position: "absolute",
      right: -5,
      bottom: -5,
      width: 24,
      height: 24,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      alignItems: "center",
      justifyContent: "center",
    },
    nameInput: {
      flex: 1,
      // A browser's box is otherwise as wide as it likes, and pushes the card along.
      minWidth: 0,
      ...TYPE.title,
      fontSize: 20,
      minHeight: 58,
      paddingHorizontal: 16,
      paddingTop: 16,
      paddingBottom: 14,
      color: colors.textPrimary,
      textAlignVertical: "center",
    },
    suggestion: {
      flexDirection: "row",
      alignItems: "center",
      minHeight: 56,
      paddingHorizontal: 16,
      paddingVertical: 8,
    },
    suggestionIcon: {
      marginRight: 12,
    },
    suggestionName: {
      ...TYPE.body,
      fontWeight: "600",
      color: colors.textPrimary,
    },
    suggestionWhere: {
      ...TYPE.caption,
      color: colors.textSecondary,
      marginTop: 2,
      marginRight: 12,
    },
    chips: {
      flexDirection: "row",
      flexWrap: "wrap",
      marginTop: 14,
      gap: 8,
    },
    unitChips: {
      marginTop: 0,
      paddingHorizontal: 16,
      paddingBottom: 14,
    },
    chip: {
      flexDirection: "row",
      alignItems: "center",
      height: 36,
      paddingHorizontal: 12,
      borderRadius: RADIUS.pill,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      gap: 6,
    },
    chipDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
    },
    chipNew: {
      borderStyle: "dashed",
      borderColor: colors.outline,
    },
    chipText: {
      ...TYPE.bodySmall,
      color: colors.textPrimary,
    },
    chipTextActive: {
      fontWeight: "600",
    },
    unitChipActive: {
      backgroundColor: colors.accentLight,
      borderColor: colors.accent,
    },
    newCategory: {
      flexDirection: "row",
      alignItems: "center",
      marginTop: 12,
    },
    newCategoryInput: {
      ...TYPE.body,
      flex: 1,
      height: 42,
      backgroundColor: colors.surfaceAlt,
      borderRadius: RADIUS.button,
      paddingHorizontal: 14,
      color: colors.textPrimary,
    },
    matchRow: {
      paddingHorizontal: 16,
      paddingVertical: 12,
    },
    noteInput: {
      ...TYPE.body,
      minHeight: 96,
      paddingHorizontal: 16,
      paddingTop: 14,
      paddingBottom: 14,
      color: colors.textPrimary,
    },
    copy: {
      marginTop: 32,
    },
    delete: {
      marginTop: 12,
    },
    bottomSpacer: {
      height: 40,
    },
  });
