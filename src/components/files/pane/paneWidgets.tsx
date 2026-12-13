//! 文件分栏的轻量展示件：布局编辑把手、拖拽落点预览、可见顺序比较。
//! 从 FilePane.tsx 抽出（2026-12-13 巨型文件拆分）：无业务状态，只读 store/拖拽快照。

import {
  useEffect,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { ArrowLeftRight, GripVertical } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import type { FsEntry } from "../../../lib/bridge";
import { getFwDragState, subscribeFwDrag, type FwDropZone } from "../../../lib/filesWorkspace/interactions";
import { pathToPane } from "../../../lib/filesWorkspace/model";
import { basename } from "../../../lib/filesWorkspace/pathUtils";
import { filterTransferablePaths } from "../../../lib/filesWorkspace/transfer";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import FilePaneMenu from "../FilePaneMenu";

/** 自由定位菜单：复用 DropdownMenu 基元，用零尺寸固定定位触发器自动展开。 */
export const FreeMenu = FilePaneMenu;

/**
 * 布局编辑模式的区域把手：拖动交换位置（指针），方向键微调最近一层分割比例（键盘）。
 * 只在编辑模式渲染——普通浏览模式没有整窗格拖拽，杜绝“移动整个窗格（0 个标签）”。
 */
export function EditHandle({
  paneId,
  onPointerDown,
}: {
  paneId: string;
  onPointerDown: (e: ReactPointerEvent) => void;
}) {
  const { t } = useLocale();
  const nudge = (direction: "left" | "right" | "up" | "down") => {
    const path = pathToPane(useFilesWorkspaceStore.getState().tree, paneId);
    if (!path || path.length === 0) return;
    const horizontal = direction === "left" || direction === "right";
    const split = [...path].reverse().find((node) => node.direction === (horizontal ? "horizontal" : "vertical"));
    if (!split) return;
    const delta = direction === "left" || direction === "up" ? -0.02 : 0.02;
    const next = Math.min(0.85, Math.max(0.15, split.ratio + delta));
    useFilesWorkspaceStore.getState().updateRatio(split.id, next);
  };
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const map = {
      ArrowLeft: "left",
      ArrowRight: "right",
      ArrowUp: "up",
      ArrowDown: "down",
    } as const;
    const direction = map[e.key as keyof typeof map];
    if (!direction) return;
    e.preventDefault();
    nudge(direction);
  };
  return (
    <div
      className="fw-edit-handle"
      role="button"
      tabIndex={0}
      aria-label={t("fw.edit.dragTip")}
      data-tip={t("fw.edit.dragTip")}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    >
      <GripVertical size={13} aria-hidden="true" />
      <span>{t("fw.edit.dragShort")}</span>
    </div>
  );
}

/**
 * 拖拽落点预览：细边框 + 半透明方向区域 + 小标签，替代原先 5px 紫色粗条。
 * 预览只表达「松手会发生什么」，不遮挡目录内容（方向区最多 38% 且半透明）。
 */
export function DropPreview({ zone }: { zone: FwDropZone }) {
  const { t } = useLocale();
  // 拖拽过程中 Ctrl/Shift 变化不改变落点，但会改变语义；订阅快照让标签即时刷新。
  const [drag, setDrag] = useState(() => getFwDragState());
  useEffect(() => subscribeFwDrag(setDrag), []);
  if (zone.type === "edge") {
    const label =
      zone.edge === "left"
        ? t("fw.drag.splitLeft")
        : zone.edge === "right"
          ? t("fw.drag.splitRight")
          : zone.edge === "top"
            ? t("fw.drag.splitTop")
            : t("fw.drag.splitBottom");
    return (
      <div className={`fw-drop-preview fw-drop-${zone.edge}`} aria-hidden="true">
        <span className="fw-drop-shade" />
        <span className="fw-drop-label">{label}</span>
      </div>
    );
  }
  if (zone.type === "pane-swap") {
    return (
      <div className="fw-drop-preview fw-drop-swap" aria-hidden="true">
        <span className="fw-drop-label">
          <ArrowLeftRight size={12} aria-hidden="true" />
          {t("fw.drag.swapHint")}
        </span>
      </div>
    );
  }
  if (zone.type === "center") {
    if (zone.addressBar) return null;
    const st = drag;
    if (st.payload?.kind === "files") {
      const accepted = filterTransferablePaths(st.payload.paths, zone.dir);
      if (!accepted.length) {
        return (
          <div className="fw-drop-preview fw-drop-center is-invalid" aria-hidden="true">
            <span className="fw-drop-label">{t("fw.quick.alreadyHere")}</span>
          </div>
        );
      }
      return (
        <div className="fw-drop-preview fw-drop-center" aria-hidden="true">
          <span className="fw-drop-label">
            {st.effect === "copy"
              ? t("fw.drag.copyHereCount", {
                  count: accepted.length,
                  target: basename(zone.dir),
                })
              : t("fw.drag.moveHereCount", {
                  count: accepted.length,
                  target: basename(zone.dir),
                })}
          </span>
        </div>
      );
    }
    return (
      <div className="fw-drop-preview fw-drop-center" aria-hidden="true">
        <span className="fw-drop-label">{t("fw.drag.mergeHint")}</span>
      </div>
    );
  }
  if (zone.type === "tabbar") {
    return <span className="fw-tabbar-hint" aria-hidden="true" />;
  }
  return null;
}

/**
 * 可见列表是否与上一次上报的快照同序同项。
 *
 * 目录轮询会重建 listing（数组与条目对象身份都变），只用目标+统计签名去重会漏掉
 * 「排序/过滤/隐藏文件变化」——这些变化不改变当前选中项，却会改变快速预览的
 * 上一个/下一个顺序。这里做字段级比较：顺序相同就不重复上报，成本低于一次渲染。
 */
export function sameVisibleOrder(
  previous: readonly FsEntry[] | null,
  next: readonly FsEntry[],
): boolean {
  if (previous === next) return true;
  if (!previous || previous.length !== next.length) return false;
  for (let i = 0; i < next.length; i += 1) {
    const left = previous[i];
    const right = next[i];
    if (left === right) continue;
    if (
      !left ||
      !right ||
      left.name !== right.name ||
      left.kind !== right.kind ||
      left.size !== right.size ||
      left.modifiedMs !== right.modifiedMs
    ) {
      return false;
    }
  }
  return true;
}
