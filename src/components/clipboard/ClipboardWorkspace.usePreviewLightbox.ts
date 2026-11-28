//! 从 ClipboardWorkspace 拆出：列表/卡片缩略图 → 原图灯箱（ImageLightbox）的状态机。
//!
//! 职责：单图/分组多图两种预览模式、分组图片按页取轻量元数据、翻页时按 revision
//! 检测分组内容变化并重取首屏、临近末尾串行补下一页（最多一次在途）。
//! 不渲染任何 DOM；打开/关闭/换组立即失效在途请求，旧响应不得回写新状态。

import { useCallback, useRef, useState } from "react";
import { clipboardGroupPage } from "../../lib/bridge";
import type { ClipboardGroup, ClipboardItem } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import {
  PREVIEW_PAGE_SIZE,
  mergePreviewItems,
  type PreviewState,
} from "./ClipboardWorkspace.preview";

export function usePreviewLightbox() {
  /**
   * 列表里点缩略图打开的原图灯箱（详情视图内的灯箱由 ClipboardItemDetail 自己托管）。
   * 分组封面只给出点击的那张图片；整组图片序列在打开后用 `clipboard_group_page`
   * 按页取轻量元数据，不能用封面（最多 3 张）冒充整组。
   */
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const previewRef = useRef<PreviewState | null>(null);
  previewRef.current = preview;
  /** 预览请求代号：打开/关闭/换组立即失效，旧请求不得回写新状态。 */
  const previewGenRef = useRef(0);

  /** 关闭灯箱：递增代号让在途分组分页请求全部作废，并清空预览状态。 */
  const closePreview = useCallback(() => {
    previewGenRef.current += 1;
    setPreview(null);
  }, []);

  /** 单条卡片 → 单图灯箱（不显示切换控件）。 */
  function openSingleImage(item: ClipboardItem) {
    previewGenRef.current += 1;
    setPreview({
      mode: "single",
      itemId: item.id,
      groupId: null,
      items: [item],
      total: 1,
      revision: null,
      ready: true,
      loading: false,
      error: null,
    });
  }

  /** 分组封面 → 分组多图灯箱；先用点击的封面占位，随即按页取真实图片序列。 */
  function openGroupImage(group: ClipboardGroup, item: ClipboardItem) {
    const gen = ++previewGenRef.current;
    setPreview({
      mode: "group",
      itemId: item.id,
      groupId: group.id,
      items: [item],
      total: Math.max(1, group.image_count),
      revision: null,
      ready: false,
      loading: true,
      error: null,
    });
    void fetchGroupPreviewPage(group.id, gen, 0);
  }

  async function fetchGroupPreviewPage(groupId: string, gen: number, offset: number) {
    try {
      const page = await clipboardGroupPage(groupId, {
        limit: PREVIEW_PAGE_SIZE,
        offset,
        imagesOnly: true,
      });
      if (gen !== previewGenRef.current) return;
      const current = previewRef.current;
      if (!current || current.groupId !== groupId) return;
      // 翻页期间分组内容变了（移动/新增/删除）：丢弃已拼接的旧序列，从第一页重取，
      // 避免序号与 position 错位；灯箱会按当前图片 id 重新定位。
      if (offset > 0 && current.revision && page.revision !== current.revision) {
        await fetchGroupPreviewPage(groupId, gen, 0);
        return;
      }
      const items = offset === 0 ? page.items : mergePreviewItems(current.items, page.items);
      setPreview({
        ...current,
        items,
        total: Math.max(items.length, page.imageCount),
        revision: page.revision,
        ready: true,
        loading: false,
        error: null,
      });
    } catch (e) {
      if (gen !== previewGenRef.current) return;
      const current = previewRef.current;
      if (!current || current.groupId !== groupId) return;
      // 首屏失败时没有可靠序列，退回单图展示并明确报错，不伪造总数；后续页失败保留已加载部分。
      setPreview({
        ...current,
        total: offset === 0 ? current.items.length : current.total,
        // 首屏失败时没有真实序列，按单图收尾并明确报错，不再等待占位定位。
        ready: true,
        loading: false,
        error: `分组图片读取失败：${errorMessage(e)}`,
      });
    }
  }

  /** 灯箱临近已加载末尾时补下一页；串行且最多一次在途，避免重复 IPC。 */
  const requestMorePreviewRef = useRef<() => void>(() => {});
  requestMorePreviewRef.current = () => {
    const p = previewRef.current;
    if (!p || p.mode !== "group" || !p.groupId || p.loading) return;
    if (p.items.length >= p.total) return;
    const next = { ...p, loading: true };
    previewRef.current = next;
    setPreview(next);
    void fetchGroupPreviewPage(p.groupId, previewGenRef.current, p.items.length);
  };
  const onPreviewNeedMore = useCallback(() => requestMorePreviewRef.current(), []);

  /**
   * 灯箱当前条目：优先按打开时的 id 定位（分组序列可能晚到），找不到就退回序列首张。
   * 序列为空（分组已无图片/被删）时关闭灯箱，不留指向已删除数据的预览。
   */
  const previewItem = preview
    ? preview.items.find((i) => i.id === preview.itemId) ?? preview.items[0]
    : null;

  return { preview, previewItem, closePreview, openSingleImage, openGroupImage, onPreviewNeedMore };
}
