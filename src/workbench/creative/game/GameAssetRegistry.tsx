import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { AlertTriangle, Plus, RefreshCw } from "lucide-react";
import Select from "../../../components/ui/Select";
import { ConfirmDialog } from "../../../components/ui/Dialog";
import WorkspaceState from "../../../components/ui/WorkspaceState";
import type { WorkspaceItem } from "../../../lib/bridge";
import { formatLocalizedDateTime } from "../../../i18n/format";
import type { CreativeModuleProps } from "../types";
import { GAME_ASSET_KINDS, type GameAsset } from "./types";
import { ASSET_PATH_LABELS, assetPathStatus } from "./assetRegistryModel";
import { useGameAssetRegistry } from "./useGameAssetRegistry";
import { GameAssetEditor } from "./GameAssetEditor";
import { GameAssetRow } from "./GameAssetRow";
import "./game-assets.css";

export function GameAssetRegistry({ projectId, readonly, items, itemsLoaded = false, itemsLoading = false, itemsError, onRetryItems, onNotice }: {
  projectId: string;
  readonly: boolean;
  items: WorkspaceItem[];
  itemsLoaded?: boolean;
  itemsLoading?: boolean;
  itemsError?: string | null;
  onRetryItems?: () => void;
  onNotice: CreativeModuleProps["onNotice"];
}) {
  const model = useGameAssetRegistry({ projectId, readonly, onNotice });
  const [kindFilter, setKindFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [page, setPage] = useState(0);
  const [editorOpenSequence, setEditorOpenSequence] = useState(0);
  const [pendingDelete, setPendingDelete] = useState<GameAsset | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const refreshButton = useRef<HTMLButtonElement | null>(null);
  const editorWasOpen = useRef(false);
  const deleteSucceeded = useRef(false);
  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const abnormal = model.assets.filter((asset) => assetPathStatus(asset) !== "available").length;
  const filtered = model.assets.filter((asset) => {
    const status = assetPathStatus(asset);
    return (!kindFilter || asset.kind === kindFilter) && (!statusFilter || (statusFilter === "abnormal" ? status !== "available" : status === statusFilter));
  });
  const blocked = model.busy || model.loading || pendingDelete !== null;
  const itemsCurrent = itemsLoaded && !itemsLoading && !itemsError;
  const showSnapshot = !!model.diagnosedAt && (model.assets.length > 0 || (!model.loading && !model.readError));
  useEffect(() => { setPage(0); }, [kindFilter, statusFilter]);
  useEffect(() => {
    setPage((current) => Math.min(current, Math.max(0, Math.ceil(filtered.length / 50) - 1)));
  }, [filtered.length]);
  useEffect(() => { if (readonly) setPendingDelete(null); }, [readonly]);
  useEffect(() => {
    if (deleteSucceeded.current && !pendingDelete && !blocked) {
      deleteSucceeded.current = false;
      refreshButton.current?.focus();
    }
  }, [pendingDelete, blocked]);
  function edit(event: MouseEvent<HTMLButtonElement>, asset?: GameAsset, relocate = false) {
    opener.current = event.currentTarget;
    model.edit(asset, relocate);
    // Explicit opens restart autofocus; draft updates keep the existing form and focus.
    setEditorOpenSequence((current) => current + 1);
  }
  useEffect(() => {
    if (model.draft) editorWasOpen.current = true;
    else if (editorWasOpen.current && !blocked) {
      editorWasOpen.current = false;
      if (opener.current?.isConnected && !opener.current.disabled) opener.current.focus();
      else refreshButton.current?.focus();
    }
  }, [model.draft, blocked]);

  return (
    <section className="ws-card game-asset-registry" aria-label="游戏资源" aria-busy={blocked}>
      <div className="game-asset-toolbar">
        <h3 className="ws-subhead">游戏资源</h3>
        <div className="game-asset-actions" role="group" aria-label="游戏资源操作">
          <button ref={refreshButton} type="button" className="ws-btn ws-btn-quiet" disabled={blocked} onClick={() => void model.refresh()}>
            <RefreshCw size={13} aria-hidden="true" /> {model.loading ? "检查中…" : "刷新路径状态"}
          </button>
          {!readonly && <button type="button" className="ws-btn" disabled={blocked} onClick={(event) => edit(event)}>
            <Plus size={13} aria-hidden="true" /> 登记资源
          </button>}
        </div>
      </div>
      <p className="ws-meta">只登记文件引用；路径变化后可逐行重新定位。</p>
      {showSnapshot && model.diagnosedAt && <>
        <div className="game-asset-summary" role="status">
          <span>{model.readError ? "上次成功读取" : "当前批次"} {model.assets.length} 条（最多 500 条）· 可用 {model.assets.length - abnormal} · 路径异常 {abnormal}</span>
          <span className="ws-meta">检查于 {formatLocalizedDateTime(model.diagnosedAt)}</span>
        </div>
        {model.assets.length >= 500 && <p className="ws-meta">已达显示上限；本批次诊断不代表全部登记或项目全部文件。</p>}
      </>}
      <div className="game-asset-filters" role="group" aria-label="游戏资源筛选">
        <Select ariaLabel="按类型筛选资源" value={kindFilter} options={[{ value: "", label: "全部类型" }, ...GAME_ASSET_KINDS]} onChange={setKindFilter} />
        <Select ariaLabel="按路径状态筛选资源" value={statusFilter} options={[
          { value: "", label: "全部路径状态" }, { value: "abnormal", label: "仅路径异常" },
          ...Object.entries(ASSET_PATH_LABELS).map(([value, label]) => ({ value, label })),
        ]} onChange={setStatusFilter} />
        {showSnapshot && <span className="ws-meta">显示 {filtered.length} / {model.assets.length} 条</span>}
      </div>
      {model.readError && <div className="ws-state" role="alert" data-tone="error">
        <AlertTriangle size={13} aria-hidden="true" /><span className="ws-flex">资源登记读取失败：{model.readError}</span>
        {!model.draft?.conflict && <button type="button" className="ws-btn ws-btn-quiet" disabled={blocked} onClick={() => void model.refresh()}>重试读取</button>}
      </div>}
      {model.error && <div className="ws-state" role="alert" data-tone="error">
        <AlertTriangle size={13} aria-hidden="true" /><span className="ws-flex">{model.error}</span>
      </div>}
      {itemsError && <WorkspaceState kind={itemsLoaded ? "stale-error" : "error"} density="inline"
        title={itemsLoaded ? "制作事项刷新失败，保留上次读取的关联候选" : "制作事项读取失败"}
        hint={itemsError} action={onRetryItems && <button type="button" className="ws-btn ws-btn-quiet" onClick={onRetryItems}>重试读取事项</button>} />}
      {model.draft && !readonly && <GameAssetEditor key={editorOpenSequence} draft={model.draft} items={items} itemsCurrent={itemsCurrent} itemsLoading={itemsLoading}
        busy={blocked} onChange={model.setDraft} onSave={() => void model.save()} onPick={() => void model.pickFile()} onCancel={model.cancel} onRefreshConflict={() => void model.refreshConflict()} />}
      <div className="game-asset-table" tabIndex={0} aria-label="资源登记表格">
        <div className="game-asset-table-head" aria-hidden="true">
          <span>资源名称</span><span>类型</span><span>关联事项</span><span>路径状态</span><span>文件信息</span><span>操作</span>
        </div>
        {!showSnapshot ? (model.loading && <div className="ws-empty">加载登记中…</div>) : model.assets.length === 0 ? (
          <div className="ws-empty">暂无登记资源；可贴图、模型、音频、场景等资产的路径引用。</div>
        ) : filtered.length === 0 ? <div className="ws-empty">当前筛选没有匹配的登记，可调整类型或路径状态。</div> : (
          <ul className="game-asset-list" role="list" aria-label="游戏资源登记列表">
            {filtered.slice(page * 50, (page + 1) * 50).map((asset) => <GameAssetRow key={asset.id} asset={asset} linkedItem={asset.itemId ? itemById.get(asset.itemId) : undefined} itemsLoaded={itemsCurrent} readonly={readonly} busy={blocked} onEdit={(event) => edit(event, asset)} onRelocate={(event) => edit(event, asset, true)} onRemove={() => setPendingDelete(asset)} onOpen={() => void model.openFile(asset)} />)}
          </ul>
        )}
      </div>
      {filtered.length > 50 && <nav className="game-asset-summary" aria-label="资源分页">
        <button type="button" className="ws-btn" disabled={blocked || page === 0} onClick={() => setPage((value) => value - 1)}>上一页资源</button>
        <span className="ws-meta">第 {page + 1} / {Math.ceil(filtered.length / 50)} 页 · 每页 50 条</span>
        <button type="button" className="ws-btn" disabled={blocked || (page + 1) * 50 >= filtered.length} onClick={() => setPage((value) => value + 1)}>下一页资源</button>
      </nav>}
      <ConfirmDialog open={pendingDelete !== null && !readonly} title="删除资源登记？" danger busy={model.busy}
        confirmLabel="删除登记" detail={<>{pendingDelete && `将删除「${pendingDelete.name}」的登记与关联，原文件会保留。`}{model.error && <span role="alert">{model.error}</span>}</>}
        onCancel={() => { if (!model.busy) setPendingDelete(null); }}
        onConfirm={() => { if (pendingDelete) void model.remove(pendingDelete).then((ok) => { if (ok) { deleteSucceeded.current = true; setPendingDelete(null); } }); }} />
    </section>
  );
}
