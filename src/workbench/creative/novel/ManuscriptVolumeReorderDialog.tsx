import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Dialog, Select } from "../../../components/ui";
import type { NovelVolume } from "../../../lib/bridge";
import {
  novelVolumeReorderApply, novelVolumeReorderPreview,
  type ManuscriptVolumeReorderInput, type ManuscriptVolumeReorderPosition,
  type ManuscriptVolumeReorderPreview, type ManuscriptVolumeReorderResult,
} from "./manuscriptVolumeReorderIpc";
import { errorText, Field } from "./shared";
import "./novel.css";

export type ManuscriptVolumeReorderDialogProps = {
  projectId: string;
  volume: NovelVolume;
  volumes: readonly NovelVolume[];
  initialInput?: ManuscriptVolumeReorderInput;
  onClose: () => void;
  onReordered: (result: ManuscriptVolumeReorderResult) => void;
};

/** 切项目、切卷或换快捷移动目标时重建确认，旧请求不能影响新对象。 */
export function ManuscriptVolumeReorderDialog(props: ManuscriptVolumeReorderDialogProps) {
  return <VolumeReorderForm key={JSON.stringify([props.projectId, props.volume.id, props.initialInput])} {...props} />;
}

function VolumeReorderForm({ projectId, volume, volumes, initialInput, onClose, onReordered }: ManuscriptVolumeReorderDialogProps) {
  const formId = useId();
  const projectVolumes = volumes.filter(item => item.projectId === projectId);
  const currentIndex = projectVolumes.findIndex(item => item.id === volume.id);
  const nextVolume = projectVolumes[currentIndex + 1];
  const candidates = projectVolumes.filter(item => item.id !== volume.id);
  const [anchorVolumeId, setAnchorVolumeId] = useState(initialInput?.anchorVolumeId
    ?? nextVolume?.id ?? candidates[candidates.length - 1]?.id ?? "");
  const [placement, setPlacement] = useState<ManuscriptVolumeReorderInput["placement"]>(initialInput?.placement ?? (nextVolume ? "after" : "before"));
  const [preview, setPreview] = useState<{ key: string; value: ManuscriptVolumeReorderPreview } | null>(null);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const lock = useRef(false);
  const mounted = useRef(true);
  const input = useMemo<ManuscriptVolumeReorderInput>(() => ({ volumeId: volume.id, anchorVolumeId, placement }),
    [volume.id, anchorVolumeId, placement]);
  const directoryKey = JSON.stringify(projectVolumes.map(item => [item.id, item.sortOrder, item.updatedAt]));
  const previewKey = JSON.stringify([input, directoryKey]);
  const hasAnchor = candidates.some(item => item.id === anchorVolumeId);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const current = ++generation.current;
    setError(""); setPreview(null); setChecking(hasAnchor);
    if (hasAnchor) void novelVolumeReorderPreview(projectId, input).then(result => {
      if (current !== generation.current) return;
      if (!result.previewHash) throw new Error("排序预览无效，请重新预览。");
      setPreview({ key: previewKey, value: result });
    }).catch(cause => {
      if (current === generation.current) setError(`无法读取排序预览：${errorText(cause)}`);
    }).finally(() => {
      if (current === generation.current) setChecking(false);
    });
    return () => { ++generation.current; };
  }, [projectId, input, previewKey, hasAnchor, refresh]);

  const currentPreview = preview?.key === previewKey ? preview.value : null;
  const canApply = hasAnchor && !busy && !checking && currentPreview?.changed === true;
  const close = () => { if (!lock.current) onClose(); };
  async function apply() {
    if (lock.current || !canApply || !currentPreview) return;
    lock.current = true; setBusy(true); setError("");
    const current = ++generation.current;
    let result: ManuscriptVolumeReorderResult | undefined;
    try {
      result = await novelVolumeReorderApply(projectId, input, currentPreview.previewHash);
    } catch (cause) {
      if (current === generation.current) {
        setPreview(null);
        setError(`调整失败：${errorText(cause)}。目标选择已保留，请重新预览后再确认。`);
      }
    } finally {
      lock.current = false;
      if (mounted.current) setBusy(false);
    }
    if (current === generation.current && result) onReordered(result);
  }

  return <Dialog open title="调整卷顺序" size="md" dismissOnScrim={!busy} onClose={close} footer={<>
    <button type="submit" form={formId} className="novel-btn" disabled={!canApply}>{busy ? "正在调整…" : "确认调整"}</button>
    <button type="button" className="novel-btn-ghost" disabled={busy} onClick={close}>取消</button>
  </>}>
    <form id={formId} className="novel-form" style={{ overflowWrap: "anywhere" }}
      aria-label="整卷排序确认" aria-busy={checking || busy}
      onSubmit={event => { event.preventDefault(); void apply(); }}>
      <p>调整「{currentPreview?.volumeTitle ?? volume.title}」的整卷顺序，卷内章节顺序保持不变。</p>
      <div className="novel-field-grid">
        <Field label="参照卷" htmlFor={`${formId}-anchor`}>
          <Select id={`${formId}-anchor`} ariaLabel="参照卷" block disabled={busy || candidates.length === 0}
            value={anchorVolumeId} options={candidates.map(item => ({ value: item.id, label: item.title }))}
            onChange={setAnchorVolumeId} />
        </Field>
        <Field label="放置位置" htmlFor={`${formId}-placement`}>
          <Select id={`${formId}-placement`} ariaLabel="放置位置" block disabled={busy || !hasAnchor}
            value={placement} options={[{ value: "before", label: "放在参照卷之前" }, { value: "after", label: "放在参照卷之后" }]}
            onChange={setPlacement} />
        </Field>
      </div>
      {!hasAnchor && <p role="status">{candidates.length === 0 ? "至少需要两卷才能调整顺序。" : "请选择参照卷，再预览调整后的位置。"}</p>}
      {checking && <p role="status">正在读取调整前后的位置与影响…</p>}
      {error && <>
        <p role="alert" className="novel-field-error">{error}</p>
        <button type="button" className="novel-btn-ghost" disabled={busy || checking}
          onClick={() => setRefresh(value => value + 1)}>重新预览</button>
      </>}
      {currentPreview && <>
        <div className="novel-field-grid">
          <ReorderPosition label="调整前位置" position={currentPreview.from} />
          <ReorderPosition label="调整后位置" position={currentPreview.to} />
        </div>
        {!currentPreview.changed && <p role="status">该卷已经在此位置，请选择其他位置。</p>}
        <section className="novel-form-section" aria-label="整卷排序影响">
          <header className="novel-form-section-head"><h3>调整影响</h3></header>
          <p>{currentPreview.affectedVolumes} 卷的序位将变化，{currentPreview.affectedChapters} 章的书内顺序位置可能变化。</p>
          <p>{currentPreview.historicalExports} 份历史稿本保留交付时的目录与章节版本。之后导出使用调整后的卷顺序。</p>
        </section>
      </>}
    </form>
  </Dialog>;
}

function ReorderPosition({ label, position }: { label: string; position: ManuscriptVolumeReorderPosition }) {
  return <section className="novel-form-section" aria-label={label}>
    <header className="novel-form-section-head"><h3>{label}</h3></header>
    <p>第 {position.position} 卷</p>
    <p className="novel-meta">前卷：{position.previousTitle ?? "无（全书卷首）"}；后卷：{position.nextTitle ?? "无（全书卷末）"}</p>
  </section>;
}
