//! 从 ClipboardItemDetail 拆出的标题/元信息/采集环境分区：标题行（编辑态与展示态）、
//! 应用与时间等元信息、采集环境说明块。纯展示与局部编辑交互，不自行发起 IPC；
//! 标题保存由主组件的 onSaveTitle 分发。

import { AppWindow, Check, Info, Pencil, X } from "lucide-react";
import type { ClipboardItem } from "../../lib/bridge";
import { clipboardTime, type ClipSourceInfo } from "../../lib/clipboardUi";

interface MetaSectionProps {
  item: ClipboardItem;
  src: ClipSourceInfo;
  editingTitle: boolean;
  titleDraft: string;
  onTitleDraftChange: (value: string) => void;
  onSaveTitle: () => void;
  onStartEdit: () => void;
  onCancelEdit: () => void;
}

export default function MetaSection({
  item,
  src,
  editingTitle,
  titleDraft,
  onTitleDraftChange,
  onSaveTitle,
  onStartEdit,
  onCancelEdit,
}: MetaSectionProps) {
  return (
    <>
      <div className="clip-title-row">
        {editingTitle ? (
          <>
            <input
              className="clip-title-input"
              value={titleDraft}
              maxLength={80}
              placeholder="输入标题；清空则恢复自动生成"
              autoFocus
              onChange={(e) => onTitleDraftChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void onSaveTitle();
                else if (e.key === "Escape") onCancelEdit();
              }}
            />
            <button
              className="icon-btn sm"
              data-tip="保存标题"
              aria-label="保存标题"
              onClick={() => void onSaveTitle()}
            >
              <Check size={12} />
            </button>
            <button
              className="icon-btn sm"
              data-tip="取消"
              aria-label="取消编辑标题"
              onClick={onCancelEdit}
            >
              <X size={12} />
            </button>
          </>
        ) : (
          <>
            <span className="clip-title-text" title={item.title}>
              {item.title || item.preview || "（无标题）"}
            </span>
            {item.title_source === "manual" && (
              <span className="clip-title-flag">手动</span>
            )}
            <button
              className="icon-btn sm"
              data-tip={item.title ? "编辑标题" : "设置标题"}
              aria-label={item.title ? "编辑标题" : "设置标题"}
              onClick={onStartEdit}
            >
              <Pencil size={12} />
            </button>
          </>
        )}
      </div>
      <div className="clip-detail-meta">
        <span className="clip-detail-app" title={src.appRaw || undefined}>{src.app}</span>
        <span>创建 {clipboardTime(item.created_at)}</span>
        <span>最近 {clipboardTime(item.last_seen_at)}</span>
        {item.copy_count > 0 && <span>已使用 {item.copy_count} 次</span>}
        {item.kind === "image" && item.image_width && item.image_height && (
          <span>{item.image_width}×{item.image_height}</span>
        )}
      </div>

      {/* 采集环境：讲清楚「这条内容是在什么应用、什么窗口下被采集的」。
          来源是辅助元数据，不等于内容本身，也不等于用户按下 Ctrl+C 的那个程序。 */}
      <section className="clip-source-block" aria-label="采集环境">
        <div className="clip-source-title">
          <AppWindow size={12} /> 采集环境
        </div>
        <div className="clip-source-rows">
          <div className="clip-source-row">
            <span className="clip-source-key">应用</span>
            <span className="clip-source-val" title={src.appRaw || undefined}>
              {src.app}
            </span>
          </div>
          <div className="clip-source-row">
            <span className="clip-source-key">窗口</span>
            <span
              className="clip-source-val"
              tabIndex={src.window ? 0 : undefined}
              data-tip={src.window ? `窗口：${src.windowRaw}` : undefined}
            >
              {src.window || "（未记录窗口标题）"}
            </span>
          </div>
          <div className="clip-source-row">
            <span className="clip-source-key">识别方式</span>
            <span className="clip-source-val">
              {src.trust}
              {src.appRaw && (
                <span className="clip-source-raw">· 来源进程 {src.appRaw}</span>
              )}
            </span>
          </div>
        </div>
        <p className="clip-source-note">
          <Info size={11} />
          这里记录的是采集时识别到的应用与窗口环境，不一定是实际执行复制操作的程序。
        </p>
      </section>
    </>
  );
}
