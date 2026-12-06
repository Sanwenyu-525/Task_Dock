import { useEffect, useRef, useState } from "react";
import { Dialog, Select } from "../../../../components/ui";
import { EMPTY_ISSUE_DRAFT, ISSUE_KIND_LABEL, IssueFields, draftToIssueInput, type IssueDraft } from "../../../../components/collab/IssueFields";
import { createLifecycleIssue, type EntityRef, type LifecyclePlan } from "../../../../lib/developmentLifecycle";
import { errorMessage } from "../../../../lib/errors";
import { createRequestId, emptyRequestIdState, resolveRequestId } from "../../../../lib/projectHub/requestId";
import "../../../../components/collab/collab.css";

const requirementKinds = Object.entries(ISSUE_KIND_LABEL)
  .filter(([value]) => value !== "bug")
  .map(([value, label]) => ({ value: value as keyof typeof ISSUE_KIND_LABEL, label: value === "feature" ? "功能需求" : label }));

export function LifecycleIssueDialog({ workspaceProjectId, plans, preferredPlanId, bug, onClose, onCreated }: {
  workspaceProjectId: string;
  plans: LifecyclePlan[];
  preferredPlanId?: string;
  bug: boolean;
  onClose: () => void;
  onCreated: (ref: EntityRef, duplicates: number) => void;
}) {
  const writable = plans.filter((plan) => !plan.archived);
  const [planId, setPlanId] = useState(() => writable.find((plan) => plan.id === preferredPlanId)?.id
    ?? writable.find((plan) => plan.active)?.id ?? (writable.length === 1 ? writable[0].id : ""));
  const [draft, setDraft] = useState<IssueDraft>({ ...EMPTY_ISSUE_DRAFT, kind: bug ? "bug" : "feature" });
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const writing = useRef(false);
  const mounted = useRef(false);
  const requestId = useRef(emptyRequestIdState());

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const usablePlan = writable.some((plan) => plan.id === planId);

  async function submit() {
    if (writing.current || !usablePlan || !draft.title.trim()) return;
    const input = draftToIssueInput(draft);
    const request = resolveRequestId(requestId.current, JSON.stringify([planId, input]), createRequestId);
    requestId.current = request.state;
    writing.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const result = await createLifecycleIssue(workspaceProjectId, planId, { ...input, clientRequestId: request.id });
      if (!mounted.current) return;
      if (result.issue.projectId !== planId) throw new Error("新建工作项返回了不一致的计划");
      onCreated({ workspaceProjectId, planningProjectId: planId, id: result.issue.id, kind: "issue" }, result.duplicateCandidates.length);
    } catch (cause) {
      if (mounted.current) setFailure(errorMessage(cause));
    } finally {
      if (mounted.current) setBusy(false);
      writing.current = false;
    }
  }

  return <Dialog open title={bug ? "新建 Bug" : "新建需求"} onClose={() => !writing.current && onClose()}
    footer={<button type="button" className="btn primary" disabled={busy || !usablePlan || !draft.title.trim()}
      onClick={() => void submit()}>{busy ? "保存中…" : "保存"}</button>}>
    <div className="collab-create-form">
      <label>所属计划
        <Select value={planId} options={writable.map((plan) => ({ value: plan.id, label: plan.title }))}
          onChange={setPlanId} ariaLabel="所属计划" placeholder="选择计划" block disabled={busy} />
      </label>
      <IssueFields draft={draft} onChange={(value) => { if (!writing.current) setDraft(value); }} kindOptions={bug ? [] : requirementKinds} />
      {failure && <p role="alert">{failure}</p>}
    </div>
  </Dialog>;
}
