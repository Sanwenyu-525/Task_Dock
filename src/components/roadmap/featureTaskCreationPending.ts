import { createContext, useContext, useSyncExternalStore } from "react";
import { createFeatureTask, listFeatureTaskLinks, listTaskFeatureLinks, queryFeatureTaskCreationReceipt,
  type CreateFeatureTaskRequest, type CreatedFeatureTask } from "../../lib/featureTaskLinks";
import { queryLifecycleObject } from "../../lib/developmentLifecycle";
import { createExactLifecycleOperationStore, type ExactPending } from "../../lib/projectHub/exactLifecycleOperation";

type Scope = Pick<CreateFeatureTaskRequest, "workspaceProjectId" | "planningProjectId" | "featureId">;
type Input = Omit<CreateFeatureTaskRequest, "operationId">;
type Receipt = { taskId: string; linkId: string };
export type PendingFeatureTask = ExactPending<Scope, CreateFeatureTaskRequest, Receipt>;
const checkedReceipt = (receipt: Receipt) => {
  if (!receipt?.taskId?.trim() || !receipt.linkId?.trim()) throw new Error("历史任务回执缺少有效标识，请重试核对。");
  return receipt;
};

/** One exact original request per real feature scope in this WebView. This
 * uses the same recovery engine as feature creation and release feedback.
 * Never store original task text in persistent storage or log it. */
export function createFeatureTaskRecoveryStore() {
  return createExactLifecycleOperationStore<Scope, Input, CreateFeatureTaskRequest, CreatedFeatureTask, Receipt>({
    key: source => source.workspaceProjectId && source.planningProjectId && source.featureId
      ? JSON.stringify([source.workspaceProjectId, source.planningProjectId, source.featureId]) : null,
    accepts: (source, input) => input.workspaceProjectId === source.workspaceProjectId
      && input.planningProjectId === source.planningProjectId && input.featureId === source.featureId,
    original: (input, operationId) => ({ ...input, operationId }),
    write: (_source, original) => createFeatureTask(original),
    fromWrite: (_source, _original, result) => {
      if (typeof result?.replayed !== "boolean") throw new Error("未收到完整的任务关联回执。");
      return checkedReceipt({ taskId: result.taskId, linkId: result.linkId });
    },
    read: (_source, original) => queryFeatureTaskCreationReceipt(original),
    checkedReceipt,
    newerRevision: async (source, original) => {
      const { item } = await queryLifecycleObject({ workspaceProjectId: source.workspaceProjectId,
        planningProjectId: source.planningProjectId, kind: "feature", id: source.featureId });
      return item.ref.workspaceProjectId === source.workspaceProjectId && item.ref.planningProjectId === source.planningProjectId
        && item.ref.kind === "feature" && item.ref.id === source.featureId && typeof item.nativeRevision === "number"
        && item.nativeRevision > original.expectedFeatureRevision;
    },
  });
}
const windowStore = createFeatureTaskRecoveryStore();
export const FeatureTaskRecoveryStoreContext = createContext(windowStore);
export function usePendingFeatureTaskCreation(source: Scope | null) {
  const store = useContext(FeatureTaskRecoveryStoreContext);
  const pending = useSyncExternalStore(store.subscribe, () => store.get(source));
  return { pending, store };
}

/** The receipt refers to the original IDs, never a replacement link. This
 * read returns actual current task/feature links with exact root, plan, IDs,
 * relation and no list truncation. Opening the live task still goes through
 * the existing scoped task detail entry. */
export async function hasCurrentFeatureTaskRelation(pending: PendingFeatureTask) {
  const receipt = checkedReceipt(pending.historicalReceipt!);
  const source = pending.source;
  // Feature-side query verifies its actual current root ownership; task-side
  // query verifies task existence and returns the feature's actual plan.
  // Neither read needs to expose either object's private description.
  const [featureLinks, taskLinks] = await Promise.all([
    listFeatureTaskLinks(source.workspaceProjectId, source.featureId),
    listTaskFeatureLinks(source.workspaceProjectId, receipt.taskId),
  ]);
  const same = (row: { id: string; task_id: string; workspace_project_id: string; feature_id: string; relation: string }) =>
    row.id === receipt.linkId && row.task_id === receipt.taskId
    && row.workspace_project_id === source.workspaceProjectId && row.feature_id === source.featureId
    && row.relation === pending.original.relation;
  return featureLinks.some(same) && taskLinks.some(row => same(row) && row.project_id === source.planningProjectId);
}
