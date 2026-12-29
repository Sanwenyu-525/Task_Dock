//! 来源工具栏：目录选择、登记、扫描/取消、解除登记与运行状态。
//!
//! 归档时只读仍允许切换目录和看历史状态；写按钮由 `archived` 与后端双门禁。

import { AlertCircle, FolderOpen, RefreshCw, ShieldAlert, Trash2, X } from "lucide-react";
import Spinner from "../../../components/ui/Spinner";
import { Select } from "../../../components/ui";

import type { NovelSourceRoot, NovelSourceScanRun } from "../../../lib/bridge";
import { formatWhen, isWorkspaceFolder, ROOT_STATUS_LABEL, scanLabel, sourceFolderLabel } from "./novelSourcesShared";

export interface NovelSourcesToolbarProps {
  roots: NovelSourceRoot[];
  activeRoot: NovelSourceRoot | null;
  activeRootId: string | null;
  workspaceRootPath?: string | null;
  archived: boolean;
  addBusy: boolean;
  scanning: boolean;
  scanBusy: boolean;
  scan: NovelSourceScanRun | null;
  error: string | null;
  onSelectRoot: (id: string | null) => void;
  onAddRoot: () => void;
  onStartScan: () => void;
  onVerify: () => void;
  onCancelScan: () => void;
  onRequestDelete: (root: NovelSourceRoot) => void;
  onClearError: () => void;
}

export function NovelSourcesToolbar({
  roots,
  activeRoot,
  activeRootId,
  workspaceRootPath = null,
  archived,
  addBusy,
  scanning,
  scanBusy,
  scan,
  error,
  onSelectRoot,
  onAddRoot,
  onStartScan,
  onVerify,
  onCancelScan,
  onRequestDelete,
  onClearError,
}: NovelSourcesToolbarProps) {
  const activeIsWorkspace = Boolean(activeRoot && isWorkspaceFolder(activeRoot.folderPath, workspaceRootPath));
  return (
    <>
      <header className="novel-sources-toolbar">
        <div className="novel-sources-root-select">
          <span className="novel-sources-label">来源目录</span>
          <Select
            block
            ariaLabel="选择来源目录"
            placeholder="尚未登记目录"
            value={activeRootId ?? ""}
            options={roots.map((root) => ({
              value: root.id,
              label: isWorkspaceFolder(root.folderPath, workspaceRootPath)
                ? `工作空间目录 · ${sourceFolderLabel(root.folderPath)}`
                : sourceFolderLabel(root.folderPath),
            }))}
            onChange={(id) => onSelectRoot(id || null)}
          />
        </div>
        <button type="button" className="ws-btn" disabled={archived || addBusy} onClick={onAddRoot}>
          <FolderOpen size={12} /> 添加目录
        </button>
        <button
          type="button"
          className="ws-btn ws-btn-primary"
          disabled={!activeRoot || archived || scanning || scanBusy}
          onClick={onStartScan}
        >
          {scanning ? <Spinner size={12} /> : <RefreshCw size={12} />}
          扫描
        </button>
        <button type="button" className="ws-btn" disabled={!activeRoot || archived || scanning || scanBusy}
          data-tip="重新读取当前目录内容，查找被保留了修改时间的改动" onClick={onVerify}>
          重新核验
        </button>
        {scanning && (
          <button type="button" className="ws-btn ws-btn-quiet" onClick={onCancelScan}>
            <X size={12} /> 取消
          </button>
        )}
        {activeRoot && !activeIsWorkspace && (
          <button
            type="button"
            className="ws-btn ws-btn-quiet novel-sources-remove"
            disabled={archived}
            aria-label="解除来源目录"
            data-tip="只解除登记与文件缓存，不删除已导入章节"
            onClick={() => onRequestDelete(activeRoot)}
          >
            <Trash2 size={12} />
          </button>
        )}
      </header>

      {activeRoot ? (
        <div className="novel-sources-root-meta">
          <span className={`novel-sources-badge is-${activeRoot.status}`}>{ROOT_STATUS_LABEL[activeRoot.status]}</span>
          {activeIsWorkspace && (
            <span className="novel-sources-badge is-info" data-tip="来自项目设置的工作目录，默认作为来源目录">
              工作空间目录
            </span>
          )}
          <span className="ws-meta">
            {activeRoot.fileCount} 个文件 · 可导入 {activeRoot.readyCount} · 最近扫描{" "}
            {formatWhen(activeRoot.lastScanAt)}
          </span>
          {scan && (
            <span className={`novel-sources-scan is-${scan.status}`} role="status">
              <span>{scanLabel(scan)}</span>
              {scan.budgetExceeded && (
                <span className="novel-sources-warn">已触发扫描预算，结果可能不完整</span>
              )}
              {scan.errorCode === "source_walk_incomplete" && (
                <span className="novel-sources-warn">部分目录读取失败，未核实索引已保留</span>
              )}
            </span>
          )}
        </div>
      ) : (
        <div className="novel-sources-root-meta">
          <span className="ws-meta">
            尚未登记来源目录。添加本机 TXT / Markdown 文件夹后才能扫描与导入。
          </span>
        </div>
      )}

      {error && (
        <div className="novel-sources-error" role="alert">
          <AlertCircle size={13} aria-hidden="true" />
          <span>{error}</span>
          <button type="button" className="icon-btn sm" aria-label="关闭错误" onClick={onClearError}>
            <X size={12} />
          </button>
        </div>
      )}

      {archived && (
        <div className="novel-sources-archive" role="status">
          <ShieldAlert size={13} aria-hidden="true" />
          项目已归档：可以浏览目录、文件与切分预览；扫描、导入与冲突解决需先恢复为进行中。
        </div>
      )}
    </>
  );
}
