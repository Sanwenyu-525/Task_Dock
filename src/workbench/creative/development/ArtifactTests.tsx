import { useEffect, useId, useRef, useState } from "react";
import { Dialog, InlineDisclosure, Select } from "../../../components/ui";
import { errorMessage, normalizeError } from "../../../lib/errors";
import { createRequestId, requestSignature } from "../../../lib/projectHub/requestId";
import {
  confirmArtifactTest, previewArtifactTest, readArtifactTests, runArtifactTest, type ArtifactTestPage,
  type ArtifactTestPreview, type ArtifactTestRun, type ArtifactTestTarget, type ConfirmArtifactTest,
} from "./artifactTestApi";
import { ArtifactTestEvidence, ArtifactTestHistory } from "./ArtifactTestEvidence";
import { formatDateTime } from "./ui";
import "./artifactTests.css";

interface Props {
  target: ArtifactTestTarget;
  repoName: string;
  readOnly: boolean;
  onClose: () => void;
}

function sameScope(a: ArtifactTestTarget, b: ArtifactTestTarget) {
  return a.workspaceProjectId === b.workspaceProjectId && a.devProjectId === b.devProjectId
    && a.buildId === b.buildId && a.artifactName === b.artifactName;
}

export function ArtifactTests(props: Props) {
  return <ScopedTests key={requestSignature({ target: props.target })} {...props} />;
}

function ScopedTests({ target, repoName, readOnly, onClose }: Props) {
  const id = useId();
  const [scope] = useState(target);
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState<ArtifactTestPage | null>(null);
  const [sourceName, setSource] = useState("");
  const [exact, setExact] = useState(false);
  const [preview, setPreview] = useState<ArtifactTestPreview | null>(null);
  const [pending, setPending] = useState<ConfirmArtifactTest | null>(null);
  const [saved, setSaved] = useState<ArtifactTestRun | null>(null);
  const [busy, setBusy] = useState<"read" | "preview" | "write" | "run" | null>("read");
  const [error, setError] = useState("");
  const writing = useRef(false);
  const feedback = useRef<HTMLParagraphElement>(null);
  const readonly = readOnly || page?.readOnly;
  const locked = !!busy || !!pending;
  const chooseSource = (value: string) => {
    setSource(value);
    setPreview(null);
    setSaved(null);
    setError("");
  };
  const placement = <p>请将清单放到 <code>builds/{target.buildId}/test-reports/{"<执行目录>"}/manifest.json</code>，将 Vitest JSON 报告放在同一目录，再点「重新读取」。</p>;

  useEffect(() => {
    let active = true;
    readArtifactTests(scope).then(data => {
      if (!active) return;
      if (!sameScope(scope, data.target) || scope.ledgerDigest !== data.target.ledgerDigest
        || (data.current && data.current.artifact.name !== scope.artifactName)
        || data.history.some(({ snapshot }) => !sameScope(scope, snapshot.target)
          || snapshot.current.artifact.name !== scope.artifactName)) {
        throw new Error("返回的记录与所选仓库、构建或制品不符，请刷新构建列表。");
      }
      setPage(data);
      setSource(data.sources.length === 1 ? data.sources[0] : "");
    }).catch(reason => {
      if (active) setError("读取失败：" + errorMessage(reason));
    }).finally(() => { if (active) setBusy(null); });
    return () => { active = false; };
  }, [scope, attempt]);

  useEffect(() => {
    if (error || saved) feedback.current?.focus();
  }, [error, saved]);

  function reload(receipt: ArtifactTestRun | null = null) {
    setBusy("read");
    setExact(false);
    setError("");
    setSaved(receipt);
    setPreview(null);
    setPage(null);
    setAttempt(value => value + 1);
  }

  async function runLocal() {
    if (!page?.current || locked || readonly || writing.current) return;
    writing.current = true;
    setBusy("run");
    setError("");
    setPreview(null);
    setSaved(null);
    const operationId = createRequestId();
    try {
      const run = await runArtifactTest({ target, operationId, previousId: page.latestLocalId ?? null });
      if (run.operationId !== operationId || run.provenance !== "local_vitest" || run.targetBinding !== "runner_argument"
        || requestSignature({ target, current: page.current }) !== requestSignature({ target: run.snapshot.target, current: run.snapshot.current })) {
        throw new Error("执行结果与所选制品不一致，请重新读取。");
      }
      reload(run);
    } catch (cause) {
      setError("测试未确认，请先重新读取历史记录。" + errorMessage(cause));
      setBusy(null);
    } finally { writing.current = false; }
  }

  async function verify() {
    if (!page?.current || locked || readonly || !sourceName) return;
    setBusy("preview");
    setPreview(null);
    setSaved(null);
    setError("");
    try {
      const result = await previewArtifactTest({ target, sourceName });
      const { snapshot } = result;
      if (snapshot.report.sourceName !== sourceName || !result.previewToken
        || requestSignature({ target, current: page.current }) !== requestSignature({ target: snapshot.target, current: snapshot.current })) {
        throw new Error("报告来源、构建或制品已变化，请重新读取。");
      }
      setPreview(result);
    } catch (reason) {
      setError("预览失败：" + errorMessage(reason));
    } finally {
      setBusy(null);
    }
  }

  async function save() {
    if (!preview || busy || readonly || writing.current) return;
    writing.current = true;
    setBusy("write");
    setError("");
    const request: ConfirmArtifactTest = pending ?? {
      selection: { target, sourceName }, operationId: createRequestId(),
      previewToken: preview.previewToken, acknowledgeOperatorBinding: true,
    };
    try {
      const receipt = await confirmArtifactTest(request);
      if (receipt.operationId !== request.operationId || !receipt.receivedAt ||
        receipt.targetBinding !== "operator_declared" || receipt.provenance !== "operator_imported_report"
        || requestSignature({ snapshot: receipt.snapshot }) !== requestSignature({ snapshot: preview.snapshot })) {
        throw new Error("未收到与本次预览一致的回执");
      }
      setPending(null);
      reload(receipt);
    } catch (reason) {
      const problem = normalizeError(reason);
      if (["CONFLICT", "VALIDATION_ERROR", "PERMISSION_DENIED", "PERMISSION_REQUIRED", "NOT_FOUND"].includes(problem.code)) {
        setPending(null);
        setPreview(null);
        setPage(null);
        setError(problem.message + "。请重新读取并预览。");
      } else {
        setPending(request);
        setError(problem.message + "。保存结果未知，请重试原请求。");
      }
      setBusy(null);
    } finally {
      writing.current = false;
    }
  }

  return <Dialog open pageNavigation title="制品测试记录" size="lg" dismissOnScrim={false}
    onClose={() => { if (!writing.current) onClose(); }}>
    <div className="artifact-tests">
      <div className="artifact-test-group">
        <div className="artifact-test-row">
          <strong>{target.artifactName}</strong>
          {!pending && <button type="button" className="btn sm" disabled={!!busy} onClick={() => reload()}>重新读取</button>}
        </div>
        <p>仓库 {repoName} · 构建 <code>{target.buildId}</code></p>
        {page && (page.current ? <>
          <p>已核验文件与提交 · {page.current.artifact.bytes.toLocaleString()} 字节 · 提交 <code>{page.current.commit.slice(0, 12)}</code></p>
          <InlineDisclosure title="当前文件与提交详情">
            <dl>
              <dt>完整提交</dt><dd><code>{page.current.commit}</code></dd>
              <dt>制品 SHA-256</dt><dd><code>{page.current.artifact.sha256}</code></dd>
              <dt>台账摘要</dt><dd><code>{target.ledgerDigest}</code></dd>
            </dl>
          </InlineDisclosure>
        </> : <p role="alert">当前制品无法核验，仅可查看历史记录。{page.unavailableReason}</p>)}
        <p>外部报告由操作人关联，无法证明运行器实际使用了此制品。关联不会自动验收或覆盖旧记录。</p>
      </div>
      {page?.current && !readonly && !pending && <section className="artifact-test-group" aria-label="本机自动化测试">
        <div className="artifact-test-row"><strong>本机自动化测试</strong>
          <button type="button" className="btn primary" disabled={locked} onClick={runLocal}>
            {page.latestLocalId ? "重新测试制品" : "运行制品测试"}</button></div>
        <p>确认后用仓库的 Vitest 执行 <code>src/artifact.test.ts</code>，传入当前文件路径和摘要。失败用例可关联 Bug，复测不会自动关闭 Bug 或通过验收。</p>
      </section>}
      {busy && <p role="status">{busy === "run" ? "正在等待确认或执行测试…" : busy === "read" ? "正在读取记录并核验制品…" : busy === "preview" ? "正在核对报告…" : "正在关联测试记录…"}</p>}
      {saved && <p role="status" tabIndex={-1} ref={error ? undefined : feedback}>{saved.provenance === "local_vitest"
        ? "本机测试" + ({ pass: "通过", fail: "失败", incomplete: "未完整执行" }[saved.snapshot.report.verdict])
        : "已关联测试记录"} · {saved.snapshot.report.sourceName} · {formatDateTime(saved.receivedAt)}</p>}
      {error && <p role="alert" tabIndex={-1} ref={feedback}>{error}{" "}
        {pending && !readonly && <button type="button" className="btn sm" disabled={!!busy} onClick={() => void save()}>重试原请求</button>}
      </p>}
      {page && <>
        {readonly ? <p>当前为只读，仅可查看已有记录。</p> : page.current && <section className="artifact-test-group">
          {page.sources.length || page.sourcesTruncated ? <label htmlFor={id}>报告来源</label> : <strong>报告来源</strong>}
          {page.sourcesError && <p role="alert">无法读取报告目录：{page.sourcesError}</p>}
          {page.sources.length > 0 || page.sourcesTruncated ? <>
            <div className="artifact-test-row">
              <div className="artifact-test-select">
                {exact || !page.sources.length ?
                  <input className="input" id={id} value={sourceName} maxLength={255} disabled={locked}
                    placeholder="输入完整执行目录名" onChange={event => chooseSource(event.target.value)} /> :
                  <Select id={id} block ariaLabel="报告来源" placeholder="选择本次执行目录" value={sourceName}
                    options={page.sources.map(value => ({ value, label: value }))} disabled={locked} onChange={chooseSource} />}
              </div>
              <button type="button" className={preview ? "btn" : "btn primary"} disabled={locked || !sourceName}
                onClick={() => void verify()}>预览报告</button>
            </div>
            {page.sourcesTruncated ? <div className="artifact-test-row">
              <p>扫描已截断，可输入完整目录名核对未列出的报告。</p>
              {page.sources.length > 0 && <button type="button" className="btn sm" disabled={locked}
                onClick={() => { setExact(!exact); chooseSource(""); }}>{exact ? "返回列表" : "按目录名查找"}</button>}
            </div> : <p>列出本次构建的执行目录，预览时核对报告与所选制品。</p>}
          </> : !page.sourcesError && <p>未发现测试报告。</p>}
          {!page.sources.length && placement}
          <InlineDisclosure title="如何添加报告">
            {page.sources.length > 0 && placement}
            <p>先核实实际测试的文件。以下清单已填入当前制品信息，其余字段请按实际执行记录填写。用例名称取自报告的 fullName，时间需包含时区。</p>
            <pre className="artifact-test-template">{JSON.stringify({
              format: "taskdock-artifact-test/v1", buildId: target.buildId, commit: page.current.commit,
              artifact: page.current.artifact, command: "", exitCode: null, channel: "", observedAt: "",
              reportFile: "vitest.json", artifactAssertions: [],
            }, null, 2)}</pre>
            <p>通道可选 automated（自动化）、browser（浏览器）、native（原生）、device（设备）或 external（外部）。</p>
          </InlineDisclosure>
          {preview && <>
            <ArtifactTestEvidence snapshot={preview.snapshot} />
            <div className="artifact-test-row">
              <p>{pending ? "请使用原请求核对保存结果。" : "确认即表示你已核对报告与制品的关联。预览有效至 " + formatDateTime(preview.expiresAt)}</p>
              {!pending && <button type="button" className="btn primary" disabled={locked}
                onClick={() => void save()}>确认关联测试记录</button>}
            </div>
          </>}
        </section>}
        <ArtifactTestHistory page={page} savedId={saved?.operationId} readOnly={!!readonly || locked} />
      </>}
    </div>
  </Dialog>;
}
