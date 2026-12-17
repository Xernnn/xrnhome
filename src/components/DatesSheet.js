// After Done on the shopping list: everything just bought that keeps an expiry
// date and lost it with the old stock, in one sheet, each with its date button,
// instead of finding them one by one. Back, a tap outside and Done close it.
import React, { Fragment, useMemo } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, View } from "react-native";

import { Text } from "./Text";
import { GroupCard, Hairline, ItemThumb, OutlinePill, TagButton, ValuePill } from "./ui";
import { useInventory } from "../context/InventoryContext";
import { useTheme } from "../context/ThemeContext";
import { pickDate } from "../utils/datePicker";
import { haptics } from "../utils/haptics";
import { RADIUS, SPACING, TYPE, formatExpiryDate, hexToRgba } from "../utils/constants";

export default function DatesSheet({ ids, onClose }) {
  const { items, updateItem } = useInventory();
  const { colors, pictures } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);

  // As they are now, so a date set here shows at once; one deleted meanwhile goes.
  const list = useMemo(
    () => (ids || []).map((id) => items.find((item) => item.id === id)).filter(Boolean),
    [ids, items]
  );

  // Nothing may be awaited before pickDate: the browser opens its popup only
  // during the click.
  const setDate = (item) => {
    pickDate(item.expiryDate ? new Date(item.expiryDate) : new Date()).then((picked) => {
      if (picked) {
        haptics.light();
        updateItem(item.id, { expiryDate: picked.toISOString() }, { action: "Set the expiry date" });
      }
    });
  };

  return (
    <Modal
      visible={list.length > 0}
      transparent
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <Pressable
        style={[styles.scrim, { backgroundColor: hexToRgba(colors.shadow, 0.45) }]}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="Close"
      >
        <Pressable style={styles.sheet}>
          <Text style={styles.title}>Expiry dates</Text>
          <ScrollView style={styles.scroll} bounces={false}>
            <GroupCard>
              {list.map((item, index) => (
                <Fragment key={item.id}>
                  {index > 0 ? <Hairline inset={pictures ? 64 : 14} /> : null}
                  <View style={styles.row}>
                    {pictures ? (
                      <ItemThumb item={item} size={36} radius={10} iconSize={18} />
                    ) : null}
                    <Text style={[styles.name, !pictures && styles.nameAlone]} numberOfLines={1}>
                      {item.name}
                    </Text>
                    {item.expiryDate ? (
                      <ValuePill
                        icon="calendar"
                        label={formatExpiryDate(item.expiryDate)}
                        onPress={() => setDate(item)}
                        accessibilityLabel={`${item.name}, expires ${formatExpiryDate(
                          item.expiryDate
                        )}. Change the date`}
                      />
                    ) : (
                      <TagButton
                        label="Set date"
                        onPress={() => setDate(item)}
                        accessibilityLabel={`Set the expiry date of ${item.name}`}
                      />
                    )}
                  </View>
                </Fragment>
              ))}
            </GroupCard>
          </ScrollView>
          <OutlinePill label="Done" onPress={onClose} style={styles.done} />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const createStyles = (colors) =>
  StyleSheet.create({
    scrim: {
      flex: 1,
      justifyContent: "flex-end",
    },
    sheet: {
      backgroundColor: colors.background,
      borderTopLeftRadius: RADIUS.card,
      borderTopRightRadius: RADIUS.card,
      padding: SPACING.screen,
      paddingBottom: 48,
      maxHeight: "80%",
      // A phone's width in the laptop's window too.
      width: "100%",
      maxWidth: 560,
      alignSelf: "center",
    },
    title: {
      ...TYPE.question,
      color: colors.textSecondary,
      marginLeft: 4,
      marginBottom: 12,
    },
    scroll: {
      flexGrow: 0,
    },
    row: {
      flexDirection: "row",
      alignItems: "center",
      minHeight: 60,
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    name: {
      ...TYPE.body,
      flex: 1,
      marginLeft: 14,
      marginRight: 8,
      color: colors.textPrimary,
    },
    nameAlone: {
      marginLeft: 0,
    },
    done: {
      marginTop: 12,
    },
  });
