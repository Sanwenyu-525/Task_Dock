import { normalizeError, type AppError } from "../errors";
import { createRequestId } from "./requestId";

type OriginalRequest = { operationId: string };
type Observation<Receipt> = { state: "notObserved" } | { state: "committed"; historicalReceipt: Receipt };
export type ExactPending<Scope, Original, Receipt> = {
  source: Scope;
  original: Readonly<Original>;
  phase: "writing" | "unknown" | "checking" | "committed";
  error: AppError | null;
  notObserved: boolean;
  exactConflict: boolean;
  historicalReceipt?: Receipt;
};
type WriteOutcome<Result, Original> = { state: "saved"; result: Result; original: Readonly<Original> }
  | { state: "failed"; error: AppError; uncertain: boolean } | { state: "blocked" };
type CheckOutcome = "committed" | "unknown" | "revisionChanged" | "blocked";

type Domain<Scope, Input, Original extends OriginalRequest, Result, Receipt> = {
  key(source: Scope): string | null;
  accepts(source: Scope, input: Input): boolean;
  original(input: Input, operationId: string): Original;
  write(source: Scope, original: Readonly<Original>): Promise<Result>;
  fromWrite(source: Scope, original: Readonly<Original>, result: Result): Receipt;
  read(source: Scope, original: Readonly<Original>): Promise<Observation<Receipt>>;
  checkedReceipt(receipt: Receipt): Receipt;
  newerRevision(source: Scope, original: Readonly<Original>): Promise<boolean>;
};

const definiteFirstFailure = (error: AppError) => !error.legacy
  && ["CONFLICT", "NOT_FOUND", "PERMISSION_DENIED", "PERMISSION_REQUIRED", "VALIDATION_ERROR"].includes(error.code);

/**
 * The existing feature-creation recovery semantics, factored into one
 * WebView-local exact-operation store. No persistence, network or generic IPC
 * is introduced here. Each domain supplies its own scoped typed write/read.
 */
export function createExactLifecycleOperationStore<Scope extends object, Input, Original extends OriginalRequest, Result, Receipt>(
  domain: Domain<Scope, Input, Original, Result, Receipt>,
) {
  type Entry = ExactPending<Scope, Original, Receipt>;
  const entries = new Map<string, Entry>();
  const listeners = new Set<() => void>();
  const publish = (source: Scope, next: Entry | null) => {
    const key = domain.key(source);
    if (key === null) return;
    if (next) entries.set(key, next); else entries.delete(key);
    for (const notify of listeners) notify();
  };
  const get = (source: Scope | null) => {
    const key = source ? domain.key(source) : null;
    return key === null ? null : entries.get(key) ?? null;
  };
  async function write(entry: Entry, retry: boolean): Promise<WriteOutcome<Result, Original>> {
    publish(entry.source, { ...entry, phase: "writing", error: null, notObserved: false });
    try {
      const result = await domain.write(entry.source, entry.original);
      const historicalReceipt = domain.fromWrite(entry.source, entry.original, result);
      publish(entry.source, { ...entry, phase: "committed", error: null, historicalReceipt });
      return { state: "saved", result, original: entry.original };
    } catch (cause) {
      const error = normalizeError(cause);
      const uncertain = retry || !definiteFirstFailure(error);
      publish(entry.source, uncertain ? { ...entry, phase: "unknown", error, notObserved: false,
        exactConflict: retry && !error.legacy && error.code === "CONFLICT" } : null);
      return { state: "failed", error, uncertain };
    }
  }
  async function observe(entry: Entry): Promise<Receipt | null> {
    const observed = await domain.read(entry.source, entry.original);
    if (observed.state === "committed") return domain.checkedReceipt(observed.historicalReceipt);
    if (observed.state !== "notObserved") throw new Error("无法识别历史回执状态，请重试核对。");
    return null;
  }
  return {
    get,
    subscribe(notify: () => void) { listeners.add(notify); return () => { listeners.delete(notify); }; },
    start(source: Scope, input: Input): Promise<WriteOutcome<Result, Original>> {
      if (get(source) || domain.key(source) === null || !domain.accepts(source, input)) {
        return Promise.resolve({ state: "blocked" });
      }
      const original = Object.freeze(domain.original(input, createRequestId()));
      return write({ source: { ...source }, original, phase: "writing", error: null,
        notObserved: false, exactConflict: false }, false);
    },
    retry(source: Scope): Promise<WriteOutcome<Result, Original>> {
      const entry = get(source);
      return entry?.phase === "unknown" ? write(entry, true) : Promise.resolve({ state: "blocked" });
    },
    async check(source: Scope): Promise<CheckOutcome> {
      const entry = get(source);
      if (entry?.phase !== "unknown") return "blocked";
      publish(source, { ...entry, phase: "checking", error: null });
      try {
        const committed = (receipt: Receipt) => {
          publish(source, { ...entry, phase: "committed", error: null, historicalReceipt: receipt });
          return "committed" as const;
        };
        let observed = await observe(entry);
        if (observed !== null) return committed(observed);
        // NotObserved alone is never proof of no commit. Only an exact retry's
        // structured conflict + newer authoritative CAS + a second observation
        // (ordered AFTER the revised object read) can settle a stale request.
        if (entry.exactConflict && await domain.newerRevision(entry.source, entry.original)) {
          observed = await observe(entry);
          if (observed !== null) return committed(observed);
          publish(source, null);
          return "revisionChanged";
        }
        publish(source, { ...entry, phase: "unknown", error: null, notObserved: true });
        return "unknown";
      } catch (cause) {
        publish(source, { ...entry, phase: "unknown", error: normalizeError(cause), notObserved: false });
        return "unknown";
      }
    },
    acknowledge(source: Scope, operationId: string) {
      const entry = get(source);
      if (entry?.phase === "committed" && entry.original.operationId === operationId) publish(source, null);
    },
  };
}
