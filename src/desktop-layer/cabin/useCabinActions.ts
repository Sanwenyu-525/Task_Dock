//! 桌面舱动作：场景与专注联动、打开桌面文件 / 待办 / 暂存条目、搜索跳转与快捷指令执行。
//! 不直接渲染，只把现有 IPC 与跨窗导航拼成用户动作。

import { useRef } from "react";
import type { useLocale } from "../../hooks/useLocale";
import type { CabinAgendaTask, DesktopLayerScene, DesktopFiles } from "../../lib/bridge/desktopLayer";
import { desktopLayerOpenInWorkbench } from "../../lib/bridge/desktopLayer";
import { fsOpen } from "../../lib/bridge/files";
import { shelfDelete, shelfOpenItem } from "../../lib/bridge/shelf";
import { toggleTask } from "../../lib/bridge/tasks";
import { navNavigate } from "../../lib/navigation";
import { errorMessage } from "../../lib/errors";
import type { GlobalSearchResult } from "../../lib/globalSearchBridge";
import type { FocusSessionController } from "../useFocusSession";
import { applyTidyPreview, buildTidyPreview } from "../iconSurfaceModel";
import { replaceLayoutZones, layoutTicket, layoutUndoTicket, layoutWriteError } from "../desktopLayoutContract";
import type { CabinData } from "./useCabinData";
import type { CabinRuntime } from "./useCabinRuntime";
import { planSearchOpen } from "./cabinModel";
import type { CommandId } from "./cabinSearchModel";

/** 舱内提示条：可带一个撤销动作与自定义停留时长。 */
export interface CabinToast {
  text: string;
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
}

const TIDY_UNDO_MS = 10_000;

let requestSeq = 0;
function nextRequestId(): number {
  requestSeq = (requestSeq + 1) % 1000;
  return Date.now() * 1000 + requestSeq;
}

interface Options {
  runtime: CabinRuntime;
  data: CabinData;
  focus: FocusSessionController;
  t: ReturnType<typeof useLocale>["t"];
  notify: (toast: CabinToast) => void;
  /** 打开/收起暂存托盘（舱内接线）。 */
  onToggleShelf?: () => void;
  /** 打开桌面便签；未接线时不注册对应指令。 */
  onOpenNote?: () => void;
}

export function useCabinActions({ runtime, data, focus, t, notify, onToggleShelf, onOpenNote }: Options) {
  const latestFiles = useRef(data.files);
  latestFiles.current = data.files;
  async function changeScene(next: DesktopLayerScene) {
    if (next === runtime.scene) return;
    if (next === "focus" && !focus.snapshot?.active) {
      const started = await focus.start();
      if (!started) {
        notify({ text: t("desktopLayer.cabin.focusError") });
        return;
      }
      const ok = await runtime.changeScene("focus");
      if (!ok) {
        notify({ text: t("desktopLayer.cabin.focusError") });
        return;
      }
      // 与原型一致：进入专注模式自动收起桌面舱，只保留桌面层倒计时状态。
      await runtime.close();
      return;
    }
    const ok = await runtime.changeScene(next);
    if (!ok) notify({ text: t("desktopLayer.cabin.sceneError") });
  }

  async function toggleFocus() {
    if (focus.snapshot?.active) {
      const ok = await focus.finish();
      if (!ok) {
        notify({ text: t("desktopLayer.cabin.focusError") });
        return;
      }
      if (runtime.scene === "focus") await runtime.changeScene("daily");
      return;
    }
    const ok = await focus.start();
    if (!ok) {
      notify({ text: t("desktopLayer.cabin.focusError") });
      return;
    }
    await runtime.changeScene("focus");
    // 开始专注后自动收舱（原型行为）。
    await runtime.close();
  }

  async function openPath(path: string) {
    try {
      await fsOpen(path);
      await runtime.close();
    } catch (cause) {
      notify({ text: `${t("desktopLayer.cabin.openError")}：${errorMessage(cause)}` });
    }
  }

  async function openTask(task: CabinAgendaTask) {
    try {
      await desktopLayerOpenInWorkbench(
        {
          tab: "tasks",
          locate: {
            category: "tasks",
            id: task.id,
            kind: "task",
            parentId: null,
            workspaceProjectId: null,
            keyword: task.title,
          },
        },
        nextRequestId(),
      );
      await runtime.close();
    } catch (cause) {
      notify({ text: `${t("desktopLayer.cabin.workbenchError")}：${errorMessage(cause)}` });
    }
  }

  async function toggleTaskDone(task: CabinAgendaTask) {
    try {
      await toggleTask(task.id);
      data.reloadAgenda();
    } catch (cause) {
      notify({ text: `${t("desktopLayer.cabin.openError")}：${errorMessage(cause)}` });
    }
  }

  async function openShelfItem(id: string) {
    try {
      await shelfOpenItem(id);
      await runtime.close();
    } catch (cause) {
      notify({ text: `${t("desktopLayer.cabin.openError")}：${errorMessage(cause)}` });
    }
  }

  async function openFullShelf() {
    try {
      await desktopLayerOpenInWorkbench({ tab: "shelf" }, nextRequestId());
      await runtime.close();
    } catch (cause) {
      notify({ text: `${t("desktopLayer.cabin.workbenchError")}：${errorMessage(cause)}` });
    }
  }

  async function openWorkbenchTasks() {
    try {
      await desktopLayerOpenInWorkbench({ tab: "tasks" }, nextRequestId());
      await runtime.close();
    } catch (cause) {
      notify({ text: `${t("desktopLayer.cabin.workbenchError")}：${errorMessage(cause)}` });
    }
  }

  /** 用操作接口返回的 DesktopFiles 替换当前视图；失败由调用方提示。 */
  function refreshFiles(fresh: DesktopFiles, origin: DesktopFiles) {
    if (fresh.layout_revisions !== undefined || origin.layout_revisions !== undefined) data.applyFiles(fresh, origin);
    else data.applyFiles(fresh);
  }

  /** 一键整理：只写分区归类 override，不移动磁盘文件；无可整理项时如实提示。 */
  async function runTidy() {
    const files = data.files;
    try {
      const ticket = layoutTicket(files, "zone_overrides");
      const preview = buildTidyPreview(files);
      if (!preview || preview.entries.length === 0) {
        notify({ text: t("desktopLayer.search.tidyEmpty") });
        return;
      }
      const previous = { ...(files?.zone_overrides ?? {}) };
      const next = applyTidyPreview(previous, preview);
      const fresh = await replaceLayoutZones(next, ticket);
      refreshFiles(fresh, files!);
      const undo = layoutUndoTicket(ticket, fresh, "zone_overrides");
      const text = t("desktopLayer.search.tidyApplied", { count: preview.entries.length });
      let consumed = false;
      notify(undo ? {
        text, actionLabel: t("desktopLayer.search.tidyUndo"),
        onAction: () => {
          if (consumed) return;
          consumed = true;
          void Promise.resolve().then(() => {
            layoutTicket(latestFiles.current, "zone_overrides");
            return replaceLayoutZones(previous, undo);
          })
            .then((restored) => { refreshFiles(restored, fresh); notify({ text: t("desktopLayer.search.tidyUndone") }); })
            .catch((cause) => {
              data.reloadFiles();
              notify({ text: t("desktopLayer.search.tidyFailed", { reason: layoutWriteError(cause, t) }) });
            });
        },
        durationMs: TIDY_UNDO_MS,
      } : { text: text + " · " + t("desktopLayer.layout.undoUnavailable") });
    } catch (cause) {
      data.reloadFiles();
      notify({ text: t("desktopLayer.search.tidyFailed", { reason: layoutWriteError(cause, t) }) });
    }
  }

  /** 快捷指令分发：按指令 ID 调到既有舱内动作或跨窗导航。 */
  async function runCommand(id: CommandId) {
    switch (id) {
      case "focus-toggle":
        await toggleFocus();
        break;
      case "scene-coding":
        await changeScene("coding");
        break;
      case "scene-writing":
        await changeScene("writing");
        break;
      case "scene-daily":
        await changeScene("daily");
        break;
      case "tidy":
        await runTidy();
        break;
      case "open-tray":
        onToggleShelf?.();
        break;
      case "open-workbench-shelf":
        await openFullShelf();
        break;
      case "open-workbench-tasks":
        await openWorkbenchTasks();
        break;
      case "open-note":
        onOpenNote?.();
        break;
    }
  }

  async function chooseResult(item: GlobalSearchResult, keyword: string) {
    const plan = planSearchOpen(item, keyword);
    if (plan.kind === "unsupported") {
      notify({ text: t("desktopLayer.cabin.unknownResult") });
      return;
    }
    try {
      if (plan.kind === "app") {
        const result = await navNavigate(plan.targetId, { action: "focus_or_launch" });
        if (!result.success) throw new Error(result.reason || "目标不可用");
      } else {
        await desktopLayerOpenInWorkbench(plan.target, nextRequestId());
      }
      await runtime.close();
    } catch (cause) {
      const prefix = plan.kind === "app" ? t("desktopLayer.cabin.openError") : t("desktopLayer.cabin.workbenchError");
      notify({ text: `${prefix}：${errorMessage(cause)}` });
    }
  }

  /** 从舱内暂存托盘移出条目：受收藏 / 置顶保护的条目如实提示，不静默失败。 */
  async function removeShelfItem(id: string) {
    try {
      const report = await shelfDelete([id], false);
      if (report.deleted <= 0) {
        notify({
          text:
            report.skipped > 0
              ? t("desktopLayer.cabin.trayRemoveProtected")
              : t("desktopLayer.cabin.trayRemoveFailed"),
        });
        return;
      }
      data.reloadShelf();
      notify({ text: t("desktopLayer.cabin.trayRemoved") });
    } catch (cause) {
      notify({ text: `${t("desktopLayer.cabin.trayRemoveFailed")}：${errorMessage(cause)}` });
    }
  }

  return {
    changeScene,
    toggleFocus,
    openPath,
    openTask,
    toggleTaskDone,
    openShelfItem,
    removeShelfItem,
    openFullShelf,
    openWorkbenchTasks,
    runTidy,
    runCommand,
    chooseResult,
  };
}
