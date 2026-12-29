// Everything about one item, each thing once: its picture and name; how many there
// are between a − and a + (tap the number to type it); what's left of the open one
// on a bar to drag; then Bought, the shopping list and Opened; then its dates and
// note. The phone shows it in a sheet over the page it was opened from and the
// laptop in its side panel (screens/ItemDetailScreen.js). The rest is under Edit.
import React, { useMemo, useState } from "react";
import { Image, Modal, Platform, Pressable, StyleSheet, TouchableOpacity, View } from "react-native";
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";

import { Text, TextInput } from "./Text";
import LevelBar from "./LevelBar";
import { Stepper } from "./QuantityControl";
import { BarButton, Card, GroupCard, Hairline, ItemThumb, Pop, RoundIconButton, TagButton } from "./ui";
import { useInventory } from "../context/InventoryContext";
import { useSoonDays } from "../context/SoonDaysContext";
import { useTheme } from "../context/ThemeContext";
import { pickDate } from "../utils/datePicker";
import { haptics } from "../utils/haptics";
import { lastBought } from "../utils/inventoryLogic";
import {
  FIRST_OPEN_DAYS,
  MAX_OPEN_DAYS,
  MAX_QUANTITY,
  RADIUS,
  TYPE,
  categoryColor,
  getCategoryMeta,
  getExpiryColor,
  getExpiryLabel,
  getExpiryStatus,
  isOnBuyList,
  isTrackingOpened,
  needsExpiryDate,
  openUseBy,
  openedText,
  shortDate,
  unitFor,
} from "../utils/constants";

// One of the actions under the count: a picture over a word, green while it's on.
function ActionTile({ icon, label, on = false, onPress, accessibilityLabel }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const color = on ? colors.onAccentLight : colors.textPrimary;
  return (
    <TouchableOpacity
      activeOpacity={0.7}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || label}
      accessibilityState={{ selected: on }}
      style={[styles.tile, on && styles.tileOn]}
    >
      <MaterialCommunityIcons name={icon} size={24} color={color} />
      <Text style={[styles.tileLabel, { color }]} numberOfLines={1} maxFontSizeMultiplier={1.2}>
        {label}
      </Text>
    </TouchableOpacity>
  );
}

// A line of the last card: a picture, a title with a line under it, and a control.
function InfoRow({ icon, title, color, subtitle, onPress, label, first, children }) {
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  return (
    <>
      {first ? null : <Hairline inset={54} />}
      <View style={styles.infoRow}>
        <TouchableOpacity
          activeOpacity={0.6}
          disabled={!onPress}
          onPress={onPress}
          accessibilityRole={onPress ? "button" : undefined}
          accessibilityLabel={label}
          style={styles.infoMain}
        >
          <MaterialCommunityIcons name={icon} size={22} color={colors.textSecondary} />
          <View style={styles.infoText}>
            <Text style={[styles.infoTitle, color && { color, fontWeight: "600" }]} numberOfLines={3}>
              {title}
            </Text>
            {subtitle ? <Text style={styles.infoSubtitle}>{subtitle}</Text> : null}
          </View>
        </TouchableOpacity>
        {children}
      </View>
    </>
  );
}

// The browser doesn't pick out the text of a box that has the focus from the start.
const selectAll = (box) => {
  if (Platform.OS === "web") {
    box?.select?.();
  }
};

export default function ItemPanel({ item, onEdit }) {
  const { updateItem, stepItem, setLevel, setCount, buyItem, toggleOnList } = useInventory();
  const { colors, isDark, pictures } = useTheme();
  const soonDays = useSoonDays();
  const styles = useMemo(() => createStyles(colors), [colors]);

  const [typed, setTyped] = useState(null); // the count while it's typed
  const [buying, setBuying] = useState(null); // how many, while Bought is open
  const [sliding, setSliding] = useState(null); // where the bar is under a finger
  const [photoOpen, setPhotoOpen] = useState(false);

  const color = categoryColor(getCategoryMeta(item.category), isDark);
  const out = item.quantity <= 0;
  const tracking = isTrackingOpened(item) && !out;
  const onList = isOnBuyList(item);
  const opened = !out && !!item.openedAt;
  const level = sliding === null ? item.openedPercent : sliding;
  // The printed date and the open one's are two lines, each with its own colour.
  const printed = { ...item, openedAt: null };
  const openOnly = { ...item, expiryDate: null };

  const step = (dir) => {
    haptics.light();
    stepItem(item.id, dir, { whole: true });
  };

  const finishTyping = () => {
    if (typed !== null && typed !== "") {
      setCount(item.id, Math.min(MAX_QUANTITY, parseInt(typed, 10)));
    }
    setTyped(null);
  };

  const buy = () => {
    haptics.success();
    buyItem(item.id, buying);
    setBuying(null);
  };

  // Nothing may be awaited before pickDate: the browser opens its popup only
  // during the click.
  const setDate = () => {
    pickDate(item.expiryDate ? new Date(item.expiryDate) : new Date()).then((picked) => {
      if (picked) {
        haptics.light();
        updateItem(item.id, { expiryDate: picked.toISOString() }, { action: "Set the expiry date" });
      }
    });
  };

  const clearDate = () => {
    haptics.light();
    updateItem(
      item.id,
      { expiryDate: null, expiryWanted: false },
      { action: "Removed the expiry date" },
      `No expiry date on ${item.name}`
    );
  };

  const toggleOpened = () => {
    haptics.light();
    if (opened) {
      updateItem(item.id, { openedAt: null }, { action: "Not open after all" });
      return;
    }
    updateItem(
      item.id,
      {
        openedAt: new Date().toISOString(),
        keepsOpenDays: item.keepsOpenDays || FIRST_OPEN_DAYS,
      },
      { action: "Opened one" }
    );
  };

  const keepFor = (days) => {
    haptics.selection();
    updateItem(item.id, { keepsOpenDays: Math.max(1, Math.min(MAX_OPEN_DAYS, days)) });
  };

  const dateMissing = needsExpiryDate(item);
  // What's in the house and eaten is opened; a lamp isn't, unless it was once.
  const canOpen = !out && (item.room === "food" || item.keepsOpenDays > 0 || opened);

  return (
    <View>
      <View style={styles.header}>
        {pictures ? (
          <TouchableOpacity
            activeOpacity={0.8}
            disabled={!item.imageUri}
            onPress={() => setPhotoOpen(true)}
            accessibilityRole={item.imageUri ? "button" : undefined}
            accessibilityLabel={item.imageUri ? "See the photo" : undefined}
            style={styles.thumb}
          >
            <ItemThumb item={item} size={64} radius={RADIUS.tile} iconSize={32} />
          </TouchableOpacity>
        ) : null}
        <View style={styles.headerText}>
          <Text style={styles.name} numberOfLines={3}>
            {item.name}
          </Text>
          <View style={styles.whereRow}>
            {pictures ? null : <View style={[styles.whereDot, { backgroundColor: color }]} />}
            <Text style={styles.where}>{item.category}</Text>
          </View>
        </View>
        <RoundIconButton icon="pencil-outline" label="Edit" outlined size={44} onPress={() => onEdit()} />
      </View>

      <Card padding={0} style={styles.stock}>
        <Stepper
          size={54}
          onMinus={() => step(-1)}
          onPlus={() => step(1)}
          minusDisabled={out}
          minusLabel="Use one"
          plusLabel="Add one"
          style={styles.stepper}
        >
          {typed === null ? (
            <TouchableOpacity
              activeOpacity={0.6}
              onPress={() => setTyped(String(item.quantity))}
              accessibilityRole="button"
              accessibilityLabel={`${item.quantity} ${unitFor(item.quantity, item.unit)}. Type the count`}
              style={styles.amount}
            >
              <Pop value={item.quantity}>
                <Text
                  style={[styles.count, out && { color: colors.textSecondary }]}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  maxFontSizeMultiplier={1.2}
                >
                  {item.quantity}
                </Text>
              </Pop>
              <Text style={styles.unit}>{unitFor(item.quantity, item.unit)}</Text>
            </TouchableOpacity>
          ) : (
            <View style={styles.amount}>
              <TextInput
                style={[styles.count, styles.countInput]}
                value={typed}
                onChangeText={(text) => setTyped(text.replace(/[^0-9]/g, "").slice(0, 7))}
                // Picked out whole, so the first digit replaces it.
                ref={selectAll}
                selectTextOnFocus
                keyboardType="number-pad"
                returnKeyType="done"
                autoFocus
                onSubmitEditing={finishTyping}
                onBlur={finishTyping}
                accessibilityLabel={`How many ${item.unit}`}
              />
              <Text style={styles.unit}>{unitFor(item.quantity, item.unit)}</Text>
            </View>
          )}
        </Stepper>

        {tracking ? (
          <View style={styles.level}>
            <View style={styles.levelRow}>
              <Text style={styles.levelLabel}>Open one</Text>
              <Text style={styles.levelValue}>{level > 0 ? `${level}%` : "Finished"}</Text>
              <TagButton
                label="Finished"
                accessibilityLabel="The open one is finished"
                onPress={() => {
                  haptics.light();
                  setLevel(item.id, 0);
                }}
              />
            </View>
            <LevelBar
              value={item.openedPercent}
              color={color}
              onSlide={setSliding}
              onChange={(percent) => setLevel(item.id, percent)}
            />
          </View>
        ) : null}
      </Card>

      {buying === null ? (
        <View style={styles.tiles}>
          <ActionTile
            icon="basket-plus-outline"
            label="Bought"
            onPress={() => setBuying(lastBought(item))}
          />
          <ActionTile
            icon={onList ? "cart-check" : "cart-plus"}
            label={onList ? "On the list" : "To buy"}
            on={onList}
            onPress={() => {
              haptics.light();
              toggleOnList(item.id);
            }}
            accessibilityLabel={onList ? "On the shopping list. Take it off" : "Put on the shopping list"}
          />
          {canOpen ? (
            <ActionTile
              icon={opened ? "package-variant" : "package-variant-closed"}
              label="Opened"
              on={opened}
              onPress={toggleOpened}
              accessibilityLabel={opened ? `${openedText(item)}. Not open after all` : "Opened one"}
            />
          ) : null}
        </View>
      ) : (
        <View style={styles.buying}>
          <RoundIconButton icon="close" label="Don't add" size={36} onPress={() => setBuying(null)} />
          <Stepper
            size={40}
            valueWidth={64}
            repeat
            onMinus={() => setBuying((n) => Math.max(1, n - 1))}
            onPlus={() => setBuying((n) => Math.min(MAX_QUANTITY, n + 1))}
            minusDisabled={buying <= 1}
            minusLabel="One fewer"
            plusLabel="One more"
          >
            <Text style={styles.buyingCount}>{buying}</Text>
          </Stepper>
          <BarButton label="Add" onPress={buy} />
        </View>
      )}

      {out && !item.note ? null : (
        <GroupCard style={styles.info}>
          {opened ? (
            <InfoRow
              first
              icon="package-variant"
              title={openedText(item)}
              color={
                getExpiryStatus(openOnly, soonDays) === "fresh"
                  ? undefined
                  : getExpiryColor(getExpiryStatus(openOnly, soonDays), colors)
              }
              subtitle={openUseBy(item) ? `Use by ${shortDate(openUseBy(item))}` : undefined}
            >
              <Stepper
                size={32}
                valueWidth={38}
                repeat
                onMinus={() => keepFor((item.keepsOpenDays || FIRST_OPEN_DAYS) - 1)}
                onPlus={() => keepFor((item.keepsOpenDays || 0) + 1)}
                minusDisabled={item.keepsOpenDays <= 1}
                minusLabel="Keeps a day less"
                plusLabel="Keeps a day longer"
              >
                <Text style={styles.days}>{item.keepsOpenDays}</Text>
                <Text style={styles.daysUnit}>{item.keepsOpenDays === 1 ? "day" : "days"}</Text>
              </Stepper>
            </InfoRow>
          ) : null}
          {out ? null : (
            <InfoRow
              first={!opened}
              icon={dateMissing ? "calendar-alert" : "calendar-blank-outline"}
              title={item.expiryDate ? getExpiryLabel(printed) : dateMissing ? "New expiry date" : "Expiry date"}
              color={
                dateMissing
                  ? colors.warning
                  : getExpiryStatus(printed, soonDays) === "fresh" || !item.expiryDate
                  ? undefined
                  : getExpiryColor(getExpiryStatus(printed, soonDays), colors)
              }
              subtitle={item.expiryDate ? shortDate(item.expiryDate) : undefined}
              onPress={setDate}
              label={
                item.expiryDate
                  ? `${getExpiryLabel(printed)}, ${shortDate(item.expiryDate)}. Change the date`
                  : "Set the expiry date"
              }
            >
              {item.expiryDate ? (
                <RoundIconButton icon="close" label="Remove the date" size={32} onPress={clearDate} />
              ) : (
                <TagButton label="Set" accessibilityLabel="Set the expiry date" onPress={setDate} />
              )}
            </InfoRow>
          )}
          {item.note ? (
            <InfoRow
              first={out}
              icon="text"
              title={item.note}
              onPress={() => onEdit({ more: true })}
              label={`Note: ${item.note}. Edit`}
            />
          ) : null}
        </GroupCard>
      )}

      <Modal
        visible={photoOpen}
        transparent
        animationType="fade"
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={() => setPhotoOpen(false)}
      >
        <Pressable
          style={styles.photoPage}
          onPress={() => setPhotoOpen(false)}
          accessibilityRole="button"
          accessibilityLabel="Close the photo"
        >
          <Image source={{ uri: item.imageUri || undefined }} style={styles.photo} resizeMode="contain" />
        </Pressable>
      </Modal>
    </View>
  );
}

const createStyles = (colors) =>
  StyleSheet.create({
    header: {
      flexDirection: "row",
      alignItems: "center",
    },
    thumb: {
      marginRight: 16,
    },
    headerText: {
      flex: 1,
      marginRight: 12,
    },
    name: {
      ...TYPE.bigName,
      lineHeight: 29,
      color: colors.textPrimary,
    },
    whereRow: {
      flexDirection: "row",
      alignItems: "center",
      marginTop: 2,
    },
    whereDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      marginTop: 2,
      marginRight: 7,
    },
    where: {
      ...TYPE.bodySmall,
      color: colors.textSecondary,
    },
    stock: {
      marginTop: 18,
    },
    stepper: {
      paddingHorizontal: 20,
      paddingVertical: 16,
    },
    amount: {
      alignSelf: "stretch",
      alignItems: "center",
    },
    count: {
      ...TYPE.figure,
      fontSize: 46,
      lineHeight: 54,
      textAlign: "center",
      color: colors.textPrimary,
    },
    countInput: {
      minWidth: 120,
      height: 54,
      padding: 0,
    },
    unit: {
      ...TYPE.bodySmall,
      color: colors.textSecondary,
    },
    level: {
      paddingHorizontal: 20,
      paddingBottom: 20,
    },
    levelRow: {
      flexDirection: "row",
      alignItems: "center",
      marginBottom: 10,
    },
    levelLabel: {
      ...TYPE.body,
      color: colors.textPrimary,
    },
    levelValue: {
      ...TYPE.figure,
      flex: 1,
      fontSize: 17,
      marginLeft: 10,
      color: colors.textPrimary,
    },
    tiles: {
      flexDirection: "row",
      gap: 10,
      marginTop: 12,
    },
    tile: {
      flex: 1,
      height: 76,
      borderRadius: RADIUS.card,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
      alignItems: "center",
      justifyContent: "center",
      gap: 5,
    },
    tileOn: {
      backgroundColor: colors.accentLight,
      borderColor: colors.accentLight,
    },
    tileLabel: {
      fontSize: 13,
      fontWeight: "600",
    },
    buying: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      height: 76,
      marginTop: 12,
      paddingHorizontal: 20,
      borderRadius: RADIUS.card,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.surface,
    },
    buyingCount: {
      ...TYPE.figure,
      fontSize: 24,
      textAlign: "center",
      color: colors.textPrimary,
    },
    info: {
      marginTop: 12,
    },
    infoRow: {
      flexDirection: "row",
      alignItems: "center",
      minHeight: 62,
      paddingRight: 16,
    },
    infoMain: {
      flex: 1,
      flexDirection: "row",
      alignItems: "center",
      paddingLeft: 16,
      paddingVertical: 12,
    },
    infoText: {
      flex: 1,
      marginLeft: 14,
      marginRight: 6,
    },
    infoTitle: {
      ...TYPE.body,
      color: colors.textPrimary,
    },
    infoSubtitle: {
      ...TYPE.bodySmall,
      marginTop: 1,
      color: colors.textSecondary,
    },
    days: {
      ...TYPE.figure,
      fontSize: 16,
      textAlign: "center",
      color: colors.textPrimary,
    },
    daysUnit: {
      ...TYPE.caption,
      fontSize: 11,
      textAlign: "center",
      color: colors.textSecondary,
    },
    photoPage: {
      flex: 1,
      backgroundColor: "rgba(0, 0, 0, 0.92)",
      justifyContent: "center",
    },
    photo: {
      width: "100%",
      height: "80%",
    },
  });
