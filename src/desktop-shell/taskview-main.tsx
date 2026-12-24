//! 任务视图全屏窗口入口（`desktop-shell-taskview`）：壳层自绘窗口概览。

import "./desktop-shell.css";
import "./desktop-shell-taskview.css";

import { mountWindow } from "../boot/mountWindow";
import TaskViewApp from "./TaskViewApp";

mountWindow(TaskViewApp, { scope: "桌面壳层任务视图", locale: "full" });
