// Whether expiry reminders are on, and keeping what's scheduled in step with the
// items. The first item with an expiry date is what asks for the permission, so
// nobody who doesn't track dates ever sees the question.
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState } from "react-native";

import { useInventory } from "./InventoryContext";
import { SoonDaysContext } from "./SoonDaysContext";
import { useByDate } from "../utils/constants";
import { cleanReminderTime, reminderPlan } from "../utils/inventoryLogic";
import {
  allowExactReminders,
  askForReminders,
  clearReminders,
  exactRemindersBlocked,
  remindersSupported,
  scheduleReminders,
} from "../utils/reminders";
import {
  loadReminderTime,
  loadRemindersSetting,
  saveReminderTime,
  saveRemindersSetting,
} from "../utils/storage";

const SETTLE_MS = 1500;

const RemindersContext = createContext(null);

export function RemindersProvider({ children }) {
  const { items } = useInventory();
  const [enabled, setEnabledState] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const scheduled = useRef(null);
  const [exactBlocked, setExactBlocked] = useState(exactRemindersBlocked);
  // The time they come and how many days ahead: { hour, minute, daysAhead }. The
  // days also rule what the pages flag, with reminders off and on the laptop too.
  const [time, setTimeState] = useState(() => cleanReminderTime(null));

  // Alarms & reminders is a page in the phone's settings: what the owner chose
  // there shows when the app comes back to the front.
  useEffect(() => {
    if (!remindersSupported) {
      return undefined;
    }
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "active") {
        setExactBlocked(exactRemindersBlocked());
      }
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    Promise.all([loadRemindersSetting(), loadReminderTime()]).then(([saved, when]) => {
      setTimeState(cleanReminderTime(when));
      setEnabledState(typeof saved === "boolean" ? saved : null);
      setLoaded(true);
    });
  }, []);

  const hasDates = items.some((item) => item.quantity > 0 && useByDate(item));

  // Asked once. A "no" is kept, and Settings can still turn them on.
  useEffect(() => {
    if (!loaded || enabled !== null || !hasDates || !remindersSupported) {
      return;
    }
    askForReminders().then((granted) => {
      setEnabledState(granted);
      saveRemindersSetting(granted);
    });
  }, [loaded, enabled, hasDates]);

  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    const plan = reminderPlan(items, new Date(), time);
    // An alarm stays as it was set, so a change here sets them all again.
    const signature = JSON.stringify([plan, exactBlocked]);
    if (signature === scheduled.current) {
      return undefined;
    }
    const timer = setTimeout(() => {
      scheduled.current = signature;
      scheduleReminders(plan);
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [items, enabled, exactBlocked, time]);

  // Returns whether they ended up on: the system can say no.
  const setEnabled = useCallback(async (value) => {
    const next = value ? await askForReminders() : false;
    setEnabledState(next);
    saveRemindersSetting(next);
    if (!next) {
      scheduled.current = null;
      clearReminders();
    }
    return next;
  }, []);

  // Part of a choice, { hour, minute } or { daysAhead }; the rest stays.
  const setTime = useCallback((changes) => {
    setTimeState((prev) => {
      const next = cleanReminderTime({ ...prev, ...changes });
      saveReminderTime(next);
      return next;
    });
  }, []);

  const allowExact = useCallback(async () => {
    await allowExactReminders();
    setExactBlocked(exactRemindersBlocked());
  }, []);

  const value = useMemo(
    () => ({
      supported: remindersSupported,
      enabled: !!enabled,
      setEnabled,
      exactBlocked,
      allowExact,
      time,
      setTime,
    }),
    [enabled, setEnabled, exactBlocked, allowExact, time, setTime]
  );

  return (
    <RemindersContext.Provider value={value}>
      <SoonDaysContext.Provider value={time.daysAhead}>{children}</SoonDaysContext.Provider>
    </RemindersContext.Provider>
  );
}

export function useReminders() {
  const ctx = useContext(RemindersContext);
  if (!ctx) {
    throw new Error("useReminders must be used within a RemindersProvider");
  }
  return ctx;
}
