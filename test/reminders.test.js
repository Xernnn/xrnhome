// Expiry reminders at 9:00 sharp. expo-notifications sets an exact alarm when the
// app may (AlarmManager.canScheduleExactAlarms) and an inexact one otherwise, which
// Android can hold back to a later window. The app declares SCHEDULE_EXACT_ALARM,
// asks for it in Settings when Android 14+ hasn't given it, and sets the
// reminders again once it's allowed, since alarms already set stay inexact.
const path = require("path");
import React from "react";
import TestRenderer, { act } from "react-test-renderer";
import { AppState, Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";

jest.mock("@react-native-async-storage/async-storage", () =>
  require("@react-native-async-storage/async-storage/jest/async-storage-mock")
);
jest.mock("expo-application", () => ({ applicationId: "com.example.app" }));
jest.mock("expo-intent-launcher", () => ({
  ActivityAction: {
    REQUEST_SCHEDULE_EXACT_ALARM: "android.settings.REQUEST_SCHEDULE_EXACT_ALARM",
  },
  startActivityAsync: jest.fn(async () => ({ resultCode: 0 })),
}));
jest.mock("expo-notifications", () => ({
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn(async () => ({ granted: true })),
  requestPermissionsAsync: jest.fn(async () => ({ granted: true })),
  cancelAllScheduledNotificationsAsync: jest.fn(async () => {}),
  setNotificationChannelAsync: jest.fn(async () => {}),
  scheduleNotificationAsync: jest.fn(async () => "id"),
  AndroidImportance: { DEFAULT: 3 },
  SchedulableTriggerInputTypes: { DATE: "date" },
}));
let mockCanExact = null;
jest.mock("../modules/xrn-exact-alarms", () => ({
  canScheduleExact: () => mockCanExact,
}), { virtual: true });
const mockItems = [
  { id: "milk", name: "Milk", quantity: 1, expiryDate: "2026-03-20" },
];
jest.mock("../src/context/InventoryContext", () => ({
  useInventory: () => ({ items: mockItems }),
}));

const Notifications = require("expo-notifications");
const IntentLauncher = require("expo-intent-launcher");
const {
  allowExactReminders,
  exactRemindersBlocked,
} = require("../src/utils/reminders");
const { RemindersProvider, useReminders } = require("../src/context/RemindersContext");

const root = path.join(__dirname, "..");
const realOS = Platform.OS;
const realVersion = Platform.Version;
const onPhone = (version) => {
  Platform.OS = "android";
  Object.defineProperty(Platform, "Version", { value: version, configurable: true });
};

afterEach(() => {
  Platform.OS = realOS;
  Object.defineProperty(Platform, "Version", { value: realVersion, configurable: true });
  mockCanExact = null;
  jest.clearAllMocks();
});

describe("the permission", () => {
  const manifest = require(path.join(root, "app.json")).expo.android;

  it("is SCHEDULE_EXACT_ALARM, which the owner grants", () => {
    expect(manifest.permissions).toContain("android.permission.SCHEDULE_EXACT_ALARM");
  });

  // USE_EXACT_ALARM comes without asking, but Play keeps it to alarm clocks and
  // calendars; an expiry reminder is neither.
  it("isn't USE_EXACT_ALARM", () => {
    expect(manifest.permissions).not.toContain("android.permission.USE_EXACT_ALARM");
  });

  it("is checked by the app's own module", () => {
    const config = require(path.join(root, "modules/xrn-exact-alarms/expo-module.config.json"));
    expect(config.platforms).toEqual(["android"]);
    expect(config.android.modules).toEqual(["expo.modules.xrnexactalarms.XrnExactAlarmsModule"]);
  });
});

describe("when the app asks for exact reminders", () => {
  it.each([
    ["Android 14 without it", 34, false, true],
    ["Android 14 with it", 34, true, false],
    ["Android 12 without it", 31, false, true],
    // Before Android 12 every app may set exact alarms.
    ["Android 11", 30, false, false],
    // A build without the module (Expo Go) can't tell: reminders as before.
    ["a build that can't tell", 34, null, false],
  ])("%s", (_name, version, canExact, blocked) => {
    onPhone(version);
    mockCanExact = canExact;
    expect(exactRemindersBlocked()).toBe(blocked);
  });

  it("never in the laptop version", () => {
    Platform.OS = "web";
    mockCanExact = false;
    expect(exactRemindersBlocked()).toBe(false);
  });

  it("opens the phone's Alarms & reminders page for this app", async () => {
    onPhone(34);
    await allowExactReminders();
    expect(IntentLauncher.startActivityAsync).toHaveBeenCalledWith(
      "android.settings.REQUEST_SCHEDULE_EXACT_ALARM",
      { data: "package:com.example.app" }
    );
  });
});

describe("reminders already set", () => {
  let onAppState;
  let seen;
  const Probe = () => {
    seen = useReminders();
    return null;
  };

  beforeEach(async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-03-10T08:00:00"));
    await AsyncStorage.clear();
    await AsyncStorage.setItem("xrnhome_reminders", "true");
    jest.spyOn(AppState, "addEventListener").mockImplementation((type, listener) => {
      onAppState = listener;
      return { remove: () => {} };
    });
    onPhone(34);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const start = async () => {
    await act(async () => {
      TestRenderer.create(
        <RemindersProvider>
          <Probe />
        </RemindersProvider>
      );
    });
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
  };

  it("are set again once exact alarms are allowed", async () => {
    mockCanExact = false;
    await start();
    // Milk: four days ahead and on the day.
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(2);
    expect(seen.exactBlocked).toBe(true);

    mockCanExact = true;
    await act(async () => {
      onAppState("active");
    });
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    expect(seen.exactBlocked).toBe(false);
    expect(Notifications.cancelAllScheduledNotificationsAsync).toHaveBeenCalledTimes(2);
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(4);
  });

  it("aren't set again when nothing changed", async () => {
    mockCanExact = false;
    await start();
    await act(async () => {
      onAppState("active");
    });
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    expect(seen.exactBlocked).toBe(true);
    expect(Notifications.cancelAllScheduledNotificationsAsync).toHaveBeenCalledTimes(1);
    expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(2);
  });
});
