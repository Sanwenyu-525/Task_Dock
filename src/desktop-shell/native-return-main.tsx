//! 原生任务栏临时预览的返回浮窗入口（`desktop-shell-native-return`）。

import "../windowControlStyles";
import "./desktop-shell.css";

import { mountWindow } from "../boot/mountWindow";
import NativeReturn from "./NativeReturn";

mountWindow(NativeReturn, { scope: "桌面壳层原生任务栏返回", locale: "light" });