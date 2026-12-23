// Links that open one item, which xrnhub's search makes: xrnhome://item/<id> on the
// phone, #/item/<id> in the laptop version. A link only shows the item's page.
// On the phone xrnhome://shopping shows the shopping list: a sticker by the door
// opens it, through xrntool, and so does holding the app's icon, which also has
// xrnhome://add for a new item (modules/xrn-launcher). A text shared to the app comes
// in the link to the list, which offers its lines. None of them changes anything.
import { useEffect, useRef } from "react";
import { Linking, Platform } from "react-native";

const PHONE = "xrnhome://item/";
const PAGE = "#/item/";
const ID = /^[A-Za-z0-9._-]{1,64}$/;

const PLACE = /^xrnhome:\/\/(shopping|add)\/?(?:\?at=(\d{1,15})(?:&text=([^&#]*))?)?$/;

const decoded = (text) => {
  try {
    return decodeURIComponent(text);
  } catch (error) {
    return ""; // a stray %
  }
};

// { place: "shopping" | "add", at, text } for a link to one of those, or null. `at`
// is when it was opened, for a link that says (the app icon's menu, a shared text);
// null otherwise. `text` is the shared one.
export const linkedPlace = (address) => {
  const found = typeof address === "string" ? PLACE.exec(address) : null;
  return (
    found && {
      place: found[1],
      at: found[2] ? Number(found[2]) : null,
      text: decoded(found[3] || ""),
    }
  );
};

// Android starts an app it had stopped with the link it was first opened with. One
// that says when it was opened is only followed within this long of that.
const FRESH_MS = 60 * 1000;
const isFresh = ({ at }) => at === null || Math.abs(Date.now() - at) < FRESH_MS;

export const isItemLink = (address) =>
  typeof address === "string" && (address.startsWith(PHONE) || address.startsWith(PAGE));

// The id in a link, or null for one that can't be an item's.
export const linkedItemId = (link) => {
  if (!isItemLink(link)) {
    return null;
  }
  try {
    const id = decodeURIComponent(link.slice(link.startsWith(PAGE) ? PAGE.length : PHONE.length));
    return ID.test(id) ? id : null;
  } catch (error) {
    return null; // a stray %
  }
};

// Calls `follow` with a link's id (null for one that can't be an item's): the link
// the app was started with, then each one opened while it runs. With no `follow`
// the links are someone else's. `goTo` is called with the place a link names
// and the text shared to it, if one was.
export function useItemLinks(follow, goTo) {
  const latest = useRef(null);
  latest.current = { follow, goTo };
  useEffect(() => {
    let open = true;
    const take = (link) => {
      if (!open) {
        return;
      }
      const to = linkedPlace(link);
      if (to) {
        if (isFresh(to)) {
          latest.current.goTo?.(to.place, to.text);
        }
      } else if (isItemLink(link)) {
        latest.current.follow?.(linkedItemId(link));
      }
    };
    if (Platform.OS === "web") {
      const onHash = () => take(window.location.hash);
      onHash();
      window.addEventListener("hashchange", onHash);
      return () => {
        open = false;
        window.removeEventListener("hashchange", onHash);
      };
    }
    Linking.getInitialURL().then(take, () => {});
    const listening = Linking.addEventListener("url", ({ url }) => take(url));
    return () => {
      open = false;
      listening.remove();
    };
  }, []);
}
