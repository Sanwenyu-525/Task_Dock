import { useEffect, useRef, useState } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invokeCommand } from "../lib/errors";
import type { IslandTipAnchor } from "./useIslandTooltip";

export interface TrayTipSpec {
  text: string;
  anchorRight: number;
  above: number;
}
export interface TrayTipSnapshot {
  epoch: number;
  seq: number;
  active: boolean;
  spec: TrayTipSpec | null;
}
type Request =
  | { action: "sourceReady" }
  | { action: "sourceUpdate"; epoch: number; seq: number; spec: TrayTipSpec | null }
  | { action: "surfaceReady" }
  | { action: "layoutReady"; epoch: number; seq: number };

export const requestTrayTooltip = (request: Request) =>
  invokeCommand<TrayTipSnapshot>("desktop_shell_tray_tooltip", { request });
const EVENT = "desktop-shell://tray-tooltip";
const INITIAL: TrayTipSnapshot = { epoch: 0, seq: 0, active: false, spec: null };

export function latestTrayTooltip(previous: TrayTipSnapshot, incoming: TrayTipSnapshot): TrayTipSnapshot {
  if (incoming.epoch < previous.epoch ||
      (incoming.epoch === previous.epoch && incoming.seq < previous.seq)) return previous;
  return incoming;
}

export function useTrayTooltipSnapshot(role: "source" | "surface"): TrayTipSnapshot {
  const [snapshot, setSnapshot] = useState(INITIAL);
  useEffect(() => {
    let alive = true;
    let unlisten: UnlistenFn | undefined;
    const receive = (next: TrayTipSnapshot) => {
      if (alive) setSnapshot(previous => latestTrayTooltip(previous, next));
    };
    // Subscribe before the native snapshot so startup cannot lose a reset.
    void listen<TrayTipSnapshot>(EVENT, event => receive(event.payload)).then(async unsubscribe => {
      if (!alive) { unsubscribe(); return; }
      unlisten = unsubscribe;
      receive(await requestTrayTooltip({ action: role === "source" ? "sourceReady" : "surfaceReady" }));
    }).catch(() => {});
    return () => { alive = false; unlisten?.(); };
  }, [role]);
  return snapshot;
}

/** Source and surface share a right-anchored coordinate system; the surface
 * width does not need to equal the current tray pill width. */
export function trayTipSpec(tip: IslandTipAnchor | null, pillWidth: number): TrayTipSpec | null {
  if (!tip || pillWidth <= 0) return null;
  return { text: tip.text, anchorRight: pillWidth / 2 - tip.anchorDx, above: tip.above };
}

export function usePublishTrayTooltip(snapshot: TrayTipSnapshot, tip: IslandTipAnchor | null, pillWidth: number) {
  const seq = useRef({ epoch: 0, next: 0 });
  const spec = trayTipSpec(tip, pillWidth);
  const key = spec ? JSON.stringify(spec) : "none";
  useEffect(() => {
    if (!snapshot.active || snapshot.epoch <= 0) return;
    if (seq.current.epoch !== snapshot.epoch) seq.current = { epoch: snapshot.epoch, next: snapshot.seq };
    const next = ++seq.current.next;
    void requestTrayTooltip({ action: "sourceUpdate", epoch: snapshot.epoch, seq: next, spec }).catch(() => {});
    // Only exact geometry/text changes or a native lifecycle generation matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot.epoch, snapshot.active, key]);
}
