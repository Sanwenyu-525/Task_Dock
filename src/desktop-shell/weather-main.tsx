//! 天气岛窗口入口（`desktop-shell-weather`）：只挂 WeatherIsland。

import "../windowControlStyles";
import "./desktop-shell.css";
import "./desktop-shell-appearance.css";

import { mountWindow } from "../boot/mountWindow";
import { initShellAppearance } from "./useShellAppearance";
import WeatherIsland from "./WeatherIsland";

void initShellAppearance();
mountWindow(WeatherIsland, { scope: "桌面壳层天气岛", locale: "light" });