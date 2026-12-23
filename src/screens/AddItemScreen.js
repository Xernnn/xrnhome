import React, { useState } from "react";

import { useInventory } from "../context/InventoryContext";
import ItemForm from "../components/ItemForm";
import { copyImage, persistImage } from "../utils/images";
import { haptics } from "../utils/haptics";
import { DEFAULT_ROOM, QUANTITY_UNITS, isTrackingOpened } from "../utils/constants";

// What a copy starts with: what kind of thing it is, not what's in the house. Its
// name is there to add to ("Shampoo" to "Shampoo 1 L"), and one of it is new.
const copied = (item) => ({
  name: item.name,
  room: item.room,
  category: item.category,
  imageUri: item.imageUri,
  quantity: 1,
  unit: item.unit,
  openedPercent: isTrackingOpened(item) ? 100 : null,
  keepsOpenDays: item.keepsOpenDays,
  recurring: item.recurring,
  restockUnits: item.restockUnits,
  restockPercent: item.restockPercent,
  restockMatch: item.restockMatch,
});

export default function AddItemScreen({ navigation, route }) {
  const { addItem, getItemById } = useInventory();
  // Copy item, on the Edit form. Read once, as Edit reads its own.
  const [original] = useState(() =>
    route.params?.copyOf ? getItemById(route.params.copyOf) : null
  );
  const initial = original ? copied(original) : {
    name: route.params?.name || "",
    room: route.params?.room || DEFAULT_ROOM,
    category: route.params?.category || "Other",
    quantity: route.params?.quantity ?? 1,
    unit: route.params?.unit || QUANTITY_UNITS[0],
    expiryDate: route.params?.expiryDate || null,
    openedPercent: null,
    recurring: false,
  };

  const save = async (values) => {
    const same = !!original && values.imageUri === original.imageUri;
    const imageUri = await (same ? copyImage : persistImage)(values.imageUri);
    addItem({ ...values, imageUri }, { announce: true });
    haptics.success();
    if (original) {
      // Back is the page of the one it was copied from; the new one is on its room's.
      navigation.popToTop();
    } else {
      navigation.goBack();
    }
  };

  return (
    <ItemForm
      mode="add"
      initial={initial}
      navigation={navigation}
      onSave={save}
      onCancel={() => navigation.goBack()}
      onOpenExisting={(item) =>
        navigation.replace("ItemDetail", { itemId: item.id })
      }
    />
  );
}
