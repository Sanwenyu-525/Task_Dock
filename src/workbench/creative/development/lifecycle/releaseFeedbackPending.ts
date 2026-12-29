import { createContext, useContext, useSyncExternalStore } from "react";
import {
  queryLifecycleReleases, queryLifecycleReleaseFeedbackReceipt, writeLifecycleRelease,
  type LifecycleReleaseFeedbackAction,
} from "../../../../lib/developmentLifecycleDelivery";
import { createExactLifecycleOperationStore } from "./exactLifecycleOperation";

type Scope = { root: string; releaseId: string };
type Input = Omit<LifecycleReleaseFeedbackAction, "operationId">;
type HistoricalReceipt = { issueId: string };
const checkedReceipt = (ids: HistoricalReceipt) => {
  if (!ids?.issueId?.trim()) throw new Error("历史反馈回执缺少有效标识，请重试核对。");
  return ids;
};

/** One unresolved original feedback per exact release and root. Its original
 * request also carries the selected plan, kind, revision and all text; none
 * may change during recovery. The WebView session retains it across dialog
 * and project-page unmounts, never in localStorage or on disk. */
export function createReleaseFeedbackStore() {
  return createExactLifecycleOperationStore<Scope, Input, LifecycleReleaseFeedbackAction, string, HistoricalReceipt>({
    key: source => source.root && source.releaseId ? JSON.stringify([source.root, source.releaseId]) : null,
    accepts: (source, input) => input.kind === "feedback" && input.releaseId === source.releaseId && Boolean(input.planningProjectId),
    original: (input, operationId) => ({ ...input, operationId }),
    write: (source, original) => writeLifecycleRelease(source.root, original),
    fromWrite: (_source, _original, issueId) => checkedReceipt({ issueId }),
    read: (source, original) => queryLifecycleReleaseFeedbackReceipt(source.root, original),
    checkedReceipt,
    newerRevision: async (source, original) => {
      const value = await queryLifecycleReleases(source.root, { releaseId: source.releaseId });
      const latest = value.releases.find(row => row.id === source.releaseId);
      return typeof latest?.revision === "number" && latest.revision > original.expectedRevision;
    },
  });
}
const windowStore = createReleaseFeedbackStore();
export const ReleaseFeedbackStoreContext = createContext(windowStore);
export function usePendingReleaseFeedback(source: Scope | null) {
  const store = useContext(ReleaseFeedbackStoreContext);
  const pending = useSyncExternalStore(store.subscribe, () => store.get(source));
  return { pending, store };
}
