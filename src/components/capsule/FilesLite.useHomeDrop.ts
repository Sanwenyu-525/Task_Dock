//! 胶囊「文件工作区」首页的外部拖入：注册 `lib/fileDrop` 唯一仲裁消费者。
//!
//! 与目录视图的外部拖入（`FilesLite.useDrop`）互斥：首页组件只在 `view.kind === "home"`
//! 挂载，目录视图消费者只在 `view.kind === "dir"` 注册；内部目录拖拽走 HTML5 自定义
//! MIME（`application/x-taskdock-dir`），不经过本消费者。
//!
//! 行为口径：
//! - 命中 `.cap-fs-section-drop` → 目录加入首页并归入该分区；
//! - 命中 `.cap-fs-quick-area` / `.cap-fs-list`（含「最近」与非分区空白）→ 仅加入未分区；
//! - 其它区域 / 缺坐标 → 不写入，内联提示落点要求；
//! - 外部文件（非目录）不复制，只接受本地文件夹，提示进入目录后拖入文件；
//! - 多路径 / 混合 / 无效由 `fsStat` 分类后交给 `useDirHome.onDropExternalDirs` 批量落库与提示。

import { useEffect, useRef, useState } from "react";
import { fsStat } from "../../lib/bridge";
import type { FsStat } from "../../lib/contracts/models";
import { normalizePath } from "../../lib/filesWorkspace/pathUtils";
import {
  discardOperation,
  registerFileDropConsumer,
  type DropPayloadMeta,
  type DropPoint,
} from "../../lib/fileDrop";
import type { DragPayloadView } from "../../lib/dragPayload";
import { useLocale } from "../../hooks/useLocale";
import type { HomeExternalDropCounts } from "./FilesLite.useDirHome";

export type HomeExternalDropHover =
  | { kind: "section"; sectionId: string }
  | { kind: "ungrouped"; area: "quick" | "list" };

type HomeExternalDropTarget =
  | { kind: "section"; sectionId: string; area: "section" }
  | { kind: "ungrouped"; area: "quick" | "list" };

export interface UseHomeExternalDropOptions {
  busy: boolean;
  flash: (message: string) => void;
  onDropExternalDirs: (
    dirs: string[],
    sectionId: string | null,
    rejected: HomeExternalDropCounts,
  ) => Promise<void>;
}

/** 命中首页可投放区域；无坐标/未命中一律返回 null（不猜测目标）。 */
function hitHomeDropTarget(point: DropPoint | null): HomeExternalDropTarget | null {
  if (!point || typeof document.elementFromPoint !== "function") return null;
  const el = document.elementFromPoint(point.x, point.y);
  if (!el) return null;
  const sectionEl = el.closest?.("[data-fs-section-drop]") as HTMLElement | null;
  const sectionId = sectionEl?.dataset.fsSectionDrop;
  if (sectionEl && sectionId) {
    return { kind: "section", sectionId, area: "section" };
  }
  if (el.closest?.(".cap-fs-quick-area, .cap-fs-quick")) {
    return { kind: "ungrouped", area: "quick" };
  }
  if (el.closest?.(".cap-fs-list")) {
    return { kind: "ungrouped", area: "list" };
  }
  return null;
}

async function statAll(paths: string[]): Promise<FsStat[]> {
  // fs_stat 单批有上限；与 transfer.ts 一致按 100 分批，避免大选择直接失败。
  const out: FsStat[] = [];
  for (let index = 0; index < paths.length; index += 100) {
    out.push(...(await fsStat(paths.slice(index, index + 100))));
  }
  return out;
}

export function useHomeExternalDrop({
  busy,
  flash,
  onDropExternalDirs,
}: UseHomeExternalDropOptions): { hover: HomeExternalDropHover | null } {
  const { t } = useLocale();
  const [hover, setHover] = useState<HomeExternalDropHover | null>(null);
  const processingRef = useRef(false);
  const depsRef = useRef({ busy, flash, t, onDropExternalDirs });
  depsRef.current = { busy, flash, t, onDropExternalDirs };

  useEffect(() => {
    let disposed = false;

    const hoverOf = (target: HomeExternalDropTarget | null): HomeExternalDropHover | null => {
      if (!target) return null;
      return target.kind === "section"
        ? { kind: "section", sectionId: target.sectionId }
        : { kind: "ungrouped", area: target.area };
    };

    const updateHover = (point: DropPoint | null) => {
      if (disposed) return;
      setHover(hoverOf(hitHomeDropTarget(point)));
    };

    const handlePaths = async (paths: string[], point: DropPoint | null): Promise<void> => {
      if (disposed) return;
      setHover(null);
      if (paths.length === 0) return;
      if (processingRef.current) return;
      const target = hitHomeDropTarget(point);
      if (!point || !target) {
        depsRef.current.flash(depsRef.current.t("capsule.files.homeDropOutside"));
        return;
      }
      processingRef.current = true;
      try {
        const normalized: string[] = [];
        const seen = new Set<string>();
        let invalid = 0;
        for (const raw of paths) {
          const path = normalizePath(raw);
          if (!path) {
            invalid++;
            continue;
          }
          const key = path.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          normalized.push(path);
        }
        const sectionId = target.kind === "section" ? target.sectionId : null;
        if (normalized.length === 0) {
          await depsRef.current.onDropExternalDirs([], sectionId, { files: 0, invalid });
          return;
        }

        let stats: FsStat[];
        try {
          stats = await statAll(normalized);
        } catch {
          await depsRef.current.onDropExternalDirs([], sectionId, {
            files: 0,
            invalid: invalid + normalized.length,
          });
          return;
        }

        const byPath = new Map<string, FsStat>();
        for (const stat of stats) {
          const key = normalizePath(stat.path).toLowerCase();
          if (key) byPath.set(key, stat);
        }
        let files = 0;
        const dirs: string[] = [];
        const dirKeys = new Set<string>();
        normalized.forEach((path, index) => {
          const stat =
            byPath.get(path.toLowerCase()) ??
            (stats.length === normalized.length ? stats[index] : undefined);
          if (stat?.exists && stat.kind === "dir") {
            const dirPath = normalizePath(stat.path) || path;
            const key = dirPath.toLowerCase();
            if (!dirKeys.has(key)) {
              dirKeys.add(key);
              dirs.push(dirPath);
            }
          } else if (stat?.exists) {
            files++;
          } else {
            invalid++;
          }
        });
        await depsRef.current.onDropExternalDirs(dirs, sectionId, { files, invalid });
      } finally {
        processingRef.current = false;
      }
    };

    const handlePayload = (
      payload: DragPayloadView,
      point: DropPoint | null,
      meta: DropPayloadMeta,
    ) => {
      setHover(null);
      if (payload.kind === "local-files") {
        const paths = payload.paths ?? [];
        if (paths.length === 0) {
          void discardOperation(meta.operationId, "capsule-files-home-empty");
          depsRef.current.flash(depsRef.current.t("capsule.files.homeDropInvalid"));
          return;
        }
        void handlePaths(paths, point)
          .catch(() => {})
          .finally(() => {
            void discardOperation(meta.operationId, "capsule-files-home-committed");
          });
        return;
      }
      void discardOperation(meta.operationId, "capsule-files-home-unsupported");
      depsRef.current.flash(depsRef.current.t("capsule.files.homeDropUnsupported"));
    };

    const consumer = {
      id: "capsule-files-home-drop",
      priority: 20,
      claim: () => !disposed && !processingRef.current && !depsRef.current.busy,
      onEnter: (point: DropPoint | null) => updateHover(point),
      onOver: (point: DropPoint | null) => updateHover(point),
      onLeave: () => {
        if (!disposed) setHover(null);
      },
      onAccepted: () => {
        if (!disposed) setHover(null);
      },
      onDrop: (paths: string[], point: DropPoint | null) => {
        if (disposed) return;
        void handlePaths(paths, point);
      },
      onPayload: handlePayload,
    };

    const unregister = registerFileDropConsumer(consumer);
    return () => {
      disposed = true;
      unregister();
    };
  }, []);

  return { hover };
}