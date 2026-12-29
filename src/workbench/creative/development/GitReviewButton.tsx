import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Dialog, Select } from "../../../components/ui";
import {
  confirmGitReview, previewGitReview, readGitReviews, type ConfirmGitReview, type GitReviewPage,
  type GitReviewPreview, type GitReviewReceipt, type GitReviewTarget,
} from "../../../lib/developmentGitReview";
import { errorMessage, normalizeError } from "../../../lib/errors";
import { createRequestId, requestSignature } from "../../../lib/projectHub/requestId";
import { GitReviewEvidence, GitReviewHistory } from "./GitReviewEvidence";
import { formatDateTime } from "./ui";
import "./gitReview.css";

interface Props {
  target: GitReviewTarget;
  taskTitle: string;
  reportSummary?: string;
  readOnly: boolean;
  disabled: boolean;
  count?: number | null;
  onSaved?: (receipt: GitReviewReceipt) => void;
}

function matches(target: GitReviewTarget, actual: GitReviewTarget, history = false) {
  return actual.workspaceProjectId === target.workspaceProjectId && actual.taskId === target.taskId
    && ((history && !target.reportId) || ((target.reportId ?? null) === (actual.reportId ?? null)
      && (target.handoffId ?? null) === (actual.handoffId ?? null)));
}

function checkPage(page: GitReviewPage, target: GitReviewTarget, requested?: string) {
  const selected = page.selectedDevProjectId;
  if (!matches(target, page.target) || page.history.some(item => !matches(target, item.snapshot.target, true))
    || (requested && requested !== selected)
    || (selected && !page.repositories.some(item => item.devProjectId === selected))
    || (!requested && page.repositories.length > 1 && selected)) {
    throw new Error("返回的记录与所选项目、任务、报告或仓库不一致。");
  }
}

export function GitReviewButton(props: Props) {
  const { workspaceProjectId, taskId, handoffId, reportId } = props.target;
  return <ScopedReview key={JSON.stringify([workspaceProjectId, taskId, handoffId, reportId, props.readOnly])} {...props} />;
}

function ScopedReview(props: Props) {
  const { target, taskTitle, reportSummary, count, disabled, readOnly } = props;
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<ConfirmGitReview | null>(null);
  const label = target.reportId
    ? (readOnly ? "查看此报告的代码" : "核对此报告的代码")
    : (readOnly ? "查看代码变更" : "核对代码变更");
  return <>
    <button type="button" className="btn sm" aria-haspopup="dialog" disabled={disabled}
      aria-label={`${label}：${target.reportId ? (reportSummary || "报告") + " · " + target.reportId : taskTitle}`}
      onClick={() => setOpen(true)}>{label}{count != null && count > 0 && ` · ${count} 条记录`}
      {count === null && " · 数量未读"}</button>
    {(open || pending) && <ReviewDialog {...props} open={open} close={() => setOpen(false)}
      pending={pending} setPending={setPending} />}
  </>;
}

interface DialogProps extends Props {
  open: boolean;
  close: () => void;
  pending: ConfirmGitReview | null;
  setPending: (request: ConfirmGitReview | null) => void;
}

function ReviewDialog({ open, close, target, taskTitle, reportSummary, readOnly, disabled, onSaved, pending, setPending }: DialogProps) {
  const [page, setPage] = useState<GitReviewPage | null>(null);
  const [integrationTaskId, chooseTask] = useState("");
  const [byId, setById] = useState(false);
  const [preview, setPreview] = useState<GitReviewPreview | null>(null);
  const [busy, setBusy] = useState<"read" | "preview" | "write" | null>("read");
  const [error, setError] = useState("");
  const [savedId, setSavedId] = useState("");
  const [olderError, setOlderError] = useState("");
  const mounted = useRef(false);
  const running = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  const id = useId();
  const readonly = readOnly || page?.readOnly;
  const locked = disabled || !!busy || !!error;
  const repo = page?.repositories.find(item => item.devProjectId === page.selectedDevProjectId);
  const candidate = page?.candidates.find(item => item.integrationTaskId === integrationTaskId);
  const validChoice = !!candidate || (byId && integrationTaskId.length <= 48 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(integrationTaskId));

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useLayoutEffect(() => {
    if (error || savedId || preview) feedback.current?.focus();
  }, [error, savedId, preview]);

  function start(action: NonNullable<typeof busy>) {
    if (running.current || !mounted.current) return false;
    running.current = true;
    setBusy(action);
    setError("");
    setSavedId("");
    return true;
  }

  function finish() {
    running.current = false;
    if (mounted.current) setBusy(null);
  }

  async function load(devProjectId?: string) {
    if (pending || !start("read")) return;
    setOlderError("");
    chooseTask("");
    setById(false);
    setPreview(null);
    try {
      let result = await readGitReviews(devProjectId ? { target, devProjectId } : { target });
      if (!mounted.current) return;
      checkPage(result, target, devProjectId);
      if (!readOnly && !result.readOnly && !result.selectedDevProjectId && result.repositories.length === 1) {
        const single = result.repositories[0].devProjectId;
        result = await readGitReviews({ target, devProjectId: single });
        if (!mounted.current) return;
        checkPage(result, target, single);
      }
      setPage(result);
    } catch (reason) {
      if (mounted.current) setError(`读取失败：${errorMessage(reason)}`);
    } finally {
      finish();
    }
  }

  async function older() {
    const beforeId = page?.history[page.history.length - 1]?.operationId;
    if (!page || !beforeId || pending || !start("read")) return;
    setOlderError("");
    try {
      const devProjectId = page.selectedDevProjectId ?? undefined;
      const next = await readGitReviews({ target, devProjectId }, beforeId);
      if (!mounted.current) return;
      checkPage(next, target, devProjectId);
      const known = new Set(page.history.map(entry => entry.operationId));
      if (next.history.some(entry => known.has(entry.operationId))) throw new Error("分页记录重复，请刷新后重试。");
      setPage({ ...page, readOnly: next.readOnly || page.readOnly, history: [...page.history, ...next.history],
        historyTruncated: next.historyTruncated });
    } catch (cause) {
      if (mounted.current) setOlderError(errorMessage(cause));
    } finally { finish(); }
  }

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => { if (active) void load(); });
    return () => { active = false; };
  }, []);

  async function verify() {
    if (!repo || !validChoice || readonly || locked || !start("preview")) return;
    setPreview(null);
    try {
      const result = await previewGitReview({ target, devProjectId: repo.devProjectId, integrationTaskId });
      if (!mounted.current) return;
      const snapshot = result.snapshot;
      if (!matches(target, snapshot.target) || snapshot.repository.devProjectId !== repo.devProjectId
        || snapshot.repository.rootPath !== repo.rootPath || snapshot.candidate.integrationTaskId !== integrationTaskId
        || (candidate && (snapshot.candidate.fromCommit !== candidate.fromCommit || snapshot.candidate.toCommit !== candidate.toCommit
          || snapshot.candidate.ledgerDigest !== candidate.ledgerDigest)) || !result.previewToken.trim()) {
        throw new Error("核验结果与所选任务、报告、仓库或台账不一致。");
      }
      setPreview(result);
    } catch (reason) {
      if (mounted.current) setError(`核验失败：${errorMessage(reason)}`);
    } finally {
      finish();
    }
  }

  async function save(request: ConfirmGitReview) {
    if (!preview || disabled || readonly || (pending && request !== pending) || !start("write")) return;
    let receipt: GitReviewReceipt;
    try {
      receipt = await confirmGitReview(request);
      if (!mounted.current) return;
      if (receipt.operationId !== request.operationId || !receipt.confirmedAt
        || requestSignature({ snapshot: receipt.snapshot }) !== requestSignature({ snapshot: preview.snapshot })) {
        throw new Error("未收到与本次核验匹配的回执");
      }
    } catch (reason) {
      if (!mounted.current) return;
      const problem = normalizeError(reason);
      if (["CONFLICT", "VALIDATION_ERROR", "NOT_FOUND", "PERMISSION_DENIED", "PERMISSION_REQUIRED"].includes(problem.code)) {
        setPending(null);
        setPreview(null);
        setError(`${problem.message}。请重新读取并核验变更。`);
      } else {
        setPending(request);
        setError(`${problem.message}。保存结果未知，请重试原请求。`);
      }
      return;
    } finally {
      finish();
    }
    setPending(null);
    setPreview(null);
    chooseTask("");
    setById(false);
    setSavedId(receipt.operationId);
    setPage(current => {
      if (!current) return current;
      const history = [receipt, ...current.history.filter(item => item.operationId !== receipt.operationId)];
      return { ...current, history: history.slice(0, 20), historyTruncated: current.historyTruncated || history.length > 20 };
    });
    onSaved?.(receipt);
  }

  return <Dialog open={open} title="代码变更核对" size="lg" panelClassName="git-review-dialog"
    dismissOnScrim={false} onClose={() => { if (busy !== "write") close(); }}>
    <div className="git-review-body">
      <div className="git-review-group">
        <div className="git-review-row">
          <strong>{taskTitle}</strong>
          {page && !error && <button type="button" className="btn sm" disabled={!!busy}
            onClick={() => void load(repo?.devProjectId)}>刷新记录</button>}
        </div>
        {target.reportId && <p>报告 · {reportSummary} · <code>{target.reportId}</code></p>}
        <p>按集成台账核对两次 Git 提交之间的文件变化。记录不能证明代码作者，也不会自动验收。</p>
      </div>
      {busy && <p role="status">{busy === "read" ? "正在读取核对记录…" : busy === "preview" ? "正在核验变更…" : "正在保存核对记录…"}</p>}
      {error && <p role="alert" ref={feedback} tabIndex={-1}>{error}{" "}
        {pending ? <button type="button" className="btn sm" disabled={disabled || !!busy}
          onClick={() => void save(pending)}>重试原请求</button>
          : <button type="button" className="btn sm" onClick={() => void load()}>重新读取</button>}
      </p>}
      {page && <>
        {readonly ? <p>当前为只读，仅可查看已有核对记录。</p>
          : !page.repositories.length ? <p>当前项目没有关联仓库。请先在项目设置的「项目信息」中关联开发项目。</p>
          : <section className="git-review-group">
            <div className="git-review-choices">
              <div>
                <label htmlFor={id}>选择仓库</label>
                <Select block id={id} ariaLabel="选择仓库" placeholder="请选择项目仓库" value={repo?.devProjectId}
                  disabled={locked || page.repositories.length === 1} onChange={value => void load(value)}
                  options={page.repositories.map(item => ({ value: item.devProjectId, label: `${item.name} · ${item.rootPath}` }))} />
              </div>
              {byId ? <div>
                <label htmlFor={id + "-exact"}>完整集成任务编号</label>
                <input id={id + "-exact"} className="input" disabled={locked} maxLength={48}
                  placeholder="小写字母、数字或连字符" value={integrationTaskId}
                  onChange={event => { chooseTask(event.target.value.trim()); setPreview(null); setSavedId(""); }} />
              </div> : repo && !page.candidatesUnavailable && page.candidates.length > 0 && <div>
                <label htmlFor={id + "-task"}>选择集成任务</label>
                <Select block id={id + "-task"} ariaLabel="选择集成任务" placeholder="请选择台账中的任务"
                  value={integrationTaskId} disabled={locked} onChange={value => {
                    chooseTask(value);
                    setPreview(null);
                    setSavedId("");
                  }} options={page.candidates.map(item => ({ value: item.integrationTaskId,
                    label: item.module ? `${item.module} · ${item.integrationTaskId}` : item.integrationTaskId }))} />
              </div>}
            </div>
            {repo && <>
              <code>{repo.rootPath}</code>
              {page.candidatesUnavailable ? <p role="alert">无法读取集成台账：{page.candidatesUnavailable}</p>
                : !page.candidates.length && !byId ? <p>此仓库暂无可核验的集成任务。</p>
                : <div className="git-review-row">
                  {candidate && <p>台账负责人 · {candidate.owner || "未登记"}　结束提交 · <code>{candidate.toCommit.slice(0, 10)}</code></p>}
                  <button type="button" className={preview ? "btn" : "btn primary"}
                    disabled={locked || !validChoice} onClick={() => void verify()}>核验变更</button>
                </div>}
              {page.candidatesTruncated && <div className="git-review-row">
                <p>集成任务列表已截断，可输入完整编号核验未列出的任务。</p>
                <button type="button" className="btn sm" disabled={locked} onClick={() => {
                  setById(!byId); chooseTask(""); setPreview(null); setSavedId("");
                }}>{byId ? "返回候选列表" : "按编号核验"}</button>
              </div>}
              {page.candidatesSkipped > 0 && <p>已跳过 {page.candidatesSkipped} 条不可核验的台账记录。</p>}
            </>}
          </section>}
        {preview && repo && !error && <section className="git-review-group">
          <p tabIndex={-1} ref={feedback}><strong>核验结果 · 尚未保存</strong> · 有效至 {formatDateTime(preview.expiresAt)}</p>
          <GitReviewEvidence snapshot={preview.snapshot} />
          {!preview.snapshot.files.length && !preview.snapshot.filesTruncated
            ? <p>两端提交之间没有净文件变化，无法保存记录。</p>
            : <div className="git-review-row">
              <p>{target.reportId ? "保存后，记录将关联到此报告。" : "记录将保存在本任务下，不关联报告。"}</p>
              <button type="button" className="btn primary" disabled={locked}
                onClick={() => void save({ selection: { target, devProjectId: repo.devProjectId, integrationTaskId },
                  confirmed: true, operationId: createRequestId(), previewToken: preview.previewToken })}>确认并保存记录</button>
            </div>}
        </section>}
        {savedId && <p role="status" tabIndex={-1} ref={feedback}>已保存核对记录 · {savedId}</p>}
        <p>保存后请展开核对记录，查看提交差异并完成代码评审。未通过的范围会阻止关联功能验收通过、完成和发布。</p>
        <GitReviewHistory page={page} savedId={savedId} readOnly={readonly || locked} />
        {olderError && <p role="alert">{olderError}</p>}
        {page.historyTruncated && <button type="button" className="btn small" disabled={!!busy || !!pending}
          onClick={() => void older()}>加载更早的核对记录</button>}
      </>}
    </div>
  </Dialog>;
}
