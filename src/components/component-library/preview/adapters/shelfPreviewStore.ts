//! ShelfPanel 预览专用内存 Store。
//!
//! 该 Store 只属于当前预览实例：所有条目、分组、筛选与操作均在本文件内完成，
//! 不读取全局 useShelfStore，不导入 bridge action，不触碰文件系统或系统剪贴板。
//! 每次受控操作通过 `emit` 写入可见预览事件，供 Adapter 日志与断言使用。

import { create, type StoreApi } from "zustand";
import type { ShelfDependencies } from "../../../shelf/shelfDependencyTypes";

import type {
  ShelfBatchLinkReport,
  ShelfCleanupReport,
  ShelfDedupGroup,
  ShelfDedupReport,
  ShelfFailedEntry,
  ShelfGroup,
  ShelfGroupCounts,
  ShelfItem,
  ShelfKind,
  ShelfOpReport,
  ShelfPasteReport,
  ShelfRecentTag,
  ShelfTagChangeReport,
  ShelfUpdatePatch,
  ShelfStats,
} from "../../../../lib/contracts/models";
import type {
  ShelfCleanupResult,
  ShelfMutationResult,
  ShelfState,
  ShelfTrashResult,
} from "../../../../store/useShelfStore";

type PreviewShelfMode = "empty" | "filled";

const NOW = "2026-12-01T10:00:00Z";
const PREVIEW_BATCH = "shelf-preview-batch";

function makeItem(
  patch: Partial<ShelfItem> &
    Pick<
      ShelfItem,
      "id" | "kind" | "display_name" | "source_kind" | "storage_mode" | "byte_size"
    >,
): ShelfItem {
  return {
    original_path: null,
    managed_path: null,
    content: null,
    file_ext: null,
    favorite: false,
    pinned: false,
    exists_state: "ok",
    group_id: null,
    scene_id: null,
    note: "",
    expire_at: null,
    created_at: NOW,
    updated_at: NOW,
    ...patch,
  };
}

function demoItems(mode: PreviewShelfMode): ShelfItem[] {
  if (mode === "empty") return [];
  return [
    makeItem({
      id: "shelf-demo-file",
      kind: "file",
      display_name: "V3.1 组件库验收清单.pdf",
      source_kind: "drag",
      storage_mode: "reference",
      original_path: "D:/Demo/验收/V3.1 组件库验收清单.pdf",
      byte_size: 2_480_000,
      file_ext: "pdf",
      favorite: true,
      group_id: "shelf-demo-project",
      note: "只读演示条目，不会访问真实路径",
    }),
    makeItem({
      id: "shelf-demo-image",
      kind: "image",
      display_name: "专注模式三栏截图.png",
      source_kind: "clipboard",
      storage_mode: "managed",
      managed_path: "images/thumbs/demo-focus.png",
      byte_size: 860_000,
      file_ext: "png",
      pinned: true,
      group_id: "shelf-demo-project",
    }),
    makeItem({
      id: "shelf-demo-folder",
      kind: "folder",
      display_name: "组件库证据",
      source_kind: "picker",
      storage_mode: "reference",
      original_path: "D:/Demo/验收/evidence-v31",
      byte_size: 0,
      group_id: "shelf-demo-evidence",
    }),
    makeItem({
      id: "shelf-demo-link",
      kind: "link",
      display_name: "Task Dock 组件库规范",
      source_kind: "url",
      storage_mode: "link",
      content: "https://example.com/taskdock/component-library",
      byte_size: 0,
      exists_state: "unknown",
      group_id: "shelf-demo-evidence",
    }),
    makeItem({
      id: "shelf-demo-text",
      kind: "text",
      display_name: "设计系统 Token 摘录",
      source_kind: "manual",
      storage_mode: "reference",
      content: "--cl-accent: #6f8cff; --cl-radius-md: 10px;",
      byte_size: 42,
      favorite: true,
    }),
  ];
}

function demoGroups(mode: PreviewShelfMode): ShelfGroup[] {
  if (mode === "empty") return [];
  return [
    {
      id: "shelf-demo-project",
      name: "项目资料",
      builtin: false,
      sort_order: 1,
      item_count: 2,
      icon_key: "briefcase",
      color_token: "accent",
      file_count: 2,
      folder_count: 0,
    },
    {
      id: "shelf-demo-evidence",
      name: "验收证据",
      builtin: false,
      sort_order: 2,
      item_count: 2,
      icon_key: "archive",
      color_token: "green",
      file_count: 2,
      folder_count: 0,
    },
  ];
}

function statsOf(items: ShelfItem[]): ShelfStats {
  const count = (kind: ShelfKind) => items.filter((item) => item.kind === kind).length;
  return {
    total: items.length,
    file_count: count("file"),
    image_count: count("image"),
    folder_count: count("folder"),
    link_count: count("link"),
    text_count: count("text"),
    managed_bytes: items
      .filter((item) => item.storage_mode === "managed")
      .reduce((sum, item) => sum + item.byte_size, 0),
    disk_bytes: items.reduce((sum, item) => sum + item.byte_size, 0),
    quota_mb: 1024,
  };
}

function ungroupedOf(items: ShelfItem[]): ShelfGroupCounts {
  const ungrouped = items.filter((item) => item.group_id === null);
  return {
    total: ungrouped.length,
    file_count: ungrouped.filter((item) => item.kind !== "folder").length,
    folder_count: ungrouped.filter((item) => item.kind === "folder").length,
  };
}

function baseName(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || path;
}

function extOf(name: string): string | null {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : null;
}

/**
 * 创建一个仅属于当前预览实例的内存 Store。
 *
 * @param mode empty 表示空架，filled 表示 5 条受控演示条目。
 * @param emit 每次业务操作后的预览事件；Adapter 用它写入预览事件面板。
 */
export function createShelfPreviewStore(
  mode: PreviewShelfMode,
  emit: (message: string) => void,
): StoreApi<ShelfState> & Pick<ShelfDependencies, "listGroupFiles"> {
  let allItems = demoItems(mode);
  let seq = 0;
  let groups = demoGroups(mode);
  const tags = new Map<string, string[]>();
  const nextId = (prefix: string) => {
    seq += 1;
    return `shelf-preview-${prefix}-${seq}`;
  };
  const event = (message: string) => emit(`预览事件 · ${message}`);

  const refreshGroupCounts = () => {
    groups = groups.map((group) => {
      const inGroup = allItems.filter((item) => item.group_id === group.id);
      return {
        ...group,
        item_count: inGroup.length,
        file_count: inGroup.filter((item) => item.kind !== "folder").length,
        folder_count: inGroup.filter((item) => item.kind === "folder").length,
      };
    });
    return groups;
  };

  const applyView = (
    filter: ShelfState["filter"],
  ): Pick<ShelfState, "items" | "total" | "groups" | "stats"> => {
    const search = filter.search.trim().toLowerCase();
    const visible = allItems.filter((item) => {
      if (filter.kind !== "all" && item.kind !== filter.kind) return false;
      if (filter.group_id === "none" && item.group_id !== null) return false;
      if (filter.group_id !== "all" && filter.group_id !== "none" && item.group_id !== filter.group_id) {
        return false;
      }
      if (filter.favorite_only && !item.favorite) return false;
      if (!search) return true;
      return [item.display_name, item.content ?? "", item.note, item.original_path ?? ""]
        .join("\n")
        .toLowerCase()
        .includes(search);
    });
    return {
      items: visible,
      total: visible.length,
      groups: refreshGroupCounts(),
      stats: statsOf(allItems),
    };
  };

  const store = create<ShelfState>((set, get) => {
    const setItems = (items: ShelfItem[], selectedIds = get().selectedIds) => {
      allItems = items;
      set((state) => ({
        ...applyView(state.filter),
        selectedIds: selectedIds.filter((id) => allItems.some((item) => item.id === id)),
      }));
    };

    const addItem = (item: ShelfItem) => {
      setItems([item, ...allItems]);
      return item;
    };

    return {
      items: allItems,
      total: allItems.length,
      groups: refreshGroupCounts(),
      stats: statsOf(allItems),
      ungrouped: ungroupedOf(allItems),
      filter: { search: "", kind: "all", group_id: "all", favorite_only: false },
      loading: false,
      error: null,
      mutationSyncError: null,
      deletionBusy: false,
      cleanupBusy: false,
      recent: allItems.slice(0, 4),
      recentLoading: false,
      recentLoaded: true,
      recentError: null,
      selectedIds: [],
      detailId: null,
      lastCleanup: null,

      load: async () => {
        set({ loading: false, error: null });
        return true;
      },
      loadRecent: async () => {
        set({ recent: allItems.slice(0, 4), recentLoading: false, recentLoaded: true });
        return true;
      },
      loadMore: async () => undefined,
      verifyExists: async () => undefined,
      setFilter: async (patch) => {
        set((state) => {
          const filter = { ...state.filter, ...patch };
          return { filter, ...applyView(filter) };
        });
        event(`筛选 ${JSON.stringify(patch)}`);
      },
      refreshMeta: async () => {
        set({
          groups: refreshGroupCounts(),
          stats: statsOf(allItems),
          ungrouped: ungroupedOf(allItems),
        });
        return true;
      },
      refreshUngrouped: async () => {
        set({ ungrouped: ungroupedOf(allItems) });
      },
      retryShelfSync: async () => true,

      addPaths: async (paths, storageMode, source, groupId) => {
        const added: ShelfItem[] = [];
        const failed: ShelfFailedEntry[] = [];
        for (const raw of paths) {
          const path = raw.trim();
          if (!path) {
            failed.push({ path: raw, reason: "路径为空", code: "empty_path", category: "validation" });
            continue;
          }
          const name = baseName(path);
          added.push(
            addItem(
              makeItem({
                id: nextId("file"),
                kind: "file",
                display_name: name,
                source_kind: source === "drag" ? "drag" : "picker",
                storage_mode: storageMode === "managed" ? "managed" : "reference",
                original_path: storageMode === "managed" ? null : path,
                managed_path: storageMode === "managed" ? `files/${nextId("managed")}-${name}` : null,
                byte_size: 0,
                file_ext: extOf(name),
                group_id: groupId || null,
                note: "预览内存条目：没有读取真实文件",
              }),
            ),
          );
        }
        event(`添加文件 ${added.length} 项（仅内存）`);
        return { added: added.length, failed };
      },
      addLink: async (url, groupId) => {
        const item = addItem(
          makeItem({
            id: nextId("link"),
            kind: "link",
            display_name: url,
            source_kind: "url",
            storage_mode: "link",
            content: url,
            byte_size: 0,
            exists_state: "unknown",
            group_id: groupId || null,
          }),
        );
        event(`添加链接 ${url}`);
        return item;
      },
      addText: async (text, groupId) => {
        const item = addItem(
          makeItem({
            id: nextId("text"),
            kind: "text",
            display_name: text.trim().slice(0, 40) || "预览文本",
            source_kind: "manual",
            storage_mode: "reference",
            content: text,
            byte_size: text.length,
            group_id: groupId || null,
          }),
        );
        event(`添加文本 ${item.display_name}`);
        return item;
      },
      addFromClipboard: async (itemIds, storageMode, groupId) => {
        const added = itemIds.map((id) =>
          addItem(
            makeItem({
              id: nextId("clip"),
              kind: "text",
              display_name: `剪贴板条目 ${id}`,
              source_kind: "clipboard",
              storage_mode: storageMode === "managed" ? "managed" : "reference",
              content: `预览剪贴板内容 ${id}（未读取系统剪贴板）`,
              byte_size: 24,
              group_id: groupId || null,
            }),
          ),
        );
        event(`从演示剪贴板添加 ${added.length} 项`);
        return { added: added.length, failed: [] };
      },
      pasteCurrent: async (storageMode, groupId, source) => {
        const text =
          source === "screenshot"
            ? "预览截图：未访问系统剪贴板"
            : "预览文本：未访问系统剪贴板";
        const item = addItem(
          makeItem({
            id: nextId("paste"),
            kind: source === "screenshot" ? "image" : "text",
            display_name: source === "screenshot" ? "预览截图.png" : "预览粘贴文本",
            source_kind: "clipboard",
            storage_mode: storageMode === "managed" ? "managed" : "reference",
            content: text,
            byte_size: text.length,
            file_ext: source === "screenshot" ? "png" : null,
            group_id: groupId || null,
          }),
        );
        const report: ShelfPasteReport = {
          operation_id: `shelf-preview-${seq}`,
          source: "clipboard-current",
          content_kind: source === "screenshot" ? "image" : "text",
          added: [item],
          added_ids: [item.id],
          failed: [],
          skipped: 0,
          duplicates: 0,
          success: true,
          partial: false,
          requires_user_action: false,
          code: null,
          retryable: false,
        };
        event(`粘贴演示内容 ${item.display_name}（不读取系统剪贴板）`);
        return { report, operationId: report.operation_id };
      },
      pasteScreenshot: async () => {
        const result = await get().pasteCurrent("managed", null, "screenshot");
        event("截图粘贴使用内存图片占位，不读取系统剪贴板");
        return result;
      },
      commitDragPayload: async (_operationId, storageMode, groupId) => {
        const item = addItem(
          makeItem({
            id: nextId("drag"),
            kind: "file",
            display_name: "拖入的演示文件.txt",
            source_kind: "drag",
            storage_mode: storageMode === "managed" ? "managed" : "reference",
            original_path: storageMode === "managed" ? null : "D:/Demo/拖入/演示文件.txt",
            byte_size: 12,
            file_ext: "txt",
            group_id: groupId || null,
          }),
        );
        event(`提交拖入会话 ${item.display_name}（仅内存）`);
        return { added: 1, failed: [], failures: [], skipped: 0, kind: "file" };
      },
      updateItem: async (id, patch: ShelfUpdatePatch) => {
        const current = allItems.find((item) => item.id === id);
        if (!current) throw new Error("预览条目不存在");
        const next = { ...current, ...patch, updated_at: NOW };
        setItems(allItems.map((item) => (item.id === id ? next : item)));
        event(`更新条目 ${next.display_name}`);
        return next;
      },
      deleteItems: async (ids) => {
        const targets = allItems.filter((item) => ids.includes(item.id));
        const removable = targets.filter((item) => !item.favorite && !item.pinned);
        setItems(allItems.filter((item) => !removable.some((target) => target.id === item.id)));
        const report = {
          deleted: removable.length,
          skipped: targets.length - removable.length,
          freed_bytes: 0,
          failed_files: 0,
        };
        event(`删除 ${report.deleted} 项（预览内存）`);
        return { report, synced: true, remainingTotal: allItems.length } satisfies ShelfMutationResult;
      },
      trashItems: async (ids) => {
        const targets = allItems.filter((item) => ids.includes(item.id));
        const removable = targets.filter((item) => !item.favorite && !item.pinned);
        setItems(allItems.filter((item) => !removable.some((target) => target.id === item.id)));
        const report = {
          batch_id: PREVIEW_BATCH,
          removed: removable.length,
          skipped_protected: targets.length - removable.length,
          managed_retained: removable.filter((item) => item.storage_mode === "managed").length,
        };
        event(`移入预览回收站 ${report.removed} 项（不触碰真实文件）`);
        return { report, synced: true } satisfies ShelfTrashResult;
      },
      restoreTrash: async (batchId) => {
        event(`撤销预览删除 ${batchId}（演示为空操作）`);
        return {
          report: { batch_id: batchId, restored: 0, conflicts: 0, restored_relations: 0 },
          synced: true,
        };
      },
      purgeTrash: async () => ({
        batches: 1,
        items: 0,
        freed_bytes: 0,
        failed_files: 0,
      }),
      clearShelf: async () => {
        const targets = allItems;
        const removable = targets.filter((item) => !item.favorite && !item.pinned && !item.scene_id);
        setItems(allItems.filter((item) => !removable.some((target) => target.id === item.id)));
        const report = {
          deleted: removable.length,
          skipped: targets.length - removable.length,
          freed_bytes: 0,
          failed_files: 0,
        };
        event(`清空 ${report.deleted} 项（预览内存，保留收藏/置顶/场景引用）`);
        return { report, synced: true, remainingTotal: allItems.length } satisfies ShelfMutationResult;
      },
      runCleanup: async (dryRun, includeProtected) => {
        const protectedItems = allItems.filter((item) => item.favorite || item.pinned || item.scene_id);
        const candidates = includeProtected ? allItems.length : allItems.length - protectedItems.length;
        const report: ShelfCleanupReport = {
          dry_run: dryRun,
          candidates,
          skipped_protected: includeProtected ? 0 : protectedItems.length,
          temporary_files_skipped: 0,
          freed_bytes: 0,
          failed_files: 0,
          orphan_files_removed: 0,
        };
        event(`清理预览 ${dryRun ? "预演" : "执行"}：${candidates} 项候选（仅内存）`);
        return { report, synced: true } satisfies ShelfCleanupResult;
      },
      createGroup: async (name) => {
        groups = [
          ...groups,
          { id: nextId("group"), name, builtin: false, sort_order: groups.length + 1, item_count: 0, icon_key: "folder", color_token: "neutral", file_count: 0, folder_count: 0 },
        ];
        set({ groups: refreshGroupCounts(), stats: statsOf(allItems) });
        event(`创建预览分组 ${name}`);
      },
      renameGroup: async (id, name) => {
        groups = groups.map((group) => (group.id === id ? { ...group, name } : group));
        set({ groups: refreshGroupCounts(), stats: statsOf(allItems) });
        event(`重命名预览分组 ${name}`);
      },
      removeGroup: async (id) => {
        groups = groups.filter((group) => group.id !== id);
        setItems(allItems.map((item) => (item.group_id === id ? { ...item, group_id: null } : item)));
        event("移除预览分组");
      },
      updateGroupAppearance: async (id, iconKey, colorToken) => {
        groups = groups.map((group) =>
          group.id === id ? { ...group, icon_key: iconKey, color_token: colorToken } : group,
        );
        set({ groups: refreshGroupCounts() });
        event("更新预览分区外观");
      },
      reorderGroups: async (ids) => {
        const order = new Map(ids.map((id, index) => [id, index + 1]));
        groups = groups.map((group) => ({
          ...group,
          sort_order: order.get(group.id) ?? group.sort_order,
        }));
        groups.sort((a, b) => a.sort_order - b.sort_order);
        set({ groups: refreshGroupCounts() });
        event("调整预览分区顺序");
      },
      moveToGroup: async (ids, groupId) => {
        const normalized = groupId === "none" ? null : groupId;
        const folderIds = new Set(
          allItems.filter((item) => item.kind === "folder").map((item) => item.id),
        );
        const targetIds = ids.filter((id) => !folderIds.has(id));
        setItems(
          allItems.map((item) =>
            targetIds.includes(item.id) ? { ...item, group_id: normalized } : item,
          ),
        );
        event(`移动 ${targetIds.length} 项到分组 ${normalized ?? "未分组"}（预览内存）`);
        return {
          assigned: targetIds.length,
          rejected: ids
            .filter((id) => folderIds.has(id))
            .map((id) => ({ id, reason: "文件夹不参与归组，固定显示在固定文件夹区" })),
        };
      },
      runFileOp: async (op, ids, targetDir, _strategy, removeAfter) => {
        const names = allItems.filter((item) => ids.includes(item.id)).map((item) => item.display_name);
        const entries = ids.map((id, index) => ({
          id,
          display_name: names[index] ?? id,
          source: null,
          target: targetDir ? `${targetDir.replace(/[\\/]$/, "")}/${names[index] ?? id}` : null,
          status: "ok" as const,
          reason: null,
        }));
        if (removeAfter) {
          setItems(allItems.filter((item) => !ids.includes(item.id)));
        }
        const report: ShelfOpReport = {
          success: ids.length,
          skipped: 0,
          failed: 0,
          partial: 0,
          removed: removeAfter ? ids.length : 0,
          remove_failed_files: 0,
          record_cleanup_failed: 0,
          record_cleanup_error: null,
          entries,
        };
        event(`${op === "move" ? "移动" : "复制"} ${ids.length} 项到 ${targetDir || "演示目录"}（不访问真实文件）`);
        return report;
      },
      relocateItem: async (id, path) => {
        const current = allItems.find((item) => item.id === id);
        if (!current) throw new Error("预览条目不存在");
        const next = { ...current, original_path: path, exists_state: "ok" as const, updated_at: NOW };
        setItems(allItems.map((item) => (item.id === id ? next : item)));
        event(`重新定位 ${next.display_name}（预览路径不落盘）`);
        return next;
      },
      unlinkTask: async (itemId, taskId) => {
        event(`解除预览任务关联 ${itemId} / ${taskId}`);
      },
      batchLink: async (ids, target, targetId) => {
        const report: ShelfBatchLinkReport = {
          target,
          target_id: targetId,
          target_name:
            target === "project" ? "演示项目 · 组件库" : "演示任务 · 整理验收证据",
          linked: ids.length,
          duplicates: 0,
          failed: [],
          success: true,
          partial: false,
          code: null,
        };
        event(`批量关联 ${ids.length} 项到${target === "project" ? "项目" : "任务"}（仅内存）`);
        return report;
      },
      itemTags: async (itemId) => tags.get(itemId) ?? [],
      tagItems: async (ids, nextTags, mode) => {
        for (const id of ids) {
          const current = new Set(tags.get(id) ?? []);
          for (const tag of nextTags) {
            if (mode === "add") current.add(tag);
            else current.delete(tag);
          }
          tags.set(id, [...current]);
        }
        const report: ShelfTagChangeReport = {
          tags: nextTags,
          items: ids.length,
          changed: ids.length,
          skipped: 0,
          failed: [],
          success: true,
          partial: false,
          code: null,
        };
        event(`标签${mode === "add" ? "添加" : "移除"} ${ids.length} 项（预览内存）`);
        return report;
      },
      recentTags: async (): Promise<ShelfRecentTag[]> => [
        { tag: "重点", count: 3, last_used_at: NOW },
        { tag: "验收", count: 2, last_used_at: NOW },
        { tag: "设计", count: 1, last_used_at: NOW },
      ],
      scanDuplicates: async (ids) => {
        const scoped =
          ids && ids.length > 0 ? allItems.filter((item) => ids.includes(item.id)) : allItems;
        const groups: ShelfDedupGroup[] = [];
        const pushGroup = (
          kind: ShelfDedupGroup["kind"],
          key: string,
          grouped: ShelfItem[],
        ) => {
          if (grouped.length < 2) return;
          groups.push({
            kind,
            key,
            items: grouped.map((item) => ({
              id: item.id,
              display_name: item.display_name,
              kind: item.kind,
              byte_size: item.byte_size,
              original_path: item.original_path,
              content_hash: null,
            })),
          });
        };
        const groupBy = (keyOf: (item: ShelfItem) => string | null) => {
          const buckets = new Map<string, ShelfItem[]>();
          for (const item of scoped) {
            const key = keyOf(item);
            if (!key) continue;
            buckets.set(key, [...(buckets.get(key) ?? []), item]);
          }
          return buckets;
        };
        for (const [key, grouped] of groupBy((item) => item.original_path)) {
          pushGroup("same_path", key, grouped);
        }
        for (const [key, grouped] of groupBy((item) =>
          item.content && item.content.trim() ? item.content.trim() : null,
        )) {
          pushGroup("exact", `content:${key}`, grouped);
        }
        for (const [key, grouped] of groupBy((item) => item.managed_path)) {
          pushGroup("exact", `managed:${key}`, grouped);
        }
        for (const [key, grouped] of groupBy((item) => item.display_name)) {
          pushGroup("same_name", key, grouped);
        }
        const report: ShelfDedupReport = {
          scanned: scoped.length,
          hashed: scoped.filter((item) => Boolean(item.content || item.managed_path)).length,
          groups,
          unreadable: [],
          truncated: false,
        };
        event(
          `重复检测 ${report.scanned} 项（预览只基于内存条目计算，发现 ${groups.length} 组）`,
        );
        return report;
      },
      toggleSelect: (id) => {
        set((state) => ({
          selectedIds: state.selectedIds.includes(id)
            ? state.selectedIds.filter((selected) => selected !== id)
            : [...state.selectedIds, id],
        }));
        event(`切换选择 ${id}`);
      },
      setSelection: (ids) => {
        set({ selectedIds: [...new Set(ids)] });
        event(`框选 ${ids.length} 项`);
      },
      selectAll: () => {
        set((state) => ({ selectedIds: state.items.map((item) => item.id) }));
        event("全选当前预览列表");
      },
      clearSelection: () => {
        set({ selectedIds: [] });
        event("清除预览选择");
      },
      setDetail: (id) => {
        set({ detailId: id });
        if (id) event(`打开预览详情 ${id}`);
      },
    };
  });

  const listGroupFiles: ShelfDependencies["listGroupFiles"] = async ({ group_id, offset, limit }) => {
    const id = group_id === "none" ? null : group_id;
    const records = allItems.filter((item) => item.group_id === id && item.kind !== "folder");
    return { total: records.length, items: records.slice(offset, offset + limit) };
  };
  return Object.assign(store, { listGroupFiles });
}
