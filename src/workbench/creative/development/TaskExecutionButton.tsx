import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import { ConfirmDialog, Dialog, InlineDisclosure, StatusBadge } from "../../../components/ui";
import { queryTaskExecution, readTaskExecutionReceipt, writeTaskExecution, type TaskExecutionAction,
  type HistoricalTaskExecutionReceipt, type TaskExecutionPage, type TaskExecutionWrite } from "../../../lib/developmentTaskExecution";
import { errorMessage, normalizeError } from "../../../lib/errors";
import { createRequestId } from "../../../lib/projectHub/requestId";
import { AssignmentForm, ReportForm } from "./TaskExecutionForms";
import { ExecutionHistory, type HistoryQuery } from "./TaskExecutionHistory";
import { GitReviewButton } from "./GitReviewButton";
import type { GitReviewReceipt } from "../../../lib/developmentGitReview";
import { clearExecutionPending, readExecutionPending, saveExecutionPending } from "./taskExecutionPending";
import "./taskExecution.css";

interface Props {
  workspaceProjectId: string;
  taskId: string;
  title: string;
  readOnly?: boolean;
  disabled?: boolean;
  describedBy?: string;
}

export function executionTaskStatus(status: string) {
  return ({ pending: "待办", completed: "已完成", in_progress: "进行中", cancelled: "已取消" } as Record<string, string>)[status] ?? status;
}

export function TaskExecutionButton(props: Props) {
  return <ScopedButton key={JSON.stringify([props.workspaceProjectId, props.taskId, !!props.readOnly])} {...props} />;
}

function ScopedButton(props: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <button className="btn sm" type="button" aria-label={`执行交接：${props.title}`} aria-describedby={props.describedBy}
      disabled={props.disabled} onClick={() => setOpen(true)}>执行交接</button>
    {open && <TaskExecutionDialog {...props} onClose={() => setOpen(false)} />}
  </>;
}

const confirmText = {
  accept: ["代为领取", "仅记录本机人工代领，不代表 Agent 本人已接收。"],
  complete: ["完成交接", "交接结束后可重新交接。此操作不会完成任务或验收。"],
  cancel: ["取消交接", "结束这次交接并保留历史，之后可以重新交接。此操作不会停止外部 Agent。"],
};
const success = { assign: "已创建交接", accept: "已代为领取", report: "已提交报告", complete: "已完成交接", cancel: "已取消交接" };

function TaskExecutionDialog({ workspaceProjectId, taskId, title, readOnly, onClose }: Props & { onClose: () => void }) {
  const scope = { workspaceProjectId, taskId };
  const [page, setPage] = useState<TaskExecutionPage | null>(null);
  const [busy, setBusy] = useState<"read" | "write" | null>("read");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [historicalNotice, setHistoricalNotice] = useState<HistoricalTaskExecutionReceipt | null>(null);
  const [pending, setPending] = useState<TaskExecutionWrite | null>(null);
  const [confirm, setConfirm] = useState<keyof typeof confirmText | null>(null);
  const [reportingId, setReportingId] = useState<string | null>(null);
  const working = useRef(false);
  const mounted = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  const selected = page?.handoffs.find(item => item.id === page.selectedHandoffId);
  const reporting = !!selected && selected.id === reportingId && selected.status === "accepted" && selected.targetAvailable;
  const readonly = readOnly || page?.readOnly;
  const locked = !!busy || !!error;
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useLayoutEffect(() => {
    if (notice || error) feedback.current?.focus();
  }, [notice, error]);

  async function load(query: HistoryQuery = {}) {
    if (working.current || !mounted.current) return;
    working.current = true;
    setBusy("read");
    setError("");
    try {
      const recovered = readExecutionPending(scope);
      setPending(recovered);
      const value = await queryTaskExecution({ ...scope, ...query });
      if (!mounted.current) return;
      if (value.workspaceProjectId !== workspaceProjectId || value.taskId !== taskId
        || value.handoffs.some(item => item.project_id !== workspaceProjectId || item.task_id !== taskId)
        || (query.handoffId && query.handoffId !== value.selectedHandoffId)
        || (value.selectedHandoffId && !value.handoffs.some(item => item.id === value.selectedHandoffId))
        || value.reports.some(item => item.project_id !== workspaceProjectId || item.handoff_id !== value.selectedHandoffId
          || (item.task_id && item.task_id !== taskId))) {
        throw new Error("交接数据与所选项目、任务或交接不一致。");
      }
      if (value.selectedHandoffId !== reportingId || value.readOnly
        || !value.handoffs.some(item => item.id === reportingId && item.status === "accepted" && item.targetAvailable)) {
        setReportingId(null);
      }
      setPage(value);
      if (recovered) setError("上次提交结果尚未核对");
    } catch (reason) {
      if (mounted.current) setError(`读取失败：${errorMessage(reason)}`);
    } finally {
      working.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => { if (active) void load(); });
    return () => { active = false; };
  }, []);

  async function write(request: TaskExecutionWrite, retry = false) {
    if (working.current || readonly || !mounted.current) return;
    working.current = true;
    setBusy("write");
    setError("");
    setNotice("");
    setHistoricalNotice(null);
    setConfirm(null);
    let submitted = false;
    try {
      // Persist the exact request before IPC, even if the window closes before a response.
      saveExecutionPending(request);
      submitted = true;
      const receipt = await writeTaskExecution(request);
      if (receipt.workspaceProjectId !== workspaceProjectId || receipt.taskId !== taskId
        || !receipt.handoffId?.trim() || typeof receipt.replayed !== "boolean"
        || (request.action.kind !== "assign" && receipt.handoffId !== request.action.handoffId)
        || (request.action.kind === "report" && !receipt.reportId?.trim())) {
        throw new Error("未收到匹配的交接回执");
      }
      clearExecutionPending(request);
      if (!mounted.current) return;
      setPending(null);
      setReportingId(null);
      setPage(null);
      setNotice(`${receipt.replayed ? "已核对原回执 · " : ""}${success[request.action.kind]} · 交接 ID ${receipt.handoffId}${receipt.reportId ? " · 报告 ID " + receipt.reportId : ""}`);
    } catch (reason) {
      if (!mounted.current) return;
      const problem = normalizeError(reason);
      if (!submitted) {
        setError(`未提交：${problem.message}。请刷新并核对原请求。`);
      } else if (!retry && !problem.legacy && ["CONFLICT", "VALIDATION_ERROR", "NOT_FOUND", "PERMISSION_DENIED", "PERMISSION_REQUIRED"].includes(problem.code)) {
        try { clearExecutionPending(request); } catch {
          setPending(request);
          setError("无法清理本地原请求，请保留记录并核对交接历史。");
          setBusy(null);
          return;
        }
        setPending(null);
        const warning = request.action.kind === "assign" || request.action.kind === "report"
          ? "若交接状态或权限发生变化，当前草稿将关闭，请先复制需要保留的内容。" : "";
        setError(`${problem.message}。请刷新交接并核对最新状态。${warning}`);
      } else {
        setPending(request);
        setError(problem.message);
      }
      setBusy(null);
      return;
    } finally {
      working.current = false;
    }
    await load();
  }

  async function checkReceipt(request: TaskExecutionWrite) {
    if (working.current || !mounted.current) return;
    working.current = true;
    setBusy("read");
    setNotice("");
    try {
      const observation = await readTaskExecutionReceipt(request);
      if (observation.state === "notObserved") {
        if (mounted.current) setError("尚未观察到原回执");
        return;
      }
      if (observation.state !== "committed") throw new Error("无法识别历史回执状态");
      const receipt = observation.historicalReceipt;
      if (receipt.workspaceProjectId !== request.workspaceProjectId || receipt.taskId !== request.taskId
        || receipt.operationId !== request.operationId || !receipt.handoffId?.trim()
        || (request.action.kind !== "assign" && receipt.handoffId !== request.action.handoffId)
        || (request.action.kind === "report" ? !receipt.reportId?.trim() : receipt.reportId !== null)) {
        throw new Error("历史交接回执与原请求不一致");
      }
      clearExecutionPending(request);
      if (!mounted.current) return;
      setPending(null);
      setError("");
      setReportingId(null);
      setHistoricalNotice(receipt);
      setNotice("仅证明原请求已提交，不代表记录当前仍可用。");
    } catch (reason) {
      if (mounted.current) setError(`无法核对原回执：${errorMessage(reason)}。保留原请求。`);
      return;
    } finally {
      working.current = false;
      if (mounted.current) setBusy(null);
    }
    await load();
  }

  function submit(action: TaskExecutionAction) {
    if (page && !locked) void write({ ...scope, operationId: createRequestId(), expectedTaskRevision: page.taskRevision, action });
  }

  function reviewSaved({ snapshot: { target } }: GitReviewReceipt) {
    if (!page || page.workspaceProjectId !== target.workspaceProjectId || page.taskId !== target.taskId) return;
    // A replay may already be included in the last refresh.
    void load({ offset: page.offset, handoffId: page.selectedHandoffId ?? undefined, reportOffset: page.reportOffset });
  }

  const active = selected?.status === "pending" || selected?.status === "accepted";
  const canAssign = page?.canAssign && !page.activeCount && !page.claimedHandoffId;
  return <Dialog open pageNavigation title="研发任务执行交接" size="lg" panelClassName="task-execution-dialog"
    dismissOnScrim={false} onClose={() => { if (busy !== "write") onClose(); }}>
    <div className="task-execution-grid">
      <div className="task-execution-actions">
        <strong>{page?.taskTitle ?? title}</strong>
        {page && <span>任务状态 · {executionTaskStatus(page.taskStatus)}</span>}
        {page && !error && <button type="button" className="btn sm" disabled={!!busy || reporting}
          onClick={() => { setNotice(""); void load(); }}>刷新交接</button>}
        {page && <GitReviewButton target={scope} taskTitle={page.taskTitle} count={page.gitReviewCount}
          readOnly={!!readonly} disabled={locked || reporting} onSaved={reviewSaved} />}
      </div>
      <small>任务编号 · {taskId} · 登记交接或核对提交不会启动 Agent，也不会自动完成任务或验收。</small>
      {busy && <p role="status">{busy === "write" ? "正在提交…" : "正在读取交接…"}</p>}
      {error && !pending && <p role="alert" tabIndex={-1} ref={feedback}>{error}{" "}
        <button type="button" className="btn sm" disabled={!!busy} onClick={() => void load()}>{page ? "刷新交接" : "重试"}</button>
      </p>}
      {pending && <div className="task-execution-receipt">
        <div className="task-execution-receipt-row">
          <p className="task-execution-receipt-status" role="status" tabIndex={-1} ref={feedback}>
            <StatusBadge tone="warning" icon={<AlertCircle size={13} aria-hidden="true" />}>待核对</StatusBadge>
            {error && <span>{error}</span>}
          </p>
          <div className="task-execution-actions task-execution-receipt-actions">
            <button type="button" className="btn primary sm" disabled={!!busy} onClick={() => void checkReceipt(pending)}>核对原回执</button>
            <button type="button" className="btn sm" disabled={!!busy || !!readonly || !page} onClick={() => void write(pending, true)}>重试原请求</button>
          </div>
        </div>
        <p className="task-execution-receipt-warning">未知结果不代表未提交。{readonly ? "当前只读，只可核对。" : "更换数据库后需先核对。"}</p>
        <InlineDisclosure title="原请求详情">
          <dl className="task-execution-receipt-facts">
            <dt>待核对操作</dt><dd>{success[pending.action.kind].replace(/^已/, "")}</dd>
            <dt>操作 ID</dt><dd><code>{pending.operationId}</code></dd>
            {page && <><dt>{"summary" in pending.action ? "摘要" : "交接 ID"}</dt><dd>{"summary" in pending.action ? pending.action.summary : pending.action.handoffId}</dd></>}
            <dt>原任务版本</dt><dd><code>{pending.expectedTaskRevision}</code></dd>
            <dt>当前任务版本</dt><dd><code>{page?.taskRevision ?? "未读取"}</code></dd>
          </dl>
          <small>原请求保存在本机 WebView 配置中，无法识别已更换或复制的数据库。核对当前项目和任务后再重试；不会自动提交。</small>
        </InlineDisclosure>
      </div>}
      {notice && (historicalNotice ? <div className="task-execution-receipt">
        <p className="task-execution-receipt-status" role="status" tabIndex={-1} ref={error || pending ? undefined : feedback}>
          <StatusBadge tone="info" icon={<CheckCircle2 size={13} aria-hidden="true" />}>已核对历史回执</StatusBadge>
          <span>{notice}</span>
        </p>
        <InlineDisclosure title="历史回执详情">
          <dl className="task-execution-receipt-facts">
            <dt>操作 ID</dt><dd><code>{historicalNotice.operationId}</code></dd>
            <dt>交接 ID</dt><dd><code>{historicalNotice.handoffId}</code></dd>
            {historicalNotice.reportId && <><dt>报告 ID</dt><dd><code>{historicalNotice.reportId}</code></dd></>}
          </dl>
        </InlineDisclosure>
      </div> : <p role="status" tabIndex={-1} ref={error ? undefined : feedback}>{notice}</p>)}
      {page && <>
        {readonly ? <p>当前为只读，可查看交接和报告。</p> : !page.canAssign && <p>当前任务不可新建交接或代为领取。</p>}
        {!page.total && <p>尚无执行交接。</p>}
        {page.total > 0 && <ExecutionHistory page={page} current={selected} locked={locked || reporting}
          readOnly={!!readonly} onReviewSaved={reviewSaved}
          load={query => { setNotice(""); void load(query); }}>
          {selected && active && !readonly && <>
            {!selected.targetAvailable && <p>目标 Agent 已不可用。可取消交接后重新选择。</p>}
            {selected.status === "pending" && page.claimedHandoffId && <p>已有其他交接被领取 · {page.claimedHandoffId}</p>}
            {reporting
              ? <ReportForm key={selected.id} handoff={selected} locked={locked} submit={submit} onCancel={() => setReportingId(null)} />
              : <div className="task-execution-actions">
                {selected.status === "pending" && page.canAssign && !page.claimedHandoffId && selected.targetAvailable
                  && <button type="button" className="btn primary" disabled={locked} onClick={() => setConfirm("accept")}>代为领取</button>}
                {selected.status === "accepted" && selected.targetAvailable && <>
                  <button type="button" className="btn primary" disabled={locked} onClick={() => setReportingId(selected.id)}>记录进展</button>
                  <button type="button" className="btn" disabled={locked} onClick={() => setConfirm("complete")}>完成交接</button>
                </>}
                <button type="button" className="btn" disabled={locked} onClick={() => setConfirm("cancel")}>取消交接</button>
              </div>}
          </>}
        </ExecutionHistory>}
        {!readonly && canAssign && <AssignmentForm page={page} locked={locked} conflict={!!error && !pending} submit={submit} />}
      </>}
    </div>
    {selected && confirm && <ConfirmDialog open title={confirmText[confirm][0]} confirmLabel={`确认${confirmText[confirm][0]}`}
      detail={<span className="task-execution-confirm">{page?.taskTitle} · {selected.to_agent_id} · {selected.id}<br />{confirmText[confirm][1]}</span>}
      danger={confirm === "cancel"} confirmFirst={confirm !== "cancel"} onCancel={() => setConfirm(null)}
      onConfirm={() => submit({ kind: confirm, handoffId: selected.id, baseRevision: selected.revision })} />}
  </Dialog>;
}
