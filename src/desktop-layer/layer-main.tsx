//! 桌面层窗口入口（`desktop-layer`）：只挂默认态胶囊，不加载主窗业务 store。
//! 窗口没有 `data-tip` 控件，不挂提示层。

import "../windowControlStyles";
import "./desktop-layer.css";

import { mountWindow } from "../boot/mountWindow";
import DesktopLayer from "./DesktopLayer";
import { useShellTheme } from "../desktop-shell/useShellTheme";

function ThemedDesktopLayer() {
  useShellTheme();
  return <DesktopLayer />;
}

mountWindow(ThemedDesktopLayer, { scope: "桌面层", locale: "light" });
