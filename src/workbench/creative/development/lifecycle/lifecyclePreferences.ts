import type { LifecycleFilters } from "./LifecycleViews";

export const DEFAULT_FILTERS: LifecycleFilters = {
  planScope: "project", query: "", type: "all", status: "all", priority: "all",
};

export function readViewFilters(key: string, fallback: LifecycleFilters): LifecycleFilters {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null") as Partial<LifecycleFilters> | null;
    if (!value || !["project", "current", "history"].includes(value.planScope ?? "")
      || !["all", "requirement", "bug", "feature", "task", "collab_plan", "triage"].includes(value.type ?? "")
      || typeof value.query !== "string" || [...value.query].length > 500
      || ![value.status, value.priority].every(filter => typeof filter === "string" && filter.length <= 100
        && (filter === "all" || /^(issue|feature|task|collab_plan):.+$/.test(filter)))) return fallback;
    return {
      planScope: value.planScope!, type: value.type!, query: value.query, status: value.status!, priority: value.priority!,
      planningProjectId: value.planScope === "history" && typeof value.planningProjectId === "string" ? value.planningProjectId : undefined,
    };
  } catch { return fallback; }
}

export function saveViewPreference(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* 本地存储不可用时仍可操作。 */ }
}

/** 滚动值只与产生它的筛选匹配，避免新搜索跳到旧结果的位置。 */
export function restoreViewScroll(element: HTMLElement, key: string, filterKey: string) {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? "null");
    if (saved?.filterKey === filterKey && Number.isFinite(saved.top) && Number.isFinite(saved.left)) {
      element.scrollTop = saved.top;
      element.scrollLeft = saved.left;
    }
  } catch { /* 失效的本地偏好回到默认位置。 */ }
  let position = { left: element.scrollLeft, top: element.scrollTop };
  const capture = () => { position = { left: element.scrollLeft, top: element.scrollTop }; };
  const save = () => saveViewPreference(key, JSON.stringify({ ...position, filterKey }));
  element.addEventListener("scroll", capture, { passive: true });
  window.addEventListener("pagehide", save);
  return () => {
    element.removeEventListener("scroll", capture);
    window.removeEventListener("pagehide", save);
    save();
  };
}
