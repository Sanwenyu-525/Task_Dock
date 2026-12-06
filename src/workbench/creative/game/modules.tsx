//! 游戏工作空间专业模块注册表（G1）——由游戏线独占维护。
//!
//! 契约见 `../types.ts`：键必须是 `CreativeModuleId`，值是 `CreativeModuleProps` 组件。

import type { CreativeModuleMap } from "../types";
import "./game.css";
import GameAssetsPanel from "./GameAssetsPanel";
import GameBuildsPanel from "./GameBuildsPanel";
import GameLifecyclePanel from "./lifecycle/GameLifecyclePanel";

export const GAME_CREATIVE_MODULES: CreativeModuleMap = {
  gameLifecycle: GameLifecyclePanel,
  assets: GameAssetsPanel,
  builds: GameBuildsPanel,
};
