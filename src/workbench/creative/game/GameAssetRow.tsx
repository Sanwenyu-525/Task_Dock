import { AlertTriangle, FolderOpen, Link2, Trash2 } from "lucide-react";
import type { MouseEvent } from "react";
import type { WorkspaceItem } from "../../../lib/bridge";
import { formatLocalizedDateTime } from "../../../i18n/format";
import { assetKindLabel, type GameAsset } from "./types";
import { formatSize } from "./common";
import { ASSET_PATH_LABELS, assetPathStatus } from "./assetRegistryModel";

export function GameAssetRow({ asset, linkedItem, itemsLoaded, readonly, busy, onEdit, onRelocate, onRemove, onOpen }: {
  asset: GameAsset;
  linkedItem?: WorkspaceItem;
  itemsLoaded: boolean;
  readonly: boolean;
  busy: boolean;
  onEdit: (event: MouseEvent<HTMLButtonElement>) => void;
  onRelocate: (event: MouseEvent<HTMLButtonElement>) => void;
  onRemove: () => void;
  onOpen: () => void;
}) {
  const status = assetPathStatus(asset);
  const canOpen = asset.pathExists && status === "available";
  return (
    <li className="game-asset-row" data-asset-id={asset.id} data-path-status={status}>
      <div className="game-asset-info">
        <div className="game-asset-heading">
          <strong>{asset.name}</strong>
        </div>
        <div className="game-asset-path" title={asset.relativePath || asset.path}>
          {asset.relativePath || asset.path}
        </div>
        {asset.pathStatusMessage && status !== "missing" && <div className="ws-meta">{asset.pathStatusMessage}</div>}
        {asset.note && <div className="ws-meta">{asset.note}</div>}
      </div>
      <div className="game-asset-kind">{assetKindLabel(asset.kind)}</div>
      <div className="game-asset-link">
        {asset.itemId && (!asset.itemExists || (itemsLoaded && !linkedItem)) && <span className="ws-badge ws-badge-unavailable">事项（已删除）</span>}
        {linkedItem && <span title={linkedItem.title}>{linkedItem.title}</span>}
        {!asset.itemId && <span className="ws-meta">—</span>}
      </div>
      <div className="game-asset-state">
        <span data-testid={status === "missing" ? "asset-lost" : undefined} className={`ws-badge ${status === "available" ? "ws-badge-available" : "ws-badge-unavailable"}`}>
          {status !== "available" && <AlertTriangle size={12} aria-hidden="true" />}
          {ASSET_PATH_LABELS[status]}
        </span>
        {asset.location === "outside" && status !== "outside_project" && <span className="ws-badge ws-badge-soft">项目目录外</span>}
      </div>
      <div className="game-asset-time ws-meta">
        <span>{formatSize(asset.sizeBytes)}</span>
        {asset.modifiedAt && <time>{formatLocalizedDateTime(asset.modifiedAt)}</time>}
      </div>
      <div className="game-asset-row-actions">
        <div className="game-asset-actions" role="group" aria-label={`${asset.name} 文件操作`}>
          {canOpen && <button type="button" className="ws-btn ws-btn-quiet" aria-label="打开原文件" disabled={busy} onClick={onOpen}>
            <FolderOpen size={13} aria-hidden="true" /> 打开
          </button>}
          {!readonly && <button type="button" className="ws-btn ws-btn-quiet" aria-label={`重新定位 ${asset.name}`} disabled={busy} onClick={onRelocate}>重新定位</button>}
          {!readonly && <button type="button" className="ws-btn ws-btn-quiet" aria-label="编辑资源" data-tip="编辑资源登记" disabled={busy} onClick={onEdit}>
            <Link2 size={13} aria-hidden="true" />
          </button>}
        </div>
        {!readonly && <button type="button" className="ws-btn ws-btn-quiet ws-btn-danger" aria-label="删除资源登记" data-tip="只删除登记，保留原文件" disabled={busy} onClick={onRemove}>
          <Trash2 size={13} aria-hidden="true" />
        </button>}
      </div>
    </li>
  );
}
