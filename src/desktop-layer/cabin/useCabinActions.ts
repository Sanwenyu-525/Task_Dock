//! 桌面舱动作：场景与专注联动、打开桌面文件 / 待办 / 暂存条目、搜索跳转。
//! 不直接渲染，只把现有 IPC 与跨窗导航拼成用户动作。

import type { useLocale } from "../../hooks/useLocale";
import type { CabinAgendaTask, DesktopLayerScene } from "../../lib/bridge/desktopLayer";
import { desktopLayerOpenInWorkbench } from "../../lib/bridge/desktopLayer";
import { fsOpen } from "../../lib/bridge/files";
import { shelfOpenItem } from "../../lib/bridge/shelf";
import { toggleTask } from "../../lib/bridge/tasks";
import { navNavigate } from "../../lib/navigation";
import { errorMessage } from "../../lib/errors";
import type { GlobalSearchResult } from "../../lib/globalSearchBridge";
import type { FocusSessionController } from "../useFocusSession";
import type { CabinData } from "./useCabinData";
import type { CabinRuntime } from "./useCabinRuntime";
import { planSearchOpen } from "./cabinModel";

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
  notify: (message: string) => void;
}

export function useCabinActions({ runtime, data, focus, t, notify }: Options) {
  async function changeScene(next: DesktopLayerScene) {
    if (next === runtime.scene) return;
    if (next === "focus" && !focus.snapshot?.active) {
      const started = await focus.start();
      if (!started) {
        notify(t("desktopLayer.cabin.focusError"));
        return;
      }
      const ok = await runtime.changeScene("focus");
      if (!ok) notify(t("desktopLayer.cabin.focusError"));
      return;
    }
    const ok = await runtime.changeScene(next);
    if (!ok) notify(t("desktopLayer.cabin.sceneError"));
  }

  async function toggleFocus() {
    if (focus.snapshot?.active) {
      const ok = await focus.finish();
      if (!ok) {
        notify(t("desktopLayer.cabin.focusError"));
        return;
      }
      if (runtime.scene === "focus") await runtime.changeScene("daily");
      return;
    }
    const ok = await focus.start();
    if (!ok) {
      notify(t("desktopLayer.cabin.focusError"));
      return;
    }
    await runtime.changeScene("focus");
  }

  async function openPath(path: string) {
    try {
      await fsOpen(path);
      await runtime.close();
    } catch (cause) {
      notify(`${t("desktopLayer.cabin.openError")}：${errorMessage(cause)}`);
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
      notify(`${t("desktopLayer.cabin.workbenchError")}：${errorMessage(cause)}`);
    }
  }

  async function toggleTaskDone(task: CabinAgendaTask) {
    try {
      await toggleTask(task.id);
      data.reloadAgenda();
    } catch (cause) {
      notify(`${t("desktopLayer.cabin.openError")}：${errorMessage(cause)}`);
    }
  }

  async function openShelfItem(id: string) {
    try {
      await shelfOpenItem(id);
      await runtime.close();
    } catch (cause) {
      notify(`${t("desktopLayer.cabin.openError")}：${errorMessage(cause)}`);
    }
  }

  async function openFullShelf() {
    try {
      await desktopLayerOpenInWorkbench({ tab: "shelf" }, nextRequestId());
      await runtime.close();
    } catch (cause) {
      notify(`${t("desktopLayer.cabin.workbenchError")}：${errorMessage(cause)}`);
    }
  }

  async function chooseResult(item: GlobalSearchResult, keyword: string) {
    const plan = planSearchOpen(item, keyword);
    if (plan.kind === "unsupported") {
      notify(t("desktopLayer.cabin.unknownResult"));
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
      notify(`${prefix}：${errorMessage(cause)}`);
    }
  }

  return { changeScene, toggleFocus, openPath, openTask, toggleTaskDone, openShelfItem, openFullShelf, chooseResult };
}