// Links that open one item, which xrnhub's search makes: xrnhome://item/<id> on the
// phone, #/item/<id> in the laptop version. A link only shows the item's page.
// On the phone xrnhome://shopping shows the shopping list: a sticker by the door
// opens it, through xrntool.
import { useEffect, useRef } from "react";
import { Linking, Platform } from "react-native";

const PHONE = "xrnhome://item/";
const PAGE = "#/item/";
const ID = /^[A-Za-z0-9._-]{1,64}$/;

const SHOPPING = /^xrnhome:\/\/shopping\/?$/;

export const isShoppingLink = (address) => typeof address === "string" && SHOPPING.test(address);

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
// the links are someone else's. `shop` is called for a link to the shopping list.
export function useItemLinks(follow, shop) {
  const latest = useRef(null);
  latest.current = { follow, shop };
  useEffect(() => {
    let open = true;
    const take = (link) => {
      if (!open) {
        return;
      }
      if (isShoppingLink(link)) {
        latest.current.shop?.();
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
