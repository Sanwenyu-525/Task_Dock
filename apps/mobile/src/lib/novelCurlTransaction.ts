import { readerPageTurnConfirmed, type ReaderPageTurn } from "./novelPageInteraction";

export interface ReaderCurlObservation {
  sourceKey: string;
  generation: string;
  observedTop: number;
}

export type ReaderCurlIntent = "commit" | "cancel";
export type ReaderCurlResult = "committed" | "canceled" | "invalidated" | "unavailable" | "rollback-unconfirmed" | "commit-unconfirmed";

export interface ReaderCurlTransaction {
  turn: ReaderPageTurn;
  signal: AbortSignal;
  /** Source and layout still match; cancellation may restore same-scope native Y. */
  sameLayout: () => boolean;
  /** Also checks mode, selection, search, read-aloud/overlay and cancellation. */
  eligible: () => boolean;
  captureOutgoing: () => Promise<boolean>;
  /** Speculative scroll; no progress/session/anchor persistence. */
  stage: () => Promise<ReaderCurlObservation | null>;
  captureTarget: () => Promise<boolean>;
  onPrepared: () => void;
  waitForIntent: () => Promise<ReaderCurlIntent>;
  settle: (complete: boolean) => Promise<boolean>;
  /** Host rechecks source, scope, scroll and transaction; never writes on cancel. */
  finish: (intent: ReaderCurlIntent) => Promise<ReaderCurlObservation | null>;
  release: () => Promise<unknown>;
}

function fromConfirmed(turn: ReaderPageTurn, actual: ReaderCurlObservation | null): boolean {
  return !!actual && actual.sourceKey === turn.sourceKey && actual.generation === turn.generation &&
    Number.isFinite(actual.observedTop) && Math.abs(actual.observedTop - turn.fromTop) <= 1;
}

/** No failure is called an animation success. Once a speculative stage was
 * attempted, same-layout failures must restore fromTop before the overlay
 * is removed. If source/layout changed, never issue a stale scroll. The host
 * owns factual error feedback and must cancel late operations using the nonce. */
export async function executeReaderCurlTransaction(adapter: ReaderCurlTransaction): Promise<ReaderCurlResult> {
  const eligible = () => !adapter.signal.aborted && adapter.sameLayout() && adapter.eligible();
  let staged = false;
  let commitAttempted = false;
  let rolledBack = false;
  async function rollback(visualCancel: boolean): Promise<ReaderCurlResult> {
    if (!staged) return adapter.sameLayout() ? "unavailable" : "invalidated";
    if (!adapter.sameLayout()) return "invalidated";
    if (visualCancel) {
      try { await adapter.settle(false); } catch { /* restore actual position regardless of visual failure */ }
    }
    if (!adapter.sameLayout()) return "invalidated";
    if (rolledBack) return "rollback-unconfirmed";
    rolledBack = true;
    try {
      const actual = await adapter.finish("cancel");
      return !adapter.sameLayout() ? "invalidated" : fromConfirmed(adapter.turn, actual) ? "canceled" : "rollback-unconfirmed";
    } catch {
      return adapter.sameLayout() ? "rollback-unconfirmed" : "invalidated";
    }
  }
  try {
    if (!eligible() || !await adapter.captureOutgoing()) return "unavailable";
    if (!eligible()) return "invalidated";
    staged = true; // A failed/rejected stage may already have moved native Y.
    const target = await adapter.stage();
    if (!eligible() || !target || !readerPageTurnConfirmed(adapter.turn, target)) return await rollback(false);
    if (!await adapter.captureTarget() || !eligible()) return await rollback(false);
    adapter.onPrepared();
    const intent = await adapter.waitForIntent();
    if (intent !== "commit" || !eligible()) return await rollback(true);
    if (!await adapter.settle(true) || !eligible()) return await rollback(false);
    // No duplicate commit/retry or blind restoration after an ambiguous
    // commit attempt. The host must report authoritative actual position.
    commitAttempted = true;
    const actual = await adapter.finish("commit");
    if (!adapter.sameLayout()) return "invalidated";
    return actual && readerPageTurnConfirmed(adapter.turn, actual) ? "committed" : "commit-unconfirmed";
  } catch {
    if (commitAttempted) return adapter.sameLayout() ? "commit-unconfirmed" : "invalidated";
    return await rollback(false);
  } finally {
    try { await adapter.release(); } catch { /* native detach/nonce invalidation owns final disposal */ }
  }
}
