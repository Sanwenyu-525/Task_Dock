//! 通知横幅窗口入口（`desktop-shell-banner`）：右下角、不聚焦，由通知监控线程按需显示。

import "../windowControlStyles";
import "./desktop-shell.css";
import "./desktop-shell-appearance.css";
import "./desktop-shell-banner.css";

import { mountWindow } from "../boot/mountWindow";
import { initShellAppearance } from "./useShellAppearance";
import NotificationBannerApp from "./NotificationBannerApp";

void initShellAppearance();
mountWindow(NotificationBannerApp, { scope: "桌面壳层通知横幅", locale: "light" });