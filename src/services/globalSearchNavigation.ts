//! 搜索和句式查询共用的目标分发。切页后的定位只在草稿门禁放行时投递。
import { planningListProjects, type PhraseQueryItem } from "../lib/bridge";
import { errorMessage } from "../lib/errors";
import type { GlobalSearchResult } from "../lib/globalSearchBridge";
import { navNavigate } from "../lib/navigation";
import { useUiStore, type AgentFocusTarget, type Tab } from "../store/useUiStore";

export interface SearchLocateTarget {
  category: string;
  id: string;
  kind: string;
  /** 轮次的会话、快照的任务或功能所在计划。 */
  parentId: string | null;
  /** 规划对象的项目根，不能由计划 ID 推断（ADR-0010）。 */
  workspaceProjectId?: string | null;
  keyword: string;
}

type Locate = (target: SearchLocateTarget) => void;

// 工作台独占项目选择和模块离开守卫。搜索弹窗在项目 Context 外，Agent 链接也从同一入口分发。
let planningNavigation: Locate | undefined;

export function registerPlanningSearchNavigation(navigate: Locate) {
  planningNavigation = navigate;
  return () => {
    if (planningNavigation === navigate) planningNavigation = undefined;
  };
}

export async function resolvePlanningSearchTarget(target: SearchLocateTarget) {
  const { kind, id } = target;
  const planId = kind === "project" ? id : target.parentId;
  if (!planId || !id || !["project", "feature", "milestone"].includes(kind)) {
    throw new Error("规划目标信息不完整，无法定位");
  }
  // 和规划编辑器采用同一可用计划列表，旧链接只凭计划 ID 反查，绝不拿它当项目根。
  const plan = (await planningListProjects(true)).find((item) => item.id === planId);
  if (!plan) throw new Error("目标不在可用计划列表中，可能已删除或未激活");
  const projectId = plan.workspace_project_id?.trim();
  if (!projectId) throw new Error("该计划未关联项目（旧数据），无法定位");
  if (target.workspaceProjectId && target.workspaceProjectId !== projectId) {
    throw new Error("目标计划不属于该项目，已取消定位");
  }
  return {
    projectId, planId, featureId: kind === "feature" ? id : undefined,
    milestoneId: kind === "milestone" ? id : undefined, revealProjectManagement: true,
  };
}

export function navigateFromSearch(tab: Tab, after?: () => void) {
  const ui = useUiStore.getState();
  // 与工作台的路由切换一致，先给上一个待决事务回传取消结果。
  if (ui.pendingTab) ui.cancelPendingTab();
  // 收集箱和笔记共用 inbox。setTab 会重置子页，同一 Tab 改子页也需触发门禁。
  const changeSub = (tab === "inbox" || tab === "shelf") && ui.tab === tab && ui.collectionSub !== tab;
  ui.setTab(tab, { after: after ?? (changeSub ? () => {} : undefined) });
}

const locateTabs = new Map<string, Tab>([
  ["tasks", "tasks"], ["workspace", "tasks"], ["clipboard", "clipboard"],
  ["capture", "inbox"], ["notes", "inbox"], ["shelf", "shelf"],
  ["components", "component-library"],
  ["life", "life"], ["planning", "roadmap"], ["knowledge", "capability"],
]);

/** 搜索分类 → 对应工作台页面；不支持的分类返回 null（胶囊跨窗定位共用这一份映射）。 */
export function searchResultTab(category: string): Tab | null {
  return locateTabs.get(category) ?? null;
}

/** 返回分类是否有对应页面，只有 after 回调能确认切页成功。 */
export function navigateToSearchTarget(target: SearchLocateTarget, locate: Locate): boolean {
  if (target.category === "planning" && planningNavigation) {
    planningNavigation(target);
    return true;
  }
  const tab = locateTabs.get(target.category);
  if (!tab) return false;
  navigateFromSearch(tab, () => {
    // setTab("inbox") 会重置子页，切页后再选中笔记。
    if (target.category === "notes") useUiStore.getState().setCollectionSub("notes");
    locate(target);
  });
  return true;
}

function navigateToAgent(focus: Omit<AgentFocusTarget, "token"> | null) {
  navigateFromSearch("agents", focus ? () => useUiStore.getState().focusAgent(focus) : undefined);
}

export function navigateToPhraseItem(item: PhraseQueryItem, locate: Locate) {
  if (item.kind === "agent") {
    const agent = item.agent;
    navigateToAgent(agent && { sourceId: agent.sourceId, sessionId: agent.sessionId, refId: agent.runId });
    return;
  }
  // 句式整句通常不是标题子串，定位任务时按候选标题过滤。
  navigateToSearchTarget({
    category: "tasks", id: item.id, kind: "task", parentId: null, keyword: item.title,
  }, locate);
}

async function launchApp(id: string, showNotice: (message: string) => boolean) {
  try {
    const result = await navNavigate(id, { action: "focus_or_launch" });
    if (result.success) return;
    throw new Error(result.reason || "目标不可用");
  } catch (error) {
    const message = `启动失败：${errorMessage(error).slice(0, 140)}`;
    // 用户已开始下一次搜索时保留其输入和提示，启动失败仍需反馈。
    if (!showNotice(message)) useUiStore.getState().showToast(message, { kind: "error" });
  }
}

export function navigateToSearchResult(
  item: GlobalSearchResult,
  keyword: string,
  locate: Locate,
  showNotice: (message: string) => boolean,
) {
  const id = item.target_id ?? item.id;
  if (item.category === "apps" || item.category === "websites") {
    void launchApp(id, showNotice);
  } else if (item.category === "agents") {
    navigateToAgent(item.parent_id && id ? {
      sourceId: item.parent_id, sessionId: id, refId: item.kind === "run" ? item.id : null,
    } : null);
  } else if (!navigateToSearchTarget({
    category: item.category, id, kind: item.kind, parentId: item.parent_id,
    workspaceProjectId: item.workspace_project_id ?? null, keyword,
  }, locate)) {
    showNotice("该结果类型暂不支持跳转");
  }
}
