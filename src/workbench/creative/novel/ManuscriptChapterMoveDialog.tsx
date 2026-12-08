import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Dialog, Select } from "../../../components/ui";
import type { NovelChapterSummary, NovelVolume } from "../../../lib/bridge";
import {
  novelChapterMoveApply, novelChapterMovePreview,
  type ManuscriptChapterMoveInput, type ManuscriptChapterMovePosition,
  type ManuscriptChapterMovePreview, type ManuscriptChapterMoveResult,
  type ManuscriptChapterPlacement,
} from "./manuscriptChapterMoveIpc";
import { errorText, Field } from "./shared";
import "./novel.css";

export type ManuscriptChapterMoveDialogProps = {
  projectId: string;
  chapter: NovelChapterSummary;
  volumes: readonly NovelVolume[];
  initialInput?: ManuscriptChapterMoveInput;
  onClose: () => void;
  onMoved: (result: ManuscriptChapterMoveResult) => void;
};

/** 切项目、切章节或换拖拽落点时重建确认，旧请求不能影响新的移动。 */
export function ManuscriptChapterMoveDialog(props: ManuscriptChapterMoveDialogProps) {
  return <ChapterMoveForm key={JSON.stringify([props.projectId, props.chapter.id, props.initialInput])} {...props} />;
}

function ChapterMoveForm({ projectId, chapter, volumes, initialInput, onClose, onMoved }: ManuscriptChapterMoveDialogProps) {
  const formId = useId();
  const [destinationVolumeId, setDestinationVolumeId] = useState(initialInput ? initialInput.destinationVolumeId : chapter.volumeId);
  const [placement, setPlacement] = useState<ManuscriptChapterPlacement>(initialInput?.placement ?? { kind: "end" });
  const [preview, setPreview] = useState<{ key: string; value: ManuscriptChapterMovePreview } | null>(null);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const lock = useRef(false);
  const input = useMemo<ManuscriptChapterMoveInput>(() => ({ chapterId: chapter.id, destinationVolumeId, placement }),
    [chapter.id, destinationVolumeId, placement]);
  const inputKey = JSON.stringify(input);

  useEffect(() => {
    const current = ++generation.current;
    setChecking(true); setError(""); setPreview(null);
    void novelChapterMovePreview(projectId, input).then(result => {
      if (current !== generation.current) return;
      if (!result.previewHash) throw new Error("移动预览无效，请重新预览。");
      setPreview({ key: inputKey, value: result });
    }).catch(cause => {
      if (current === generation.current) setError(`无法读取移动预览：${errorText(cause)}`);
    }).finally(() => {
      if (current === generation.current) setChecking(false);
    });
    return () => { ++generation.current; };
  }, [projectId, input, inputKey, refresh]);

  const currentPreview = preview?.key === inputKey ? preview.value : null;
  const canApply = !busy && !checking && currentPreview?.changed === true;
  const close = () => { if (!lock.current) onClose(); };
  async function apply() {
    if (lock.current || !canApply || !currentPreview) return;
    lock.current = true; setBusy(true); setError("");
    const current = ++generation.current;
    let result: ManuscriptChapterMoveResult | undefined;
    try {
      result = await novelChapterMoveApply(projectId, input, currentPreview.previewHash);
    } catch (cause) {
      if (current === generation.current) {
        setPreview(null);
        setError(`移动失败：${errorText(cause)}。目标选择已保留，请重新预览后再确认。`);
      }
    } finally {
      lock.current = false;
      if (current === generation.current) setBusy(false);
    }
    if (current === generation.current && result) onMoved(result);
  }

  const volumeOptions = [...volumes.filter(volume => volume.projectId === projectId)
    .map(volume => ({ value: volume.id, label: volume.title })), { value: "", label: "未分卷" }];
  const placementOptions = [
    { value: "start", label: "卷首" }, { value: "end", label: "卷末" },
    ...(placement.kind === "before" || placement.kind === "after"
      ? [{ value: placement.kind, label: placement.kind === "before" ? "放在目标章节之前" : "放在目标章节之后" }] : []),
  ];
  const impact = currentPreview?.impact;
  return <Dialog open title="移动章节" size="md" dismissOnScrim={!busy} onClose={close} footer={<>
    <button type="submit" form={formId} className="novel-btn" disabled={!canApply}>{busy ? "正在移动…" : "确认移动"}</button>
    <button type="button" className="novel-btn-ghost" disabled={busy} onClick={close}>取消</button>
  </>}>
    <form id={formId} className="novel-form" style={{ overflowWrap: "anywhere" }}
      aria-label="章节移动确认" aria-busy={checking || busy}
      onSubmit={event => { event.preventDefault(); void apply(); }}>
      <p>移动章节「{currentPreview?.chapterTitle ?? chapter.title}」</p>
      <div className="novel-field-grid">
        <Field label="目标卷" htmlFor={`${formId}-volume`}>
          <Select id={`${formId}-volume`} ariaLabel="目标卷" block disabled={busy}
            value={destinationVolumeId ?? ""} options={volumeOptions} onChange={value => {
              setDestinationVolumeId(value || null);
              setPlacement({ kind: "end" });
            }} />
        </Field>
        <Field label="放置位置" htmlFor={`${formId}-placement`}>
          <Select id={`${formId}-placement`} ariaLabel="放置位置" block disabled={busy}
            value={placement.kind} options={placementOptions} onChange={value => {
              if (value === "start" || value === "end") setPlacement({ kind: value });
            }} />
        </Field>
      </div>
      {checking && <p role="status">正在读取移动前后的位置与关联影响…</p>}
      {error && <>
        <p role="alert" className="novel-field-error">{error}</p>
        <button type="button" className="novel-btn-ghost" disabled={busy || checking}
          onClick={() => setRefresh(value => value + 1)}>重新预览</button>
      </>}
      {currentPreview && <>
        <div className="novel-field-grid">
          <MovePosition label="移动前位置" position={currentPreview.from} />
          <MovePosition label="移动后位置" position={currentPreview.to} />
        </div>
        {!currentPreview.changed && <p role="status">该章节已经在此位置，请选择其他位置。</p>}
        {impact && <section className="novel-form-section" aria-label="移动影响">
          <header className="novel-form-section-head"><h3>关联影响</h3></header>
          <p>关联 {impact.outlineNodes} 个大纲节点、{impact.scenes} 个场景，继续指向本章。</p>
          <p>审校范围：{impact.reviewIssuesLeavingScope} 条问题将移出原范围，{impact.reviewIssuesReturningToScope} 条问题将回到目标范围。</p>
          <p>历史交付：{impact.historicalExports} 份稿本保留交付时的目录与章节版本。之后导出使用移动后的目录顺序。</p>
        </section>}
      </>}
    </form>
  </Dialog>;
}

function MovePosition({ label, position }: { label: string; position: ManuscriptChapterMovePosition }) {
  return <section className="novel-form-section" aria-label={label}>
    <header className="novel-form-section-head"><h3>{label}</h3></header>
    <p>{position.volumeTitle || "未分卷"} · 第 {position.position} 章</p>
    <p className="novel-meta">前章：{position.previousTitle ?? "无（卷首）"}；后章：{position.nextTitle ?? "无（卷末）"}</p>
  </section>;
}
