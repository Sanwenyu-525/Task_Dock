//! 从 `ClipboardLite.tsx` 拆出：轻量列表 / 监听状态的 store 订阅、挂载生命周期、
//! 分段搜索查询、分组封面补读与复制勾选态。
//!
//! 生命周期口径保持不变：
//! - 挂载接入全局唯一 clipboard-changed 监听（store 引用计数，不重复注册），卸载释放；
//! - 分段 / 搜索变化按该范围查询（同键最近结果面板会话内缓存，不重发 IPC）；
//! - 封面补读带存活守卫 `alive`，卸载即终止在途循环；失败静默，不影响文案与复制；
//! - 复制勾选 1200ms 自动复位，卸载清定时器。

import { useEffect, useMemo, useState } from "react";
import { useClipboardStore } from "../../store/useClipboardStore";
import { clearGroupPageCache, loadGroupPage } from "./ClipboardLiteViews";
import type { ClipboardLiteFilter } from "./ClipboardLite.compute";

export function usePanelData(
  filter: ClipboardLiteFilter,
  search: string,
  favoriteOnly: boolean,
) {
  const lite = useClipboardStore((s) => s.lite);
  const liteStatus = useClipboardStore((s) => s.liteStatus);
  const liteFilter = useClipboardStore((s) => s.liteFilter);
  const liteTotal = useClipboardStore((s) => s.liteTotal);
  const monitor = useClipboardStore((s) => s.monitor);
  const loadLite = useClipboardStore((s) => s.loadLite);
  const loadMonitor = useClipboardStore((s) => s.loadMonitor);
  const releaseLite = useClipboardStore((s) => s.releaseLite);
  const setLiteLive = useClipboardStore((s) => s.setLiteLive);

  const items = lite?.items ?? null;
  // 所有有图分组都列出来，列表由固定高度内容区滚动承载；
  // 每个分组最多展示 3 张真实封面（后端列表接口已填充 cover_items）。
  // 分段查询仍会返回分组（后端分组不按 kind 过滤）：只在全部/图片分段展示。
  const groups = useMemo(
    () => (lite?.groups ?? []).filter((g) => g.image_count > 0),
    [lite],
  );
  /** 旧数据/旧后端没有 cover_items 时，按需补读第 1 张作为降级封面 */
  const [covers, setCovers] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState<string | null>(null);

  // 面板打开 → 按当前分段取一次轻量视图 + 监听状态，并接入全局唯一的
  // clipboard-changed 监听（store 内部引用计数：完整页面与胶囊面板共用同一个
  // 监听，不会重复注册）。卸载释放视图与每类缓存。
  useEffect(() => {
    setLiteLive(true);
    void loadMonitor();
    return () => {
      setLiteLive(false);
      releaseLite();
    };
  }, [loadMonitor, releaseLite, setLiteLive]);

  // 分段/搜索/仅看收藏变化 → 按该范围查询（同键最近结果在面板会话内缓存，不重发 IPC）。
  useEffect(() => {
    void loadLite({ kind: filter, search, ...(favoriteOnly ? { favorite: true } : {}) });
  }, [loadLite, filter, search, favoriteOnly]);

  // 列表快照变化 = 组内容可能变化（新增/删除/移动/分组修改）→ 封面与预览缓存整体失效。
  useEffect(() => {
    clearGroupPageCache();
  }, [lite]);

  // 封面：优先用列表接口已带的 cover_items（最多 3 张，无需额外 IPC）；
  // 旧数据缺失时才按需补读每个分组第 1 张（limit 1 / imagesOnly）作为降级。
  // 同一快照内复用缓存，不重复请求；失败静默，不影响文案与复制。
  useEffect(() => {
    const missing = groups.filter((g) => (g.cover_items?.length ?? 0) === 0);
    if (missing.length === 0) return;
    let alive = true;
    void (async () => {
      for (const g of missing) {
        try {
          const page = await loadGroupPage(g, 1, 0, true);
          if (!alive) return;
          const cover = page.items[0];
          // 组内图片被删空时同时移除旧封面 id，避免继续请求已不存在的缩略图。
          setCovers((prev) => {
            if (cover) {
              return prev[g.id] === cover.id ? prev : { ...prev, [g.id]: cover.id };
            }
            if (!(g.id in prev)) return prev;
            const next = { ...prev };
            delete next[g.id];
            return next;
          });
        } catch {
          // 缩略图失败不影响文案与复制
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [groups]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 1200);
    return () => window.clearTimeout(timer);
  }, [copied]);

  return {
    lite,
    liteStatus,
    liteFilter,
    liteTotal,
    monitor,
    loadLite,
    loadMonitor,
    releaseLite,
    groups,
    items,
    covers,
    copied,
    setCopied,
  };
}
