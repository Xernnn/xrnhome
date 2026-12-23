// One item: on the phone a sheet over the page it was opened from, only as tall as
// what's in it, closed by a drag down, a tap above it or Back (the slide and the
// drag are the stack's, see SHEET in App.js). In the laptop's side panel (`page`)
// it fills the panel instead.
import React, { useEffect, useMemo, useState } from "react";
import {
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import EmptyState from "../components/EmptyState";
import ItemPanel from "../components/ItemPanel";
import { RoundIconButton, TopBar } from "../components/ui";
import { useInventory } from "../context/InventoryContext";
import { useTheme } from "../context/ThemeContext";
import { RADIUS, SPACING } from "../utils/constants";

// The most of the window a sheet takes, so the page under it still shows.
const MOST = 0.88;

export default function ItemDetailScreen({ navigation, route, page = false }) {
  const { itemId } = route.params || {};
  const { getItemById } = useInventory();
  const { colors } = useTheme();
  const styles = useMemo(() => createStyles(colors), [colors]);
  const { height } = useWindowDimensions();
  const { bottom } = useSafeAreaInsets();
  const item = getItemById(itemId);
  const close = () => navigation.goBack();

  // Taller than its room (a large font, a long note), what's in it scrolls, and
  // a drag down is that scrolling rather than closing the sheet.
  // It gets shorter only when the item runs out: any other line that goes (the
  // date of the open one, once it's finished) would move every button away from
  // under the finger.
  const ranOut = !item || !(item.quantity > 0);
  const [content, setContent] = useState(0);
  const most = height * MOST - bottom;
  const scrolls = content > most;
  useEffect(() => {
    if (!page) {
      navigation.setOptions?.({ gestureEnabled: !scrolls });
    }
  }, [navigation, page, scrolls]);

  const inside = item ? (
    <ItemPanel
      key={item.id}
      item={item}
      onEdit={(params) => navigation.navigate("EditItem", { itemId: item.id, ...params })}
    />
  ) : (
    <EmptyState icon="alert-circle-outline" title="Item not found" />
  );

  if (page) {
    return (
      <SafeAreaView style={styles.page} edges={["top"]}>
        <TopBar left={<RoundIconButton icon="arrow-left" label="Back" onPress={close} />} />
        <ScrollView
          style={styles.flex}
          contentContainerStyle={styles.pageContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {inside}
        </ScrollView>
      </SafeAreaView>
    );
  }

  return (
    <KeyboardAvoidingView style={styles.flex} behavior="padding">
      <Pressable
        style={styles.flex}
        onPress={close}
        accessibilityRole="button"
        accessibilityLabel="Close"
      />
      <View style={styles.sheet} accessibilityViewIsModal>
        <View style={styles.handle} />
        <ScrollView
          style={[styles.scroll, { maxHeight: most }]}
          contentContainerStyle={[styles.sheetContent, {
            paddingBottom: bottom + SPACING.screen,
            minHeight: ranOut ? 0 : Math.min(content, most),
          }]}
          onContentSizeChange={(_, tall) => setContent((before) => (ranOut ? tall : Math.max(before, tall)))}
          scrollEnabled={scrolls}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          bounces={false}
        >
          {inside}
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  );
}

const createStyles = (colors) =>
  StyleSheet.create({
    flex: {
      flex: 1,
    },
    page: {
      flex: 1,
      backgroundColor: colors.background,
    },
    pageContent: {
      paddingHorizontal: SPACING.screen,
      paddingTop: 4,
      paddingBottom: 32,
    },
    sheet: {
      width: "100%",
      maxWidth: 560,
      alignSelf: "center",
      backgroundColor: colors.background,
      borderTopLeftRadius: RADIUS.card + 4,
      borderTopRightRadius: RADIUS.card + 4,
    },
    handle: {
      width: 36,
      height: 4,
      borderRadius: 2,
      alignSelf: "center",
      marginTop: 10,
      marginBottom: 14,
      backgroundColor: colors.outline,
    },
    scroll: {
      flexGrow: 0,
    },
    sheetContent: {
      paddingHorizontal: SPACING.screen,
    },
  });
