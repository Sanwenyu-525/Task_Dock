//! Dock 窗口入口（`desktop-shell-dock`）：只挂 Dock，不加载主窗业务 store。

import "../windowControlStyles";
import "./desktop-shell.css";
import "./desktop-shell-dock.css";
import "./desktop-shell-dock-overflow.css";
import "./desktop-shell-context.css";

import { mountWindow } from "../boot/mountWindow";
import Dock from "./Dock";

mountWindow(Dock, { scope: "桌面壳层 Dock", locale: "light" });