import React, { useMemo, useState } from "react";
import { Alert, StyleSheet } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { useInventory } from "../context/InventoryContext";
import { useTheme } from "../context/ThemeContext";
import ItemForm from "../components/ItemForm";
import EmptyState from "../components/EmptyState";
import { TextButton, TopBar } from "../components/ui";
import { persistImage, deleteImage } from "../utils/images";
import { haptics } from "../utils/haptics";
import { findDuplicate, formChanges } from "../utils/inventoryLogic";
import { countText } from "../utils/constants";

// Two records of one item can't stay apart: they'd be merged on the next launch
// with no word about it. So the question gets asked now. Merging adds the counts
// and keeps both notes.
const askToMerge = (edited, other) =>
  new Promise((resolve) => {
    Alert.alert(
      `Merge with the ${other.name} you have?`,
      `${other.category} · ${countText(other.quantity, other.unit)}`,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        { text: "Merge", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    );
  });

export default function EditItemScreen({ navigation, route }) {
  const { itemId, more } = route.params || {};
  const { items, getItemById, updateItem, deleteItem, mergeItems } = useInventory();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  // Read once: the form edits a copy, and a change made meanwhile (an undo, a
  // sync) mustn't reset what's been typed.
  const [existing] = useState(() => getItemById(itemId));

  if (!existing) {
    return (
      <SafeAreaView style={styles.safe} edges={["top"]}>
        <TopBar
          left={<TextButton label="Back" flush onPress={() => navigation.goBack()} />}
          title="Edit item"
        />
        <EmptyState
          icon="alert-circle-outline"
          title="Item not found"
        />
      </SafeAreaView>
    );
  }

  const save = async (values, changed, started) => {
    if (!changed) {
      navigation.goBack();
      return;
    }
    // Only what was changed here goes onto the item as it is now (formChanges).
    // Gone meanwhile (a sync took it away), there's nothing to save it onto; the
    // form stays, with what was typed.
    const current = getItemById(itemId);
    if (!current) {
      Alert.alert("Item not found");
      return false;
    }
    const changes = formChanges(started, values, current);
    const fields = { ...current, ...changes };

    const duplicate = findDuplicate(items, fields, itemId);
    if (duplicate && !(await askToMerge(fields, duplicate))) {
      return false;
    }
    const imageChanged = "imageUri" in changes;
    if (imageChanged) {
      changes.imageUri = await persistImage(changes.imageUri);
    }

    if (duplicate) {
      mergeItems(itemId, duplicate.id, changes);
      haptics.success();
      // Back to the item's page under the form, now the other item's. navigate()
      // would open another page on top and leave the form under it.
      navigation.popTo("ItemDetail", { itemId: duplicate.id });
      return;
    }

    updateItem(itemId, changes, { action: "Updated item details" });

    const previousImage = current.imageUri;
    if (imageChanged && previousImage && previousImage !== changes.imageUri) {
      deleteImage(previousImage);
    }
    haptics.success();
    navigation.goBack();
  };

  const remove = () => {
    haptics.warning();
    deleteItem(itemId);
    // Past the item's own page too, which would only say it's gone.
    navigation.popToTop();
  };

  return (
    <ItemForm
      mode="edit"
      initial={existing}
      navigation={navigation}
      onSave={save}
      onCancel={() => navigation.goBack()}
      onCopy={() => navigation.replace("AddItem", { copyOf: itemId })}
      onDelete={remove}
      startMore={!!more}
    />
  );
}

const createStyles = (colors) =>
  StyleSheet.create({
    safe: {
      flex: 1,
      backgroundColor: colors.background,
    },
  });
