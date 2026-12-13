import { useEffect, useRef, useState } from "react";
import { Dialog, Select, WorkspaceState } from "../../../components/ui";
import { AppError, errorMessage } from "../../../lib/errors";
import { formatLocalizedDateTime } from "../../../i18n/format";
import { createTestExecution, listTestExecutions, runTestExecution, setTestCaseAutomation, type GameTestExecution } from "./testExecutionApi";
import { testResultLabel, type GameBuild, type GameContentTestCase } from "./types";

interface Props {
  testCase: GameContentTestCase;
  builds: GameBuild[];
  readOnly: boolean;
  onClose: () => void;
  onChanged: () => void;
}

export default function GameTestExecutionDialog(props: Props) {
  const { projectId, objectId, id } = props.testCase;
  return <ExecutionCaseDialog key={JSON.stringify([projectId, objectId, id])} {...props} />;
}

function ExecutionCaseDialog({ testCase: listedCase, builds, readOnly, onClose, onChanged }: Props) {
  const [savedCase, setSavedCase] = useState<GameContentTestCase | null>(null);
  const [rows, setRows] = useState<GameTestExecution[] | null>(null);
  const [buildId, setBuildId] = useState("");
  const [sha, setSha] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [historyRead, setHistoryRead] = useState<
    { attempt: number; result: "ready" } | { attempt: number; result: "error"; message: string } | null
  >(null);
  const [actionError, setActionError] = useState("");
  const [status, setStatus] = useState("");
  const [staleRequests, setStaleRequests] = useState(() => new Set<string>());
  const alive = useRef(false);
  const lock = useRef(false);
  const pending = useRef<{ payload: string; key: string } | null>(null);
  const testCase = savedCase?.id === listedCase.id && savedCase.revision > listedCase.revision
    ? savedCase : listedCase;
  const { id: caseId, projectId, objectId } = testCase;
  const authorized = testCase.automationKind === "artifact_sha256";
  const approved = testCase.designVersionStatus === "approved";
  const canAuthorize = approved && testCase.status === "active";
  const candidates = builds.filter((build) => build.status === "success" && build.artifactPath && build.artifactExists);
  const candidate = candidates.find((build) => build.id === buildId);
  const validSha = /^[a-f\d]{64}$/i.test(sha);
  const currentRead = historyRead?.attempt === attempt ? historyRead : null;
  const historyPending = currentRead === null;
  const loadError = currentRead?.result === "error" ? currentRead.message : null;
  const canRequest = !readOnly && canAuthorize && authorized && candidate !== undefined
    && validSha && rows !== null && currentRead?.result === "ready";

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    let live = true;
    listTestExecutions(projectId, objectId).then((executions) => {
      if (!live) return;
      setRows(executions.filter((row) => row.caseId === caseId));
      setHistoryRead({ attempt, result: "ready" });
    }, (cause) => {
      if (live) setHistoryRead({ attempt, result: "error", message: errorMessage(cause) });
    });
    return () => { live = false; };
  }, [caseId, objectId, projectId, attempt]);

  async function perform(action: () => Promise<string>) {
    if (readOnly || lock.current) return;
    lock.current = true;
    setBusy(true);
    setActionError("");
    setStatus("");
    try {
      const message = await action();
      if (alive.current) {
        setStatus(message);
        setAttempt((value) => value + 1);
        onChanged();
      }
    } catch (cause) {
      if (alive.current) setActionError(errorMessage(cause));
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }

  function request() {
    if (!canRequest || lock.current) return;
    const expectedSha256 = sha.toLowerCase();
    const existing = rows?.find((row) => row.actor === "local" && row.status === "requested"
      && !staleRequests.has(row.id) && row.caseRevision === testCase.revision
      && row.buildId === buildId && row.expectedSha256 === expectedSha256
      && Date.parse(row.requestedAt) >= Date.parse(candidate.updatedAt));
    return perform(async () => {
      let execution = existing;
      if (!execution) {
        const payload = JSON.stringify([projectId, objectId, caseId, testCase.revision, buildId, candidate.updatedAt, expectedSha256]);
        if (pending.current?.payload !== payload) pending.current = { payload, key: crypto.randomUUID() };
        execution = await createTestExecution({
          projectId, objectId, caseId, expectedCaseRevision: testCase.revision,
          buildId, requestId: pending.current.key, expectedSha256,
        });
      }
      const row = execution;
      pending.current = null;
      if (alive.current) {
        setRows((current) => [row, ...(current ?? []).filter((item) => item.id !== row.id)]);
        setBuildId("");
        setSha("");
      }
      return row.receipt ? `已记录执行回执 · ${testResultLabel(row.receipt.result)}` : "请求已登记，等待本机执行";
    });
  }

  return <Dialog open title="受控产物校验" onClose={() => { if (!lock.current) onClose(); }} dismissOnScrim={false}>
    <p className="gc-muted">用例「{testCase.title}」· 修订 {testCase.revision}</p>
    <p>Task Dock 在本机计算项目目录内构建产物的 SHA-256，并保存执行回执。用例修订后需要重新授权。</p>
    {status && <p role="status" className="gc-quality-notice">{status}</p>}
    {actionError && <p role="alert" className="gc-alert">{actionError}</p>}
    {!readOnly && canAuthorize && <form className="gc-quality-form" onSubmit={(event) => {
      event.preventDefault();
      void request();
    }}>
      <h4>执行授权与请求</h4>
      <button className="ws-btn" type="button" disabled={busy} onClick={() => void perform(async () => {
        const saved = await setTestCaseAutomation({
          projectId, objectId, caseId, expectedRevision: testCase.revision,
          automationKind: authorized ? "manual" : "artifact_sha256",
        });
        if (alive.current) setSavedCase(saved);
        return authorized ? "已撤销该用例的受控执行授权" : "已授权该用例执行产物摘要校验";
      })}>{authorized ? "撤销本机校验授权" : "授权本机校验"}</button>
      {authorized && <div className="gc-quality-form-grid">
        <label><span>候选构建</span><Select ariaLabel="待校验构建" value={buildId} disabled={busy}
          options={[{ value: "", label: "选择含产物的成功构建" }, ...candidates
            .map((row) => ({ value: row.id, label: `${row.target} · ${row.builtAt}` }))]} onChange={setBuildId} /></label>
        <label><span>预期 SHA-256</span><input required pattern="[0-9A-Fa-f]{64}" maxLength={64} value={sha} disabled={busy}
          onChange={(event) => setSha(event.target.value.trim())} /></label>
        <button className="ws-btn ws-btn-primary" type="submit" disabled={busy || !canRequest}>创建执行请求</button>
      </div>}
    </form>}
    {!readOnly && !approved && <p className="gc-muted">先为用例关联已批准的设计版本，即可授权本机校验。</p>}
    <h4>执行请求与回执</h4>
    {loadError && <WorkspaceState kind="error" title="读取执行请求失败" hint={loadError}
      action={<button className="ws-btn" disabled={busy} onClick={() => setAttempt((value) => value + 1)}>重读回执</button>} density="inline" />}
    {historyPending && <WorkspaceState kind="loading" title="正在读取执行请求…" density="inline" />}
    {rows?.length && currentRead?.result !== "ready" ? <p className="gc-muted">以下为上次读取的记录。</p> : null}
    {!rows?.length ? currentRead?.result === "ready" && <p className="gc-muted">此用例还没有受控执行请求。</p> :
          <ul className="gc-quality-run-history">{rows.map((row) => <li key={row.id}>
            <div className="gc-quality-run-head"><strong>{row.receipt ? testResultLabel(row.receipt.result) : staleRequests.has(row.id) ? "请求已失效" : "等待本机执行"}</strong>
              <span>{formatLocalizedDateTime(row.requestedAt)} · 修订 {row.caseRevision}</span></div>
            <p>{row.actor} · 构建 {builds.find((build) => build.id === row.buildId)?.target ?? row.buildId}</p>
            {row.receipt ? <>
              <p>{row.receipt.reason}</p>
              <p className="gc-quality-copy">预期 {row.expectedSha256}<br />实测 {row.receipt.actualSha256 ?? "未取得摘要"}</p>
              <small>{row.receipt.executorId} · {row.receipt.environment} · {formatLocalizedDateTime(row.receipt.completedAt)}</small>
            </> : !readOnly && <button type="button" className="ws-btn" disabled={busy || !canAuthorize || !authorized || row.caseRevision !== testCase.revision || staleRequests.has(row.id)}
              onClick={() => void perform(async () => {
                const completed = await runTestExecution(projectId, row.requestId).catch((cause: unknown) => {
                  if (alive.current && cause instanceof AppError && cause.code === "CONFLICT") {
                    setStaleRequests((current) => new Set(current).add(row.id));
                  }
                  throw cause;
                });
                if (alive.current) setRows((current) => current?.map((item) => item.id === completed.id ? completed : item) ?? [completed]);
                return completed.receipt ? `已记录执行回执 · ${testResultLabel(completed.receipt.result)}` : "执行请求已更新";
              })}>在本机执行</button>}
          </li>)}</ul>}
  </Dialog>;
}
