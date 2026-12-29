//! Dock 弹层窗口入口（`desktop-shell-dockpop`）：只挂 DockPop，承载溢出菜单等弹层。

import "../windowControlStyles";
import "./desktop-shell.css";
import "./desktop-shell-appearance.css";
import "./desktop-shell-dock.css";
import "./desktop-shell-dock-overflow.css";
import "./desktop-shell-context.css";
import "./desktop-shell-dockpop.css";

import { mountWindow } from "../boot/mountWindow";
import { initShellAppearance } from "./useShellAppearance";
import DockPop from "./DockPop";
import TrayTooltipSurface from "./TrayTooltipSurface";
import { getCurrentWindow } from "@tauri-apps/api/window";

let isTrayTip = false;
try { isTrayTip = getCurrentWindow().label === "desktop-shell-traytip"; } catch { /* browser preview retains DockPop */ }
if (!isTrayTip) void initShellAppearance();
mountWindow(isTrayTip ? TrayTooltipSurface : DockPop, {
  scope: isTrayTip ? "桌面壳层托盘提示" : "桌面壳层 Dock 弹层",
  locale: "light",
});