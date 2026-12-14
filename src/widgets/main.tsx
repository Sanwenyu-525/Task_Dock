//! 桌面微件独立窗口入口。
//!
//! 刻意**不**挂载 `App.tsx`：微件窗口只需要「读取快照 → 渲染内容 → 上报几何」，
//! 不启动主窗口的全局监听、调度器、贴边吸附与导航状态。数据由主窗口唯一的
//! `WidgetDesktopBridge` 推送，微件窗口不直接调用业务查询。
//!
//! 窗口样板统一在 `boot/mountWindow`；本窗口的两点特殊：按需创建/销毁故跳过偏好
//! 镜像对账（`locale: "light"`），头部拖拽需要原生相位桥（`nativeDrag`）。

import "../windowControlStyles";
import "../components/widgets/widgets-shell.css";
import "../components/widgets/widgets-card.css";
import "../components/widgets/widgets-elements.css";
import "../components/widgets/widgets-content.css";
import "../components/widgets/widgets-library.css";
import "../components/widgets/widgets-config.css";
import "./widgets-desktop.css";

import { mountWindow } from "../boot/mountWindow";
import WidgetWindow from "./WidgetWindow";

mountWindow(WidgetWindow, {
  scope: "桌面微件",
  tooltip: true,
  locale: "light",
  // 原生拖拽相位桥按 webview 安装：`drag_watch.rs` 在本窗口发出开始/结束（带代次），
  // 与主窗同一协议（`drag_signal`），事件只发给自己，不与其他窗口串台。
  nativeDrag: true,
});
