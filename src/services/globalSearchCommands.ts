//! 搜索命令的动态来源与执行。候选选择和二次确认由搜索弹窗持有。
import { t } from "../i18n";
import { fetchTask, type PhraseResolution, type PhraseTaskCandidate } from "../lib/bridge";
import { priorityLabelKey } from "../lib/commandPhrases";
import {
  buildScenarioCommands,
  buildStaticCommands,
  buildWorkflowCommands,
  visibleCommands,
  type CommandAction,
} from "../lib/commandRegistry";
import { errorMessage } from "../lib/errors";
import { formatDue } from "../lib/format";
import { requestSettingsSectionReveal } from "../lib/settingsSections";
import { useScenarioStore } from "../store/useScenarioStore";
import { useTasksStore } from "../store/useTasksStore";
import { useUiStore } from "../store/useUiStore";
import { useWorkflowsStore } from "../store/useWorkflowsStore";
import { navigateFromSearch } from "./globalSearchNavigation";

export function commandsForQuery(query: string) {
  return visibleCommands([
    ...buildStaticCommands(),
    ...buildScenarioCommands(useScenarioStore.getState().summaries),
    ...buildWorkflowCommands(useWorkflowsStore.getState().workflows),
  ], query, t);
}

export function hydrateCommandSources(refresh: () => void) {
  const scenario = useScenarioStore.getState();
  const workflows = useWorkflowsStore.getState();
  const loads: Promise<unknown>[] = [];
  if (!scenario.loaded && !scenario.loading) loads.push(scenario.load());
  if (workflows.workflows === null && !workflows.workflowsLoading) loads.push(workflows.loadWorkflows());
  // 数据源独立加载，任一失败仍可用静态命令和另一个来源。
  if (loads.length > 0) void Promise.allSettled(loads).then(refresh);
}

async function runWorkflow(id: string, name: string) {
  const { showToast } = useUiStore.getState();
  try {
    await useWorkflowsStore.getState().runWorkflow(id);
    showToast(t("commandPalette.workflowStarted", { name }), { kind: "success" });
  } catch (error) {
    showToast(t("commandPalette.workflowStartFailed", { name, error: errorMessage(error) }), { kind: "error" });
  }
}

function scenarioBusy() {
  if (useScenarioStore.getState().enteringId === null) return false;
  useUiStore.getState().showToast(t("commandPalette.scenarioBusy"), { kind: "warning" });
  return true;
}

async function enterScenario(id: string, name: string) {
  // 等待用户确认草稿期间，其他入口可能已占用场景执行槽。
  if (scenarioBusy()) return;
  const { showToast } = useUiStore.getState();
  showToast(t("commandPalette.scenarioEntering", { name }), { kind: "info" });
  try {
    const result = await useScenarioStore.getState().enter(id);
    if (!result) return;
    const ok = result.items.filter((item) => item.status === "ok").length;
    const bad = result.items.length - ok;
    showToast(t("commandPalette.scenarioDone", { name, ok, bad }), { kind: bad > 0 ? "warning" : "success" });
  } catch (error) {
    showToast(t("commandPalette.scenarioEnterFailed", { name, error: errorMessage(error) }), { kind: "error" });
  }
}

export function executeSearchCommand(action: CommandAction) {
  switch (action.kind) {
    case "open-tab":
      return navigateFromSearch(action.tab);
    case "quick-add":
    case "reminder-draft":
      return navigateFromSearch("tasks", () => useUiStore.getState().bumpQuickAdd());
    case "open-settings-section":
      return navigateFromSearch("settings", () => requestSettingsSectionReveal(action.sectionId));
    case "run-workflow":
      return navigateFromSearch("workflows", () => void runWorkflow(action.workflowId, action.name));
    case "open-scenario":
      if (scenarioBusy()) return;
      return navigateFromSearch("workflows", () => void enterScenario(action.scenarioId, action.name));
  }
}

type WriteIntent = Exclude<PhraseResolution, { kind: "query" }>;

/** 仅在用户二次确认后提交。失败或候选已变化时保留弹窗和具体原因。 */
export async function executePhraseWrite(phrase: WriteIntent, candidate: PhraseTaskCandidate) {
  const { showToast } = useUiStore.getState();
  const { id, title } = candidate;
  const due = phrase.kind === "reschedule" ? phrase.dueAt : null;
  const priority = phrase.kind === "priority" ? phrase.priority : null;
  if (phrase.kind !== "complete" && !due && priority == null) return { ok: false, notice: null };
  try {
    const task = await fetchTask(id);
    let message: string;
    if (phrase.kind === "complete") {
      // toggle 会翻转状态，已完成的任务不能在这里重新打开。
      if (task.status !== "pending") {
        const notice = t("commandPhrases.notice.alreadyCompleted", { title });
        showToast(notice, { kind: "warning" });
        return { ok: false, notice };
      }
      await useTasksStore.getState().toggle(id);
      message = t("commandPhrases.notice.completed", { title });
    } else {
      // update_task 整字段写入标题和描述，其他字段只提交需要修改的那一项。
      await useTasksStore.getState().update(id, {
        title: task.title, description: task.description,
        ...(priority == null ? { due_at: due } : { priority }),
      });
      message = priority == null
        ? t("commandPhrases.notice.rescheduled", { title, due: formatDue(due) })
        : t("commandPhrases.notice.priorityChanged", { title, priority: t(priorityLabelKey(priority)) });
    }
    showToast(message, { kind: "success" });
    return { ok: true, notice: null };
  } catch (error) {
    const notice = t("commandPhrases.notice.executeFailed", { error: errorMessage(error) });
    showToast(notice, { kind: "error" });
    return { ok: false, notice };
  }
}
