//! 桌面层重命名临时窗口入口（`desktop-layer-prompt`）：普通可聚焦小窗，只承载单个输入框。

import "./desktop-layer-prompt.css";

import PromptApp from "./PromptApp";
import { mountWindow } from "../boot/mountWindow";

mountWindow(PromptApp, { scope: "重命名", locale: "light" });