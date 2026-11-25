//! 工作空间「最近访问功能」的本地记录（P1，ADR-0013）。
//!
//! 只存导航入口 id 的短列表，不存路由、项目或任何业务数据；读取时做严格收敛，
//! 让旧版本残留的脏值（非字符串、重复项、超长列表）自动退化，而不是渲染空菜单项。

export const RECENT_FEATURES_STORAGE_KEY = "taskdock.workbench.recentFeatures.v1";
export const RECENT_FEATURES_LIMIT = 4;

/**
 * 收敛最近访问列表：只保留非空字符串、去重、截断到上限。
 * 顺序按「最近」在前，调用方负责把当前项插到队首。
 */
export function normalizeRecentFeatureIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    if (result.length >= RECENT_FEATURES_LIMIT) break;
  }
  return result;
}

/** 把 id 提到队首并截断；已存在时只搬家，不重复追加。 */
export function pushRecentFeatureId(current: readonly string[], id: string): string[] {
  const id2 = id.trim();
  if (!id2) return [...current];
  return normalizeRecentFeatureIds([id2, ...current]);
}

function storage(): Storage | null {
  try {
    if (typeof window === "undefined" || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    // 隐私模式/受限环境访问 localStorage 会抛错：最近访问降级为「本次会话可用」。
    return null;
  }
}

export function readRecentFeatureIds(): string[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(RECENT_FEATURES_STORAGE_KEY);
    if (!raw) return [];
    return normalizeRecentFeatureIds(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** 写入失败（配额/禁用）不抛错：最近访问只是便利功能，不能影响导航。 */
export function writeRecentFeatureIds(ids: readonly string[]): void {
  const store = storage();
  if (!store) return;
  try {
    const normalized = normalizeRecentFeatureIds(ids);
    if (normalized.length === 0) {
      store.removeItem(RECENT_FEATURES_STORAGE_KEY);
      return;
    }
    store.setItem(RECENT_FEATURES_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    /* 忽略写入失败 */
  }
}
