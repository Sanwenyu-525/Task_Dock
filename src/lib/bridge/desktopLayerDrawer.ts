//! 桌面层左侧分区胶囊与快速抽屉专用 IPC（独立文件，避免与共享 desktopLayer.ts 冲突）。
//!
//! 抽屉是普通置顶预览窗口：只接收后端开合事件与只读数据，不抢焦点、不接收输入。

import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invokeCommand as invoke } from "../errors";
import type { DesktopLayerStatus, DesktopPartitionId } from "./desktopLayer";

export type DrawerZone = DesktopPartitionId | "shelf";

export interface DesktopDrawerEvent {
  open: boolean;
  zone: DrawerZone | null;
}

export interface DesktopDrawerState extends DesktopDrawerEvent {}

/** 悬停时由桌面层窗口触发：显示并定位快速抽屉（后端会忽略未启用/隐身/舱打开态）。 */
export const desktopLayerDrawerShow = (zone: DrawerZone) =>
  invoke<void>("desktop_layer_drawer_show", { zone });

/** 离开胶囊或点击胶囊时收起抽屉（幂等）。 */
export const desktopLayerDrawerHide = () => invoke<void>("desktop_layer_drawer_hide");

/** 抽屉窗口挂载时读取当前开合状态，补上挂载前可能错过的事件。 */
export const desktopLayerDrawerState = () =>
  invoke<DesktopDrawerState>("desktop_layer_drawer_state");

/** 抽屉开合/切换分区事件。 */
export const onDesktopLayerDrawer = (
  cb: (event: DesktopDrawerEvent) => void,
): Promise<UnlistenFn> =>
  listen<{ open?: boolean; zone?: string | null }>("desktop-layer://drawer", (event) => {
    const zone = event.payload?.zone;
    cb({
      open: Boolean(event.payload?.open),
      zone:
        zone === "dev" || zone === "docs" || zone === "apps" || zone === "inbox" || zone === "shelf" ||
          (typeof zone === "string" && /^custom-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(zone))
          ? zone as DrawerZone
          : null,
    });
  });

/** 点击胶囊/托盘：打开桌面舱并定位到对应分区（shelf 走舱内暂存托盘面板）。 */
export const desktopLayerOpenCabinAt = (zone: DrawerZone, focusSearch = false) =>
  invoke<DesktopLayerStatus>("desktop_layer_open_cabin", {
    focusSearch,
    zone: zone === "shelf" ? null : zone,
    panel: zone === "shelf" ? "shelf" : null,
  });