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
