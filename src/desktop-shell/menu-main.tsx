//! 共享浮层窗口入口（`desktop-shell-menu`）：挂 FlyoutApp（开始菜单 + 各托盘面板）。

import "../windowControlStyles";
import "./desktop-shell.css";
import "./desktop-shell-panels.css";
import "./desktop-shell-ime.css";
import "./desktop-shell-quick-extra.css";
import "./desktop-shell-allapps.css";
import "./desktop-shell-start-menu.css";

import { mountWindow } from "../boot/mountWindow";
import FlyoutApp from "./FlyoutApp";

mountWindow(FlyoutApp, { scope: "桌面壳层浮层", locale: "light" });