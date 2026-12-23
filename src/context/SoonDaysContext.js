// How many days before its date an item counts as expiring soon: on its card, in
// the banner and on its page, the same days its reminder comes ahead. This
// device's own; RemindersContext keeps the choice (Settings → Expiring soon).
import { createContext, useContext } from "react";

import { EXPIRING_SOON_DAYS } from "../utils/constants";

export const SoonDaysContext = createContext(EXPIRING_SOON_DAYS);

export const useSoonDays = () => useContext(SoonDaysContext);
