//! Desktop layer · capsule extensions (zone capsules / status panel / todo sync) strings.
//! Owned by the capsule extensions & todo sync module; keys keep the `desktopLayer.*` prefix.
//! Zone names, today's tasks, system status and focus entry reuse existing keys in `desktop-layer.ts`.

export const messages = {
  /** Compact label for the shelf capsule on the left rail. */
  "desktopLayer.rail.shelf": "Shelf",
  /** Today's todo progress on the status capsule. */
  "desktopLayer.status.todo": "Todo {done}/{total}",
  /** Desktop note entry inside the status panel (note editing lives in the cabin). */
  "desktopLayer.panel.note": "Desktop note",
} as const;
