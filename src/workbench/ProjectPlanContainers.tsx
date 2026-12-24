import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Checkbox, ConfirmDialog } from "../components/ui";
import { formatLocalizedDateTime } from "../i18n/format";
import {
  planningUpdatePlan,
  projectHubPlanActivate,
  projectHubPlanCreate,
  projectHubPlanFindCreated,
  projectHubPlanList,
  projectHubPlanRestore,
  type ProjectPlanContainer,
} from "../lib/bridge";
import { errorMessage } from "../lib/errors";
import { createRequestId } from "../lib/projectHub/requestId";
import { acquirePendingPlanCreate, clearPendingPlanCreate, readPendingPlanCreate } from "../lib/projectHub/pendingPlanCreate";

interface Props {
  projectId: string;
  projectRevision: number;
  activePlanId: string | null;
  readOnly: boolean;
  refreshToken: number;
  onRefreshSnapshot: () => Promise<void>;
  /** 计划摘要（时间范围/阶段进度/里程碑数）：与「创建并激活新计划」共用底部一行，避免按钮右侧留白。 */
  footerSummary?: ReactNode;
}

type Choice = { kind: "create" }
  | { kind: "abandon"; requestId: string }
  | { kind: "activate"; plan: ProjectPlanContainer }
  | { kind: "restore"; plan: ProjectPlanContainer; activate: boolean };

type Recovery = { kind: "checking" }
  | { kind: "not_created" | "created_but_deleted"; requestId: string }
  | { kind: "unavailable"; detail: string };

const statusLabels: Readonly<Record<string, string>> = {
  planning: "规划中", active: "进行中", in_progress: "进行中",
  paused: "已暂停", completed: "已完成", archived: "已归档",
};

function belongingPlan(plan: ProjectPlanContainer, projectId: string) {
  if (plan.projectId !== projectId) throw new Error("操作结果和当前项目不一致，请重新读取");
  return plan;
}

export default function ProjectPlanContainers(props: Props) {
  return <ScopedContainers key={props.projectId} {...props} />;
}

function ScopedContainers({ projectId, projectRevision, activePlanId, readOnly, refreshToken, onRefreshSnapshot, footerSummary }: Props) {
  const [items, setItems] = useState<ProjectPlanContainer[]>([]);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusBusy, setStatusBusy] = useState(false);
  const [recovery, setRecovery] = useState<Recovery | null>({ kind: "checking" });
  const refreshSnapshot = useRef(onRefreshSnapshot);
  useEffect(() => { refreshSnapshot.current = onRefreshSnapshot; }, [onRefreshSnapshot]);
  const alive = useRef(false);
  const write = useRef(false);
  const generation = useRef(0);

  const load = useCallback(async () => {
    const seq = ++generation.current;
    setLoading(true);
    setReadError(null);
    try {
      const rows = await projectHubPlanList(projectId);
      if (!alive.current || seq !== generation.current) return;
      if (rows.some((row) => row.projectId !== projectId)) throw new Error("计划列表和当前项目不一致");
      setItems(rows);
    } catch (error) {
      if (alive.current && seq === generation.current) setReadError(errorMessage(error));
    } finally {
      if (alive.current && seq === generation.current) setLoading(false);
    }
  }, [projectId]);

  const clearConfirmed = useCallback(async (requestId: string, success: string) => {
    try {
      await clearPendingPlanCreate(projectId, requestId);
      if (alive.current) setRecovery(null);
    } catch (error) {
      if (alive.current) setRecovery({ kind: "unavailable", detail: `已核实创建成功，但本机记录暂无法清除：${errorMessage(error)}` });
    }
    return success;
  }, [projectId]);

  const checkReceipt = useCallback(async (requestId: string) => {
    const receipt = await projectHubPlanFindCreated(projectId, requestId);
    switch (receipt?.status) {
      case "created":
        belongingPlan(receipt.plan, projectId);
        return receipt.status;
      case "not_created":
      case "created_but_deleted":
        return receipt.status;
      default:
        throw new Error("计划回执格式不兼容，请更新桌面运行版本后核实");
    }
  }, [projectId]);

  const verifyPending = useCallback(async () => {
    if (write.current) return;
    write.current = true;
    setRecovery({ kind: "checking" });
    try {
      const requestId = readPendingPlanCreate(projectId);
      if (!requestId) { if (alive.current) setRecovery(null); return; }
      const status = await checkReceipt(requestId);
      if (!alive.current) return;
      if (status === "created") {
        const message = await clearConfirmed(requestId, "已核实：该请求已经创建计划，未重复创建");
        if (alive.current) {
          setNotice(message);
          await Promise.allSettled([load(), refreshSnapshot.current()]);
        }
      } else setRecovery({ kind: status, requestId });
    } catch (error) {
      if (alive.current) setRecovery({ kind: "unavailable", detail: `暂时无法核实上次创建结果，未发起重试：${errorMessage(error)}` });
    } finally {
      write.current = false;
    }
  }, [checkReceipt, clearConfirmed, load, projectId]);

  useEffect(() => {
    alive.current = true;
    void verifyPending();
    return () => { alive.current = false; ++generation.current; };
  }, [verifyPending]);

  useEffect(() => { void load(); }, [load, refreshToken]);

  async function createPlan(): Promise<string | null> {
    const { requestId, existing } = await acquirePendingPlanCreate(projectId, createRequestId);
    if (!alive.current) return null;
    if (existing) {
      let status;
      try {
        status = await checkReceipt(requestId);
      } catch (error) {
        const detail = `暂时无法核实上次创建结果，未发起重试：${errorMessage(error)}`;
        if (alive.current) setRecovery({ kind: "unavailable", detail });
        throw new Error(detail);
      }
      if (!alive.current) return null;
      if (status === "created") return clearConfirmed(requestId, "已核实：该请求已经创建计划，未重复创建");
      if (status === "created_but_deleted") {
        setRecovery({ kind: status, requestId });
        setChoice(null);
        return null;
      }
      // Storage may have changed in another window while awaiting the receipt.
      if (readPendingPlanCreate(projectId) !== requestId) {
        throw new Error("待确认请求已在其他窗口变更，请重新核实");
      }
    }
    setRecovery({ kind: "checking" });
    try {
      const plan = belongingPlan(await projectHubPlanCreate(projectId, projectRevision, requestId), projectId);
      return clearConfirmed(requestId, plan.isActive
        ? "已创建并激活计划" : "该请求已创建计划，当前计划以刷新结果为准");
    } catch (error) {
      // Check the exact receipt before offering retry, never infer success from the plan list.
      let status;
      try {
        status = await checkReceipt(requestId);
      } catch (checkError) {
        const detail = `暂时无法核实创建结果，请重新核实：${errorMessage(checkError)}`;
        if (alive.current) setRecovery({ kind: "unavailable", detail });
        throw new Error(detail);
      }
      if (status === "created") return clearConfirmed(requestId, "已核实：该请求已经创建计划，未重复创建");
      if (!alive.current) return null;
      setRecovery({ kind: status, requestId });
      if (status === "created_but_deleted") { setChoice(null); return null; }
      throw new Error(`尚未查到此请求的创建记录：${errorMessage(error)}。重试前会再次核实，并沿用原请求。`);
    }
  }

  async function abandonTerminated(requestId: string) {
    if (write.current) return;
    write.current = true;
    setSaving(true);
    setWriteError(null);
    try {
      if (await checkReceipt(requestId) !== "created_but_deleted") {
        throw new Error("该请求不是已删除计划的终结回执，未放弃");
      }
      await clearPendingPlanCreate(projectId, requestId);
      if (alive.current) {
        setRecovery(null);
        setChoice(null);
        setNotice("已放弃旧请求，可以创建新的计划");
      }
    } catch (error) {
      if (alive.current) setWriteError(errorMessage(error));
    } finally {
      write.current = false;
      if (alive.current) setSaving(false);
    }
  }

  async function submit() {
    if (!choice || write.current) return;
    if (choice.kind === "abandon") { await abandonTerminated(choice.requestId); return; }
    if (readOnly) return;
    write.current = true;
    setSaving(true);
    setWriteError(null);
    setNotice(null);
    try {
      let message: string | null;
      if (choice.kind === "create") {
        message = await createPlan();
      } else if (choice.kind === "activate") {
        belongingPlan(await projectHubPlanActivate(projectId, choice.plan.id, projectRevision), projectId);
        message = "已切换当前计划";
      } else {
        belongingPlan(await projectHubPlanRestore(projectId, choice.plan.id, projectRevision, choice.activate), projectId);
        message = choice.activate ? "已恢复并激活计划" : "已恢复计划，当前计划保持不变";
      }
      if (!alive.current || message === null) return;
      setChoice(null);
      setNotice(message);
    } catch (error) {
      if (alive.current) setWriteError(errorMessage(error));
    } finally {
      if (alive.current) await Promise.allSettled([load(), onRefreshSnapshot()]);
      write.current = false;
      if (alive.current) setSaving(false);
    }
  }

  const ordered = [...items].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const rows = ordered.map((plan, index) => ({ plan, title: `计划 ${index + 1}` }));
  const current = rows.find(({ plan }) => !plan.archived && plan.id === activePlanId);
  // 历史计划与当前/待激活计划分区：已完成、已暂停、已归档都不再是执行中的计划。
  const historyStatuses = new Set(["completed", "paused", "archived"]);
  const history = rows.filter(
    ({ plan }) => plan.id !== activePlanId && (plan.archived || historyStatuses.has(plan.status)),
  );
  const other = rows.filter(
    ({ plan }) =>
      !plan.archived && plan.id !== activePlanId && !historyStatuses.has(plan.status),
  );
  const disabled = saving || loading || Boolean(readError);
  const pending = recovery !== null;
  const showCreateAction = !readOnly && (!recovery || recovery.kind === "not_created");

  function choose(next: Choice) {
    setWriteError(null);
    setChoice(next);
  }

  async function transitionStatus(plan: ProjectPlanContainer, status: string, message: string) {
    if (readOnly || statusBusy || write.current) return;
    setStatusBusy(true);
    setWriteError(null);
    setNotice(null);
    try {
      const updated = await planningUpdatePlan(plan.id, {
        status: status as "planning" | "in_progress" | "paused" | "completed",
        expected_revision: plan.revision,
      });
      // planning_update_plan 返回计划聚合（PlanningProject），不是计划容器；
      // 先核对身份与项目归属，避免把别的计划/别的项目的结果当成成功。
      if (updated.id !== plan.id) throw new Error("更新结果与当前计划不一致，请重新读取");
      if (updated.workspace_project_id && updated.workspace_project_id !== projectId) {
        throw new Error("更新结果和当前项目不一致，请重新读取");
      }
      if (alive.current) setNotice(message);
    } catch (error) {
      if (alive.current) setWriteError(`计划状态更新失败：${errorMessage(error)}`);
    } finally {
      if (alive.current) await Promise.allSettled([load(), onRefreshSnapshot()]);
      if (alive.current) setStatusBusy(false);
    }
  }

  function renderPlan({ plan, title }: typeof rows[number]) {
    const isCurrent = plan.id === activePlanId && !plan.archived;
    return <li key={plan.id} className={isCurrent ? "pm-plan-container-current" : undefined}>
      <div className="pm-plan-container-details">
        <strong>{title}</strong>
        <span className="ws-meta">#{plan.id.slice(0, 8)} · {plan.name} · {isCurrent ? "当前计划" : plan.archived ? "已归档" : "未激活"}
          {plan.status !== "archived" ? ` · ${statusLabels[plan.status] ?? plan.status}` : ""}</span>
        <span className="ws-meta">创建：<time dateTime={plan.createdAt}>{formatLocalizedDateTime(plan.createdAt) || "未知"}</time>
          {" · "}更新：<time dateTime={plan.updatedAt}>{formatLocalizedDateTime(plan.updatedAt) || "未知"}</time></span>
      </div>
      {isCurrent && !readOnly ? (
        <span className="pm-plan-status-actions" role="group" aria-label="计划状态操作">
          {plan.status === "planning" ? (
            <button type="button" className="ws-btn ws-btn-primary" disabled={disabled || statusBusy}
              onClick={() => void transitionStatus(plan, "in_progress", "计划已开始执行")}>开始计划</button>
          ) : null}
          {plan.status === "in_progress" ? (
            <>
              <button type="button" className="ws-btn ws-btn-quiet" disabled={disabled || statusBusy}
                onClick={() => void transitionStatus(plan, "paused", "计划已暂停")}>暂停</button>
              <button type="button" className="ws-btn" disabled={disabled || statusBusy}
                onClick={() => void transitionStatus(plan, "completed", "计划已完成")}>完成计划</button>
            </>
          ) : null}
          {plan.status === "paused" ? (
            <>
              <button type="button" className="ws-btn ws-btn-primary" disabled={disabled || statusBusy}
                onClick={() => void transitionStatus(plan, "in_progress", "计划已继续执行")}>继续执行</button>
              <button type="button" className="ws-btn" disabled={disabled || statusBusy}
                onClick={() => void transitionStatus(plan, "completed", "计划已完成")}>完成计划</button>
            </>
          ) : null}
          {plan.status === "completed" ? (
            <button type="button" className="ws-btn ws-btn-quiet" disabled={disabled || statusBusy}
              onClick={() => void transitionStatus(plan, "in_progress", "计划已重新激活")}>重新激活</button>
          ) : null}
        </span>
      ) : null}
      {!readOnly && !isCurrent && (plan.archived
        ? <button type="button" className="ws-btn" aria-label={`恢复计划：${title}`} disabled={disabled} onClick={() => choose({ kind: "restore", plan, activate: false })}>恢复计划</button>
        : <button type="button" className="ws-btn" aria-label={other.length > 1 ? `激活计划：${title}` : undefined} disabled={disabled} onClick={() => choose({ kind: "activate", plan })}>激活计划</button>)}
    </li>;
  }

  return <section className="pm-plan-containers" aria-label="项目计划容器">
    {loading && <p className="ws-meta" role="status">正在读取本项目的计划…</p>}
    {readError && <p role="alert">计划读取失败：{readError} <button type="button" className="ws-btn"
      onClick={() => void Promise.allSettled([load(), onRefreshSnapshot()])}>重读计划</button></p>}
    {!loading && !readError && items.length === 0 && <p className="ws-meta">本项目还没有计划。</p>}
    {current && <ul className="pm-list" aria-label="当前计划">{renderPlan(current)}</ul>}
    {other.length > 0 && <ul className="pm-list" aria-label="其他计划">{other.map(renderPlan)}</ul>}
    {history.length > 0 && (
      <div className="pm-plan-history" aria-label="计划历史">
        <h4 className="pm-subhead">计划历史（{history.length}）</h4>
        <p className="ws-meta">已完成、已暂停或已归档的计划；不参与当前执行进度统计。</p>
        <ul className="pm-list" aria-label="计划历史">
          {history.map((row) => renderPlan(row))}
        </ul>
      </div>
    )}
    {recovery?.kind === "checking" && !saving && <p role="status">正在核实上次计划创建请求…</p>}
    {recovery?.kind === "unavailable" && !choice && <p role="alert">{recovery.detail}{" "}
      <button type="button" className="ws-btn" disabled={saving} onClick={() => void verifyPending()}>重新核实</button></p>}
    {recovery?.kind === "created_but_deleted" && <p role="status">上次请求已创建计划，但该计划后来被删除。{" "}
      <button type="button" className="ws-btn" disabled={saving}
        onClick={() => choose({ kind: "abandon", requestId: recovery.requestId })}>放弃旧请求</button></p>}
    {(footerSummary || showCreateAction) && (
      <div className="pm-plan-footer">
        {footerSummary}
        {showCreateAction && <div className="pm-plan-container-actions">
          <button type="button" className="ws-btn" disabled={disabled} onClick={() => choose({ kind: "create" })}>
            {pending ? "继续上次创建" : "创建并激活新计划"}
          </button>
        </div>}
      </div>
    )}
    {readOnly && <p className="ws-meta">项目已归档，计划只读。</p>}
    {notice && <p role="status">{notice}</p>}
    {choice && (!readOnly || choice.kind === "abandon") && <ConfirmDialog open busy={saving}
      title={choice.kind === "create" ? (pending ? "核实上次创建？" : "创建并激活新计划？")
        : choice.kind === "abandon" ? "放弃已终结的创建请求？"
          : choice.kind === "restore" ? "恢复此计划？" : "激活此计划？"}
      detail={<>
        {choice.kind === "create"
          ? pending ? "先查询上次的创建记录；若尚未提交，沿用同一请求重试。" : "现有计划保留；新计划创建和激活在同一个事务完成。"
          : choice.kind === "abandon" ? "只清除本机待确认状态，不会删除计划或历史回执。"
            : <>{rows.find(({ plan }) => plan.id === choice.plan.id)?.title} · #{choice.plan.id.slice(0, 8)} · {choice.plan.name}</>}
        {choice.kind === "restore" && <Checkbox className="pm-plan-restore-choice" label="恢复后设为当前计划"
          checked={choice.activate} disabled={saving}
          onChange={(activate) => setChoice({ ...choice, activate })} />}
        {writeError && <span role="alert"> {writeError}</span>}
      </>}
      confirmLabel={choice.kind === "create" ? (pending ? "核实并继续" : "创建并激活")
        : choice.kind === "abandon" ? "确认放弃" : choice.kind === "restore" ? "确认恢复" : "确认激活"}
      confirmFirst={choice.kind === "create"}
      onCancel={() => { if (!saving) { setChoice(null); setWriteError(null); } }}
      onConfirm={() => void submit()} />}
  </section>;
}
