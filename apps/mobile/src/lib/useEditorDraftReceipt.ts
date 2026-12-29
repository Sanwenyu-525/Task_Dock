/** Editor-only receipt wait: the existing engine owns the sole network
 * worker, source, local Wi-Fi and capability guards. This hook owns only the
 * top editor's visibility and exact current submission evidence. */
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { connectionSignal } from "../db/syncConnection";
import { matchesDraftReceipt } from "./novelDraftReceiptUi";
import { registerEditorDraftReceiptLease } from "./sync/autoSync";
import { useCurrentDraftReceipt, type ReceiptReadOwner } from "./useDraftReceipt";
import type { NovelDraftOutboxRecord } from "./novelDraftOutbox";

interface FocusVisit { active: boolean; epoch: number }
interface ActiveLease {
  projectId: string;
  chapterId: string;
  signal: AbortSignal;
  pairingId: string;
  record: NovelDraftOutboxRecord;
  focusEpoch: number;
  opId: string;
  payloadHash: string;
  stop: () => void;
}
export function useEditorDraftReceipt(owner: ReceiptReadOwner) {
  // App renders only renderRoute(top), keyed by route UID. A committed mount
  // is the real active editor, never a cached background tab. Native app
  // visibility is an additional independent requirement.
  const focusRef = useRef<FocusVisit>({ active: AppState.currentState === "active", epoch: 0 });
  const [focus, setFocus] = useState(focusRef.current);
  const leaseRef = useRef<ActiveLease | null>(null);
  const release = useCallback(() => {
    const active = leaseRef.current;
    leaseRef.current = null;
    active?.stop();
  }, []);
  useLayoutEffect(() => {
    let mounted = true;
    const transition = (active: boolean) => {
      if (!mounted || focusRef.current.active === active) return;
      // Revoke synchronously on background; a queued wait cannot keep using
      // the hidden editor until the next React render.
      if (!active) release();
      const next = { active, epoch: focusRef.current.epoch + 1 };
      focusRef.current = next;
      setFocus(next);
    };
    const subscription = AppState.addEventListener("change", state => transition(state === "active"));
    transition(AppState.currentState === "active"); // sample after registering
    return () => {
      mounted = false;
      release();
      focusRef.current = { active: false, epoch: focusRef.current.epoch + 1 };
      subscription.remove();
    };
  }, [release]);

  const read = useCurrentDraftReceipt({
    ...owner, enabled: owner.enabled && focus.active, focusEpoch: focus.epoch,
  });
  const { projectId, chapterId, record, signal, pairingId, enabled } = owner;

  // Reconcile at commit; do not tear down and recreate the engine's single
  // waiter merely because a committed data revision triggers a re-read.
  useLayoutEffect(() => {
    const isFocused = () => focus.active && focusRef.current.active && focusRef.current.epoch === focus.epoch;
    if (!enabled || !isFocused() || !signal || signal.aborted || signal !== connectionSignal() ||
        !record || record.held || !pairingId || record.projectId !== projectId || record.chapterId !== chapterId) {
      release();
      return;
    }
    const prior = leaseRef.current;
    const sameOwner = prior && prior.projectId === projectId && prior.chapterId === chapterId &&
      prior.signal === signal && prior.pairingId === pairingId && prior.record === record && prior.focusEpoch === focus.epoch;
    if (read.state === "loading") {
      // No new lease from a loading read. Keep an already-proved same
      // frozen submission during a transient local reread; the engine must
      // independently recheck actual ledger state before each private query.
      if (!sameOwner) release();
      return;
    }
    if (read.state !== "ready" || !matchesDraftReceipt(read.evidence, record, pairingId) ||
        read.evidence.remoteAvailability === "unavailable" ||
        (read.evidence.remote && read.evidence.remote.status !== "pending")) {
      release(); // disappeared/failed evidence, unsupported host, or terminal
      return;
    }
    const { opId, payloadHash } = read.evidence;
    if (prior && sameOwner && prior.opId === opId && prior.payloadHash === payloadHash) return;
    release();
    let stopWorker: (() => void) | undefined;
    try {
      stopWorker = registerEditorDraftReceiptLease({ projectId, chapterId, signal });
    } catch {
      // A worker registration error affects only automatic receipt checking.
      // Preserve the displayed private draft and the existing manual actions.
      return;
    }
    const lease: ActiveLease = {
      projectId, chapterId, signal, pairingId, record, focusEpoch: focus.epoch, opId, payloadHash,
      stop: () => { signal.removeEventListener("abort", onAbort); stopWorker?.(); },
    };
    const onAbort = () => { if (leaseRef.current === lease) release(); };
    leaseRef.current = lease;
    signal.addEventListener("abort", onAbort, { once: true });
    if (!isFocused() || signal.aborted || signal !== connectionSignal()) release();
  }, [projectId, chapterId, record, signal, pairingId, enabled, focus, read, release]);
  return read;
}
