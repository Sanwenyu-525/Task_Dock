//! 从 ClipboardWorkspace 拆出：右栏「所选内容预览」的状态与派生。
//!
//! 职责：预览选中 id、按需拉取完整正文（alive 代际防旧响应覆盖）、筛选/视图
//! 变化时收起预览、从当前列表派生预览条目/来源/正文。本 hook 不渲染 DOM；
//! 完整详情打开走注入的 setDetail。异步取数的代际与 cleanup 顺序保持原实现。

import { useEffect, useRef, useState } from "react";
import { clipboardItem, type ClipboardItem, type ClipboardView } from "../../lib/bridge";
import { clipSource } from "../../lib/clipboardUi";
import type { ClipboardFilters } from "../../store/useClipboardStore";
import type { ClipboardDetail } from "./types";

interface UseRailPreviewOptions {
  view: ClipboardView | null;
  section: "items" | "groups";
  filters: ClipboardFilters;
  /** 宽窗口/外壳宿主下可右栏预览；否则点条目直接进完整详情。 */
  canPreview: boolean;
  setDetail: (detail: ClipboardDetail | null) => void;
}

export function useRailPreview({ view, section, filters, canPreview, setDetail }: UseRailPreviewOptions) {
  /** 选中条目的右栏预览：列表保持原位，详情在 WorkbenchPageDetail 中只读展示。 */
  const [previewId, setPreviewId] = useState<string | null>(null);
  /**
   * 右栏预览的**完整内容**（列表只是压实后的预览，正文被截断）。
   * 每次选中一条才取一次，`alive` 代际保证快速换选时旧响应不覆盖新内容；
   * 拉取失败保留列表预览，右栏不会变成空白。
   */
  const [railFull, setRailFull] = useState<{ id: string; item: ClipboardItem } | null>(null);
  useEffect(() => {
    if (!previewId) {
      setRailFull(null);
      return;
    }
    let alive = true;
    clipboardItem(previewId)
      .then((item) => {
        if (alive) setRailFull({ id: previewId, item });
      })
      .catch(() => {
        // 取完整内容失败不影响预览：继续展示列表里的截断预览。
      });
    return () => {
      alive = false;
    };
  }, [previewId]);

  /**
   * 预览归属键：不含排序。筛选/视图一变，右侧内容就不再对应当前列表，
   * 立即收起预览，避免右栏残留一条已被筛掉的记录；仅重排（排序）不打断预览。
   */
  const projectScopeKey = filters.projectId
    ? `p:${filters.projectId}`
    : filters.projectUnlinked
      ? "unlinked"
      : "all";
  const previewScopeKey = `${section}|${filters.kind}|${filters.favorite ? "1" : "0"}|${filters.search.trim()}|${filters.sourceApp ?? ""}|${filters.recentDays ?? 0}|${projectScopeKey}`;
  const previewScopeRef = useRef(previewScopeKey);
  useEffect(() => {
    if (previewScopeRef.current === previewScopeKey) return;
    previewScopeRef.current = previewScopeKey;
    setPreviewId(null);
  }, [previewScopeKey]);
  // 删除/清空/保存导致条目离开当前列表（同一筛选内的数据刷新）时同步收起预览。
  useEffect(() => {
    if (!previewId || !view) return;
    if (section !== "items" || !view.items.some((item) => item.id === previewId)) {
      setPreviewId(null);
    }
  }, [previewId, section, view]);

  /** 右栏预览对象：只从当前已加载列表里取，翻页/筛选变化后自然失效，不保留旧详情。 */
  const railItem = previewId
    ? (view?.items.find((i) => i.id === previewId) ?? null)
    : null;
  const railSource = railItem ? clipSource(railItem) : null;
  /** 右栏正文：优先用按需取的完整内容，失败时退回列表里的截断预览。 */
  const railDetail = railFull && railItem && railFull.id === railItem.id ? railFull.item : null;
  const railText = (railDetail?.text || railItem?.preview || "").trim();

  const handlePreviewItem = (item: ClipboardItem) => {
    if (canPreview) setPreviewId(item.id);
    else setDetail({ kind: "item", id: item.id });
  };

  return {
    previewId,
    setPreviewId,
    railItem,
    railSource,
    railText,
    handlePreviewItem,
  };
}
