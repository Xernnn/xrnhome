import "react-native-gesture-handler";
import React, { useEffect } from "react";
import { Alert, Platform, View, StyleSheet, useWindowDimensions } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as SplashScreen from "expo-splash-screen";
import {
  NavigationContainer,
  DefaultTheme,
  DarkTheme,
  getFocusedRouteNameFromRoute,
  useNavigationContainerRef,
} from "@react-navigation/native";
import { createBottomTabNavigator } from "@react-navigation/bottom-tabs";
import { createStackNavigator } from "@react-navigation/stack";
import { MaterialCommunityIcons } from "@expo/vector-icons";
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

// Every tab is its own stack with the same pushed screens on top of its main one.
function TabStack({ mainName, mainComponent, mainParams }) {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen
        name={mainName}
        component={mainComponent}
        initialParams={mainParams}
      />
      <Stack.Screen
        name="ItemDetail"
        component={ItemDetailScreen}
        options={FORM_PAGE}
      />
      <Stack.Screen name="EditItem" component={EditItemScreen} options={FORM_PAGE} />
      <Stack.Screen
        name="AddItem"
        component={AddItemScreen}
        // The platform's own modal: the sheet up from the bottom.
        options={{ ...FORM_PAGE, presentation: "modal", animation: undefined }}
      />
    </Stack.Navigator>
  );
}

// A named function per room, created once. React Navigation warns about screen
// components whose function is called "component", as an object key would make it.
const makeRoomStack = (room) =>
  function RoomStack() {
    return (
      <TabStack
        mainName={`${room.label}Main`}
        mainComponent={RoomScreen}
        mainParams={{ room: room.key }}
      />
    );
  };

const ROOM_STACKS = ROOMS.map((room) => ({
  room,
  component: makeRoomStack(room),
}));

function ShoppingStack() {
  return <TabStack mainName="ShoppingMain" mainComponent={ShoppingScreen} />;
}

function SettingsStack() {
  return (
    <Stack.Navigator screenOptions={{ headerShown: false, ...FORM_PAGE }}>
      <Stack.Screen name="SettingsMain" component={SettingsScreen} />
      <Stack.Screen name="HomeServer" component={HomeServerScreen} />
      <Stack.Screen name="Categories" component={CategoriesScreen} />
    </Stack.Navigator>
  );
}

// Full-screen forms have their own Cancel and Save, and need the room.
const FORM_SCREENS = ["AddItem", "EditItem"];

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

export function RootNavigation() {
  const { colors, isDark } = useTheme();
  const { update, server, status } = useSync();
  const { problem, items, clearProblem, getItemById } = useInventory();
  // A fixed tab bar height overrides React Navigation's own inset handling, so
  // the system navigation bar's height has to be added back by hand.
  const { bottom } = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const onDesktop = Platform.OS === "web" && width >= DESKTOP_WIDTH;
  const navigation = useNavigationContainerRef();

  // A link to an item opens its page over what's open in its room's tab, so Back
  // leads there; one that isn't here opens the first room.
  const openLink = (id) => {
    if (!navigation.isReady()) {
      return; // the damaged list's page is up instead
    }
    const item = id && getItemById(id);
    if (item) {
      navigation.navigate(getRoomMeta(item.room).label, {
        screen: "ItemDetail",
        params: { itemId: item.id },
        initial: false,
      });
    } else {
      navigation.navigate(ROOMS[0].label, { screen: `${ROOMS[0].label}Main`, pop: true });
    }
    if (Platform.OS === "web") {
      // The same link works again, and a reload doesn't open it.
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
    }
  };
  useItemLinks(onDesktop ? null : openLink);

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

  const navTheme = {
    ...(isDark ? DarkTheme : DefaultTheme),
    colors: {
      ...(isDark ? DarkTheme : DefaultTheme).colors,
      primary: colors.accent,
      background: colors.background,
      card: colors.surface,
      text: colors.textPrimary,
      border: colors.border,
      notification: colors.accent,
    },
  };

  if (problem?.type === "unreadable") {
    return <DataProblemScreen />;
  }

  if (onDesktop) {
    return <DesktopApp />;
  }

  return (
    <NavigationContainer ref={navigation} theme={navTheme}>
      <StatusBar style={isDark ? "light" : "dark"} />
      <Tab.Navigator
        screenOptions={({ route }) => ({
          headerShown: false,
          sceneStyle: PAGE,
          // xrnrule's bar: on the card grey, a pill behind the picked tab's icon.
          tabBarActiveTintColor: colors.textPrimary,
          tabBarInactiveTintColor: colors.textSecondary,
          // Four labels fill the bar. Large system text is for the content,
          // where it fits; here it only cuts the words off.
          tabBarAllowFontScaling: false,
          tabBarHideOnKeyboard: true,
          tabBarLabelPosition: "below-icon", // wide windows would move them aside
          tabBarStyle: {
            backgroundColor: colors.tabBar,
            borderTopColor: colors.border,
            height: 68 + bottom,
            // Each tab adds 5 of its own all round.
            paddingBottom: 5 + bottom,
            paddingTop: 3,
            display: FORM_SCREENS.includes(getFocusedRouteNameFromRoute(route))
              ? "none"
              : "flex",
          },
          // The pill gets the height the label leaves; no width, so it and the
          // update dot are placed from the middle of the tab.
          tabBarIconStyle: { flex: 1, width: 0 },
          tabBarLabelStyle: {
            ...TYPE.tab,
            fontFamily: FONT_FAMILY,
            marginTop: 4,
          },
          tabBarIcon: ({ color, focused }) => (
            <View
              style={[
                styles.tabPill,
                focused && { backgroundColor: colors.surfaceAlt },
              ]}
            >
              <MaterialCommunityIcons
                name={TAB_ICONS[route.name][focused ? 1 : 0]}
                size={22}
                color={color}
              />
            </View>
          ),
        })}
      >
        {ROOM_STACKS.map(({ room, component }) => (
          <Tab.Screen key={room.key} name={room.label} component={component} />
        ))}
        <Tab.Screen name="Shopping" component={ShoppingStack} />
        <Tab.Screen
          name="Settings"
          component={SettingsStack}
          options={settingsBadge({ server, status, update }, colors)}
        />
      </Tab.Navigator>
      <UndoToast />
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
