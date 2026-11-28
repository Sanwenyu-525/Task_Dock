//! 从 ClipboardGroupDetail 拆出：分组内容列表（双列网格 / 顺序列表两种布局）与每行的
//! 勾选、上移/下移、移除、打开详情、预览大图入口。
//! 列表只做展示与回调分发；行元素 ref 由父级持有用于离场前实测高度，不自行发起 IPC。

import { ArrowDown, ArrowUp, CheckSquare, Square, X } from "lucide-react";
import type { CSSProperties, MutableRefObject, RefObject } from "react";
import type { ClipboardItem } from "../../lib/bridge";
import { formatBytes, kindLabel } from "../../lib/clipboardUi";
import { ClipboardThumb } from "./Media";
import type { ExitRow } from "./ClipboardGroupDetail.compute";
import ShotThumb from "./ClipboardGroupDetail.ShotThumb";

export interface ClipboardGroupMemberListProps {
  rowListRef: RefObject<HTMLUListElement | null>;
  rowEls: MutableRefObject<Map<string, HTMLLIElement>>;
  rows: ClipboardItem[];
  exitingRows: Map<string, ExitRow>;
  showGrid: boolean;
  tidy: boolean;
  splitSelected: string[];
  busy: string | null;
  onToggleSelect: (id: string) => void;
  onMove: (id: string, delta: -1 | 1) => void;
  onRemove: (id: string) => void;
  onOpenDetail: (id: string) => void;
  onOpenPreview: (item: ClipboardItem) => void;
}

export default function ClipboardGroupMemberList({
  rowListRef,
  rowEls,
  rows,
  exitingRows,
  showGrid,
  tidy,
  splitSelected,
  busy,
  onToggleSelect,
  onMove,
  onRemove,
  onOpenDetail,
  onOpenPreview,
}: ClipboardGroupMemberListProps) {
  if (rows.length === 0) {
    return <div className="clip-hint">分组为空。可从历史中勾选条目创建新分组。</div>;
  }
  return (
    <ul className={showGrid ? "clip-group-shots" : "clip-group-items"} ref={rowListRef}>
      {rows.map((item, i) => {
        const selected = splitSelected.includes(item.id);
        const leaving = exitingRows.get(item.id);
        return (
          <li
            key={item.id}
            data-clip-row={item.id}
            ref={(el) => {
              if (el) rowEls.current.set(item.id, el);
              else rowEls.current.delete(item.id);
            }}
            className={`${showGrid ? "clip-shot-card" : ""} ${selected ? "selected" : ""} ${leaving ? "removing" : ""}`}
            aria-hidden={leaving ? true : undefined}
            // 离场行整棵子树不可交互：inert 补上 pointer-events 挡不住的键盘焦点
            inert={leaving ? true : undefined}
            // 离场用收拢动画：高度在点击移除时实测一次，不留常驻测量
            style={leaving ? ({ "--clip-exit-h": `${leaving.height}px` } as CSSProperties) : undefined}
          >
            {showGrid ? (
              <>
                <ShotThumb
                  itemId={item.id}
                  hasImage={item.has_image}
                  hasThumb={item.has_thumb}
                  label={`查看第 ${i + 1} 张图片大图`}
                  disabled={leaving !== undefined}
                  onOpen={() => onOpenPreview(item)}
                />
                <button
                  className="clip-shot-info"
                  onClick={() => onOpenDetail(item.id)}
                  disabled={leaving !== undefined}
                >
                  {/* 网格卡片只展示标题：图片的 preview 是尺寸描述，
                      不是文字正文，绝不拿来当标题或正文行 */}
                  <span className="clip-shot-title">{item.title || "图片"}</span>
                  <span className="clip-shot-meta">第 {i + 1} 张 · {formatBytes(item.byte_size)}</span>
                </button>
              </>
            ) : (
              <>
                {tidy && (
                  <>
                    <button
                      className="clip-check"
                      aria-label={selected ? "取消拆分选择" : "选择用于拆分"}
                      aria-pressed={selected}
                      disabled={leaving !== undefined}
                      onClick={() => onToggleSelect(item.id)}
                    >
                      {selected ? <CheckSquare size={13} /> : <Square size={13} />}
                    </button>
                    <span className="clip-order">{i + 1}</span>
                  </>
                )}
                {/* 缩略图独立成按钮放在行外：按钮里再套按钮是无效结构，
                    而且点缩略图应当直接看大图，不是打开条目详情 */}
                {item.kind === "image" && (
                  <ClipboardThumb
                    itemId={item.id}
                    hasThumb={item.has_thumb}
                    size={30}
                    onOpen={leaving !== undefined ? undefined : () => onOpenPreview(item)}
                  />
                )}
                <button
                  className="clip-group-item-main"
                  onClick={() => onOpenDetail(item.id)}
                  disabled={leaving !== undefined}
                >
                  <span className="clip-group-item-text">
                    <span className="clip-group-item-preview">
                      {/* 图片只有标题：preview 是尺寸描述，不是文字正文 */}
                      {item.kind === "image"
                        ? item.title || "图片"
                        : item.title || item.preview || "（无文本预览）"}
                    </span>
                    <span className="clip-group-item-meta">
                      {kindLabel(item.kind)} · {formatBytes(item.byte_size)}
                      {item.favorite ? " · 已收藏" : ""}
                    </span>
                  </span>
                </button>
              </>
            )}
            <div className="clip-order-actions">
              {tidy && (
                <>
                  <button
                    className="icon-btn sm"
                    data-tip="上移"
                    aria-label={`上移第 ${i + 1} 项`}
                    disabled={i === 0 || busy !== null || leaving !== undefined}
                    onClick={() => onMove(item.id, -1)}
                  >
                    <ArrowUp size={11} />
                  </button>
                  <button
                    className="icon-btn sm"
                    data-tip="下移"
                    aria-label={`下移第 ${i + 1} 项`}
                    disabled={i === rows.length - 1 || busy !== null || leaving !== undefined}
                    onClick={() => onMove(item.id, 1)}
                  >
                    <ArrowDown size={11} />
                  </button>
                </>
              )}
              <button
                className="icon-btn sm"
                data-tip="从分组移除（不删除内容）"
                aria-label={`从分组移除第 ${i + 1} 项`}
                disabled={busy !== null || leaving !== undefined}
                onClick={() => onRemove(item.id)}
              >
                <X size={11} />
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
