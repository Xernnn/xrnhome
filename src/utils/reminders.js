// Expiry notifications. They're scheduled on the phone, so they arrive with no
// server and no connection. reminderPlan (inventoryLogic.js) decides what gets
// said when; this file hands that to the system.
//
// expo-notifications sets an exact alarm when the app may, and otherwise an
// inexact one that Android can hold back to a later window, so the 9:00 reminder
// comes at 10 or 11. Android 14 doesn't give new apps SCHEDULE_EXACT_ALARM by
// itself: the owner allows it on the phone's Alarms & reminders page.
// (USE_EXACT_ALARM needs no asking, but Play keeps it to alarm clocks and calendars.)
import { Platform } from "react-native";
import * as Application from "expo-application";
import * as IntentLauncher from "expo-intent-launcher";
import * as Notifications from "expo-notifications";

import { canScheduleExact } from "../../modules/xrn-exact-alarms";

export const remindersSupported = Platform.OS !== "web";

const CHANNEL = "expiry";

if (remindersSupported) {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
}

export async function askForReminders() {
  if (!remindersSupported) {
    return false;
  }
  try {
    const current = await Notifications.getPermissionsAsync();
    if (current.granted) {
      return true;
    }
    const asked = await Notifications.requestPermissionsAsync();
    return !!asked.granted;
  } catch (error) {
    console.error("Failed to ask for notifications:", error);
    return false;
  }
}

// True only when the phone says no: before Android 12 every app may, and a
// build that can't tell (Expo Go) keeps the reminders as they were.
export function exactRemindersBlocked() {
  if (Platform.OS !== "android" || Platform.Version < 31) {
    return false;
  }
  return canScheduleExact() === false;
}

// Resolves when the owner comes back from the page.
export async function allowExactReminders() {
  try {
    await IntentLauncher.startActivityAsync(
      IntentLauncher.ActivityAction.REQUEST_SCHEDULE_EXACT_ALARM,
      { data: `package:${Application.applicationId}` }
    );
  } catch (error) {
    console.error("Failed to open Alarms & reminders:", error);
  }
}

// One after another. Setting them takes a call for each: turned off in the middle
// of it, the ones still to come would be set after the others were cleared, and
// arrive with reminders off; and two plans at once would each leave their own.
let last = Promise.resolve();
const inTurn = (work) => {
  last = last.then(work);
  return last;
};

export const clearReminders = () => inTurn(clearAll);
export const scheduleReminders = (plan) => inTurn(() => scheduleAll(plan));

async function clearAll() {
  if (!remindersSupported) {
    return;
  }
  try {
    await Notifications.cancelAllScheduledNotificationsAsync();
  } catch (error) {
    console.error("Failed to clear reminders:", error);
  }
}

async function scheduleAll(plan) {
  if (!remindersSupported) {
    return;
  }
  try {
    await Notifications.cancelAllScheduledNotificationsAsync();
    if (Platform.OS === "android") {
      await Notifications.setNotificationChannelAsync(CHANNEL, {
        name: "Expiry reminders",
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }
    for (const { at, title, body } of plan) {
      await Notifications.scheduleNotificationAsync({
        content: { title, body },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: new Date(at),
          channelId: CHANNEL,
        },
      });
    }
  } catch (error) {
    console.error("Failed to schedule reminders:", error);
  }
}
