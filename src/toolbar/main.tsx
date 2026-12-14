//! 投屏控制栏窗口入口：scrcpy 投屏窗口的一体化子窗口 WebView。
//! 令牌和控件样式复用主窗的公共入口；组件样式见
//! projection-controls/projection-controls.css（布局由 Rust 侧计算并广播）。
//!
//! 窗口样板统一在 `boot/mountWindow`；控制栏图标都带 `aria-label`，不依赖提示层。

import "../windowControlStyles";
import "../components/mobile/virtual-display/projection-controls/projection-controls.css";

import { mountWindow } from "../boot/mountWindow";
import ToolbarApp from "./ToolbarApp";

mountWindow(ToolbarApp, { scope: "投屏控制栏" });
