//! 从 `models.ts` 拆出的Android 屏幕控制与投屏契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

/** mirror=镜像手机实体屏；virtual=创建独立虚拟屏并启动一个应用。 */
export type VdMode = "mirror" | "virtual";

export type VdSessionStatus =
  | "starting"
  | "running"
  | "stopping"
  | "stopped"
  | "error"
  | "disconnected";

export interface VdDevice {
  /** 本次操作应使用的 transport。 */
  serial: string;
  /** 物理设备身份（同一手机的多个 ADB transport 会合并）。 */
  uid: string;
  state: string;
  model: string | null;
  product: string | null;
  device: string | null;
  transport_id: string | null;
  connection: "usb" | "wifi" | "mdns" | "other";
  transports: string[];
}

export interface VdDeviceList {
  devices: VdDevice[];
  adb_ok: boolean;
  error: string | null;
}

export interface VdApp {
  package: string;
  /** Android PackageManager 的本地化应用名；未知时回退显示包名。 */
  label: string | null;
  /** 96×96 PNG data URL；读取失败时为 null，前端显示统一占位。 */
  icon: string | null;
  system: boolean;
  /** true=确认可启动；false=确认没有启动入口；null=设备无法判定。 */
  launchable: boolean | null;
  reason: string | null;
}

export interface VdAppList {
  device_uid: string;
  serial: string;
  apps: VdApp[];
  launchable_known: boolean;
  include_all: boolean;
  error: string | null;
}

export interface VdSession {
  id: string;
  pid: number;
  serial: string;
  device_uid: string;
  device_model: string | null;
  mode: VdMode;
  package: string | null;
  app_label: string | null;
  status: VdSessionStatus;
  /** process | display | app | video | ready */
  stage: string;
  /** scrcpy 确认的 Display ID；虚拟屏未确认前为 null，导航操作会被拒绝。 */
  display_id: number | null;
  title: string;
  started_at: string;
  ready_at: string | null;
  ended_at: string | null;
  alive: boolean;
  error: string | null;
  warning: string | null;
  /** 子进程是否确认纳入 Windows Job Object（false 时 stop 无法保证收尾）。 */
  job_assigned: boolean;
  size: string | null;
  /** 投屏控制栏状态：pending | ready | unavailable | closed。 */
  toolbar_state: string;
}

export interface VdProbe {
  adb_path: string | null;
  adb_version: string | null;
  scrcpy_path: string | null;
  scrcpy_version: string | null;
  supports_new_display: boolean;
  supports_ime_local: boolean;
  devices: VdDevice[];
  error: string | null;
}

export interface VdFocus {
  found: boolean;
  focused: boolean;
}

export interface VdScreenshot {
  path: string;
  width: number;
  height: number;
  captured_at: string;
  /** 启发式质量警告（纯色/低色彩变化/窗口不可见等），不影响文件本身可读。 */
  warning: string | null;
}

export interface VdDiagnostics {
  owned_sessions: number;
  stale_displays: string[];
  note: string;
}

export interface VdStartOptions {
  serial: string;
  mode: VdMode;
  /** 仅虚拟屏模式使用。 */
  packageName?: string | null;
  /** 仅虚拟屏模式使用，格式 `宽x高/DPI`。 */
  size?: string | null;
  /** 默认关闭：不让 scrcpy 自动覆盖电脑/手机剪贴板。 */
  clipboardSync?: boolean;
  /** 实验多屏：允许最多两个会话。 */
  allowMulti?: boolean;
}

export type ProjectionWindowMode = "normal" | "maximized" | "fullscreen";

/** 一体化布局模式（后端 calculate_projection_layout 的判定结果）。 */
export type ProjectionLayoutMode = "side" | "bottom" | "compact";

/** 控制栏导航动作（与后端 vd_nav 的白名单一致）。 */
export type ProjectionNavigationAction = "back" | "home" | "recents";

/** 后端 `vd-toolbar-state` 事件载荷（一体化布局口径）。 */
export interface ProjectionToolbarState {
  /** 窗口形态：normal / maximized / fullscreen。 */
  window_mode: ProjectionWindowMode;
  /** 布局模式：side（视频+右导航列）/ bottom（视频+底部条）/ compact（导航悬浮）。 */
  layout_mode: ProjectionLayoutMode;
  /** 当前显示器 DPI scale（96 → 1.0）。 */
  dpi_scale: number;
  session_id: string;
}

/** 投屏窗口品牌身份回读报告（vd_projection_identity）。 */
export interface ProjectionIdentityReport {
  title: string;
  title_matches: boolean;
  icon_small_set: boolean;
  icon_big_set: boolean;
  aumid: string | null;
  aumid_matches: boolean;
}

/** 控制栏截图完成事件（复用主窗口截图预览）。 */
export interface VdScreenshotEvent {
  session: VdSession;
  screenshot: VdScreenshot;
}
