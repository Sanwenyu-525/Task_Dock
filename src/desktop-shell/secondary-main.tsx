//! 副屏任务栏窗口入口（`desktop-shell-secondary-<index>`）：只挂 SecondaryTaskbar。

import "../windowControlStyles";
import "./desktop-shell.css";
import "./desktop-shell-secondary.css";

import { mountWindow } from "../boot/mountWindow";
import SecondaryTaskbar from "./SecondaryTaskbar";

mountWindow(SecondaryTaskbar, { scope: "桌面壳层副屏任务栏", locale: "light" });