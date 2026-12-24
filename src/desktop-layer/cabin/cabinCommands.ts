//! 桌面舱快捷指令定义：按专注状态/场景/可选便签能力组装可执行指令列表。
//! 只负责定义与匹配字段；执行由 useCabinActions.runCommand 按 ID 分发。

import type { useLocale } from "../../hooks/useLocale";
import type { DesktopLayerScene } from "../../lib/bridge/desktopLayer";
import type { CommandRow, CommandId } from "./cabinSearchModel";

export interface CabinCommandContext {
  t: ReturnType<typeof useLocale>["t"];
  /** 当前是否有进行中的专注会话。 */
  focusActive: boolean;
  /** 桌面层当前场景。 */
  scene: DesktopLayerScene;
  /** 便签打开回调；未提供时不注册便签指令（模块 D 接线）。 */
  openNote?: () => void;
}

type T = ReturnType<typeof useLocale>["t"];

function command(
  t: T,
  id: CommandId,
  labelKey: Parameters<T>[0],
  descKey: Parameters<T>[0],
  hintKey: Parameters<T>[0],
  aliases: string[],
): CommandRow {
  return {
    kind: "command",
    id,
    label: t(labelKey),
    desc: t(descKey),
    hint: t(hintKey),
    aliases,
  };
}

/** 组装当前可用的快捷指令；便签指令仅在 openNote 存在时注册。 */
export function buildCommands(ctx: CabinCommandContext): CommandRow[] {
  const { t, focusActive, openNote } = ctx;
  const commands: CommandRow[] = [
    command(
      t,
      "focus-toggle",
      focusActive ? "desktopLayer.search.cmdFocusEnd" : "desktopLayer.search.cmdFocusStart",
      "desktopLayer.search.cmdFocusDesc",
      "desktopLayer.search.cmdFocusHint",
      ["专注", "番茄", "沉浸", "focus", "timer", "pomodoro"],
    ),
    command(
      t,
      "scene-coding",
      "desktopLayer.search.cmdSceneCoding",
      "desktopLayer.search.cmdSceneDesc",
      "desktopLayer.search.cmdSceneHint",
      ["编码", "代码", "开发", "coding", "dev", "code"],
    ),
    command(
      t,
      "scene-writing",
      "desktopLayer.search.cmdSceneWriting",
      "desktopLayer.search.cmdSceneDesc",
      "desktopLayer.search.cmdSceneHint",
      ["写作", "写稿", "writing", "write", "draft"],
    ),
    command(
      t,
      "scene-daily",
      "desktopLayer.search.cmdSceneDaily",
      "desktopLayer.search.cmdSceneDesc",
      "desktopLayer.search.cmdSceneHint",
      ["日常", "默认", "daily", "home", "relax"],
    ),
    command(
      t,
      "tidy",
      "desktopLayer.search.cmdTidy",
      "desktopLayer.search.cmdTidyDesc",
      "desktopLayer.search.cmdTidyHint",
      ["整理", "清理", "收纳", "tidy", "clean", "organize"],
    ),
    command(
      t,
      "open-tray",
      "desktopLayer.search.cmdOpenTray",
      "desktopLayer.search.cmdOpenTrayDesc",
      "desktopLayer.search.cmdOpenTrayHint",
      ["暂存", "托盘", "shelf", "tray"],
    ),
    command(
      t,
      "open-workbench-shelf",
      "desktopLayer.search.cmdOpenWorkbenchShelf",
      "desktopLayer.search.cmdOpenWorkbenchShelfDesc",
      "desktopLayer.search.cmdWorkbenchHint",
      ["工作台", "暂存架", "workbench", "shelf"],
    ),
    command(
      t,
      "open-workbench-tasks",
      "desktopLayer.search.cmdOpenWorkbenchTasks",
      "desktopLayer.search.cmdOpenWorkbenchTasksDesc",
      "desktopLayer.search.cmdWorkbenchHint",
      ["任务", "待办", "tasks", "todo"],
    ),
  ];

  if (openNote) {
    commands.push(
      command(
        t,
        "open-note",
        "desktopLayer.search.cmdOpenNote",
        "desktopLayer.search.cmdOpenNoteDesc",
        "desktopLayer.search.cmdOpenNoteHint",
        ["便签", "note", "memo", "sticky"],
      ),
    );
  }

  return commands;
}
