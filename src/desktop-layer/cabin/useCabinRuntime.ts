//! 桌面舱窗口运行态：开合事件、场景同步与关闭入口。

import { useCallback, useEffect, useRef, useState } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  desktopLayerCloseCabin,
  desktopLayerSetScene,
  desktopLayerStatus,
  onDesktopLayerCabin,
  onDesktopLayerHidden,
  onDesktopLayerScene,
  type DesktopLayerScene,
  type DesktopLayerStatus,
  type DesktopLayerCabinEvent,
} from "../../lib/bridge/desktopLayer";
import type { CabinZone } from "./cabinModel";

/** 打开事件可携带的目标分区；与 `cabinModel` 分区枚举一致。 */
import { isPartitionId } from "../partitionCatalog";

function validRevision(value: string | undefined): value is string {
  return typeof value === "string" && /^(0|[1-9]\d{0,19})$/.test(value);
}

function parseZone(value: string | null | undefined): CabinZone | null {
  return isPartitionId(value) ? value : null;
}

interface CabinViewIntent {
  open: boolean;
  known: boolean;
  generation: number;
  zone: CabinZone;
  touched: boolean;
  version: number;
  externalCustomVersion?: number;
}

const initialView: CabinViewIntent = {
  open: false, known: false, generation: 0, zone: "docs", touched: false, version: 0,
};

/** Reopen resets defaults once; each actual explicit zone request is a new intent. */
function changeVisibility(view: CabinViewIntent, open: boolean, zone: CabinZone | null = null): CabinViewIntent {
  if (!open) {
    if (view.known && !view.open) return view;
    return { ...view, open: false, known: true, zone: "docs", touched: false, version: view.version + 1 };
  }
  const reopened = view.known && !view.open;
  if (view.open && zone === null) return view;
  return {
    open: true,
    known: true,
    generation: view.generation + (reopened ? 1 : 0),
    zone: zone ?? (reopened ? "docs" : view.zone),
    touched: zone !== null || (!reopened && view.touched),
    version: view.version + (zone !== null || reopened ? 1 : 0),
    externalCustomVersion: zone?.startsWith("custom-") ? view.version + 1 : undefined,
  };
}

export interface CabinRuntime {
  ready: boolean;
  open: boolean;
  scene: DesktopLayerScene;
  /** 每次「带聚焦搜索」打开时递增，供搜索框自动聚焦。 */
  focusSearchNonce: number;
  /** Explicit native open intent selects presentation, not a different search service. */
  mode: "cabin" | "search";
  searchScope: number;
  showCabin: () => void;
  /** 分区选择和开舱代际在同一份状态；旧的初始化/fallback不能覆盖更新的意图。 */
  zone: CabinZone;
  openGeneration: number;
  zoneIntentVersion: number;
  externalCustomVersion?: number;
  selectZone: (zone: CabinZone) => void;
  assignDefaultZone: (generation: number, zone: CabinZone) => void;
  adaptZone: (generation: number, version: number, expected: CabinZone, zone: CabinZone) => void;
  /** 每次带 `panel: "note"` 打开时递增，供便签面板展开。 */
  noteNonce: number;
  /** 每次带 `panel: "shelf"` 打开时递增，供暂存托盘展开。 */
  shelfNonce: number;
  changeScene: (scene: DesktopLayerScene) => Promise<boolean>;
  close: () => Promise<void>;
}

export function useCabinRuntime(): CabinRuntime {
  const [ready, setReady] = useState(false);
  const [view, setView] = useState(initialView);
  const openSignal = useRef(0);
  const nativeRevision = useRef<string | null>(null);
  const closingSignal = useRef<number | null>(null);
  const sceneSignal = useRef(0);
  const [scene, setScene] = useState<DesktopLayerScene>("daily");
  const [focusSearchNonce, setFocusSearchNonce] = useState(0);
  const [mode, setMode] = useState<"cabin" | "search">("cabin");
  const [searchScope, setSearchScope] = useState(0);
  const showCabin = useCallback(() => setMode("cabin"), []);
  const [noteNonce, setNoteNonce] = useState(0);
  const [shelfNonce, setShelfNonce] = useState(0);

  const selectZone = useCallback((zone: CabinZone) => {
    setView(current => current.known && !current.open ? current :
      { ...current, zone, touched: true, version: current.version + 1, externalCustomVersion: undefined });
  }, []);
  const assignDefaultZone = useCallback((generation: number, zone: CabinZone) => {
    setView(current => current.open && current.generation === generation && !current.touched && current.zone !== zone
      ? { ...current, zone, version: current.version + 1 } : current);
  }, []);
  const adaptZone = useCallback((generation: number, version: number, expected: CabinZone, zone: CabinZone) => {
    setView(current => current.open && current.generation === generation && current.version === version &&
      current.zone === expected && expected !== zone
      ? { ...current, zone, version: current.version + 1 } : current);
  }, []);

  const accept = useCallback((event: DesktopLayerCabinEvent) => {
    if (validRevision(event.revision)) {
      if (nativeRevision.current !== null && BigInt(event.revision) <= BigInt(nativeRevision.current)) return;
      nativeRevision.current = event.revision;
    } else if (nativeRevision.current !== null) {
      // Once the runtime supports revisioned intents, never regress to an unversioned event.
      return;
    }
    ++openSignal.current;
    setView(current => changeVisibility(current, event.open, event.open ? parseZone(event.zone) : null));
    if (event.open) {
      setMode(event.focusSearch && !event.zone && !event.panel ? "search" : "cabin");
      setSearchScope(value => value + 1);
      if (event.focusSearch) setFocusSearchNonce(value => value + 1);
      if (event.panel === "note") setNoteNonce(value => value + 1);
      if (event.panel === "shelf") setShelfNonce(value => value + 1);
    } else {
      setMode("cabin");
    }
  }, []);

  const applyStatus = useCallback((status: DesktopLayerStatus, observedSignal: number) => {
    const intent = status.cabin_intent;
    if (intent && validRevision(intent.revision) && intent.open === status.cabin_open) {
      accept({ revision: intent.revision, open: intent.open, focusSearch: intent.focus_search,
        zone: intent.zone, panel: intent.panel });
    } else if (nativeRevision.current === null && observedSignal === openSignal.current) {
      // Backward-compatible runtime: initial visibility only. A newer event wins.
      setView(current => changeVisibility(current, status.cabin_open));
      if (!status.cabin_open) setMode("cabin");
    }
  }, [accept]);

  useEffect(() => {
    let alive = true;
    const unlisteners: UnlistenFn[] = [];
    const track = (promise: Promise<UnlistenFn>) => promise.then(
      (off) => { if (alive) unlisteners.push(off); else off(); },
      () => {},
    );
    const snapshotOpenSignal = openSignal.current;
    const snapshotSceneSignal = sceneSignal.current;
    // Subscribe first: an intent missed before listener registration is recovered
    // from status; any duplicate/out-of-order event and snapshot share one revision.
    const subscriptions = [
      track(onDesktopLayerScene((next) => {
        if (!alive) return;
        ++sceneSignal.current;
        setScene(next);
      })),
      track(onDesktopLayerCabin((event) => { if (alive) accept(event); })),
      track(onDesktopLayerHidden((hidden) => {
        if (!alive || !hidden) return;
        if (nativeRevision.current === null) {
          accept({ open: false, focusSearch: false, zone: null, panel: null });
        } else {
          const observed = openSignal.current;
          void desktopLayerStatus().then(status => { if (alive) applyStatus(status, observed); }, () => {});
        }
      })),
    ];
    void Promise.all(subscriptions).then(async () => {
      if (!alive) return;
      try {
        const status = await desktopLayerStatus();
        if (!alive) return;
        applyStatus(status, snapshotOpenSignal);
        if (sceneSignal.current === snapshotSceneSignal) setScene(status.scene);
      } catch { /* existing unavailable-state behavior */ }
      finally { if (alive) setReady(true); }
    });
    return () => {
      alive = false;
      unlisteners.forEach((off) => off());
    };
  }, [accept, applyStatus]);

  async function changeScene(next: DesktopLayerScene): Promise<boolean> {
    try {
      const status = await desktopLayerSetScene(next);
      ++sceneSignal.current;
      setScene(status.scene);
      return true;
    } catch {
      return false;
    }
  }

  // Capture the intent that created this handler. A slow file/task launch
  // from an older window may resolve after another native open request.
  const renderedSignal = openSignal.current;
  const renderedRevision = nativeRevision.current;
  async function close(): Promise<void> {
    if (renderedSignal !== openSignal.current || closingSignal.current === renderedSignal) return;
    const request = renderedSignal;
    closingSignal.current = request;
    try {
      const status = await desktopLayerCloseCabin(renderedRevision ?? undefined);
      if (status?.cabin_intent) applyStatus(status, request);
      else if (nativeRevision.current === null && request === openSignal.current && !status?.cabin_open) {
        accept({ open: false, focusSearch: false, zone: null, panel: null });
      }
    } catch {
      // Do not turn an unavailable native close into local success. Read back
      // authoritative visibility, leaving the current window available for retry.
      try { applyStatus(await desktopLayerStatus(), request); } catch { /* retain current state */ }
    } finally {
      if (closingSignal.current === request) closingSignal.current = null;
    }
  }

  return { ready, open: view.open, scene, focusSearchNonce, mode, searchScope, showCabin,
    zone: view.zone, openGeneration: view.generation, zoneIntentVersion: view.version, externalCustomVersion: view.externalCustomVersion,
    selectZone, assignDefaultZone, adaptZone,
    noteNonce, shelfNonce, changeScene, close };
}