//! 从 ClipboardLiteViews 拆出：图片原图预览视图。
//!
//! 复用 `useLargeImage`（LRU 2 条 + 按需 IPC），不铺全屏遮罩。
//! 从截图组打开时携带 `sequence`：左右按钮 / ←→ 在当前组内切换，
//! 序号按组内真实总数显示；已加载缩略图不足时只补下一页元数据，原图仍只加载当前一张。
//! 单图（列表直接打开）不显示切换控件。序列状态与异步重建见 useImageSequence。

import { useRef } from "react";
import { ChevronLeft, ChevronRight, ImageOff } from "lucide-react";
import Spinner from "../ui/Spinner";
import type { ClipboardGroup, ClipboardItem } from "../../lib/bridge";
import { useLargeImage } from "../clipboard/Media";
import { useFocusRestore, useOverlayLayer } from "../ui/overlay";
import { sizeLabel } from "./PanelKit";
import { liteTitle, shortTitle, type LiteImageSequence } from "./ClipboardLiteViews.helpers";
import ClipboardLiteShell, { type LiteViewProps } from "./ClipboardLiteViews.Shell";
import { useImageSequence } from "./ClipboardLiteViews.useImageSequence";

export function ClipboardLiteImageView({
  item,
  sequence,
  liveGroup,
  active = true,
  onBack,
  onOpenFull,
  onCopyItem,
}: LiteViewProps & {
  item: ClipboardItem;
  sequence?: LiteImageSequence;
  /** 当前快照里的组摘要：组内容在预览期间变化时刷新序列 */
  liveGroup?: ClipboardGroup;
  /** 是否为当前最上层视图：下层视图不得抢键盘/弹层事件 */
  active?: boolean;
  onCopyItem: (id: string, what: string) => Promise<boolean>;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  useFocusRestore(active);
  useOverlayLayer("sublayer", active, onBack, rootRef);
  const { items, index, total, loadingMore, loadError, notice, goBy, loadNextPage } =
    useImageSequence({ item, sequence, liveGroup, active, onBack });
  const current = items[index] ?? item;
  const currentId = current.id;
  const { state, url, error, forId } = useLargeImage(currentId, true);
  // 切换条目后 effect 尚未执行时，state/url 仍属于上一张；按加载中处理，避免旧图配新元信息。
  const viewState = forId === currentId ? state : "loading";
  const dim =
    current.image_width && current.image_height
      ? `${current.image_width} × ${current.image_height}`
      : "图片";
  const multi = !!sequence && total > 1;

  const stateNote =
    loadingMore
      ? "正在加载下一张…"
      : viewState === "loading"
        ? "原图读取中"
        : viewState === "missing"
          ? "图片文件缺失"
          : viewState === "error"
            ? "原图读取失败"
            : "原图按需读取";
  const footerNote = multi
    ? `${index + 1} / ${total} · ${stateNote}`
    : stateNote;

  return (
    <ClipboardLiteShell
      title={shortTitle(liteTitle(current))}
      sub={`${dim} · ${sizeLabel(current.byte_size)}`}
      rootRef={rootRef}
      onBack={onBack}
      onOpenFull={onOpenFull}
      footer={
        <>
          <span className="cap-foot-note">{footerNote}</span>
          <div className="cap-clip-foot-actions">
            <button
              type="button"
              className="cap-mini"
              disabled={viewState === "loading"}
              onClick={() => void onCopyItem(current.id, "图片")}
            >
              复制图片
            </button>
            <button type="button" className="cap-link" onClick={onOpenFull}>
              完整剪贴板
            </button>
          </div>
        </>
      }
    >
      <div className="cap-clip-image-stage">
        {multi && (
          <>
            <button
              type="button"
              className="cap-clip-image-nav is-prev"
              aria-label="上一张图片"
              disabled={index <= 0 || loadingMore}
              onClick={() => goBy(-1)}
            >
              <ChevronLeft size={18} strokeWidth={2.2} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="cap-clip-image-nav is-next"
              aria-label="下一张图片"
              disabled={index >= total - 1 || loadingMore}
              onClick={() => goBy(1)}
            >
              <ChevronRight size={18} strokeWidth={2.2} aria-hidden="true" />
            </button>
            <span className="cap-clip-image-counter" aria-live="polite">
              {index + 1} / {total}
            </span>
          </>
        )}
        {viewState === "ready" && url ? (
          <img className="cap-clip-image" src={url} alt="剪贴板图片预览" draggable={false} />
        ) : (
          <div className="cap-clip-state" role={viewState === "error" ? "alert" : "status"}>
            {viewState === "loading" ? (
              <>
                <Spinner size={16} aria-hidden="true" />
                <span>正在加载原图…</span>
              </>
            ) : viewState === "missing" ? (
              <>
                <ImageOff size={16} aria-hidden="true" />
                <span>图片文件缺失或已被清理</span>
              </>
            ) : (
              <>
                <ImageOff size={16} aria-hidden="true" />
                <span>图片读取失败：{error}</span>
              </>
            )}
          </div>
        )}
        {loadError ? (
          <div className="cap-clip-notice is-error" role="alert">
            加载下一张失败：{loadError}
            <button type="button" className="cap-link" onClick={() => void loadNextPage()}>
              重试
            </button>
          </div>
        ) : notice ? (
          <div className="cap-clip-notice" role="status">
            {notice}
          </div>
        ) : null}
      </div>
    </ClipboardLiteShell>
  );
}
