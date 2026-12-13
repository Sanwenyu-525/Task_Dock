import type { FormEvent } from "react";
import { FolderOpen } from "lucide-react";
import Select from "../../../components/ui/Select";
import type { WorkspaceItem } from "../../../lib/bridge";
import { GAME_ASSET_KINDS } from "./types";
import type { AssetEditorDraft } from "./assetRegistryModel";

export function GameAssetEditor({ draft, items, itemsCurrent, itemsLoading, busy, onChange, onSave, onPick, onCancel, onRefreshConflict }: {
  draft: AssetEditorDraft;
  items: WorkspaceItem[];
  itemsCurrent: boolean;
  itemsLoading: boolean;
  busy: boolean;
  onChange: (draft: AssetEditorDraft) => void;
  onSave: () => void;
  onPick: () => void;
  onCancel: () => void;
  onRefreshConflict: () => void;
}) {
  const relocating = draft.mode === "relocate";
  const missingItemLabel = itemsCurrent ? "事项（已删除）" : itemsLoading ? "正在读取已关联事项…" : "已保留原关联（未核实）";
  function submit(event: FormEvent) { event.preventDefault(); onSave(); }
  return (
    <form className="game-asset-editor" aria-label={relocating ? "重新定位资源" : "资源登记表单"} onSubmit={submit}>
      <h4 className="ws-subhead">
        {relocating ? `重新定位：${draft.name}` : draft.mode === "edit" ? "编辑资源登记" : "登记资源"}
      </h4>
      {relocating && <p className="ws-meta">选择或输入新文件的绝对路径。名称、类型、备注和关联保持原登记信息；不会移动或复制文件。</p>}
      <fieldset disabled={busy} className="game-asset-fields">
        {!relocating && <>
          <label className="game-asset-field">资源名称
            <input autoFocus className="ws-input" placeholder="资源名称" value={draft.name} onChange={(e) => onChange({ ...draft, name: e.target.value })} />
          </label>
          <Select ariaLabel="资源类型" value={draft.kind} options={GAME_ASSET_KINDS} onChange={(kind) => onChange({ ...draft, kind })} disabled={busy} />
        </>}
        <label className="game-asset-field game-asset-path-field">{relocating ? "新文件绝对路径" : "资源路径"}
          <input autoFocus={relocating} className="ws-input" placeholder="绝对路径（不复制原文件）" value={draft.path} onChange={(e) => onChange({ ...draft, path: e.target.value })} />
        </label>
        <button type="button" className="ws-btn ws-btn-quiet" aria-label={relocating ? "选择重新定位文件" : "选择资源文件"} onClick={onPick}>
          <FolderOpen size={13} aria-hidden="true" /> 选择文件
        </button>
        {!relocating && <>
          <Select ariaLabel="关联制作事项" value={draft.itemId} options={[
            { value: "", label: "不关联事项" },
            ...(draft.itemId && !items.some((item) => item.id === draft.itemId) ? [{ value: draft.itemId, label: missingItemLabel }] : []),
            ...items.map((item) => ({ value: item.id, label: item.title })),
          ]} onChange={(itemId) => onChange({ ...draft, itemId })} disabled={busy || !itemsCurrent} />
          <label className="game-asset-field">备注
            <input className="ws-input" placeholder="备注（可选）" value={draft.note} onChange={(e) => onChange({ ...draft, note: e.target.value })} />
          </label>
        </>}
      </fieldset>
      {draft.conflict && <div className="ws-state" data-tone="warn" role="alert">
        {relocating ? "原登记已发生变化。先刷新当前登记，再核对新路径后保存。"
          : "原登记已发生变化，旧草稿不能直接保存。请刷新当前登记，核对草稿后取消并重新编辑。"}
        <button type="button" className="ws-btn ws-btn-quiet" disabled={busy} onClick={onRefreshConflict}>刷新当前登记</button>
      </div>}
      <div className="game-asset-actions" role="group" aria-label="资源表单操作">
        <button type="submit" className="ws-btn" disabled={busy || draft.conflict}>{relocating ? "保存新路径" : "保存"}</button>
        <button type="button" className="ws-btn ws-btn-quiet" disabled={busy} onClick={onCancel}>取消</button>
      </div>
    </form>
  );
}
