//! 快速捕获窗口入口：独立透明 WebView，只装载液态玻璃捕获卡片。
//! 令牌层复用主窗的 styles-themes.css（预设 × 明暗），捕获专用样式见
//! styles-capture.css；不引入主窗业务代码，保持弹窗轻量、可独立加载。
//!
//! 窗口样板（语言 / 错误兜底 / 提示层 / 错误边界 / 宿主挂载）统一在
//! `boot/mountWindow`；本文件只留「用哪些样式 + 界面身份 + 窗口特有开关」。

import "../windowControlStyles";
import "./styles-capture.css";

import { mountWindow } from "../boot/mountWindow";
import CaptureApp from "./CaptureApp";

mountWindow(CaptureApp, {
  scope: "快速捕获",
  tooltip: true,
  // 头部拖拽走原生移动循环：松手瞬间由 WM_EXITSIZEMOVE 相位结束 grabbing 光标会话。
  nativeDrag: true,
});
