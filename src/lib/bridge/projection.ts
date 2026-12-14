//! projection 域的 IPC 封装：投屏 / 虚拟设备（含投屏控制栏）。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import type { VdDeviceList, VdAppList, VdSession, VdProbe, VdFocus, VdScreenshot, VdDiagnostics, VdStartOptions, ProjectionNavigationAction, ProjectionIdentityReport } from "../contracts/models";
/** 工具链、参数支持与设备一次性探测（页面打开/手动刷新时调用）。 */
export const vdProbe = () => invoke<VdProbe>("vd_probe");

/** 轻量轮询：只读 ADB 设备状态（已按物理设备合并 transport）。 */
export const vdDevices = () => invoke<VdDeviceList>("vd_devices");

/** 设备上具备启动入口的应用；`includeAll` 时附带无入口应用及原因。 */
export const vdListApps = (serial: string, includeAll = false) =>
  invoke<VdAppList>("vd_list_apps", { serial, includeAll });

/** 创建投屏会话；返回后由前端轮询直到 running/error。 */
export const vdStart = (opts: VdStartOptions) =>
  invoke<VdSession>("vd_start", {
    serial: opts.serial,
    mode: opts.mode,
    package: opts.packageName ?? null,
    size: opts.size ?? null,
    clipboardSync: opts.clipboardSync ?? false,
    allowMulti: opts.allowMulti ?? false,
  });

/** 关闭会话；stopping 后由后端后台收尾，不阻塞状态查询。 */
export const vdStop = (sessionId: string) =>
  invoke<boolean>("vd_stop", { sessionId });

/** 向会话绑定的 Display ID 发送返回/Home/最近任务，不允许默认显示回退。 */
export const vdNav = (sessionId: string, action: "back" | "home" | "recents") =>
  invoke<{ action: string; display_id: number }>("vd_nav", { sessionId, action });

/** 会话列表（含刚结束的保留窗口，便于展示失败原因）。 */
export const vdSessions = () => invoke<VdSession[]>("vd_sessions");

/** 恢复并前置 scrcpy 窗口；只按后端记录的 PID 查找。 */
export const vdFocus = (sessionId: string) =>
  invoke<VdFocus>("vd_focus", { sessionId });

/** 截取当前会话窗口（仅用户主动触发）。 */
export const vdScreenshot = (sessionId: string) =>
  invoke<VdScreenshot>("vd_screenshot", { sessionId });

/** 把最近一次截图另存到用户选择的绝对路径。 */
export const vdScreenshotExport = (sessionId: string, targetPath: string) =>
  invoke<boolean>("vd_screenshot_export", { sessionId, targetPath });

/** 诊断设备侧 scrcpy 虚拟显示残留。 */
export const vdDiagnostics = (serial: string) =>
  invoke<VdDiagnostics>("vd_diagnostics", { serial });

/** 重连指定设备的 ADB（仅无本模块会话时允许）。 */
export const vdReconnect = (serial: string) =>
  invoke<boolean>("vd_reconnect", { serial });

/** 按会话 ID 读取不可变快照（控制栏窗口只绑定自己的 Session）。 */
export const vdSession = (sessionId: string) =>
  invoke<VdSession>("vd_session", { sessionId });

/** 幂等创建/恢复该会话的控制栏与窗口 watcher。返回 pending | ready。 */
export const vdToolbarAttach = (sessionId: string) =>
  invoke<string>("vd_toolbar_attach", { sessionId });

/** 停止 watcher 并隐藏控制栏（不关闭 scrcpy）。 */
export const vdToolbarDetach = (sessionId: string) =>
  invoke<boolean>("vd_toolbar_detach", { sessionId });

/** 立即重读窗口矩形/显示器/DPI 并重算控制栏位置。 */
export const vdToolbarUpdate = (sessionId: string) =>
  invoke<boolean>("vd_toolbar_update", { sessionId });

/** 彻底销毁控制栏与绑定（幂等，Session 关闭时调用）。 */
export const vdToolbarDestroy = (sessionId: string) =>
  invoke<boolean>("vd_toolbar_destroy", { sessionId });

export const vdToolbarSetLocked = (sessionId: string, locked: boolean) =>
  invoke<boolean>("vd_toolbar_set_locked", { sessionId, locked });

export const vdToolbarSetExpanded = (sessionId: string, expanded: boolean) =>
  invoke<boolean>("vd_toolbar_set_expanded", { sessionId, expanded });

/** 复用 vd_screenshot 的 Android 投屏截图链路，并广播给主窗口预览。 */
export const vdToolbarScreenshot = (sessionId: string) =>
  invoke<VdScreenshot>("vd_toolbar_screenshot", { sessionId });

/**
 * 导航动作统一派发（一体化架构入口）：后端先做 Session 归属与有效性校验
 * （会话运行中 + 控制栏已挂载），再复用 vd_nav 发送 Android 导航键。
 * 比直连 vd_nav 多一层多会话隔离与挂载状态防线。
 */
export const vdProjectionDispatch = (sessionId: string, action: ProjectionNavigationAction) =>
  invoke<{ action: string; display_id: number }>("vd_projection_dispatch", {
    sessionId,
    action,
  });

/** 回读投屏窗口品牌身份（标题/WM_SETICON 大小图标/AUMID），供验收与诊断。 */
export const vdProjectionIdentity = (sessionId: string) =>
  invoke<ProjectionIdentityReport>("vd_projection_identity", { sessionId });
