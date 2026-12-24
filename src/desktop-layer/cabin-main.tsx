//! 桌面舱窗口入口（`desktop-layer-cabin`）：只挂桌面舱页面，不加载主窗业务 store。

import "../windowControlStyles";
import "./desktop-layer-cabin.css";
import "./desktop-layer-cabin-files.css";
import "./desktop-layer-cabin-panels.css";
import "./desktop-layer-cabin-note.css";

import { mountWindow } from "../boot/mountWindow";
import DesktopLayerCabin from "./DesktopLayerCabin";

mountWindow(DesktopLayerCabin, { scope: "桌面舱", locale: "light" });