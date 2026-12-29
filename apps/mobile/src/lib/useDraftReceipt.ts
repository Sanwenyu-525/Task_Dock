import { useEffect, useState, useSyncExternalStore } from "react";
import { readCurrentLegacyDraftReceipt } from "../db/legacyDraftReceipts";
import { connectionSignal } from "../db/syncConnection";
import { matchesDraftReceipt, type DraftReceiptRead } from "./novelDraftReceiptUi";
import type { NovelDraftOutboxRecord } from "./novelDraftOutbox";
import { getLocalDataRevision, subscribeLocalChange } from "./sync/localChange";
import { getSyncDataRevision, subscribeSyncDataChanged } from "./sync/refreshSignal";

const committedVersion = () => getLocalDataRevision() + getSyncDataRevision();
function subscribe(listener: () => void) {
  const stopLocal = subscribeLocalChange(listener), stopSync = subscribeSyncDataChanged(listener);
  return () => { stopLocal(); stopSync(); };
}
/** Observe existing commit notifications, never schedule network or save drafts. */
export function useDraftReceiptRevision() {
  return useSyncExternalStore(subscribe, committedVersion);
}
export interface ReceiptReadOwner {
  projectId: string;
  chapterId: string;
  signal: AbortSignal | null;
  record: NovelDraftOutboxRecord | null;
  pairingId?: string;
  enabled: boolean;
  /** Foreground visits are distinct even if inactive→active is React-batched. */
  focusEpoch?: number;
}
function sameOwner(a: ReceiptReadOwner, b: ReceiptReadOwner) {
  return a.projectId === b.projectId && a.chapterId === b.chapterId && a.signal === b.signal &&
    a.record === b.record && a.pairingId === b.pairingId && a.enabled === b.enabled && a.focusEpoch === b.focusEpoch;
}
export function useCurrentDraftReceipt(owner: ReceiptReadOwner): DraftReceiptRead {
  const revision = useDraftReceiptRevision();
  const { projectId, chapterId, signal, record, pairingId, enabled, focusEpoch } = owner;
  const [verified, setVerified] = useState<{ owner: ReceiptReadOwner; revision: number; read: DraftReceiptRead } | null>(null);
  useEffect(() => {
    if (!enabled || !record || !signal || signal.aborted || signal !== connectionSignal() ||
        record.held || !pairingId || record.projectId !== projectId || record.chapterId !== chapterId) return;
    let cancelled = false;
    const captured = { projectId, chapterId, signal, record, pairingId, enabled, focusEpoch };
    const active = () => !cancelled && !signal.aborted && signal === connectionSignal();
    const publish = (read: DraftReceiptRead) => {
      if (active()) setVerified({ owner: captured, revision, read });
    };
    const invalidate = () => {
      cancelled = true;
      setVerified(previous => previous?.owner.signal === signal ? null : previous);
    };
    signal.addEventListener("abort", invalidate, { once: true });
    void readCurrentLegacyDraftReceipt(projectId, chapterId, signal, record).then(evidence => {
      publish(evidence && matchesDraftReceipt(evidence, record, pairingId)
        ? { state: "ready", evidence } : { state: "unverified" });
    }).catch(() => publish({ state: "unavailable" }));
    return () => { cancelled = true; signal.removeEventListener("abort", invalidate); };
  }, [projectId, chapterId, signal, record, pairingId, enabled, focusEpoch, revision]);
  if (!record) return { state: "none" };
  if (!enabled || !signal || signal.aborted || signal !== connectionSignal() || !pairingId || record.held ||
      record.projectId !== projectId || record.chapterId !== chapterId) return { state: "unverified" };
  // A new draft/route/commit invalidates the previous result in the render,
  // before passive effects run. Late promises cannot decorate another draft.
  return verified && verified.revision === revision && sameOwner(verified.owner, owner)
    ? verified.read : { state: "loading" };
}
