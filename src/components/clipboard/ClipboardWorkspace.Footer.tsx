//! 从 ClipboardWorkspace 拆出：页面/抽屉底部状态条（监听状态、条目与分组计数、
//! 图片缓存体积）与「清空历史 / 剪贴板设置」入口。
//!
//! 纯展示与回调注入；DOM 结构、class 名、aria/data-tip 与原实现保持一致。

import { Settings as SettingsIcon, Trash2 } from "lucide-react";
import Spinner from "../ui/Spinner";
import { formatBytes } from "../../lib/clipboardUi";

export interface ClipboardWorkspaceFooterProps {
  statusTone: string;
  statusLabel: string;
  stats: { items: number; groups: number; asset_bytes: number } | undefined;
  historyCount: number;
  busy: string | null;
  loading: boolean;
  onClearHistory: () => void;
  onGoSettings: () => void;
}

export default function ClipboardWorkspaceFooter({
  statusTone,
  statusLabel,
  stats,
  historyCount,
  busy,
  loading,
  onClearHistory,
  onGoSettings,
}: ClipboardWorkspaceFooterProps) {
  return (
    <footer className="clip-foot">
      <span className={`clip-status tone-${statusTone}`}><i />{statusLabel}</span>
      <span>{stats?.items ?? 0} 条 · {stats?.groups ?? 0} 组</span>
      <span>图片缓存 {formatBytes(stats?.asset_bytes ?? 0)}</span>
      <div className="clip-foot-actions">
        <button
          className="link-btn clip-clear-btn"
          onClick={onClearHistory}
          disabled={historyCount === 0 || busy === "clear-history" || loading}
          data-tip={historyCount === 0 ? "没有可清空的剪贴板历史" : "删除全部历史、分组与内部图片缓存"}
          aria-label="清空剪贴板历史"
        >
          {busy === "clear-history"
            ? <Spinner size={11} />
            : <Trash2 size={11} />} 清空历史
        </button>
        <button className="link-btn" onClick={onGoSettings}>
          <SettingsIcon size={11} /> 剪贴板设置
        </button>
      </div>
    </footer>
  );
}
