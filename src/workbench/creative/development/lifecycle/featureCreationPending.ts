import { createContext, useContext, useSyncExternalStore } from "react";
import { queryLifecycleObject, type EntityRef } from "../../../../lib/developmentLifecycle";
import {
  checkedFeaturePlanningLink, createLifecycleFeature, matchesScopedLifecycleRef, queryLifecycleFeatureCreationReceipt,
  queryLifecycleLinks, type CreateFeatureRequest, type HistoricalCreateFeatureReceipt,
} from "../../../../lib/developmentLifecycleTrace";
import { createExactLifecycleOperationStore, type ExactPending } from "./exactLifecycleOperation";

type NewFeature = Omit<CreateFeatureRequest, "operationId">;
type CreateResult = Awaited<ReturnType<typeof createLifecycleFeature>>;
type Pending = ExactPending<EntityRef, CreateFeatureRequest, HistoricalCreateFeatureReceipt>;

const sourceKey = (source: EntityRef) => JSON.stringify([source.workspaceProjectId, source.kind, source.id, source.planningProjectId]);
const expectedFeature = (original: Readonly<CreateFeatureRequest>, featureId: string): EntityRef => ({
  workspaceProjectId: original.workspaceProjectId, kind: "feature", id: featureId, planningProjectId: original.planningProjectId,
});

/** Keep the R16 public hook/API and scoped receipt semantics; share its exact
 * request state machine rather than implement a second one for retrospectives. */
export function createFeatureCreationStore() {
  return createExactLifecycleOperationStore<EntityRef, NewFeature, CreateFeatureRequest, CreateResult, HistoricalCreateFeatureReceipt>({
    key: source => source.kind === "issue" ? sourceKey(source) : null,
    accepts: (source, input) => Boolean(source.planningProjectId)
      && input.workspaceProjectId === source.workspaceProjectId && input.issueId === source.id,
    original: (input, operationId) => ({ ...input, operationId }),
    write: (_source, original) => createLifecycleFeature(original),
    fromWrite: (source, original, result) => {
      const link = checkedFeaturePlanningLink(result.link, source, expectedFeature(original, result.featureId));
      return { featureId: result.featureId, linkId: link.id };
    },
    read: (_source, original) => queryLifecycleFeatureCreationReceipt(original),
    checkedReceipt: ids => {
      if (!ids?.featureId?.trim() || !ids.linkId?.trim()) throw new Error("历史回执缺少有效标识，请重试核对。");
      return ids;
    },
    newerRevision: async (source, original) => {
      const latest = await queryLifecycleObject(source);
      return matchesScopedLifecycleRef(latest.item.ref, source)
        && typeof latest.item.nativeRevision === "number"
        && latest.item.nativeRevision > original.expectedIssueRevision;
    },
  });
}

const windowStore = createFeatureCreationStore();
/** Independent workbench/test hosts may isolate their own session; production uses this WebView's store. */
export const FeatureCreationStoreContext = createContext(windowStore);
export function usePendingFeatureCreation(source: EntityRef | null) {
  const store = useContext(FeatureCreationStoreContext);
  const pending = useSyncExternalStore(store.subscribe, () => store.get(source));
  return { pending, store };
}

/** Historical IDs are not live objects. Read the current target and its exact scoped relationship before navigation. */
export async function readCurrentFeatureCreation(pending: Pending) {
  const ids = pending.historicalReceipt!;
  const target = expectedFeature(pending.original, ids.featureId);
  // Existing links/read.rs inner joins the real source issue and target feature
  // with both planning_projects belonging to this root. checkedFeaturePlanningLink
  // then matches exact endpoints/plan/relation. No need to reread the source's
  // private description just to confirm the link. A truncated list without the
  // exact link cannot prove that the relationship is gone.
  const [feature, page] = await Promise.all([queryLifecycleObject(target), queryLifecycleLinks(target, 200)]);
  if (!matchesScopedLifecycleRef(feature.item.ref, target)) {
    throw new Error("当前对象归属与历史回执不一致，不能打开详情。");
  }
  // An exact returned row is positive evidence even if other rows were truncated.
  const current = page.links.find(link => link.id === ids.linkId);
  return { feature, link: current ? checkedFeaturePlanningLink(current, pending.source, target) : null, truncated: page.truncated };
}

export type PendingFeatureCreation = Pending;
