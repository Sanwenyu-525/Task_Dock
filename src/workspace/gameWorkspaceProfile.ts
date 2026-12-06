import type { WorkspaceModule, WorkspaceProfile } from "./workspaceProfiles";

const GAME_MODULES: WorkspaceModule[] = [
  { id: "overview", label: "概览" },
  { id: "gameLifecycle", label: "研发生命周期" },
  { id: "projectManagement", label: "项目管理" },
  { id: "visuals", label: "可视化" },
  { id: "items", label: "制作事项" },
  // G1：资源关联与构建/测试记录
  { id: "assets", label: "游戏资源" },
  { id: "builds", label: "构建与测试" },
  { id: "links", label: "任务关联" },
  { id: "settings", label: "设置" },
];

export const gameWorkspaceProfile: WorkspaceProfile = {
  kind: "game",
  label: "游戏",
  icon: "gamepad",
  modules: GAME_MODULES,
  defaultModule: "overview",
  homeCards: [
    { id: "game-project", title: "游戏项目", body: "project", capability: "core.project" },
    { id: "game-items", title: "制作事项", body: "items", capability: "game.items" },
    { id: "game-build", title: "构建与测试", body: "build", capability: "game.build" },
    { id: "game-assets", title: "资源关联", body: "assets", capability: "game.assets" },
    { id: "game-links", title: "关联任务", body: "links", capability: "core.taskLinks" },
  ],
  capabilities: [
    "core.project",
    "core.items",
    "core.taskLinks",
    "core.layout",
    "game.items",
    "game.assets",
    "game.lifecycle",
    "game.build",
    "game.projectDetect",
    "game.test",
  ],
  recommendedTools: ["用阶段字段记录关卡/系统制作进度"],
};
