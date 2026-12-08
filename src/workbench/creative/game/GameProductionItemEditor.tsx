//! 制作事项统一编辑器：仅组织表单，写入复用工作空间上下文与 revision 契约。
import { useEffect, useId, useRef, useState } from "react";
import { ConfirmDialog, Dialog, Select } from "../../../components/ui";
import type { WorkspaceItem, WorkspaceItemStatus } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { useModuleGuard } from "../../../lib/moduleGuard";
import type { WorkspaceProjectContext } from "../../../workspace/workspaceProjectContextTypes";
import { GAME_ITEM_CATEGORIES } from "./types";
import "./game-production-item-editor.css";

function readMetadata(item?: WorkspaceItem | null): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(item?.metadataJson || "{}");
    return value && typeof value === "object" && !Array.isArray(value)
      ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export function GameProductionItemSummary({ item }: { item: WorkspaceItem }) {
  const metadata = readMetadata(item);
  const category = typeof metadata?.category === "string" ? metadata.category : "";
  const categoryName = GAME_ITEM_CATEGORIES.find((entry) => entry.value === category)?.label
    ?? (category ? `自定义分类：${category}` : "未分类");
  const owner = typeof metadata?.owner === "string" && metadata.owner.trim() ? metadata.owner : "未分配负责人";
  const progress = typeof metadata?.progress === "number" && Number.isFinite(metadata.progress)
    && metadata.progress >= 0 && metadata.progress <= 100 ? `${metadata.progress}%` : "未登记进度";
  const summary = `${categoryName} · ${owner} · ${progress}`;
  return <span className="game-production-item-summary" data-tip={summary}>{summary}</span>;
}

interface Draft {
  title: string;
  stage: string;
  status: WorkspaceItemStatus;
  category: string;
  owner: string;
  progress: string;
}

function createDraft(item: WorkspaceItem | null): Draft {
  const metadata = readMetadata(item);
  return {
    title: item?.title ?? "",
    stage: item?.stage ?? "",
    status: item?.status ?? "todo",
    category: typeof metadata?.category === "string" ? metadata.category : "",
    owner: typeof metadata?.owner === "string" ? metadata.owner : "",
    progress: typeof metadata?.progress === "number" ? String(metadata.progress) : "",
  };
}

export interface GameProductionItemEditorProps {
  projectId: string;
  /** 打开时的快照；不随后台刷新覆盖草稿或 expectedRevision。 */
  item: WorkspaceItem | null;
  currentItem?: WorkspaceItem;
  archived: boolean;
  stages: string[];
  onSave: WorkspaceProjectContext["saveItem"];
  onClose: () => void;
}

export default function GameProductionItemEditor({
  projectId, item, currentItem, archived, stages, onSave, onClose,
}: GameProductionItemEditorProps) {
  const id = useId();
  const [initial] = useState(() => createDraft(item));
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const savingRef = useRef(false);
  const live = useRef(true);
  const titleRef = useRef<HTMLInputElement>(null);
  const progressRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  const metadata = readMetadata(item);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const titleError = submitted && !draft.title.trim() ? "请输入事项标题。" : "";
  const progressValue = Number(draft.progress);
  const invalidProgress = draft.progress !== "" && (!Number.isFinite(progressValue)
    || progressValue < 0 || progressValue > 100 || !Number.isInteger(progressValue));
  // 损坏的旧 metadata 不被重建；基础字段仍可安全修改。
  const progressError = submitted && metadata && invalidProgress ? "进度须为 0–100 的整数。" : "";
  const conflict = item && (item.projectId !== projectId || !currentItem
    || (currentItem.revision ?? 0) !== (item.revision ?? 0)
    || currentItem.updatedAt !== item.updatedAt);
  const readonly = archived || Boolean(conflict);

  useModuleGuard({
    id: "game-production-item-editor",
    label: item ? "编辑制作事项" : "新建制作事项",
    dirty: dirty || saving,
    discard: () => { if (!savingRef.current) onClose(); },
  });

  function requestClose() {
    if (savingRef.current) return;
    if (dirty) setConfirmDiscard(true);
    else onClose();
  }

  async function submit() {
    if (savingRef.current || readonly) return;
    setSubmitted(true);
    if (!draft.title.trim()) { titleRef.current?.focus(); return; }
    if (metadata && invalidProgress) { progressRef.current?.focus(); return; }
    // 只改动用户实际编辑过的字段，避免改写未知键和旧类型值。
    let metadataJson = item?.metadataJson ?? "{}";
    if (metadata) {
      const next = { ...metadata };
      if (draft.category !== initial.category) {
        if (draft.category) next.category = draft.category;
        else delete next.category;
      }
      if (draft.owner !== initial.owner) {
        if (draft.owner.trim()) next.owner = draft.owner.trim();
        else delete next.owner;
      }
      if (draft.progress !== initial.progress) {
        if (draft.progress !== "") next.progress = progressValue;
        else delete next.progress;
      }
      metadataJson = JSON.stringify(next);
    }
    savingRef.current = true;
    setSaving(true);
    setSaveError("");
    try {
      const result = await onSave({
        ...(item ? { id: item.id, expectedRevision: item.revision ?? 0 } : {}),
        parentId: item?.parentId ?? null,
        sortOrder: item?.sortOrder,
        title: draft.title.trim(),
        stage: draft.stage.trim(),
        status: draft.status,
        metadataJson,
      });
      if (!live.current) return;
      if (result === "ok") onClose();
      else setSaveError(result === "stale"
        ? "项目已切换，本次修改未提交。草稿仍保留。"
        : "保存失败，草稿仍保留。若事项已在其他位置更新，请关闭后重新编辑。");
    } catch (error) {
      if (live.current) setSaveError(`保存失败：${errorMessage(error)}。草稿仍保留。`);
    } finally {
      savingRef.current = false;
      if (live.current) setSaving(false);
    }
  }

  const categoryOptions = [
    { value: "", label: "未分类" },
    ...GAME_ITEM_CATEGORIES,
    ...(draft.category && !GAME_ITEM_CATEGORIES.some((entry) => entry.value === draft.category)
      ? [{ value: draft.category, label: `自定义分类：${draft.category}` }] : []),
  ];

  return <>
    <Dialog open title={item ? "编辑制作事项" : "新建制作事项"} onClose={requestClose}
      dismissOnScrim={false} size="md" footer={<>
        <button className="btn primary" type="submit" form={`${id}-form`} disabled={readonly || saving}>
          {saving ? "保存中…" : "保存事项"}
        </button>
        <button className="btn" type="button" onClick={requestClose} disabled={saving}>取消</button>
      </>}>
      <form id={`${id}-form`} className="game-production-item-form" noValidate
        aria-busy={saving} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        {archived && <p className="ws-state" role="status">项目已归档：制作事项只读。</p>}
        {conflict && <p className="ws-state" role="alert">事项已更新、删除或离开当前项目。草稿仍保留，请关闭后重新编辑最新版本。</p>}
        {saveError && <p className="ws-state" role="alert">{saveError}</p>}
        {!metadata && <p className="ws-meta" role="status">旧事项元数据无法解析；分类、负责人和进度保持原样，仍可修改基础信息。</p>}
        <div className="game-production-item-field game-production-item-wide">
          <label htmlFor={`${id}-title`}>事项标题</label>
          <input ref={titleRef} id={`${id}-title`} className="ws-input" required data-autofocus
            value={draft.title} disabled={readonly || saving} aria-invalid={titleError ? true : undefined}
            aria-describedby={titleError ? `${id}-title-error` : undefined}
            onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
          {titleError && <span id={`${id}-title-error`} className="ws-meta" role="alert">{titleError}</span>}
        </div>
        <div className="game-production-item-field">
          <label htmlFor={`${id}-stage`}>阶段</label>
          <input id={`${id}-stage`} className="ws-input" list={`${id}-stages`} value={draft.stage}
            disabled={readonly || saving} onChange={(event) => setDraft({ ...draft, stage: event.target.value })} />
          <datalist id={`${id}-stages`}>{stages.map((stage) => <option key={stage} value={stage} />)}</datalist>
        </div>
        <div className="game-production-item-field">
          <label htmlFor={`${id}-category`}>分类</label>
          <Select id={`${id}-category`} ariaLabel="分类" value={draft.category} options={categoryOptions}
            disabled={readonly || saving || !metadata} block
            onChange={(category) => setDraft({ ...draft, category })} />
        </div>
        <div className="game-production-item-field">
          <label htmlFor={`${id}-status`}>状态</label>
          <Select<WorkspaceItemStatus> id={`${id}-status`} ariaLabel="状态" value={draft.status} block
            options={[
              { value: "todo", label: "待办" }, { value: "doing", label: "进行中" },
              { value: "blocked", label: "受阻" }, { value: "done", label: "完成" },
              { value: "archived", label: "归档" },
            ]} disabled={readonly || saving} onChange={(status) => setDraft({ ...draft, status })} />
        </div>
        <div className="game-production-item-field">
          <label htmlFor={`${id}-owner`}>负责人</label>
          <input id={`${id}-owner`} className="ws-input" value={draft.owner} disabled={readonly || saving || !metadata}
            onChange={(event) => setDraft({ ...draft, owner: event.target.value })} />
        </div>
        <div className="game-production-item-field">
          <label htmlFor={`${id}-progress`}>进度（%）</label>
          <p id={`${id}-progress-hint`} className="ws-meta">进度可留空；实际完成度由负责人登记，与事项状态分别保存。</p>
          <input ref={progressRef} id={`${id}-progress`} className="ws-input" type="number" min="0" max="100" step="1"
            value={draft.progress} disabled={readonly || saving || !metadata}
            aria-invalid={progressError ? true : undefined} aria-describedby={progressError ? `${id}-progress-error` : `${id}-progress-hint`}
            onChange={(event) => setDraft({ ...draft, progress: event.target.value })} />
          {progressError && <span id={`${id}-progress-error`} className="ws-meta" role="alert">{progressError}</span>}
        </div>
      </form>
    </Dialog>
    <ConfirmDialog open={confirmDiscard} title="放弃制作事项草稿？" detail="本次尚未保存的修改将丢失。"
      confirmLabel="放弃草稿" cancelLabel="继续编辑" danger onCancel={() => setConfirmDiscard(false)} onConfirm={onClose} />
  </>;
}
