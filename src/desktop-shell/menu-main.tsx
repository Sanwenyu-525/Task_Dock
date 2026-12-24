//! 共享浮层窗口入口（`desktop-shell-menu`）：挂 FlyoutApp（开始菜单 + 各托盘面板）。

import "../windowControlStyles";
import "./desktop-shell.css";
import "./desktop-shell-appearance.css";
import "./desktop-shell-panels.css";
import "./desktop-shell-ime.css";
import "./desktop-shell-quick-extra.css";
import "./desktop-shell-allapps.css";
import "./desktop-shell-start-menu.css";
import "./desktop-shell-search-panel.css";

import { mountWindow } from "../boot/mountWindow";
import { initShellAppearance } from "./useShellAppearance";
import FlyoutApp from "./FlyoutApp";

void initShellAppearance();
mountWindow(FlyoutApp, { scope: "桌面壳层浮层", locale: "light" });