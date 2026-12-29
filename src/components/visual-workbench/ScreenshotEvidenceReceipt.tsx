import { useEffect, useId, useRef, useState } from "react";
import { StatusBadge } from "../ui";
import {
  assetDataUrl, collabVisualEvidenceReceipt,
  type ScreenshotEvidenceReceiptRead, type VisualLink,
} from "../../lib/collab";
import { errorMessage } from "../../lib/errors";
import ScreenshotEvidenceComparison from "./ScreenshotEvidenceComparison";

interface Scope {
  workspaceProjectId: string;
  planningProjectId: string;
  documentId: string;
  linkId: string;
  targetKind: VisualLink["targetKind"];
  targetId: string;
  disabled?: boolean;
  readOnly?: boolean;
}

const HASH = /^[a-f0-9]{64}$/i;
const MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export function validateScreenshotReceipt(result: ScreenshotEvidenceReceiptRead, scope: Scope) {
  const { receipt, image, sourceContent, status } = result;
  if (!["legacy_unbound", "frozen_metadata", "verified_image", "unavailable"].includes(status))
    throw new Error("历史截图证据状态无法核对。");
  if (!receipt) {
    if ((status !== "legacy_unbound" && status !== "unavailable") || image != null || sourceContent != null)
      throw new Error("历史截图证据身份缺失。");
    return result;
  }
  if (status === "legacy_unbound" || receipt.schemaVersion !== 1 || receipt.relation !== "evidence_for"
      || receipt.linkId !== scope.linkId || receipt.workspaceProjectId !== scope.workspaceProjectId
      || receipt.planningProjectId !== scope.planningProjectId || receipt.documentId !== scope.documentId
      || receipt.targetKind !== scope.targetKind || receipt.targetId !== scope.targetId
      || !receipt.versionId || !receipt.assetId || !Number.isSafeInteger(receipt.version) || receipt.version < 1
      || !Number.isSafeInteger(receipt.documentRevision) || receipt.documentRevision < 1
      || !HASH.test(receipt.snapshotSha256) || !HASH.test(receipt.assetSha256)
      || !Number.isSafeInteger(receipt.assetSizeBytes) || receipt.assetSizeBytes < 1
      || !MIMES.has(receipt.assetMime)) {
    throw new Error("历史截图证据范围或版本身份不一致。");
  }
  if (typeof sourceContent !== "string") throw new Error("历史标注快照缺失。");
  const snapshot: unknown = JSON.parse(sourceContent);
  if (!snapshot || typeof snapshot !== "object" || !("assetId" in snapshot)
      || snapshot.assetId !== receipt.assetId)
    throw new Error("历史标注与原图身份不一致。");
  if (status === "verified_image") {
    if (!image || image.id !== receipt.assetId || typeof image.sha256 !== "string"
        || image.sha256.toLowerCase() !== receipt.assetSha256.toLowerCase()
        || image.mime !== receipt.assetMime || image.sizeBytes !== receipt.assetSizeBytes
        || image.sizeBytes > MAX_IMAGE_BYTES || typeof image.base64 !== "string"
        || image.base64.length !== Math.ceil(image.sizeBytes / 3) * 4) {
      throw new Error("原截图完整性回执不一致。");
    }
  } else if (image != null) {
    throw new Error("未核验状态不能显示原图。");
  }
  return result;
}

// Keyed by the whole identity, not a reused document ID: a pending response
// in an old project/plan/link must never paint into the new inspector.
export default function ScreenshotEvidenceReceiptButton(scope: Scope) {
  const key = JSON.stringify([scope.workspaceProjectId, scope.planningProjectId, scope.documentId,
    scope.linkId, scope.targetKind, scope.targetId]);
  return <ReceiptControl key={key} {...scope} />;
}

function ReceiptControl(scope: Scope) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ScreenshotEvidenceReceiptRead | null>(null);
  const [error, setError] = useState("");
  const [decodeFailed, setDecodeFailed] = useState(false);
  const sequence = useRef(0);
  const inFlight = useRef(false);
  const regionId = useId();
  useEffect(() => () => { sequence.current += 1; }, []);

  async function read() {
    if (inFlight.current || scope.disabled) return;
    const attempt = ++sequence.current;
    inFlight.current = true;
    setBusy(true);
    setResult(null);
    setError("");
    setDecodeFailed(false);
    try {
      const response = await collabVisualEvidenceReceipt({
        workspaceProjectId: scope.workspaceProjectId, documentId: scope.documentId,
        linkId: scope.linkId, includeImage: true,
      });
      if (sequence.current === attempt) setResult(validateScreenshotReceipt(response, scope));
    } catch (reason) {
      if (sequence.current === attempt) setError(errorMessage(reason));
    } finally {
      if (sequence.current === attempt) {
        inFlight.current = false;
        setBusy(false);
      }
    }
  }
  function toggle() {
    if (open) {
      sequence.current += 1;
      inFlight.current = false;
      setOpen(false);
      setBusy(false);
      setResult(null);
      setError("");
      return;
    }
    setOpen(true);
    void read();
  }

  const r = result?.receipt;
  return <>
    <button type="button" className="btn small" aria-expanded={open} aria-controls={regionId}
      disabled={!open && scope.disabled} onClick={toggle}>{open ? "收起原截图证据" : "查看原截图证据"}</button>
    <section id={regionId} hidden={!open} className="vwb-task-evidence" aria-label="原截图证据">
      {open && <>
        {busy && <p role="status"><StatusBadge tone="info">正在核验原截图</StatusBadge></p>}
        {error && <div role="alert" className="vwb-evidence-notice">
          <StatusBadge tone="danger">原截图读取失败</StatusBadge><span>{error}</span>
        </div>}
        {result && <>
          {r && <div className="vwb-evidence-heading">
            <strong>历史版本 v{r.version} · 修订 {r.documentRevision}</strong>
            <span className="vwb-muted">{result.status === "verified_image" && !decodeFailed
              ? "已固定历史标注快照，以下原图不含标注覆盖层。"
              : "已固定历史标注快照。"}</span>
          </div>}
          {result.status === "legacy_unbound" && <div role="status" className="vwb-evidence-notice">
            <StatusBadge tone="warning">历史关联未固定截图</StatusBadge>
            <span>不能使用当前截图替代原证据。</span>
          </div>}
          {result.status === "frozen_metadata" && <div role="status" className="vwb-evidence-notice">
            <StatusBadge tone="warning">历史版本已固定，原图未核验</StatusBadge>
          </div>}
          {result.status === "unavailable" && <div role="alert" className="vwb-evidence-notice">
            <StatusBadge tone="warning">原截图不可用</StatusBadge>
            <span>{result.reason ?? "历史证据无法核验，不使用当前截图替代。"}</span>
          </div>}
          {result.status === "verified_image" && result.image && (decodeFailed
            ? <div role="alert" className="asset-image-fallback">原截图已核验，但当前页面无法解码。</div>
            : <>
              <div className="vwb-evidence-meta"><StatusBadge tone="success">原图字节已核验</StatusBadge>
                <span>不代表修复通过</span></div>
              <img src={assetDataUrl(result.image)} alt="已核验的历史原截图"
                style={{ display: "block", width: "100%", maxHeight: 260, objectFit: "contain" }}
                onError={() => setDecodeFailed(true)} />
            </>)}
          {r?.targetKind === "issue" && (result.status === "verified_image" || result.status === "frozen_metadata") &&
            <ScreenshotEvidenceComparison original={r} disabled={scope.disabled} readOnly={scope.readOnly} />}
        </>}
        {!busy && (error || result?.status === "unavailable" || decodeFailed) &&
          <button type="button" className="btn ghost small" disabled={scope.disabled}
            onClick={() => void read()}>重新核验</button>}
      </>}
    </section>
  </>;
}
