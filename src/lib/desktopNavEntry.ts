//! 胶囊「桌面」入口元数据：从 navigationRegistry 拆出，避免已超限的历史文件继续净增长。
//!
//! 仅胶囊面可见（工作台已有完整设置页，不新增重复页面）：
//! 桌面壳层（替换 Windows 任务栏）与桌面层（桌面上的胶囊）的快捷开关面板。

import { Monitor } from "lucide-react";
import type { NavEntry } from "./navigationRegistry";

export const DESKTOP_NAV_ENTRY: NavEntry = {
  id: "desktop",
  kind: "visual",
  surfaces: ["capsule"],
  labelKey: "nav.desktop",
  label: "桌面",
  icon: Monitor,
  // 命令面板由注册中心派生入口命令；胶囊面板没有独立逻辑 Tab，命令打开
  // 「设置」页（完整桌面设置所在宿主），入口本身仍只在胶囊面出现。
  tabs: ["settings"],
  group: "system",
  capsuleCategory: "desktop",
  defaults: {
    left: { order: 0, visible: false },
    // 排在路线图（6）之后、文件工作区（7.2）之前：默认上轨，让「桌面」在胶囊里直接可见。
    capsule: { order: 7.1, visible: true },
  },
};