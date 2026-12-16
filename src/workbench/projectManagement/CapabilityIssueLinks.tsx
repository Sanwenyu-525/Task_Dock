//! 能力需求 → 来源需求（FLOW-03 扩展）。
//!
//! 定位：回答「这条能力需求转化或关联了哪些研发需求」。
//! 边界：关系只表达来源，不自动改写能力需求状态（open/resolved/waived 仍人工维护），
//! 也不参与功能验收；转需求是唯一会自动创建研发需求的入口，并与来源关联同事务。

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowUpRight, Link2, RefreshCw, X } from "lucide-react";
import type { ProjectHubCapability, ProjectPlanContainer } from "../../lib/bridge";
import { projectHubPlanList } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { EMPTY_ISSUE_DRAFT, ISSUE_KIND_LABEL, type IssueDraft } from "../../components/collab/IssueFields";
import { Select, WorkspaceState } from "../../components/ui";
import Spinner from "../../components/ui/Spinner";
import {
  queryLifecycleCapabilityLinks,
  type LifecycleCapabilityIssueLink,
} from "../../lib/developmentLifecycleDelivery";
import { linkLifecycleObjects, unlinkLifecycleObjects } from "../../lib/developmentLifecycleTrace";
import { queryLifecycleItems, type EntityRef, type LifecyclePlan, type WorkItem } from "../../lib/developmentLifecycle";
import { createRequestId, emptyRequestIdState, resolveRequestId, type RequestIdState } from "../../lib/projectHub/requestId";
import { LifecycleIssueDialog } from "../creative/development/lifecycle/LifecycleIssueDialog";
import { LIFECYCLE_NATIVE_STATUS_LABELS } from "../creative/development/lifecycle/lifecycleStatus";
import { currentLevelLabel, necessityLabel, targetLevelLabel } from "./labels";

interface CapabilityIssueLinksProps {
  projectId: string;
  capability: ProjectHubCapability;
  readOnly: boolean;
  onNotice: (kind: "ok" | "error" | "info", text: string) => void;
  onOpenIssue: (ref: EntityRef) => void;
}

function issueKindLabel(kind: string) {
  if (kind === "feature") return "功能需求";
  return ISSUE_KIND_LABEL[kind as keyof typeof ISSUE_KIND_LABEL] ?? "需求";
}

function capabilityDraft(capability: ProjectHubCapability): IssueDraft {
  const lines = [
    `来源：能力需求「${capability.name}」`,
    capability.description ? `能力说明：${capability.description}` : "",
    `必要程度：${necessityLabel(capability.necessity)}；当前水平：${currentLevelLabel(capability)}；目标水平：${targetLevelLabel(capability)}`,
    capability.impact ? `缺口影响：${capability.impact}` : "",
    capability.alternative ? `备选方案：${capability.alternative}` : "",
  ].filter(Boolean);
  return {
    ...EMPTY_ISSUE_DRAFT,
    kind: "feature",
    title: Array.from(`补齐能力：${capability.name}`).slice(0, 200).join(""),
    description: lines.join("\n"),
  };
}

export default function CapabilityIssueLinks({
  projectId,
  capability,
  readOnly,
  onNotice,
  onOpenIssue,
}: CapabilityIssueLinksProps) {
  const [links, setLinks] = useState<LifecycleCapabilityIssueLink[] | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [candidates, setCandidates] = useState<WorkItem[] | null>(null);
  const [candidatesError, setCandidatesError] = useState<string | null>(null);
  const [picked, setPicked] = useState("");
  const [converting, setConverting] = useState(false);
  const [plans, setPlans] = useState<LifecyclePlan[] | null>(null);
  const [plansLoading, setPlansLoading] = useState(false);
  const requestRef = useRef<RequestIdState>(emptyRequestIdState());
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    setStatus("loading");
    setError(null);
    try {
      const page = await queryLifecycleCapabilityLinks(projectId, capability.id, 50);
      if (!mounted.current) return;
      // 只接受本项目、当前能力需求的 sourced_from 关系行。
      setLinks(
        page.links.filter(
          (link) =>
            link.relation === "sourced_from" &&
            link.requirementId === capability.id &&
            link.planningProjectId.length > 0,
        ),
      );
      setTruncated(page.truncated);
      setStatus("ready");
    } catch (cause) {
      if (!mounted.current) return;
      setError(errorMessage(cause));
      setLinks([]);
      setStatus("error");
    }
  }, [projectId, capability.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const open = capability.status === "open";
  const writable = !readOnly && open;
  const linkedIds = new Set((links ?? []).map((link) => link.issueId));
  const options = (candidates ?? [])
    .filter((row) => !linkedIds.has(row.ref.id))
    .map((row) => ({ value: row.ref.id, label: `需求 · ${row.title}` }));
  const target = (candidates ?? []).find((row) => row.ref.id === picked);

  async function openPicker() {
    if (busy || !writable) return;
    setPicking(true);
    setActionError(null);
    if (candidates) return;
    try {
      const page = await queryLifecycleItems({ workspaceProjectId: projectId, planScope: "history", limit: 100 });
      if (!mounted.current) return;
      setCandidates(page.items.filter((row) => row.ref.kind === "issue" && !row.archived && row.displayKind !== "bug"));
      setCandidatesError(null);
    } catch (cause) {
      if (!mounted.current) return;
      setCandidates([]);
      setCandidatesError(errorMessage(cause));
    }
  }

  async function connect() {
    if (busy || !writable || !target) return;
    const revision = target.nativeRevision;
    if (typeof revision !== "number") {
      setActionError("这条需求没有可用的修订号，请刷新后重试。");
      return;
    }
    const signature = JSON.stringify(["capability-source-link", capability.id, target.ref.id]);
    const identity = resolveRequestId(requestRef.current, signature, createRequestId);
    requestRef.current = identity.state;
    setBusy(true);
    setActionError(null);
    try {
      await linkLifecycleObjects({
        workspaceProjectId: projectId,
        issueId: target.ref.id,
        targetKind: "capability",
        targetId: capability.id,
        relation: "sourced_from",
        expectedIssueRevision: revision,
        expectedTargetRevision: capability.revision,
        operationId: identity.id,
      });
      requestRef.current = emptyRequestIdState();
      if (!mounted.current) return;
      setPicked("");
      setPicking(false);
      onNotice("ok", `已将「${target.title}」登记为来源需求`);
      await load();
    } catch (cause) {
      if (!mounted.current) return;
      setActionError(errorMessage(cause));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function disconnect(link: LifecycleCapabilityIssueLink) {
    if (busy || readOnly) return;
    const signature = JSON.stringify(["capability-source-unlink", link.linkId]);
    const identity = resolveRequestId(requestRef.current, signature, createRequestId);
    requestRef.current = identity.state;
    setBusy(true);
    setActionError(null);
    try {
      await unlinkLifecycleObjects({
        workspaceProjectId: projectId,
        linkId: link.linkId,
        expectedIssueRevision: link.issueRevision,
        operationId: identity.id,
      });
      requestRef.current = emptyRequestIdState();
      if (!mounted.current) return;
      onNotice("ok", `已解除与「${link.title}」的来源关联`);
      await load();
    } catch (cause) {
      if (!mounted.current) return;
      setActionError(errorMessage(cause));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  async function openConvert() {
    if (busy || !writable || plansLoading) return;
    setActionError(null);
    if (plans) {
      setConverting(true);
      return;
    }
    setPlansLoading(true);
    try {
      const rows: ProjectPlanContainer[] = await projectHubPlanList(projectId);
      if (!mounted.current) return;
      if (rows.some((plan) => plan.projectId !== projectId)) throw new Error("计划不属于当前项目");
      const mapped: LifecyclePlan[] = rows.map((plan) => ({
        id: plan.id,
        title: plan.name,
        archived: plan.archived,
        active: plan.isActive,
      }));
      setPlans(mapped);
      if (!mapped.some((plan) => !plan.archived)) {
        setActionError("当前项目没有可写入的计划，无法转为研发需求。");
        return;
      }
      setConverting(true);
    } catch (cause) {
      if (!mounted.current) return;
      setActionError(`无法读取计划：${errorMessage(cause)}`);
    } finally {
      if (mounted.current) setPlansLoading(false);
    }
  }

  const count = links?.length ?? 0;
  return (
    <section className="pm-source-section" aria-label="来源需求">
      <div className="pm-source-head">
        <h5>
          来源需求 <span className="ws-badge">{count}</span>
        </h5>
        <div className="pm-source-actions">
          {writable ? (
            <button
              type="button"
              className="ws-btn"
              disabled={busy || plansLoading}
              onClick={() => void openConvert()}
            >
              <ArrowUpRight size={12} aria-hidden="true" /> {plansLoading ? "正在读取计划…" : "转为研发需求"}
            </button>
          ) : null}
          {writable ? (
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              disabled={busy || status === "error"}
              onClick={() => void openPicker()}
            >
              <Link2 size={12} aria-hidden="true" /> 关联已有需求
            </button>
          ) : null}
        </div>
      </div>
      <p className="ws-meta">
        关联只表示来源关系：不会自动改变能力需求状态，也不参与功能验收。
      </p>

      {status === "loading" ? (
        <p className="ws-meta" role="status">
          <Spinner size={12} /> 正在读取来源需求…
        </p>
      ) : null}

      {status === "error" ? (
        <WorkspaceState
          kind="error"
          title="来源需求读取失败"
          hint={error ?? "来源需求读取失败。"}
          density="inline"
          action={
            <button type="button" className="ws-btn" onClick={() => void load()}>
              <RefreshCw size={12} aria-hidden="true" /> 重试
            </button>
          }
          testId="pm-capability-source-error"
        />
      ) : null}

      {status === "ready" && count === 0 ? (
        <p className="ws-meta" data-testid="pm-capability-source-empty">
          {open
            ? "还没有来源需求；可「转为研发需求」，或把已有需求关联为来源。"
            : "没有关联的来源需求。"}
        </p>
      ) : null}

      {status === "ready" && count > 0 ? (
        <ul className="pm-list pm-resource-list pm-source-list">
          {links?.map((link) => (
            <li key={link.linkId}>
              <span className="ws-badge">{issueKindLabel(link.issueKind)}</span>
              <button
                type="button"
                className="ws-btn ws-btn-quiet pm-source-link"
                aria-label={`打开来源需求：${link.title}`}
                onClick={() =>
                  onOpenIssue({
                    workspaceProjectId: projectId,
                    kind: "issue",
                    id: link.issueId,
                    planningProjectId: link.planningProjectId,
                  })
                }
              >
                {link.title}
              </button>
              <span className="ws-badge">
                {LIFECYCLE_NATIVE_STATUS_LABELS[link.status] ?? link.status}
              </span>
              {!readOnly ? (
                <button
                  type="button"
                  className="ws-btn ws-btn-quiet"
                  aria-label={`解除与「${link.title}」的来源关联`}
                  disabled={busy}
                  onClick={() => void disconnect(link)}
                >
                  <X size={12} aria-hidden="true" /> 解除
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {truncated ? <p className="ws-meta">来源需求较多，只显示最近 50 条。</p> : null}

      {picking ? (
        <div className="pm-source-picker">
          {candidates === null ? (
            <p className="ws-meta" role="status">
              <Spinner size={12} /> 正在读取本项目的需求…
            </p>
          ) : (
            <>
              <Select
                value={picked}
                onChange={setPicked}
                options={
                  options.length
                    ? [{ value: "", label: "选择已有需求" }, ...options]
                    : [{ value: "", label: "没有可关联的需求" }]
                }
                ariaLabel="选择作为来源的已有需求"
                block
              />
              <div className="pm-source-picker-actions">
                <button
                  type="button"
                  className="ws-btn"
                  disabled={busy || !picked}
                  onClick={() => void connect()}
                >
                  <Link2 size={12} aria-hidden="true" /> {busy ? "关联中…" : "建立关联"}
                </button>
                <button
                  type="button"
                  className="ws-btn ws-btn-quiet"
                  disabled={busy}
                  onClick={() => {
                    setPicking(false);
                    setPicked("");
                    setActionError(null);
                  }}
                >
                  取消
                </button>
              </div>
              {candidatesError ? (
                <p role="alert" className="pm-source-error">
                  <AlertCircle size={12} aria-hidden="true" /> 读取需求失败：{candidatesError}
                </p>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {actionError ? (
        <p role="alert" className="pm-source-error">
          <AlertCircle size={12} aria-hidden="true" /> {actionError}
        </p>
      ) : null}

      {converting && plans ? (
        <LifecycleIssueDialog
          workspaceProjectId={projectId}
          plans={plans.filter((plan) => !plan.archived)}
          allPlans={plans}
          bug={false}
          capabilitySource={{ requirementId: capability.id, name: capability.name }}
          prefill={capabilityDraft(capability)}
          sourceKey={`capability:${capability.id}:${capability.revision}`}
          onClose={() => setConverting(false)}
          onOpenExisting={(ref) => onOpenIssue(ref)}
          onCreated={(_ref, duplicates) => {
            setConverting(false);
            onNotice(
              "ok",
              duplicates > 0
                ? `已转为研发需求并关联到能力需求「${capability.name}」（另有 ${duplicates} 条相似候选待核对）`
                : `已转为研发需求并关联到能力需求「${capability.name}」`,
            );
            void load();
          }}
        />
      ) : null}
    </section>
  );
}