import { useCallback, useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "../components/ui";
import { formatLocalizedDateTime } from "../i18n/format";
import {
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

function ScopedContainers({ projectId, projectRevision, activePlanId, readOnly, refreshToken, onRefreshSnapshot }: Props) {
  const [items, setItems] = useState<ProjectPlanContainer[]>([]);
  const [loading, setLoading] = useState(true);
  const [readError, setReadError] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [saving, setSaving] = useState(false);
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
  const other = rows.filter(({ plan }) => !plan.archived && plan.id !== activePlanId);
  const archived = rows.filter(({ plan }) => plan.archived);
  const disabled = saving || loading || Boolean(readError);
  const pending = recovery !== null;

  function choose(next: Choice) {
    setWriteError(null);
    setChoice(next);
  }

  function renderPlan({ plan, title }: typeof rows[number]) {
    const isCurrent = plan.id === activePlanId && !plan.archived;
    return <li key={plan.id} className={isCurrent ? "pm-plan-container-current" : undefined}>
      <div className="pm-plan-container-details">
        <strong>{title}</strong>
        <span className="ws-meta">{plan.name} · {isCurrent ? "当前计划" : plan.archived ? "已归档" : "未激活"}
          {plan.status !== "archived" ? ` · ${statusLabels[plan.status] ?? plan.status}` : ""}</span>
        <span className="ws-meta">创建：<time dateTime={plan.createdAt}>{formatLocalizedDateTime(plan.createdAt) || "未知"}</time>
          {" · "}更新：<time dateTime={plan.updatedAt}>{formatLocalizedDateTime(plan.updatedAt) || "未知"}</time></span>
      </div>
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
    {archived.length > 0 && <ul className="pm-list" aria-label="归档计划">{archived.map(renderPlan)}</ul>}
    {recovery?.kind === "checking" && !saving && <p role="status">正在核实上次计划创建请求…</p>}
    {recovery?.kind === "unavailable" && !choice && <p role="alert">{recovery.detail}{" "}
      <button type="button" className="ws-btn" disabled={saving} onClick={() => void verifyPending()}>重新核实</button></p>}
    {recovery?.kind === "created_but_deleted" && <p role="status">上次请求已创建计划，但该计划后来被删除。{" "}
      <button type="button" className="ws-btn" disabled={saving}
        onClick={() => choose({ kind: "abandon", requestId: recovery.requestId })}>放弃旧请求</button></p>}
    {!readOnly && (!recovery || recovery.kind === "not_created") && <div className="pm-plan-container-actions">
      <button type="button" className="ws-btn" disabled={disabled} onClick={() => choose({ kind: "create" })}>
        {pending ? "继续上次创建" : "创建并激活新计划"}
      </button>
    </div>}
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
            : <>{rows.find(({ plan }) => plan.id === choice.plan.id)?.title} · {choice.plan.name}</>}
        {choice.kind === "restore" && <label className="pm-plan-restore-choice"><input type="checkbox"
          checked={choice.activate} disabled={saving}
          onChange={(event) => setChoice({ ...choice, activate: event.target.checked })} />恢复后设为当前计划</label>}
        {writeError && <span role="alert"> {writeError}</span>}
      </>}
      confirmLabel={choice.kind === "create" ? (pending ? "核实并继续" : "创建并激活")
        : choice.kind === "abandon" ? "确认放弃" : choice.kind === "restore" ? "确认恢复" : "确认激活"}
      confirmFirst={choice.kind === "create"}
      onCancel={() => { if (!saving) { setChoice(null); setWriteError(null); } }}
      onConfirm={() => void submit()} />}
  </section>;
}
