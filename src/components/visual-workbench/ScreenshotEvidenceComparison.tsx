import { useEffect, useId, useRef, useState } from "react";
import { StatusBadge } from "../ui";
import { assetDataUrl, type AssetContent, type ScreenshotEvidenceReceipt } from "../../lib/collab";
import {
  attachRepairScreenshot, readScreenshotComparison, type ScreenshotComparisonCandidate,
  type ScreenshotComparisonRead, type ScreenshotComparisonSelection,
} from "../../lib/developmentEvidence";
import { errorMessage } from "../../lib/errors";

const LIMIT = 20;
const HASH = /^[a-f0-9]{64}$/i;
const MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const receiptKeys: (keyof ScreenshotEvidenceReceipt)[] = [
  "schemaVersion", "linkId", "workspaceProjectId", "planningProjectId", "documentId", "targetKind", "targetId", "relation",
  "documentRevision", "versionId", "version", "snapshotSha256", "assetId", "assetSha256", "assetSizeBytes", "assetMime",
];

function sameOriginal(a: ScreenshotEvidenceReceipt, b: ScreenshotEvidenceReceipt) {
  return !!a && receiptKeys.every(key => a[key] === b[key]);
}

function sameFix(a: ScreenshotComparisonRead["fix"], b: ScreenshotComparisonRead["fix"]) {
  return !!a && a.taskId === b.taskId && a.linkId === b.linkId && a.operationId === b.operationId;
}

function encodeChosenImage(file: File): Promise<string> {
  if (file.size <= 0 || file.size > MAX_IMAGE_BYTES || !/\.(png|jpe?g|webp|gif)$/i.test(file.name))
    return Promise.reject(new Error("请选择不超过 8 MiB 的 PNG、JPEG、WebP 或 GIF 图片。"));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("截图文件读取失败。"));
    reader.onload = () => {
      const encoded = typeof reader.result === "string" ? reader.result.split(",", 2)[1] : "";
      if (!encoded || encoded.length !== Math.ceil(file.size / 3) * 4) reject(new Error("截图文件长度不一致。"));
      else resolve(encoded);
    };
    reader.readAsDataURL(file);
  });
}

function validImage(image: AssetContent | null, expected: { id: string; sha: string; size: number; mime: string }) {
  return !!image && image.id === expected.id && typeof image.sha256 === "string"
    && image.sha256.toLowerCase() === expected.sha.toLowerCase()
    && image.sizeBytes === expected.size && image.sizeBytes > 0 && image.sizeBytes <= MAX_IMAGE_BYTES
    && image.mime === expected.mime && MIMES.has(image.mime)
    && typeof image.base64 === "string" && image.base64.length === Math.ceil(image.sizeBytes / 3) * 4
    && Number.isSafeInteger(image.width) && Number.isSafeInteger(image.height)
    && (image.width ?? 0) > 0 && (image.height ?? 0) > 0;
}

function selectionFor(original: ScreenshotEvidenceReceipt, fix: ScreenshotComparisonRead["fix"], row: ScreenshotComparisonCandidate): ScreenshotComparisonSelection {
  return {
    fixTaskId: fix.taskId, fixLinkId: fix.linkId, fixOperationId: fix.operationId,
    originalDocumentRevision: original.documentRevision, originalVersion: original.version, originalVersionId: original.versionId,
    originalSnapshotSha256: original.snapshotSha256, originalAssetId: original.assetId, originalAssetSha256: original.assetSha256,
    evidenceId: row.id, evidenceSha256: row.sha256, evidenceSizeBytes: row.sizeBytes, evidenceMime: row.mime,
  };
}

export function validateComparison(result: ScreenshotComparisonRead, original: ScreenshotEvidenceReceipt, offset: number,
  selected?: ScreenshotComparisonSelection) {
  if (result.workspaceProjectId !== original.workspaceProjectId || result.documentId !== original.documentId
      || result.originalLinkId !== original.linkId || !sameOriginal(result.original, original)
      || !result.fix?.taskId || !result.fix.linkId || !result.fix.operationId)
    throw new Error("截图对照与所选历史证据或修复任务范围不一致。");
  if (!selected) {
    if (result.status !== "candidates" || result.before != null || result.after != null || result.selection != null
        || result.identicalBytes != null || !Array.isArray(result.candidates) || result.candidates.length > LIMIT
        || result.nextOffset !== null && (!Number.isSafeInteger(result.nextOffset) || result.nextOffset <= offset || result.nextOffset >= 200))
      throw new Error("截图候选回执状态或分页无法核对。");
    const ids = new Set<string>();
    for (const row of result.candidates) {
      if (!row.id || ids.has(row.id) || typeof row.title !== "string" || typeof row.eligible !== "boolean"
          || row.eligible && (!HASH.test(row.sha256) || !Number.isSafeInteger(row.sizeBytes) || row.sizeBytes < 1
            || row.sizeBytes > MAX_IMAGE_BYTES || !MIMES.has(row.mime)))
        throw new Error("截图候选身份或元数据不一致。");
      ids.add(row.id);
    }
    return result;
  }
  if (!result.selection || (Object.keys(selected) as (keyof ScreenshotComparisonSelection)[]).some(key => result.selection?.[key] !== selected[key])
      || result.fix.taskId !== selected.fixTaskId || result.fix.linkId !== selected.fixLinkId || result.fix.operationId !== selected.fixOperationId
      || result.candidates.length || result.nextOffset !== null)
    throw new Error("所选对照截图或修复任务身份已变化。");
  if (result.status === "verified_pair") {
    if (!validImage(result.before, { id: original.assetId, sha: original.assetSha256, size: original.assetSizeBytes, mime: original.assetMime })
        || !validImage(result.after, { id: selected.evidenceId, sha: selected.evidenceSha256,
          size: selected.evidenceSizeBytes, mime: selected.evidenceMime })
        || result.identicalBytes !== (original.assetSha256.toLowerCase() === selected.evidenceSha256.toLowerCase()))
      throw new Error("前后截图完整性回执不一致。");
  } else if (result.status !== "unavailable" || result.before != null || result.after != null || result.identicalBytes != null) {
    throw new Error("未核验的截图不能显示为对照图。");
  }
  return result;
}

export default function ScreenshotEvidenceComparison({ original, disabled, readOnly }: { original: ScreenshotEvidenceReceipt; disabled?: boolean; readOnly?: boolean }) {
  return <ComparisonControl key={JSON.stringify(receiptKeys.map(key => original[key]))} original={original} disabled={disabled} readOnly={readOnly} />;
}

function ComparisonControl({ original, disabled, readOnly }: { original: ScreenshotEvidenceReceipt; disabled?: boolean; readOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [list, setList] = useState<ScreenshotComparisonRead | null>(null);
  const [pair, setPair] = useState<ScreenshotComparisonRead | null>(null);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState("");
  const [attachNotice, setAttachNotice] = useState("");
  const [attaching, setAttaching] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const canWrite = useRef(!disabled && !readOnly);
  canWrite.current = !disabled && !readOnly;
  const [failedDecode, setFailedDecode] = useState(false);
  const counter = useRef(0);
  const inFlight = useRef(false);
  const regionId = useId();
  useEffect(() => () => { counter.current += 1; }, []);

  async function read(nextOffset: number, selected?: ScreenshotComparisonSelection) {
    if (disabled || inFlight.current) return;
    const attempt = ++counter.current;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setPair(null);
    setFailedDecode(false);
    if (!selected) setList(null);
    try {
      const response = await readScreenshotComparison({
        workspaceProjectId: original.workspaceProjectId, documentId: original.documentId,
        originalLinkId: original.linkId, offset: nextOffset, limit: LIMIT,
        ...(selected ? { selection: selected } : {}),
      });
      if (attempt !== counter.current) return;
      const validated = validateComparison(response, original, nextOffset, selected);
      if (selected) setPair(validated);
      else { setList(validated); setOffset(nextOffset); }
    } catch (reason) {
      if (attempt === counter.current) setError(errorMessage(reason));
    } finally {
      if (attempt === counter.current) { inFlight.current = false; setBusy(false); }
    }
  }
  async function attach(file: File) {
    if (inFlight.current || !canWrite.current || list?.canAttachManual !== true) return;
    const binding = list.fix;
    const attempt = ++counter.current;
    inFlight.current = true;setBusy(true);setAttaching(true);setError("");setAttachNotice("");setPair(null);
    let refresh = false;
    let submitted = false;
    try {
      const base64 = await encodeChosenImage(file);
      if (attempt !== counter.current || !canWrite.current) return;
      submitted = true;
      const saved = await attachRepairScreenshot({ original, fix: binding, fileName: file.name, base64 });
      if (attempt !== counter.current) return;
      if (!sameOriginal(saved.original,original) || !sameFix(saved.fix,binding) || !saved.candidate?.id
          || !saved.candidate.eligible || !HASH.test(saved.candidate.sha256) || saved.candidate.sizeBytes !== file.size
          || !MIMES.has(saved.candidate.mime) || typeof saved.reused !== "boolean")
        throw new Error("保存回执与当前修复任务或截图不一致，请重新读取。");
      setAttachNotice(saved.reused ? "已存在相同截图；尚未选择为对照图。" : "截图已添加；请选择对照图进行核验。");
      refresh = true;
    } catch (reason) { if (attempt === counter.current) {setError(errorMessage(reason));if(submitted)setList(current=>current?{...current,canAttachManual:false}:null);} }
    finally {
      if (attempt === counter.current) {
        inFlight.current=false;setBusy(false);setAttaching(false);
        if (refresh) void read(0);
      }
    }
  }
  function toggle() {
    if (open) {
      counter.current += 1;
      inFlight.current = false;
      setOpen(false);setList(null);setPair(null);setError("");setAttachNotice("");setBusy(false);setAttaching(false);
    } else {
      setOpen(true);void read(0);
    }
  }

  return <div className="vwb-task-evidence">
    <button type="button" className="btn small" aria-expanded={open} aria-controls={regionId}
      disabled={!open && disabled} onClick={toggle}>{open ? "收起截图对照" : "查看截图对照"}</button>
    <section id={regionId} hidden={!open} aria-label="截图对照" className="vwb-task-evidence">
      {open && <>
        <div className="vwb-evidence-heading"><strong>原截图与任务截图对照</strong>
          <small className="vwb-muted">由你选定对照图，记录不代表已修复。</small></div>
        {busy && <p role="status"><StatusBadge tone="info">{attaching ? "正在保存修复截图" : "正在读取截图证据"}</StatusBadge></p>}
        {error && <div role="alert" className="vwb-evidence-notice">
          <StatusBadge tone="warning">截图对照不可用</StatusBadge><span>{error}</span>
          {!busy && <button type="button" className="btn ghost small" disabled={disabled} onClick={() => void read(0)}>重新读取任务截图</button>}
        </div>}
        {attachNotice && <p role="status">{attachNotice}</p>}
        {list && <>
          <div className="vwb-evidence-meta"><span>修复任务 · {list.fix.taskId}</span></div>
          {list.canAttachManual === true && !readOnly && <>
            <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif"
              hidden aria-label="选择修复截图文件" disabled={disabled || busy}
              onChange={event => { const file=event.currentTarget.files?.[0];event.currentTarget.value="";if(file)void attach(file); }} />
            <button type="button" className="btn small" disabled={disabled || busy}
              onClick={() => fileInput.current?.click()}>添加修复截图</button>
          </>}
          {list.truncated && <p role="status" className="vwb-muted">候选范围受限；未显示不代表没有证据。</p>}
          {!list.candidates.length && <p role="status">当前修复任务没有可列出的截图附件。</p>}
          {!!list.candidates.length && <ul className="lifecycle-records">
            {list.candidates.map(row => <li key={row.id}>
              <div className="vwb-evidence-meta"><span>{row.title || row.id}</span>
                <StatusBadge tone={row.eligible ? "neutral" : "warning"}>{row.eligible ? "未核验" : "不可选"}</StatusBadge></div>
              <small className="vwb-muted">证据 ID · {row.id}</small>
              {!row.eligible && <p className="vwb-muted">{row.unavailableReason || "图片身份或格式不符合条件。"}</p>}
              <button type="button" className="btn ghost small vwb-evidence-link"
                disabled={disabled || busy || !row.eligible}
                aria-label={`选择对照截图 · ${row.title || row.id}`}
                onClick={() => void read(offset, selectionFor(original, list.fix, row))}>
                <span>选择对照截图</span>
              </button>
            </li>)}
          </ul>}
          {(offset > 0 || list.nextOffset !== null) && <div className="lifecycle-actions">
            <button type="button" className="btn small" disabled={disabled || busy || offset === 0}
              onClick={() => void read(Math.max(0, offset - LIMIT))}>上一页截图</button>
            <button type="button" className="btn small" disabled={disabled || busy || list.nextOffset === null}
              onClick={() => { if (list.nextOffset !== null) void read(list.nextOffset); }}>下一页截图</button>
          </div>}
        </>}
        {pair?.status === "unavailable" && <div role="alert" className="vwb-evidence-notice">
          <StatusBadge tone="warning">所选截图不可核验</StatusBadge>
          <span>{pair.reason || "原截图或任务截图不可读取，不显示替代图片。"}</span>
        </div>}
        {pair?.status === "verified_pair" && pair.before && pair.after && (failedDecode
          ? <p role="alert" className="asset-image-fallback">图片字节已核验，但当前页面无法解码，未显示对照。</p>
          : <section aria-label="已核验的截图对照" className="vwb-evidence-heading">
            <div className="vwb-evidence-meta"><StatusBadge tone="success">两张原图字节已核验</StatusBadge></div>
            {pair.identicalBytes && <p role="status" className="vwb-muted">两张图片字节相同。</p>}
            <small className="vwb-muted">选定证据 · {pair.selection?.evidenceId}</small>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(min(100%,180px),1fr))", gap: "var(--space-2)" }}>
              <ComparisonImage label={`原截图 · v${original.version}`} image={pair.before} onError={() => setFailedDecode(true)} />
              <ComparisonImage label="选定对照截图" image={pair.after} onError={() => setFailedDecode(true)} />
            </div>
            <p className="vwb-muted">对照不含标注覆盖层，不代表修复或验收通过。</p>
          </section>)}
        {!busy && pair?.selection && (pair.status === "unavailable" || failedDecode) && <button type="button"
          className="btn ghost small" disabled={disabled} onClick={() => { if (pair.selection) void read(offset, pair.selection); }}>
          重新核验所选截图
        </button>}
      </>}
    </section>
  </div>;
}

function ComparisonImage({ label, image, onError }: { label: string; image: AssetContent; onError: () => void }) {
  return <figure style={{ margin: 0, minWidth: 0 }}>
    <figcaption className="vwb-muted">{label}</figcaption>
    <div style={{ display: "grid", placeItems: "center", aspectRatio: "16 / 10", minWidth: 0, background: "var(--surface-base)" }}>
      <img src={assetDataUrl(image)} alt={label} style={{ width: "100%", height: "100%", objectFit: "contain" }} onError={onError} />
    </div>
  </figure>;
}
