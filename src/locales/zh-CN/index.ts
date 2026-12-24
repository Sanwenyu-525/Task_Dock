//! 简体中文文案（默认语言，也是所有缺失键的最终兜底）。
//!
//! 约定：
//! - 键名 `区域.语义`，同一区域集中在对应功能域文件，由此入口统一导出；
//! - 参数用 `{name}`，由 `translate()` 统一插值；
//! - 复数变体为 `键_one` / `键_other`，由 Intl.PluralRules 选择（中文两者通常相同）；
//! - 用户输入内容（任务标题、笔记、文件名、剪贴板正文）**不得**进入本文件。

import { messages as core } from "./core";
import { messages as agents } from "./agents";
import { messages as tasks } from "./tasks";
import { messages as capsuleShell } from "./capsule-shell";
import { messages as settingsGeneral } from "./settings-general";
import { messages as navigation } from "./navigation";
import { messages as widgets } from "./widgets";
import { messages as workbench } from "./workbench";
import { messages as projection } from "./projection";
import { messages as settingsIntegrations } from "./settings-integrations";
import { messages as settingsAudio } from "./settings-audio";
import { messages as settingsData } from "./settings-data";
import { messages as resources } from "./resources";
import { messages as diagnostics } from "./diagnostics";
import { messages as apps } from "./apps";
import { messages as capsuleDrop } from "./capsule-drop";
import { messages as capsuleTools } from "./capsule-tools";
import { messages as development } from "./development";
import { messages as filesNavigation } from "./files-navigation";
import { messages as filesSearch } from "./files-search";
import { messages as filesInspection } from "./files-inspection";
import { messages as filesOperations } from "./files-operations";
import { messages as filesEditor } from "./files-editor";
import { messages as capture } from "./capture";
import { messages as inbox } from "./inbox";
import { messages as transfer } from "./transfer";
import { messages as componentLibrary } from "./component-library";
import { messages as capabilityCenter } from "./capability-center";
import { messages as capabilitySkills } from "./capability-skills";
import { messages as capabilityKnowledge } from "./capability-knowledge";
import { messages as capabilityMcp } from "./capability-mcp";
import { messages as capabilityContext } from "./capability-context";
import { messages as capabilityRecipes } from "./capability-recipes";
import { messages as desktopLayer } from "./desktop-layer";
import { messages as desktopLayerOps } from "./desktop-layer-ops";
import { messages as desktopLayerSearch } from "./desktop-layer-search";
import { messages as desktopLayerCapsule } from "./desktop-layer-capsule";
import { messages as desktopLayerNote } from "./desktop-layer-note";
import { messages as browser } from "./browser";
import { messages as desktopShell } from "./desktop-shell";
import { messages as desktopShellAppearance } from "./desktop-shell-appearance";
import { messages as desktopShellSearchPanel } from "./desktop-shell-searchpanel";
import { messages as desktopShellAutoHide } from "./desktop-shell-autohide";
import { messages as desktopShellTaskView } from "./desktop-shell-taskview";

export const zhCN = {
  ...core,
  ...agents,
  ...tasks,
  ...capsuleShell,
  ...settingsGeneral,
  ...navigation,
  ...widgets,
  ...workbench,
  ...projection,
  ...settingsIntegrations,
  ...settingsAudio,
  ...settingsData,
  ...resources,
  ...diagnostics,
  ...apps,
  ...capsuleDrop,
  ...capsuleTools,
  ...development,
  ...filesNavigation,
  ...filesSearch,
  ...filesInspection,
  ...filesOperations,
  ...filesEditor,
  ...capture,
  ...inbox,
  ...transfer,
  ...componentLibrary,
  ...capabilityCenter,
  ...capabilitySkills,
  ...capabilityKnowledge,
  ...capabilityMcp,
  ...capabilityContext,
  ...capabilityRecipes,
  ...desktopLayer,
  ...desktopLayerOps,
  ...desktopLayerSearch,
  ...desktopLayerCapsule,
  ...desktopLayerNote,
  ...browser,
  ...desktopShell,
  ...desktopShellAppearance,
  ...desktopShellSearchPanel,
  ...desktopShellAutoHide,
  ...desktopShellTaskView,
} as const;

export type MessageKey = keyof typeof zhCN;
