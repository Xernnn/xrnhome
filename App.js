import "react-native-gesture-handler";
import React, { useEffect, useMemo, useState } from "react";
import { Alert, Platform, View, StyleSheet, useWindowDimensions } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";
import {
  NavigationContainer,
  DefaultTheme,
  DarkTheme,
  StackActions,
  useNavigationContainerRef,
} from "@react-navigation/native";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { createStackNavigator } from "@react-navigation/stack";
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import { ThemeProvider, useTheme } from "./src/context/ThemeContext";
import { InventoryProvider, useInventory } from "./src/context/InventoryContext";
import { RemindersProvider } from "./src/context/RemindersContext";
import { SyncProvider, useSync } from "./src/context/SyncContext";
import RoomScreen from "./src/screens/RoomScreen";
import ShoppingScreen from "./src/screens/ShoppingScreen";
import AddItemScreen from "./src/screens/AddItemScreen";
import ItemDetailScreen from "./src/screens/ItemDetailScreen";
import EditItemScreen from "./src/screens/EditItemScreen";
import SettingsScreen from "./src/screens/SettingsScreen";
import HomeServerScreen from "./src/screens/HomeServerScreen";
import CategoriesScreen from "./src/screens/CategoriesScreen";
import DataProblemScreen from "./src/screens/DataProblemScreen";
import ErrorBoundary from "./src/components/ErrorBoundary";
import OneTab from "./src/components/OneTab";
import UndoToast from "./src/components/UndoToast";
import WebDialogs, { installWebDialogs } from "./src/components/WebDialogs";
import DesktopApp from "./src/desktop/DesktopApp";
import { useItemLinks } from "./src/utils/itemLinks";
import { formPage } from "./src/utils/webPages";
import { sheetPage } from "./src/utils/sheetPage";
import { settingsBadge } from "./src/utils/tabBadge";
import {
  DESKTOP_WIDTH,
  FONT_FAMILY,
  PAGE_WIDTH,
  ROOMS,
  TYPE,
  getRoomMeta,
  itemCount,
} from "./src/utils/constants";

installWebDialogs();

// Kept up until the first frame is drawn, so the app never opens on a blank one.
SplashScreen.preventAutoHideAsync().catch(() => {});

const Stack = createStackNavigator();
const Tab = createBottomTabNavigator();

const FORM_PAGE = formPage();
const FORMS = ["AddItem", "EditItem"];

function SettingsStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false, ...FORM_PAGE }}>
      <Stack.Screen name="SettingsMain" component={SettingsScreen} />
      <Stack.Screen name="HomeServer" component={HomeServerScreen} />
      <Stack.Screen name="Categories" component={CategoriesScreen} />
    </Stack.Navigator>
  );
}

// In a browser the whole page keeps to a width and sits in the middle.
const PAGE =
  Platform.OS === "web"
    ? { width: "100%", maxWidth: PAGE_WIDTH, alignSelf: "center" }
    : undefined;

// Outline icons, filled when the tab is the one showing.
const TAB_ICONS = {
  ...Object.fromEntries(
    ROOMS.map((room) => [room.label, [room.icon, room.iconFilled]])
  ),
  Shopping: ["cart-outline", "cart"],
  Settings: ["cog-outline", "cog"],
};

// The tabs. What opens over them (an item's sheet, the forms) is in the stack
// around them (RootNavigation), so it covers the bar too.
function Tabs() {
  const { colors } = useTheme();
  const { update, server, status } = useSync();
  // A fixed tab bar height overrides React Navigation's own inset handling, so
  // the system navigation bar's height has to be added back by hand.
  const { bottom } = useSafeAreaInsets();

  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        sceneStyle: PAGE,
        // xrnrule's bar: on the card grey, a pill behind the picked tab's icon.
        tabBarActiveTintColor: colors.textPrimary,
        tabBarInactiveTintColor: colors.textSecondary,
        // No words: a tab's name is only read out.
        tabBarShowLabel: false,
        tabBarAccessibilityLabel: route.name,
        tabBarHideOnKeyboard: true,
        tabBarStyle: {
          backgroundColor: colors.tabBar,
          borderTopColor: colors.border,
          height: 60 + bottom,
          // Each tab adds 5 of its own all round.
          paddingBottom: 5 + bottom,
          paddingTop: 3,
        },
        // The pill has the bar's height; no width, so it and the update dot
        // are placed from the middle of the tab.
        tabBarIconStyle: { flex: 1, width: 0 },
        tabBarIcon: ({ color, focused }) => (
          <View
            style={[
              styles.tabPill,
              focused && { backgroundColor: colors.surfaceAlt },
            ]}
          >
            <MaterialCommunityIcons
              name={TAB_ICONS[route.name][focused ? 1 : 0]}
              size={24}
              color={color}
            />
          </View>
        ),
      })}
    >
      {ROOMS.map((room) => (
        <Tab.Screen
          key={room.key}
          name={room.label}
          component={RoomScreen}
          initialParams={{ room: room.key }}
        />
      ))}
      <Tab.Screen name="Shopping" component={ShoppingScreen} />
      <Tab.Screen
        name="Settings"
        component={SettingsStack}
        options={settingsBadge({ server, status, update }, colors)}
      />
    </Tab.Navigator>
  );
}

// The toast, above an item's sheet while one is up. Only this draws again as pages
// come and go.
function PlacedToast({ navigation }) {
  const [onSheet, setOnSheet] = useState(false);
  useEffect(
    () =>
      navigation.addListener("state", ({ data: { state } }) =>
        setOnSheet(state?.routes[state.index]?.name === "ItemDetail")
      ),
    [navigation]
  );
  return <UndoToast atTop={onSheet} />;
}

export function RootNavigation() {
  const { colors, isDark } = useTheme();
  const { server } = useSync();
  const { problem, items, clearProblem, getItemById } = useInventory();
  const { width } = useWindowDimensions();
  const onDesktop = Platform.OS === "web" && width >= DESKTOP_WIDTH;
  const navigation = useNavigationContainerRef();

  // A link to an item opens its sheet over its room, or over a form that's being
  // filled in, so Back leads there; one that isn't here opens the first room.
  const openLink = (id) => {
    if (!navigation.isReady()) {
      return; // the damaged list's page is up instead
    }
    const item = id && getItemById(id);
    if (item) {
      const { routes } = navigation.getRootState();
      if (!routes.some((route) => FORMS.includes(route.name))) {
        navigation.dispatch(StackActions.popTo("Tabs", { screen: getRoomMeta(item.room).label }));
      }
      navigation.dispatch(StackActions.push("ItemDetail", { itemId: item.id }));
    } else {
      navigation.dispatch(StackActions.popTo("Tabs", { screen: ROOMS[0].label }));
    }
    if (Platform.OS === "web") {
      // The same link works again, and a reload doesn't open it.
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    }
  };
  // The shopping list in front: a form with changes asks first, as Back does. Or the
  // form for a new item, unless a form is being filled in already.
  const openPlace = (place, text) => {
    if (!navigation.isReady()) {
      return;
    }
    if (place === "shopping") {
      navigation.dispatch(
        StackActions.popTo("Tabs", { screen: "Shopping", params: text ? { text } : undefined })
      );
    } else if (!navigation.getRootState().routes.some((route) => FORMS.includes(route.name))) {
      navigation.dispatch(StackActions.popToTop());
      navigation.dispatch(StackActions.push("AddItem"));
    }
  };
  useItemLinks(onDesktop ? null : openLink, onDesktop ? null : openPlace);

  // A damaged list on a phone with no server to ask: say so, once. With a server,
  // Settings → Home server asks which copy to keep.
  useEffect(() => {
    if (problem?.type === "recovered" && !server) {
      Alert.alert(
        "Your list was damaged",
        `${itemCount(items.length)} could be recovered. Check that nothing is missing.`,
        [{ text: "OK", onPress: clearProblem }]
      );
    }
    // Once per problem: `items` changes with every tap.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [problem, server, clearProblem]);

  // The same one until the colours change: a new one draws every page's frame and the
  // tab bar again, and this runs for each tap on an item and each look at the server.
  const navTheme = useMemo(() => {
    const base = isDark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      colors: {
        ...base.colors,
        primary: colors.accent,
        background: colors.background,
        card: colors.surface,
        text: colors.textPrimary,
        border: colors.border,
        notification: colors.accent,
      },
    };
  }, [colors, isDark]);

  if (problem?.type === "unreadable") {
    return <DataProblemScreen />;
  }

  if (onDesktop) {
    return <DesktopApp />;
  }

  return (
    <NavigationContainer ref={navigation} theme={navTheme}>
      <StatusBar style={isDark ? "light" : "dark"} />
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        <Stack.Screen name="Tabs" component={Tabs} />
        <Stack.Screen name="ItemDetail" component={ItemDetailScreen} options={sheetPage} />
        <Stack.Screen name="EditItem" component={EditItemScreen} options={FORM_PAGE} />
        <Stack.Screen
          name="AddItem"
          component={AddItemScreen}
          // The platform's own modal: the sheet up from the bottom.
          options={{ ...FORM_PAGE, presentation: "modal", animation: undefined }}
        />
      </Stack.Navigator>
      <PlacedToast navigation={navigation} />
    </NavigationContainer>
  );
}

// MiSans needs no loading: it's built into the Android app (app.json) and is a
// stylesheet's in the browser (src/desktop/fonts.css).
export default function App() {
  useEffect(() => {
    SplashScreen.hideAsync().catch(() => {});
  }, []);
  return (
    <ErrorBoundary>
      <SafeAreaProvider>
        <ThemeProvider>
          {/* One tab of the laptop version at a time: they share one browser's storage. */}
          <OneTab>
            <InventoryProvider>
              <RemindersProvider>
                <SyncProvider>
                  <RootNavigation />
                </SyncProvider>
              </RemindersProvider>
            </InventoryProvider>
          </OneTab>
          {Platform.OS === "web" ? <WebDialogs /> : null}
        </ThemeProvider>
      </SafeAreaProvider>
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  tabPill: {
    width: 58,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
});
