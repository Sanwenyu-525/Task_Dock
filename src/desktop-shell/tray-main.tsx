//! 托盘岛窗口入口（`desktop-shell-tray`）：只挂 TrayIsland。

import "../windowControlStyles";
import "./desktop-shell.css";
import "./desktop-shell-appearance.css";
import "./desktop-shell-context.css";

import { mountWindow } from "../boot/mountWindow";
import { initShellAppearance } from "./useShellAppearance";
import TrayIsland from "./TrayIsland";

void initShellAppearance();
mountWindow(TrayIsland, { scope: "桌面壳层托盘岛", locale: "light" });