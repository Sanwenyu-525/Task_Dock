//! 胶囊的完整功能统一进入工作台；动作级意图随跨窗导航提交，取消时不残留。

import { type Task, type WorkbenchNavTarget } from "../../lib/bridge";
import { openWorkbench, type WorkbenchNavOutcome } from "../../lib/workbenchNav";
import type { WorkbenchRoute } from "../../lib/workbenchLayout";
import { useUiStore, type Tab } from "../../store/useUiStore";
import { isWorkbenchHost } from "../../lib/windowHost";

/** 旧调用名兼容：全部完整页面统一由工作台承载。 */
export type OpenFullAppResult = "workbench-rerouted";

export function openFullApp(tab: Tab, after?: () => void): OpenFullAppResult {
  void withWorkbenchToast(openWorkbenchPage(tab)).then(async (outcome) => {
    const final = outcome.pending ? await outcome.settled : outcome;
    if (final.ok) after?.();
  });
  return "workbench-rerouted";
}

/**
 * 打开完整工作台指定页面：**完整功能的唯一入口**（三层形态收敛）。
 *
 * 走 `workbenchNav.openWorkbench` 真实导航事务（唤醒/聚焦唯一 workspace 窗口、
 * 工作台草稿门禁、真实回执）；failed 时由调用方或 toast 呈现原因，不伪造成功。
 * `projectId` 仅工作台支持的项目路由使用；fire-and-forget 场景请套
 * `withWorkbenchToast` 或改用 `openWorkbenchPageWithToast`。
 */
export function openWorkbenchPage(tab: WorkbenchRoute, projectId?: string | null): Promise<WorkbenchNavOutcome> {
  return openWorkbench({ tab, projectId: projectId ?? null });
}

/**
 * 导航失败统一反馈：把真实失败原因 toast 出来（成功/pending 不打扰——pending
 * 时工作台内已弹出确认条，用户可见）。所有 fire-and-forget 的工作台导航
 * 必须经此包装，「请求已发出」不等于导航成功。
 */
export function withWorkbenchToast(nav: Promise<WorkbenchNavOutcome>): Promise<WorkbenchNavOutcome> {
  return nav.then((outcome) => {
    if (outcome.status === "failed") {
      useUiStore.getState().showToast(outcome.error ?? "打开完整工作台失败", { kind: "error" });
    }
    return outcome;
  });
}

/**
 * 直达工作台页面并把**真实失败原因** toast 出来：微件转发、openFullApp 改道等
 * fire-and-forget 场景共用，保证「请求失败」不静默（成功/pending 不打扰）。
 */
export function openWorkbenchPageWithToast(tab: WorkbenchRoute, projectId?: string | null): Promise<WorkbenchNavOutcome> {
  return withWorkbenchToast(openWorkbenchPage(tab, projectId));
}

/**
 * 微件 open-panel 等任意标签转发：快捷页就地打开（主窗实时面板），完整功能页
 * 直达工作台并携带失败 toast——不允许把工作台路由塞进 openFullApp 的改道分支
 * 后谎报「已切页」。
 */
export function openPanelOrWorkbench(tab: Tab): void {
  void openWorkbenchPageWithToast(tab);
}

/**
 * 打开完整窗口任务页并打开指定任务的编辑器：**一次导航事务**。
 *
 * 编辑意图放在 `after` 里，只随导航成功（含用户确认放弃草稿后的强制导航）
 * 执行一次；草稿待确认时由 `pendingTab` 携带，取消或保存中拦截时既不切页、
 * 也不打开编辑器，更不会留下「之后突然弹层」的残留意图。
 *
 * 禁止在调用方拆成 `openEditor(task)` + `openFullApp("tasks")` 两次导航：
 * 第二次 setTab 会覆盖 pendingTab.after（编辑意图丢失），保存中则两次都被拒绝。
 */
export function openTaskEditor(task?: Task): OpenFullAppResult {
  void withWorkbenchToast(openWorkbench({ tab: "tasks", sub: task ? "edit-task" : "new-task", taskId: task?.id }));
  return "workbench-rerouted";
}

/** 有明确跨窗意图的入口；工作台内由同一个协议消费者在导航提交后执行。 */
export function openWorkbenchTarget(target: WorkbenchNavTarget): Promise<WorkbenchNavOutcome> {
  return withWorkbenchToast(openWorkbench(target));
}

export function openShelfItem(id: string, kind: string): void {
  void openWorkbenchTarget({ tab: "shelf", objectId: id, sub: `locate:${kind}` });
}

/** 微件本地模式在工作台使用当前编辑器；主窗转发跨窗导航。 */
export function openFullTaskEditor(task?: Task): void {
  if (isWorkbenchHost()) useUiStore.getState().openEditor(task);
  else openTaskEditor(task);
}

/**
 * 打开「添加应用」：直达唯一工作台的应用管理页**并自动展开添加弹层**。
 *
 * 动作级意图经跨窗协议 objectId="add" 下发：工作台外壳在真实导航成功（含
 * 草稿确认后的强制切换）之后才写入本窗口一次性意图 `appsAddRequest`，
 * AppsPanel 消费 token 打开添加弹层——导航失败/取消时意图不产生，草稿确认
 * 取消时不执行添加，重复投递只消费一次（token 语义 + 单弹层状态）。
 */
export function openAppsAdd(): Promise<WorkbenchNavOutcome> {
  return openWorkbench({ tab: "apps", objectId: "add" });
}

/** 打开唯一工作台的应用管理页（管理已有快捷应用）。 */
export function openAppsManager(): Promise<WorkbenchNavOutcome> {
  return openWorkbenchPage("apps");
}

/**
 * 直达工作台开发视图并精确定位任务：taskId 经协议 focusTask（列表未命中时按
 * ID 读取真实任务，失败明确回执失败），不是「打开页面就算定位成功」。
 */
export function openWorkbenchTaskFocus(taskId: string): Promise<WorkbenchNavOutcome> {
  return openWorkbench({ tab: "workbench", taskId });
}

/**
 * 打开唯一工作台的项目管理并提交计划/功能定位：**一次导航事务**。
 *
 * `featureId` 经跨窗协议 objectId 下发（形态收敛 P2 补全）：工作台外壳校验
 * 「roadmap 必须携带 projectId」后写入工作台窗口的一次性意图，由
 * PlanningWorkspace 消费 token 完成精确定位；projectId 必须是项目根 ID，
 * planId 是独立的计划 ID，经 sub 传递，不能把计划 ID 当作项目根。
 * 目标项目/计划/功能可能已被删除——
 * 由工作台按「尽力定位 + 明确反馈」兜底，不在导航前预改规划 store 状态。
 * 里程碑级聚焦协议暂不支持（objectId 单值无法区分两类对象），不在此传。
 */
export function openRoadmapFocus(target: {
  projectId: string;
  planId?: string;
  featureId?: string;
}): Promise<WorkbenchNavOutcome> {
  return openWorkbench({
    tab: "roadmap",
    projectId: target.projectId,
    objectId: target.featureId ?? null,
    ...(target.planId ? { sub: `plan:${target.planId}` } : {}),
  });
}

/**
 * 打开唯一工作台的诊断中心并定位到指定操作链：objectId 经跨窗协议下发，
 * 由工作台窗口的 DiagnosticsCenterPanel 消费一次性意图（token 语义）。
 */
export function openDiagnosticsOperation(operationId: string): Promise<WorkbenchNavOutcome> {
  return openWorkbench({ tab: "diagnostics", objectId: operationId });
}
