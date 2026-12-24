import { useEffect, useState } from "react";
import { WorkspaceState } from "../../../../components/ui";
import { projectHubPlanList } from "../../../../lib/bridge";
import type { EntityRef, LifecyclePlan } from "../../../../lib/developmentLifecycle";
import { useWorkbenchPageActive } from "../../../../lib/windowHost";
import LifecycleQualityView from "./LifecycleQualityView";
import LifecycleReleasesView from "./LifecycleReleasesView";
import { LifecycleToolbar, type LifecycleFilters } from "./LifecycleViews";
import { DEFAULT_FILTERS, readViewFilters, saveViewPreference } from "./lifecyclePreferences";
import { useLifecycleItems } from "./useLifecycleQuery";
import { useLifecycleResource } from "./useLifecycleResource";
import { candidateBaselineState } from "./releaseCandidateBaseline";

export function LifecycleQualityPage({ root, active, readOnly, feature, onFeature, onEvidence, onPlans, onCapability }: {
  root: string; active: boolean; readOnly: boolean; feature?: EntityRef | null;
  onFeature: (ref: EntityRef) => void; onEvidence: () => void; onPlans: () => void; onCapability?: () => void;
}) {
  const pageActive = useWorkbenchPageActive();
  const visible = active && pageActive !== false;
  const key = "task-dock:lifecycle:" + root + ":view:quality:filters";
  const [filters, setFilters] = useState<LifecycleFilters>(() => ({
    // 独立质量页只提供计划范围，不能继续用旧视图的隐藏计划编号过滤。
    ...readViewFilters(key, DEFAULT_FILTERS), planningProjectId: undefined, type: "feature", status: "all", priority: "all",
  }));
  const [revision, setRevision] = useState(0);
  const [detail, setDetail] = useState(false);
  const [query, setQuery] = useState(() => filters.query.trim());
  useEffect(() => {
    const timeout = window.setTimeout(() => setQuery(filters.query.trim()), 200);
    return () => window.clearTimeout(timeout);
  }, [filters.query]);

  useEffect(() => { saveViewPreference(key, JSON.stringify(filters)); }, [key, filters]);
  const refresh = () => setRevision(value => value + 1);
  const hasFilters = filters.planScope !== "project" || Boolean(filters.query);
  const [selected, setSelected] = useState<EntityRef | null>(feature ?? null);
  useEffect(() => { setSelected(feature ?? null); }, [feature]);
  const scopedFeature = selected?.workspaceProjectId === root && (selected.kind === "feature" || selected.kind === "item") ? selected : null;
  return <>
    {!detail && <LifecycleToolbar filters={filters} onFiltersChange={setFilters} plans={[]}
      typeLocked statusOptions={[]} priorityOptions={[]}
      onClear={hasFilters ? () => { setQuery(""); setFilters({ ...DEFAULT_FILTERS, type: "feature" }); } : undefined} />}
    <LifecycleQualityView request={{ workspaceProjectId: root, planScope: filters.planScope,
      planningProjectId: filters.planningProjectId, query, typeFilter: "feature" }}
      selected={scopedFeature} active={visible} revision={revision} readOnly={readOnly}
      onSelect={setSelected} onClear={() => setSelected(null)} onFeature={onFeature} onEvidence={onEvidence} onPlans={onPlans}
      onCapability={onCapability}
      onChanged={refresh} onDetailChange={setDetail} />
  </>;
}

export function LifecycleReleasesPage({ root, active, readOnly, releaseId, onReturn, onSelect, newDraftRequest }: {
  root: string; active: boolean; readOnly: boolean; releaseId?: string;
  onReturn?: () => void; onSelect: (ref: EntityRef) => void;
  newDraftRequest?: { token: number; items: readonly { kind: "deliverable"; id: string; title: string; detail: string }[] } | null;
}) {
  const pageActive = useWorkbenchPageActive();
  const visible = active && pageActive !== false;
  const [revision, setRevision] = useState(0);
  // Candidate and recovery plans are loaded for this page, not derived from any
  // hidden worklist after its user may have filtered it to another scope.
  const candidates = useLifecycleItems({ workspaceProjectId: root, planScope: "project", limit: 50 }, visible, revision);
  const planList = useLifecycleResource<LifecyclePlan[]>(root, async () => {
    const plans = await projectHubPlanList(root);
    if (plans.some(plan => plan.projectId !== root)) throw new Error("发布计划不属于当前项目");
    return plans.map(plan => ({ id: plan.id, title: plan.name, archived: plan.archived, active: plan.isActive }));
  }, visible, revision);
  const plans = planList.data ?? candidates.data?.plans;
  const refresh = () => setRevision(value => value + 1);
  return <>
    {onReturn && <button type="button" className="btn ghost small" onClick={onReturn}>返回来源需求</button>}
    {planList.error && !plans && <WorkspaceState kind="error" density="inline" title="无法读取复盘关联计划"
      hint={planList.error.message} action={<button type="button" className="btn small" onClick={refresh}>重试读取计划</button>} />}
    <LifecycleReleasesView root={root} candidateBaseline={candidateBaselineState(candidates)} plans={plans ?? []}
      active={visible} revision={0} readOnly={readOnly} onSelect={onSelect} onChanged={refresh} onRetryCandidates={refresh}
      targetReleaseId={releaseId} newDraftRequest={newDraftRequest} />
  </>;
}
