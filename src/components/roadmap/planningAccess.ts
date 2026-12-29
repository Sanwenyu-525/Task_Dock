import { usePlanningStore } from "../../store/usePlanningStore";
import { useOptionalProjectContext } from "../../workbench/ProjectContext";

/** 查看非当前计划不意味着归档；仅实际计划或项目的归档状态限制内容写入。 */
export function usePlanningReadOnly(): boolean {
  const activePlan = usePlanningStore((state) => state.plans.find(plan => plan.id === state.activePlanId));
  const project = useOptionalProjectContext()?.selectedProject;
  return Boolean(activePlan?.archived || project?.status === "archived");
}
