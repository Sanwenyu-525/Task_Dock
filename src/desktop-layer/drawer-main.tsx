//! 桌面层快速抽屉窗口入口（`desktop-layer-drawer`）：只挂只读预览，不加载主窗 store。

import "../windowControlStyles";
import "./desktop-layer-cabin-files.css";
import "./desktop-layer-drawer.css";

import { mountWindow } from "../boot/mountWindow";
import DesktopLayerDrawer from "./DesktopLayerDrawer";

mountWindow(DesktopLayerDrawer, { scope: "快速抽屉", locale: "light" });