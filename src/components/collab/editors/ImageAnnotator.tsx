//! 图片导入与标注编辑器。
//!
//! 原图只读取受控资产；选中文件先做无写入的探测和临时显示。
//! 应用替换时，由 Core 同事务写资产和文档新版本，不覆盖旧原图。

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowUpRight,
  Circle,
  Download,
  Highlighter,
  ImagePlus,
  Loader2,
  MousePointer2,
  Save,
  Square,
  Trash2,
  Type,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Dialog } from "../../ui";
import Select from "../../ui/Select";
import {
  assetDataUrl,
  collabAssetRead,
  collabVisualPreviewImage,
  collabVisualReplaceImage,
  type ImageReplacementPolicy,
  collabVisualAssetList,
  collabVisualUpdate,
  type VisualAsset,
  type VisualDocument,
} from "../../../lib/collab";
import { errorMessage } from "../../../lib/errors";
import { useCtrlWheelZoom } from "../../../hooks/useCtrlWheelZoom";
import { AnnotationShape } from "./AnnotationRenderer";
import AssetImage from "./AssetImage";
import ImageRenderer from "./ImageRenderer";
import { useVisualEditorSession, type RegisterVisualEditSession, type VisualDraftSnapshot } from "./visual-edit-session";
import {
  parseAnnotationContent,
  type Annotation,
  type AnnotationContent,
  type AnnotationShapeKind,
} from "./annotation-types";
import "./image-annotator.css";

export { parseAnnotationContent };
export type { Annotation, AnnotationContent };

const SHAPES: Array<{ value: AnnotationShapeKind; label: string; icon: typeof Square }> = [
  { value: "rect", label: "矩形", icon: Square },
  { value: "circle", label: "圆形", icon: Circle },
  { value: "arrow", label: "箭头", icon: ArrowUpRight },
  { value: "text", label: "文字", icon: Type },
  { value: "highlight", label: "重点", icon: Highlighter },
];

const SEVERITIES = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "critical", label: "严重" },
];

export interface ImageAnnotatorProps {
  doc: VisualDocument;
  onSaved: (doc: VisualDocument) => void;
  onError?: (message: string) => void;
  registerEditSession?: RegisterVisualEditSession;
}

export default function ImageAnnotator(props: ImageAnnotatorProps) {
  return props.doc.kind === "static_image" ? <ImageRenderer doc={props.doc} /> : <AnnotationEditor {...props} />;
}

type CandidateImage = {
  width: number;
  height: number;
  sha256?: string;
} & ({ assetId: string } | { path: string; src: string; sha256: string });

type TemporaryImage = Extract<CandidateImage, { path: string }> & { annotationPolicy: ImageReplacementPolicy };

function AnnotationEditor({ doc, onSaved, onError, registerEditSession }: ImageAnnotatorProps) {
  const [content, setContent] = useState<AnnotationContent>(() =>
    parseAnnotationContent(doc.sourceContent),
  );
  const contentRef = useRef(content);
  contentRef.current = content;
  const [temporaryImage, setTemporaryImage] = useState<TemporaryImage | null>(null);
  const [replacementPrompt, setReplacementPrompt] = useState<CandidateImage | null>(null);
  const preparing = useRef(false);
  const [tool, setTool] = useState<AnnotationShapeKind | "select">("select");
  const [selected, setSelected] = useState<number | null>(null);
  const [assetList, setAssetList] = useState<{ docId: string; items: VisualAsset[]; error?: string }>();
  const assets = assetList?.docId === doc.id ? assetList.items : [];
  const assetId = content.assetId || (doc.previewAsset?.startsWith("va_") ? doc.previewAsset : undefined) || assets[0]?.id;
  const [measured, setMeasured] = useState<{ assetId: string; w: number; h: number }>();
  const onNaturalSize = useCallback((w: number, h: number) => {
    if (assetId && w > 0 && h > 0) setMeasured((previous) => previous?.assetId === assetId &&
      previous.w === w && previous.h === h ? previous : { assetId, w, h });
  }, [assetId]);
  const natural = measured?.assetId === assetId ? measured : undefined;
  const imageWidth = temporaryImage?.width ?? natural?.w ?? content.width;
  const imageHeight = temporaryImage?.height ?? natural?.h ?? content.height;
  // Only use actual pixels as the drawing grid when no authored annotations require legacy coordinates.
  const gridWidth = (content.annotations.length ? content.width : undefined) ?? imageWidth;
  const gridHeight = (content.annotations.length ? content.height : undefined) ?? imageHeight;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [summary, setSummary] = useState("");
  const [dirty, setDirty] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [draft, setDraft] = useState<Annotation | null>(null);
  const startRef = useRef<{ x: number; y: number } | null>(null);
  const annotationDragRef = useRef<{
    index: number;
    mode: "move" | "resize";
    start: { x: number; y: number };
    origin: Annotation;
  } | null>(null);
  const overlayRef = useRef<SVGSVGElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  /** 按钮与 Ctrl/⌘ + 滚轮共用同一档位：40%–200%，10% 一步。 */
  const zoomStep = (direction: 1 | -1) => {
    setZoom((value) => Math.min(2, Math.max(0.4, Number((value + direction * 0.1).toFixed(2)))));
  };
  /** 有图片可看时才接管 Ctrl/⌘ + 滚轮；空态与旧版引用不缩放。 */
  useCtrlWheelZoom(stageRef, zoomStep, { enabled: Boolean(assetId || temporaryImage) });

  const reset = (committed: VisualDocument) => {
    const parsed = parseAnnotationContent(committed.sourceContent);
    contentRef.current = parsed;
    setContent(parsed);
    setTemporaryImage(null);
    setReplacementPrompt(null);
    setSelected(null);
    setDraft(null);
    startRef.current = null;
    annotationDragRef.current = null;
    setDirty(false);
    setSummary("");
    setError("");
  };

  useEffect(() => {
    let cancelled = false;
    collabVisualAssetList(doc.projectId, doc.id)
      .then((list) => {
        if (!cancelled) setAssetList({ docId: doc.id, items: list });
      })
      .catch((reason) => { if (!cancelled) setAssetList({ docId: doc.id, items: [], error: errorMessage(reason) }); });
    return () => {
      cancelled = true;
    };
  }, [doc.projectId, doc.id, doc.revision]);

  const fail = (e: unknown) => {
    const message = errorMessage(e);
    setError(message);
    onError?.(message);
  };

  const update = (next: AnnotationContent) => {
    contentRef.current = next;
    setContent(next);
    setDirty(true);
  };

  const applyCandidate = (candidate: CandidateImage, annotationPolicy: ImageReplacementPolicy) => {
    const current = contentRef.current;
    const sx = candidate.width / (current.width ?? gridWidth ?? candidate.width);
    const sy = candidate.height / (current.height ?? gridHeight ?? candidate.height);
    setReplacementPrompt(null);
    setTemporaryImage("path" in candidate ? { ...candidate, annotationPolicy } : null);
    setSelected(null);
    setDraft(null);
    startRef.current = null;
    annotationDragRef.current = null;
    update({
      ...current,
      image: undefined,
      assetId: "assetId" in candidate ? candidate.assetId : undefined,
      width: candidate.width,
      height: candidate.height,
      annotations: annotationPolicy === "clear" ? [] : current.annotations.map((annotation) => ({
        ...annotation,
        x: Math.round(annotation.x * sx), y: Math.round(annotation.y * sy),
        w: Math.round(annotation.w * sx), h: Math.round(annotation.h * sy),
      })),
    });
  };

  const loadCandidate = async (load: () => Promise<CandidateImage | null>) => {
    if (busy || preparing.current || replacementPrompt) return;
    preparing.current = true;
    setBusy(true);
    setError("");
    try {
      const candidate = await load();
      if (!candidate) return;
      if ("assetId" in candidate && candidate.assetId === assetId && !temporaryImage) return;
      if ("path" in candidate) {
        if (candidate.sha256 === temporaryImage?.sha256) return;
        if (!temporaryImage && assetId) {
          const present = await collabAssetRead(assetId, doc.id).catch(() => undefined);
          if (present?.sha256 === candidate.sha256) return;
          if (!present && assets.find((asset) => asset.id === assetId)?.sha256 === candidate.sha256) {
            // Same original, failed integrity read: stage a repair without rescaling
            // or clearing the existing annotation coordinate system.
            setTemporaryImage({ ...candidate, annotationPolicy: "preserve" });
            setDirty(true);
            return;
          }
        }
      }
      if (contentRef.current.annotations.length) setReplacementPrompt(candidate);
      else applyCandidate(candidate, "clear");
    } catch (e) {
      fail(e);
    } finally {
      preparing.current = false;
      setBusy(false);
    }
  };

  const importImage = () => loadCandidate(async () => {
    const path = await openDialog({
      multiple: false, directory: false, title: "选择图片（png/jpg/jpeg/webp/gif，≤8 MiB）",
    });
    if (typeof path !== "string") return null;
    const prepared = await collabVisualPreviewImage(path);
    const { width, height } = prepared;
    if (width <= 0 || height <= 0) throw new Error("无法读取图片实际尺寸");
    return { path, width, height, sha256: prepared.sha256 || prepared.id, src: assetDataUrl(prepared) };
  });

  const chooseAsset = (id: string) => loadCandidate(async () => {
    if (!id || (id === assetId && !temporaryImage) || assets.some((asset) => asset.id === id && asset.status === "archived")) return null;
    const prepared = await collabAssetRead(id, doc.id);
    const width = prepared.width ?? contentRef.current.width;
    const height = prepared.height ?? contentRef.current.height;
    if (!width || !height) throw new Error("无法读取图片实际尺寸");
    return { assetId: id, width, height, sha256: prepared.sha256 };
  });

  const pointOf = (event: ReactPointerEvent): { x: number; y: number } => {
    const rect = overlayRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height || !gridWidth || !gridHeight) return { x: 0, y: 0 };
    return {
      x: Math.round(Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * gridWidth),
      y: Math.round(Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)) * gridHeight),
    };
  };

  const onPointerDown = (event: ReactPointerEvent) => {
    if (tool === "select") {
      // 点在空白处才取消选择；点在标注上由 AnnotationShape 处理拖动。
      setSelected(null);
      return;
    }
    if (!gridWidth || !gridHeight) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const point = pointOf(event);
    startRef.current = point;
    if (tool === "text") {
      const annotation: Annotation = {
        shape: "text",
        x: point.x,
        y: point.y,
        w: 0,
        h: 0,
        note: "说明文字",
        severity: "medium",
        color: "var(--status-danger)",
      };
      const next = [...contentRef.current.annotations, annotation];
      update({ ...contentRef.current, width: gridWidth, height: gridHeight, annotations: next });
      setSelected(next.length - 1);
      startRef.current = null;
      setTool("select");
      return;
    }
    setDraft({
      shape: tool,
      x: point.x,
      y: point.y,
      w: 0,
      h: 0,
      note: "",
      severity: "medium",
      color: "var(--status-danger)",
    });
  };

  const beginAnnotationDrag = (index: number, mode: "move" | "resize") => (
    event: ReactPointerEvent,
  ) => {
    const annotation = contentRef.current.annotations[index];
    if (!annotation) return;
    event.stopPropagation();
    setSelected(index);
    setTool("select");
    annotationDragRef.current = {
      index,
      mode,
      start: pointOf(event),
      origin: annotation,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent) => {
    const moving = annotationDragRef.current;
    if (moving) {
      const point = pointOf(event);
      const dx = point.x - moving.start.x;
      const dy = point.y - moving.start.y;
      const origin = moving.origin;
      if (moving.mode === "move") {
        const clampStart = (next: number, extent: number, max: number) =>
          Math.max(-Math.min(0, extent), Math.min(max - Math.max(0, extent), next));
        updateAnnotation(moving.index, {
          x: clampStart(origin.x + dx, origin.w, gridWidth ?? origin.x),
          y: clampStart(origin.y + dy, origin.shape === "text" ? 0 : origin.h, gridHeight ?? origin.y),
        });
      } else {
        const arrow = origin.shape === "arrow";
        updateAnnotation(moving.index, {
          w: origin.shape === "text" ? 0 : arrow ? point.x - origin.x : Math.max(4, origin.w + dx),
          h: arrow ? point.y - origin.y : Math.max(4, (origin.shape === "text" ? origin.h || 16 : origin.h) + dy),
        });
      }
      return;
    }
    if (!draft || !startRef.current) return;
    const point = pointOf(event);
    const start = startRef.current;
    setDraft({
      ...draft,
      x: draft.shape === "arrow" ? start.x : Math.min(start.x, point.x),
      y: draft.shape === "arrow" ? start.y : Math.min(start.y, point.y),
      w: draft.shape === "arrow" ? point.x - start.x : Math.abs(point.x - start.x),
      h: draft.shape === "arrow" ? point.y - start.y : Math.abs(point.y - start.y),
    });
  };

  const onPointerUp = () => {
    if (annotationDragRef.current) {
      annotationDragRef.current = null;
      return;
    }
    const current = draft;
    setDraft(null);
    startRef.current = null;
    if (!current) return;
    if (Math.abs(current.w) < 4 && Math.abs(current.h) < 4) return;
    const next = [...contentRef.current.annotations, current];
    update({ ...contentRef.current, width: gridWidth, height: gridHeight, annotations: next });
    setSelected(next.length - 1);
    setTool("select");
  };

  const updateAnnotation = (index: number, patch: Partial<Annotation>) => {
    const annotations = contentRef.current.annotations.map((a, i) =>
      i === index ? { ...a, ...patch } : a,
    );
    update({ ...contentRef.current, annotations });
  };

  const removeAnnotation = (index: number) => {
    const annotations = contentRef.current.annotations.filter((_, i) => i !== index);
    update({ ...contentRef.current, annotations });
    setSelected(null);
  };

  const readDraft = (): VisualDraftSnapshot => ({
    sourceContent: JSON.stringify({
      ...contentRef.current, assetId: temporaryImage ? undefined : assetId, width: gridWidth, height: gridHeight,
    }),
    previewImage: temporaryImage ? { src: temporaryImage.src, width: temporaryImage.width, height: temporaryImage.height } : undefined,
  });

  const { save } = useVisualEditorSession({
    doc, dirty, busy: busy || replacementPrompt !== null, register: registerEditSession, reset, onSaved,
    reportError: fail, reportBusy: setBusy, readDraft,
    persist: async (base) => {
      if (!temporaryImage && !assetId) throw new Error("请先导入图片");
      setError("");
      const { sourceContent } = readDraft();
      const changeSummary = summary.trim() || "图片标注";
      if (temporaryImage) {
        return collabVisualReplaceImage({
          id: base.id, expectedRevision: base.revision, patch: { sourceContent, sourceFormat: "json" },
          path: temporaryImage.path, annotationPolicy: temporaryImage.annotationPolicy,
          expectedImageSha256: temporaryImage.sha256, changeSummary,
        });
      }
      if (JSON.stringify(parseAnnotationContent(base.sourceContent)) === sourceContent) return base;
      return collabVisualUpdate(base.id, base.revision, { sourceContent }, changeSummary);
    },
  });

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(contentRef.current)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${doc.id}-annotation.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const current = selected !== null ? content.annotations[selected] : null;
  const selectedAsset = useMemo(
    () => assets.find((a) => a.id === assetId),
    [assets, assetId],
  );

  return (
    <div className="image-annotator" inert={busy} aria-busy={busy}>
      <div className="image-annotator-toolbar" role="toolbar" aria-label="图片标注工具栏">
        <button className="btn small" onClick={() => void importImage()} disabled={busy}>
          {busy ? <Loader2 size={14} className="spin" /> : <ImagePlus size={14} />} 导入图片
        </button>
        {assets.length ? (
          <Select
            value={temporaryImage ? "" : assetId ?? ""}
            options={assets.map((a) => ({
              value: a.id,
              label: (a.title || a.sha256.slice(0, 8)) + (a.status === "archived" ? "（已归档）" : ""),
              disabled: a.status === "archived",
            }))}
            onChange={(value) => void chooseAsset(value)}
            ariaLabel="选择已有资产"
            size="sm"
            placeholder="选择已有资产"
          />
        ) : null}
        <span className="graph-toolbar-sep" />
        <button
          className="btn icon-btn"
          aria-label="缩小图片"
          data-tip="缩小"
          onClick={() => zoomStep(-1)}
        >
          <ZoomOut size={14} />
        </button>
        <span className="collab-zoom-label">{Math.round(zoom * 100)}%</span>
        <button
          className="btn icon-btn"
          aria-label="放大图片"
          data-tip="放大"
          onClick={() => zoomStep(1)}
        >
          <ZoomIn size={14} />
        </button>
        <>

            <span className="graph-toolbar-sep" />
            <button
              className={`btn icon-btn ${tool === "select" ? "is-active" : ""}`}
              aria-label="选择"
              data-tip="选择/移动"
              onClick={() => setTool("select")}
            >
              <MousePointer2 size={14} />
            </button>
            {SHAPES.map((shape) => (
              <button
                key={shape.value}
                className={`btn icon-btn ${tool === shape.value ? "is-active" : ""}`}
                aria-label={shape.label}
                data-tip={shape.label}
                onClick={() => setTool(shape.value)}
              >
                <shape.icon size={14} />
              </button>
            ))}
        </>
        <div className="graph-toolbar-spacer" />
        <button className="btn ghost small" onClick={exportJson}>
          <Download size={14} /> 导出 JSON
        </button>
        <input
          className="input small graph-summary"
          aria-label="版本说明"
          placeholder="版本说明（可选）"
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
        />
        <button className="btn small" onClick={() => void save()} disabled={busy || !dirty}>
          {busy ? <Loader2 size={14} className="spin" /> : <Save size={14} />} 保存{dirty ? " *" : ""}
        </button>
      </div>

      {error ? <div className="collab-inline-error">{error}</div> : null}
      {temporaryImage && <p className="collab-muted" role="status">替换图片尚未保存</p>}
      {replacementPrompt && <Dialog open title="不同图片：处理现有标注" size="sm" dismissOnScrim={false}
        onClose={() => setReplacementPrompt(null)} footer={<>
          <button type="button" className="btn small" data-autofocus onClick={() => setReplacementPrompt(null)}>取消替换</button>
          <button type="button" className="btn small" onClick={() => applyCandidate(replacementPrompt, "preserve")}>保留标注</button>
          <button type="button" className="btn primary small" onClick={() => applyCandidate(replacementPrompt, "clear")}>清空标注</button>
        </>}>
        <p>新图片内容与当前图片不同。保留标注时会按新图片尺寸换算坐标；请检查标注是否仍适用。</p>
      </Dialog>}

      {assetList?.docId === doc.id && assetList.error ? <div role="alert" className="collab-inline-error">{assetList.error}</div> : null}
      {!temporaryImage && !assetId && !content.image ? (
        <div className="image-annotator-empty">
          <ImagePlus size={28} />
          <strong>还没有图片</strong>
          <p>导入截图或效果图后即可预览与标注；原始图片不会被标注修改。</p>
          <button className="btn" onClick={() => void importImage()} disabled={busy}>
            选择图片文件
          </button>
        </div>
      ) : assetId || temporaryImage ? (
        <div ref={stageRef} className="image-annotator-stage">
          <div
            className="image-annotator-canvas"
            style={{
              aspectRatio: imageWidth && imageHeight ? `${imageWidth} / ${imageHeight}` : undefined,
              width: zoom === 1 ? undefined : `min(${Math.round(100 * zoom)}%, ${Math.round(880 * zoom)}px)`,
              maxWidth: zoom <= 1 ? undefined : "none",
            }}
          >
            {temporaryImage ? <img src={temporaryImage.src} alt={doc.title} className="image-annotator-image" />
              : assetId && <AssetImage assetId={assetId} documentId={doc.id} alt={doc.title}
                className="image-annotator-image" onNaturalSize={onNaturalSize} />}
            {gridWidth && gridHeight ? <svg
              ref={overlayRef}
              data-testid="annotation-overlay"
              className={`image-annotator-overlay tool-${tool}`}
              viewBox={`0 0 ${gridWidth} ${gridHeight}`}
              preserveAspectRatio="none"
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={() => { annotationDragRef.current = null; startRef.current = null; setDraft(null); }}
            >
              <defs>
                <marker id="annotation-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                  <path d="M0,0 L8,4 L0,8 z" style={{ fill: "var(--status-danger)" }} />
                </marker>
              </defs>
              {content.annotations.map((annotation, index) => (
                <AnnotationShape
                  key={`${annotation.shape}-${index}`}
                  annotation={annotation}
                  selected={selected === index}
                  onSelect={() => {
                    setSelected(index);
                    setTool("select");
                  }}
                  onPointerDown={beginAnnotationDrag(index, "move")}
                />
              ))}
              {draft ? <AnnotationShape annotation={draft} selected={false} /> : null}
              {selected !== null && content.annotations[selected] ? (
                <rect
                  className="annotation-resize-handle"
                  data-testid="annotation-resize-handle"
                  x={content.annotations[selected].x + (content.annotations[selected].shape === "text" ? 16 : content.annotations[selected].w) - 4}
                  y={content.annotations[selected].y + (content.annotations[selected].shape === "text" ? -12 : content.annotations[selected].h) - 4}
                  width={9}
                  height={9}
                  onPointerDown={beginAnnotationDrag(selected, "resize")}
                />
              ) : null}
            </svg> : null}
          </div>
          <div className="collab-muted">
            {imageWidth && imageHeight ? `${imageWidth}×${imageHeight}` : "尺寸未知"}
            {selectedAsset ? ` · ${selectedAsset.sizeBytes} B` : ""}
            {` · ${content.annotations.length} 条标注`}
          </div>
        </div>
      ) : (
        <div className="collab-muted">图片引用来自旧版受控路径，当前仅能保存元数据；请重新导入为资产。</div>
      )}

      {current !== null ? (
        <div className="image-annotation-props">
          <strong>标注 {selected !== null ? selected + 1 : ""}</strong>
          <label>
            说明
            <input
              className="input"
              value={current.note}
              onChange={(e) =>
                selected !== null && updateAnnotation(selected, { note: e.target.value })
              }
            />
          </label>
          <label>
            严重程度
            <Select
              value={current.severity}
              options={SEVERITIES}
              onChange={(value) =>
                selected !== null && updateAnnotation(selected, { severity: value })
              }
              ariaLabel="严重程度"
              size="sm"
              block
            />
          </label>
          <button className="btn ghost small" onClick={() => selected !== null && removeAnnotation(selected)}>
            <Trash2 size={14} /> 删除标注
          </button>
        </div>
      ) : null}
    </div>
  );
}
