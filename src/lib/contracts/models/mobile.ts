//! 从 `models.ts` 拆出的手机配对与文件互传契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

export interface MobileSyncPairingStatus {
  code: string;
  expires_in_secs: number;
}

export interface MobileSyncPairedNotice {
  device_id: string;
  name: string;
  platform: string;
  paired_at: string;
}

export interface MobileDevice {
  id: string;
  name: string;
  platform: string;
  created_at: string;
  last_seen_at: string | null;
  last_ip: string | null;
  revoked_at: string | null;
}

export interface MobileSyncStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  lan_ip: string | null;
  base_url: string | null;
  server_name: string;
  instance_id: string;
  fingerprint: string;
  error: string | null;
  pairing: MobileSyncPairingStatus | null;
  paired_device: MobileSyncPairedNotice | null;
  devices: MobileDevice[];
}

export interface MobileSyncPairingOffer {
  code: string;
  expires_in_secs: number;
  lan_ip: string;
  port: number;
  server_name: string;
  instance_id: string;
  fingerprint: string;
  qr_payload: string;
}

export interface MobileFile {
  id: string;
  direction: "to_phone" | "to_desktop";
  name: string;
  size: number;
  sha256: string;
  status: "pending" | "ready" | "failed";
  chunk_size: number;
  chunks: number;
  received_chunks: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  /** 上传/发送设备 ID（映射设备名用；旧后端不下发时为 undefined，UI 回落未知设备）。 */
  device_id?: string;
  /** 已加入暂存架时的 ShelfItem.id；未导入为 null；重试幂等。 */
  shelf_item_id: string | null;
  shelf_imported_at: string | null;
  shelf_group_id: string | null;
}

// ── 手机投屏（3A，docs/mobile/20-cast-streaming.md）──────────────────────────

/** 投屏会话快照（对应 Rust `cast::SessionSnapshot`）。 */
export interface MobileCastSession {
  session: string;
  device_id: string;
  device_name: string;
  width: number;
  height: number;
  /** 最近一次统计的平均帧率 */
  fps: number;
  frames: number;
  bytes: number;
  started_at: string;
  /** `view`（3A 只读投屏）或 `control`（3B 受控模式）；旧后端可能缺省。 */
  mode?: "view" | "control";
  /** 受控模式授予的 scopes；只读投屏为空。 */
  control_scopes?: string[];
}

// ── 手机被控（3B，docs/mobile/22-android-remote-control.md）──────────────────

/** 桌面侧受控会话阶段（对应 Rust `ControlSnapshot.phase`）。 */
export type MobileControlPhase = "idle" | "waiting_auth" | "authorized" | "active" | "ended";

/** `mobile_control_status` 与 `mobile-control-state` 事件共用的状态快照。 */
export interface MobileControlSnapshot {
  phase: MobileControlPhase;
  session_id: string | null;
  device_id: string | null;
  device_name: string | null;
  scopes: string[];
  identity_fingerprint: string | null;
  started_at: string | null;
  inputs_sent: number;
  error: string | null;
}

/** 导航键（大写与 Rust `KeyName` 一致）。 */
export type MobileControlKey = "BACK" | "HOME" | "RECENTS";

/** 前端经 IPC 发给后端的输入意图；坐标为 0..1 归一化值。 */
export type MobileControlInput =
  | { t: "tap"; x: number; y: number }
  | { t: "long"; x: number; y: number; ms: number }
  | { t: "swipe"; pts: [number, number][]; ms: number }
  | { t: "key"; key: MobileControlKey };

/** `mobile_control_send` 的返回：后端分配的会话内递增序号。 */
export interface MobileControlSendResult {
  seq: number;
}

/** `mobile_cast_status` 的返回：监听状态 + 当前会话（无会话时 session 为 null）。 */
export interface MobileCastStatus {
  /** 手机接入总开关是否开启（关闭时投屏端口不会监听） */
  enabled: boolean;
  listening: boolean;
  port: number | null;
  /** 桌面端 TLS 证书 SPKI 指纹（排查手机端指纹不符用） */
  fingerprint: string;
  error: string | null;
  session: MobileCastSession | null;
}

/** `mobile-cast-frame` 事件：最新一帧的 data URL 与统计。 */
export interface MobileCastFrameEvent {
  session: string;
  seq: number;
  width: number;
  height: number;
  /** 本帧 JPEG 字节数 */
  bytes: number;
  frames: number;
  fps: number;
  /** 桌面端解码时刻（unix 毫秒） */
  ts: number;
  /** `data:image/jpeg;base64,…`，可直接给 img src */
  data: string;
}

/** `mobile-cast-state` 事件：会话开始（live）与结束（ended）。 */
export interface MobileCastStateEvent {
  phase: "live" | "ended";
  session: MobileCastSession | null;
  error: string | null;
}
