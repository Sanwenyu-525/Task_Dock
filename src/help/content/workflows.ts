//! 场景与工作流类教程（3 篇，均 verified 且自带 en-US）。
//! 2026-11-08 按当前源码复核：WorkflowEditorView/WorkflowsPanel（one-click）、
//! ScenarioWorkspaceView（scenes）、PlanningCenterPanel（planning-center）。
//! scenes：工作现场快照已含窗口几何（v40 迁移），恢复尽力原位/收敛——正文按当前树状态更新；
//! 专属「恢复选项/逐项几何结果」UI 尚未落地（见 tmp/acceptance/help-center/report-round2.md 增量清单）。

import type { HelpArticle } from "../types";

export const WORKFLOWS_ARTICLES: readonly HelpArticle[] = [
  {
    id: "help.workflows.one-click",
    categoryId: "workflows",
    status: "verified",
    contentVersion: 3,
    reviewedForVersion: "v0.11",
    reviewedOperationContractVersions: { "core.one-click-workflow": 2 },
    translations: {
      "zh-CN": {
        title: "一键工作流：把重复操作变成一次点击",
        summary: "用白名单动作编排固定顺序流程，支持暂停/取消、逐步骤反馈与失败策略。",
        sections: [
          { type: "heading", text: "创建工作流" },
          {
            type: "steps",
            items: [
              "Ctrl+7 进入「工作流」页，点「新建」从空白开始，或套用「开发 / 办公」示例模板（模板中的应用目标由你自己选择，不会假设安装了特定软件）。",
              "添加步骤：打开应用 / 激活窗口、打开网页、打开文件或目录、创建任务、恢复工作现场或进入场景，均为白名单动作。",
              "用上移/下移调整顺序；每个步骤可单独启停，并可设置失败策略（失败后停止或失败后继续）。",
              "保存后点「运行」：流程顺序执行，逐步骤显示成功 / 失败与原因。",
            ],
          },
          { type: "heading", text: "运行控制" },
          {
            type: "paragraph",
            text: "运行中可暂停 / 继续 / 取消：暂停在当前步骤完成后生效（运行中的步骤不可中断）。同一时刻只有一个运行在执行，异常退出会标记为 interrupted 且不会自动重放副作用，需要你手动再跑。",
          },
          { type: "heading", text: "历史" },
          {
            type: "paragraph",
            text: "每个工作流保留最近 50 条运行历史，可查看每次运行的逐步骤结果。",
          },
          {
            type: "note",
            text: "工作流只执行白名单内的动作，不支持任意脚本。「进入场景」会等待场景恢复结果，运行详情中该步骤可展开查看场景内每个条目的结果与原因（部分失败、取消也会保留已处理项）。已启动的应用与已创建的任务不会因取消或失败而自动撤销。",
          },
        ],
      },
      "en-US": {
        title: "One-click workflows: turn repeats into a single click",
        summary:
          "Chain allow-listed actions into a fixed order, with pause/cancel, per-step feedback and failure policies.",
        sections: [
          { type: "heading", text: "Create a workflow" },
          {
            type: "steps",
            items: [
              "Press Ctrl+7 to open the \"Workflows\" page, click \"New\" to start blank, or start from the dev / office sample templates (you pick the app targets in a template; Task Dock never assumes a particular app is installed).",
              "Add steps: open app / activate window, open URL, open file or folder, create task, restore workspace or enter scenario — all allow-listed actions.",
              "Reorder with Move up / Move down; each step can be enabled or disabled on its own, and has a failure policy (stop on failure or continue on failure).",
              "After saving, click \"Run\": the flow executes in order and shows success / failure with reasons per step.",
            ],
          },
          { type: "heading", text: "Run controls" },
          {
            type: "paragraph",
            text: "A running workflow can be paused / resumed / cancelled; pausing takes effect after the current step finishes (a running step cannot be interrupted). Only one run executes at a time; an abnormal exit is marked interrupted and its side effects are never replayed automatically — run it again yourself.",
          },
          { type: "heading", text: "History" },
          {
            type: "paragraph",
            text: "Each workflow keeps its last 50 runs, and every run's per-step results can be inspected.",
          },
          {
            type: "note",
            text: "Workflows only execute allow-listed actions — no arbitrary scripts. \"Enter scenario\" waits for the scenario's restore result; in the run details the step lists every scenario entry with its status and reason (partial failures and cancellations keep the processed items). Apps already started and tasks already created are not rolled back on cancel or failure.",
          },
        ],
      },
    },
    keywords: {
      "zh-CN": ["工作流", "一键", "编排", "模板", "失败策略", "暂停", "运行历史"],
      "en-US": ["workflow", "one-click", "automation", "template", "failure policy", "pause", "run history"],
    },
    relatedFeatureIds: ["core.one-click-workflow"],
    relatedRouteIds: ["workflows"],
  },
  {
    id: "help.workflows.scenes",
    categoryId: "workflows",
    status: "verified",
    contentVersion: 6,
    reviewedForVersion: "v0.11",
    reviewedOperationContractVersions: { "core.scenario-workspace": 1 },
    translations: {
      "zh-CN": {
        title: "场景工作区：管理并进入可复用场景",
        summary: "场景可以独立创建、整理并进入，也能作为工作流步骤调用；进入场景会恢复导航、现场与窗口几何，进入过程可取消。",
        sections: [
          {
            type: "heading",
            text: "管理与进入场景",
          },
          {
            type: "steps",
            items: [
              "按 Ctrl+7 打开「工作流」页，再选择「场景工作区」。",
              "在场景工作区中创建、编辑、复制或删除场景；进入场景后可以查看逐项结果与恢复摘要。",
              "编辑场景时，文件夹通过「浏览添加」从系统文件选择器选择（可多选），也可以在下方手动输入路径后回车补充；图标从预设图标面板点选。",
              "在工作流编辑器添加「进入场景」步骤，并从真实场景列表选择要进入的场景。",
            ],
          },
          { type: "heading", text: "进入中的取消与超时" },
          {
            type: "paragraph",
            text: "同一时刻只允许一个场景进入：再次进入会得到可重试的冲突提示。进入过程中该卡片会出现「取消」按钮；取消与整体超时（120 秒）都只阻止尚未执行的条目，已经启动的应用、网页、目录、工作流和现场恢复不会被关闭或回滚。结果摘要会显示「已处理 X/Y 项」；被取消的条目按「已取消」呈现，不算失败。删除正在进入的场景会先请求取消并短暂等待，未退出时删除会被拒绝，稍后重试即可。",
          },
          { type: "heading", text: "场景与工作现场" },
          {
            type: "paragraph",
            text: "场景是可重复进入的标准组合；工作现场是某个任务当前环境的快照。场景复用已有的导航与现场恢复：带几何数据的快照条目会尝试把窗口放回原位，显示器布局变化时窗口会收敛到可见区域；旧快照（无几何数据）只唤醒应用、不调整位置。几何还原是尽力而为，不保证 100% 还原。",
          },
          {
            type: "note",
            text: "场景编辑器选择的暂存架文件会随场景保存到数据库（shelf_items.scene_id）；删除场景只解除关联，不删除用户原文件。",
          },
        ],
      },
      "en-US": {
        title: "Scenario workspace: manage and enter reusable scenarios",
        summary:
          "Scenarios can be created, organized and entered on their own, or invoked as workflow steps; entering restores navigation, workspace and window geometry, and an in-flight entry can be cancelled.",
        sections: [
          {
            type: "heading",
            text: "Manage and enter scenarios",
          },
          {
            type: "steps",
            items: [
              "Press Ctrl+7 to open the \"Workflows\" page, then choose \"Scenario workspace\".",
              "Create, edit, duplicate or delete scenarios in the workspace; after entering a scenario you can inspect per-item results and the restore summary.",
              "When editing a scenario, pick folders via \"Browse add\" from the system folder dialog (multi-select), or type a path manually and press Enter to append; choose the icon from the preset picker.",
              "Add an \"Enter scenario\" step in the workflow editor and pick a real scenario from the list.",
            ],
          },
          { type: "heading", text: "Cancel and timeout during entry" },
          {
            type: "paragraph",
            text: "Only one scenario entry runs at a time; a second entry returns a retryable conflict. While entering, the card shows a Cancel button; cancellation and the overall timeout (120 seconds) only stop entries that have not started yet — apps, URLs, folders, workflows and workspace restores that already launched are never closed or rolled back. The result summary shows how many items were processed out of the total; cancelled items are presented as cancelled, not failed. Deleting a scenario that is currently entering first requests a cancel and waits briefly; if it has not exited the delete is rejected — retry later.",
          },
          { type: "heading", text: "Scenarios and workspaces" },
          {
            type: "paragraph",
            text: "A scenario is a reusable standard combination; a workspace is a snapshot of the current environment around one task. Scenario entry reuses the existing navigation and workspace restore: snapshot items carrying geometry try to put windows back where they were, windows converge into a visible area when the monitor layout changed, and old snapshots without geometry only wake the apps without repositioning. Geometry restore is best-effort, not a guaranteed 100% reproduction.",
          },
          {
            type: "note",
            text: "Shelf files selected in the scenario editor are saved with the scenario (shelf_items.scene_id); deleting a scenario only unlinks the IDs and never deletes your original files.",
          },
        ],
      },
    },
    keywords: {
      "zh-CN": ["场景", "工作区", "现场", "恢复", "进入场景", "工作流", "文件关联", "窗口几何", "取消进入", "超时"],
      "en-US": ["scenario", "workspace", "restore", "enter scenario", "workflow", "file link", "window geometry", "cancel entry", "timeout"],
    },
    relatedFeatureIds: ["core.scenario-workspace", "core.workspace-restore"],
    relatedRouteIds: ["workflows", "tasks"],
  },
  {
    id: "help.workflows.planning-center",
    categoryId: "workflows",
    status: "needs_review",
    contentVersion: 2,
    reviewedForVersion: "v0.11",
    translations: {
      "zh-CN": {
        title: "路线图与协作：查看内置路线图或进入协作中心",
        summary: "Ctrl+9 打开「路线图与协作」；你的项目、计划与资料在项目工作空间中管理。",
        sections: [
          { type: "heading", text: "查看内置路线图或打开协作中心" },
          {
            type: "steps",
            items: [
              "按 Ctrl+9 打开「路线图与协作」，在顶部选择「内置路线图」或「协作中心」。",
              "在「内置路线图」中搜索 Task Dock 的功能或按状态筛选；这是只读目录，不会改动你的项目。",
              "在「协作中心」中选择协作项目，再查看需求、Bug、方案或可视化。这里不是创建或归档工作空间项目的入口。",
            ],
          },
          { type: "heading", text: "管理自己的工作空间项目" },
          {
            type: "steps",
            items: [
              "打开「工作空间」，选择项目；从项目概览了解进度，工作内容进入对应的专业模块。",
              "打开「项目管理 → 目标与计划」维护项目计划、功能、步骤和里程碑；需要编辑项目目标、描述或目标日期时，使用「项目设置 → 项目目标资料」。",
            ],
          },
          {
            type: "note",
            text: "MCP 外部 Agent 只使用显式授权的项目数据服务，不会因打开这个页面而获得内置路线图或其他项目数据的访问权限。",
          },
        ],
      },
      "en-US": {
        title: "Roadmap & Collaboration: browse the built-in roadmap or open Collaboration",
        summary: "Ctrl+9 opens Roadmap & Collaboration. Manage your projects, plans, and project details in the project workspace.",
        sections: [
          { type: "heading", text: "Browse the built-in roadmap or open Collaboration" },
          {
            type: "steps",
            items: [
              "Press Ctrl+9 to open Roadmap & Collaboration, then select Built-in roadmap or Collaboration at the top.",
              "Search for Task Dock features or filter by status in Built-in roadmap. This catalog is read-only and does not change your projects.",
              "In Collaboration, choose a collaboration project and view requirements, bugs, plans, or visuals. This is not where you create or archive workspace projects.",
            ],
          },
          { type: "heading", text: "Manage your own workspace projects" },
          {
            type: "steps",
            items: [
              "Open Workspace and choose a project. Check progress in Overview, then go to the specialist module for your work.",
              "Open Project Management → Goals & Plans to maintain plans, features, steps, and milestones. To edit the project goal, description, or target date, use Project Settings → Project goal details.",
            ],
          },
          {
            type: "note",
            text: "External agents over MCP use explicitly authorized project data services. Opening this page does not grant access to the built-in roadmap or any other project's data.",
          },
        ],
      },
    },
    keywords: {
      "zh-CN": ["路线图与协作", "内置路线图", "协作中心", "工作空间", "项目管理", "里程碑", "Ctrl+9"],
      "en-US": ["roadmap & collaboration", "built-in roadmap", "collaboration", "workspace", "project management", "milestone", "Ctrl+9"],
    },
    relatedFeatureIds: ["workbench.planning-center"],
    relatedRouteIds: ["roadmap", "workspace"],
  },
];
