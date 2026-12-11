// Links that open one item, which xrnhub's search makes: xrnhome://item/<id> on the
// phone, #/item/<id> in the laptop version. A link only shows the item's page.
import { useEffect, useRef } from "react";
import { Linking, Platform } from "react-native";

const PHONE = "xrnhome://item/";
const PAGE = "#/item/";
const ID = /^[A-Za-z0-9._-]{1,64}$/;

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
// the links are someone else's.
export function useItemLinks(follow) {
  const latest = useRef(follow);
  latest.current = follow;
  useEffect(() => {
    let open = true;
    const take = (link) => {
      if (open && latest.current && isItemLink(link)) {
        latest.current(linkedItemId(link));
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
