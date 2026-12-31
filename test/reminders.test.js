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
  clearReminders,
  exactRemindersBlocked,
  scheduleReminders,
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

describe("reminders at the chosen time", () => {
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
    jest.spyOn(AppState, "addEventListener").mockImplementation(() => ({ remove: () => {} }));
    onPhone(34);
    mockCanExact = true;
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
  const scheduledAt = () =>
    Notifications.scheduleNotificationAsync.mock.calls.map(([request]) =>
      new Date(request.trigger.date).toString()
    );

  it("come at 9:00 four days ahead and on the day unless chosen", async () => {
    await start();
    expect(seen.time).toEqual({ hour: 9, minute: 0, daysAhead: 4 });
    expect(scheduledAt()).toEqual([
      new Date(2026, 2, 16, 9, 0).toString(),
      new Date(2026, 2, 20, 9, 0).toString(),
    ]);
  });

  it("come at the time and days ahead this phone saved", async () => {
    await AsyncStorage.setItem(
      "xrnhome_reminder_time",
      JSON.stringify({ hour: 18, minute: 30, daysAhead: 2 })
    );
    await start();
    expect(scheduledAt()).toEqual([
      new Date(2026, 2, 18, 18, 30).toString(),
      new Date(2026, 2, 20, 18, 30).toString(),
    ]);
  });

  it("are set again at once when the time changes, and the choice is kept", async () => {
    await start();
    Notifications.scheduleNotificationAsync.mockClear();
    await act(async () => {
      seen.setTime({ hour: 7, minute: 15 });
    });
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    expect(scheduledAt()).toEqual([
      new Date(2026, 2, 16, 7, 15).toString(),
      new Date(2026, 2, 20, 7, 15).toString(),
    ]);
    Notifications.scheduleNotificationAsync.mockClear();
    await act(async () => {
      seen.setTime({ daysAhead: 1 });
    });
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    expect(scheduledAt()).toEqual([
      new Date(2026, 2, 19, 7, 15).toString(),
      new Date(2026, 2, 20, 7, 15).toString(),
    ]);
    expect(JSON.parse(await AsyncStorage.getItem("xrnhome_reminder_time"))).toEqual({
      hour: 7,
      minute: 15,
      daysAhead: 1,
    });
  });

  it("fall back to 9:00 and four days for a saved choice that can't be read", async () => {
    await AsyncStorage.setItem(
      "xrnhome_reminder_time",
      JSON.stringify({ hour: 31, minute: "x", daysAhead: 0 })
    );
    await start();
    expect(seen.time).toEqual({ hour: 9, minute: 0, daysAhead: 4 });
  });
});

describe("one run of them at a time", () => {
  const plan = (...days) =>
    days.map((day) => ({ at: `2026-03-${day}T09:00:00.000Z`, title: "Expires today", body: `Day ${day}` }));
  let set;

  // The phone's side: each call takes a moment, and what's set stays set until cleared.
  beforeEach(() => {
    onPhone(34);
    set = [];
    const moment = () => new Promise((resolve) => setTimeout(resolve, 1));
    Notifications.cancelAllScheduledNotificationsAsync.mockImplementation(async () => {
      await moment();
      set = [];
    });
    Notifications.scheduleNotificationAsync.mockImplementation(async ({ content }) => {
      await moment();
      set.push(content.body);
    });
  });

  afterEach(() => {
    Notifications.cancelAllScheduledNotificationsAsync.mockImplementation(async () => {});
    Notifications.scheduleNotificationAsync.mockImplementation(async () => "id");
  });

  it("leaves none when they're turned off while being set", async () => {
    await Promise.all([scheduleReminders(plan(10, 11, 12, 13)), clearReminders()]);
    expect(set).toEqual([]);
  });

  it("leaves only the last plan's", async () => {
    await Promise.all([scheduleReminders(plan(10, 11, 12)), scheduleReminders(plan(10, 12))]);
    expect(set).toEqual(["Day 10", "Day 12"]);
  });
});
