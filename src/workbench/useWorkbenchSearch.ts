import { useEffect, useRef } from "react";
import { errorMessage } from "../lib/errors";
import {
  navigateFromSearch, registerPlanningSearchNavigation, resolvePlanningSearchTarget,
} from "../services/globalSearchNavigation";
import { useGlobalSearchStore } from "../store/useGlobalSearchStore";
import { useUiStore } from "../store/useUiStore";
import type { ProjectContextValue } from "./ProjectContext";

type ProjectSelection = Pick<ProjectContextValue, "projectId" | "projects" | "refreshProjects" | "selectProject">;

interface PlanningShell {
  scope: { id: string; name: string } | null;
  taskNavigationSeq: { current: number };
  projectIntentSeq: { current: number };
  workspaceLeaveGuardRef: { current: (() => Promise<boolean>) | null };
  atHome: boolean;
  setAtHome: (value: boolean) => void;
}

/** 项目选择必须由壳持有。只给已经过门禁且仍有效的目标投递一次规划深链。 */
export function useWorkbenchSearch(
  project: ProjectSelection,
  { scope, taskNavigationSeq, projectIntentSeq, workspaceLeaveGuardRef, atHome, setAtHome }: PlanningShell,
) {
  // 按钮和快捷键共用同一搜索范围。退出沉浸态时重置为全局搜索。
  const scopeId = scope?.id ?? null;
  const scopeName = scope?.name ?? null;
  useEffect(() => {
    useGlobalSearchStore.getState().setScopeProject(scopeId, scopeName);
  }, [scopeId, scopeName]);

  const latest = useRef({ project, atHome });
  latest.current = { project, atHome };
  useEffect(() => {
    let disposed = false;
    const unregister = registerPlanningSearchNavigation(async (target) => {
      const ui = useUiStore.getState();
      if (ui.pendingTab) ui.cancelPendingTab();
      const seq = ++taskNavigationSeq.current;
      let intent = projectIntentSeq.current;
      const { project: context, atHome: fromHome } = latest.current;
      const current = () => !disposed && seq === taskNavigationSeq.current && intent === projectIntentSeq.current
        && !useGlobalSearchStore.getState().open && !useUiStore.getState().pendingTab;
      try {
        const focus = await resolvePlanningSearchTarget(target);
        if (!current() || useUiStore.getState().tab !== ui.tab) return;
        const exists = (row: { id: string }) => row.id === focus.projectId;
        if (!context.projects.some(exists)) {
          const rows = await context.refreshProjects();
          if (!current() || useUiStore.getState().tab !== ui.tab) return;
          if (!rows.some(exists)) throw new Error("目标项目不可用，无法定位");
        }

        const enter = async () => {
          if (!current()) return;
          try {
            // 同项目 selectProject 会直接返回 true，仍需让原模块有机会保存或拒绝离开。
            const switching = context.projectId === focus.projectId
              ? workspaceLeaveGuardRef.current?.() ?? true
              : context.selectProject(focus.projectId);
            intent = projectIntentSeq.current;
            const accepted = await switching;
            if (!current() || useUiStore.getState().tab !== "workspace") return;
            if (accepted) {
              setAtHome(false);
              ui.requestRoadmapFocus(focus);
              return;
            }
          } catch (error) {
            if (!current() || useUiStore.getState().tab !== "workspace") return;
            ui.showToast(`切换项目失败：${errorMessage(error)}`, { kind: "error" });
          }
          // 未确认模块离开或项目选择失败，不让工作空间覆盖原入口。
          if (fromHome) setAtHome(true);
          else ui.setTab(ui.tab);
        };
        navigateFromSearch("workspace", () => void enter());
      } catch (error) {
        if (current() && useUiStore.getState().tab === ui.tab) {
          ui.showToast(`无法打开规划：${errorMessage(error)}`, { kind: "error" });
        }
      }
    });
    return () => { disposed = true; unregister(); };
  }, [projectIntentSeq, taskNavigationSeq, workspaceLeaveGuardRef, setAtHome]);
}
