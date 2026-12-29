//! mobile 域的 IPC 封装：手机互传。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import type {
  MobileCastStatus,
  MobileControlInput,
  MobileControlSendResult,
  MobileControlSnapshot,
  MobileDevice,
  MobileSyncStatus,
  MobileSyncPairingOffer,
  MobileFile,
} from "../contracts/models";
export const mobileSyncStatus = () =>
  invoke<MobileSyncStatus>("mobile_sync_status");

export const mobileSyncStartPairing = () =>
  invoke<MobileSyncPairingOffer>("mobile_sync_start_pairing");

export const mobileSyncCancelPairing = () =>
  invoke<void>("mobile_sync_cancel_pairing");

export const mobileSyncListDevices = () =>
  invoke<MobileDevice[]>("mobile_sync_list_devices");

export const mobileSyncRevokeDevice = (deviceId: string) =>
  invoke<boolean>("mobile_sync_revoke_device", { deviceId });

export const mobileFileList = () => invoke<MobileFile[]>("mobile_file_list");

export const mobileFileOffer = (paths: string[]) =>
  invoke<MobileFile[]>("mobile_file_offer", { paths });

export const mobileFileDelete = (id: string) =>
  invoke<boolean>("mobile_file_delete", { id });

export const mobileFileReveal = (id: string) =>
  invoke<void>("mobile_file_reveal", { id });

export const mobileFileOpenInbox = () => invoke<void>("mobile_file_open_inbox");

/** 把已接收的手机文件以托管副本加入暂存架（幂等；groupId 缺省=默认分组）。 */
export const mobileFileImportShelf = (id: string, groupId?: string | null) =>
  invoke<MobileFile>("mobile_file_import_shelf", { id, groupId: groupId ?? null });

/** 图片缩略图 PNG data URL；非图片/不可用返回 null（UI 回落类型图标）。路径只由后端解析，前端不传路径。 */
export const mobileFileThumbnail = (id: string, maxPx = 128) =>
  invoke<string | null>("mobile_file_thumbnail", { id, maxPx });

/** 手机投屏状态：监听是否就绪、端口与会话统计（面板打开时读取一次，之后靠事件）。 */
export const mobileCastStatus = () => invoke<MobileCastStatus>("mobile_cast_status");

/** 停止当前投屏会话；没有会话时返回 false，不视为错误。 */
export const mobileCastStop = () => invoke<boolean>("mobile_cast_stop");

/** 手机被控（3B）会话状态快照；面板打开时读取一次，之后靠 `mobile-control-state` 事件。 */
export const mobileControlStatus = () => invoke<MobileControlSnapshot>("mobile_control_status");

/** 发送一条控制输入（坐标归一化 0..1）；会话与递增 seq 由后端填入。 */
export const mobileControlSend = (input: MobileControlInput) =>
  invoke<MobileControlSendResult>("mobile_control_send", { input });

/** 断开受控会话（待认证 / 已授权 / 受控中）；没有匹配会话时返回 false。 */
export const mobileControlStop = (sessionId?: string | null) =>
  invoke<boolean>("mobile_control_stop", { sessionId: sessionId ?? null });
