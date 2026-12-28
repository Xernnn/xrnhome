import React, { useState } from "react";

import { useInventory } from "../context/InventoryContext";
import {
  QUANTITY_UNITS,
  countText,
  getRoomCategories,
  getRoomMeta,
} from "../utils/constants";
import { quickAddCount, quickAddEntry, quickAddTarget } from "../utils/quickAdd";
import { useUnsaved } from "../utils/unsaved";
import { Icon } from "./parts";

// Type a name and press Enter: the fastest way in, and the reason to have a
// keyboard. The rest of the form shows once there's a name to go with it.
export default function QuickAdd({ room, nameRef, onMore }) {
  const { items, addItem } = useInventory();
  const roomMeta = getRoomMeta(room);
  const [name, setName] = useState("");
  const [chosen, setChosen] = useState(null); // the last category picked here
  const [insisted, setInsisted] = useState(false); // picked with this name typed
  const [quantity, setQuantity] = useState("1");
  const [unit, setUnit] = useState(QUANTITY_UNITS[0]);
  useUnsaved(!!name.trim());

  const { typed, target, match } = quickAddTarget(items, room, name, chosen, insisted);

  const submit = (event) => {
    event.preventDefault();
    const clean = name.trim();
    if (!clean) {
      return;
    }
    addItem(
      quickAddEntry({
        name: clean,
        room,
        target,
        match,
        quantity: quickAddCount(quantity),
        unit,
      }),
      { announce: true }
    );
    setName("");
    setInsisted(false);
    setQuantity("1");
    nameRef.current?.focus();
  };

  return (
    <form className="dk-add" onSubmit={submit}>
      <span className="dk-add-mark">
        <Icon name="plus" size={18} />
      </span>
      <input
        ref={nameRef}
        className="dk-add-name"
        aria-label="Item name"
        placeholder={`Add to ${roomMeta.label.toLowerCase()}…`}
        value={name}
        onChange={(event) => setName(event.target.value)}
        autoComplete="off"
        enterKeyHint="done"
      />
      {typed ? (
        <div className="dk-add-more">
          {match ? (
            <span className="dk-add-hint">
              You have {countText(match.quantity, match.unit)}
            </span>
          ) : null}
          <select
            className="dk-field"
            aria-label="Category"
            value={target}
            onChange={(event) => {
              setChosen(event.target.value);
              setInsisted(true);
            }}
          >
            {getRoomCategories(room).map((c) => (
              <option key={c.label} value={c.label}>
                {c.label}
              </option>
            ))}
          </select>
          <input
            className="dk-field dk-qty"
            aria-label="How many"
            type="number"
            min="0"
            inputMode="numeric"
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
          />
          <select
            className="dk-field"
            aria-label="Unit"
            value={match ? match.unit : unit}
            disabled={!!match}
            onChange={(event) => setUnit(event.target.value)}
          >
            {[...new Set([...QUANTITY_UNITS, match ? match.unit : unit])].map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
          <button type="submit" className="dk-add-go">
            {match ? "Top up" : "Add"}
          </button>
          <button
            type="button"
            className="dk-add-details"
            title="More details"
            onClick={() => onMore({ room, category: target, name: name.trim() })}
          >
            More…
          </button>
        </div>
      ) : null}
    </form>
  );
}
