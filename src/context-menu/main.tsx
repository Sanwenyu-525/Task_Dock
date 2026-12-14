//! 右键菜单弹窗入口：独立透明 WebView 窗口，只装载液态玻璃菜单本体。
//! 令牌层复用主窗的 styles-themes.css（预设 × 明暗），菜单专用样式见
//! styles-context-menu.css；不引入主窗业务代码，保持弹窗轻量。
//!
//! 窗口样板统一在 `boot/mountWindow`。菜单里没有 `data-tip` 控件，故不挂提示层。

import "../styles-themes.css";
import "../styles-flat.css";
import "./styles-context-menu.css";

import { mountWindow } from "../boot/mountWindow";
import ContextMenuApp from "./ContextMenuApp";

// 菜单异常只在本窗口轻量兜底，不写全局持久状态，也不影响主窗口焦点。
mountWindow(ContextMenuApp, { scope: "右键菜单" });
