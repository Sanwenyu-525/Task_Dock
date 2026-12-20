//! 天气岛窗口入口（`desktop-shell-weather`）：只挂 WeatherIsland。

import "../windowControlStyles";
import "./desktop-shell.css";

import { mountWindow } from "../boot/mountWindow";
import WeatherIsland from "./WeatherIsland";

mountWindow(WeatherIsland, { scope: "桌面壳层天气岛", locale: "light" });