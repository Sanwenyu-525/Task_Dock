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

void initShellAppearance();
mountWindow(DockPop, { scope: "桌面壳层 Dock 弹层", locale: "light" });