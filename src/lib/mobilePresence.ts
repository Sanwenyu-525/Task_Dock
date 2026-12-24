//! 手机互传「在线」口径的单一事实源。
//!
//! 同步是手机发起的无状态请求（同步 / 连接测试 / 上传），没有长连接可观测，
//! 因此「在线」只表示**最近一次鉴权请求距今不超过 2 分钟**——不引入可配置的
//! 连接时长，也不假装能知道手机是否真的亮屏。
//!
//! 完整页（`settings/MobileSyncSection`）与胶囊面板（`capsule/MobileLite`）都从
//! 这里取口径：两处各写一套阈值，就会出现同一个设备「完整页说在线、胶囊说曾连接」。

/** 设备「在线」判定窗口：最近一次鉴权请求距今不超过 2 分钟。 */
export const DEVICE_ONLINE_WINDOW_MS = 120_000;

export function isDeviceOnline(lastSeenAt: string | null | undefined, now: number): boolean {
  if (!lastSeenAt) return false;
  const seen = Date.parse(lastSeenAt);
  return Number.isFinite(seen) && now - seen <= DEVICE_ONLINE_WINDOW_MS;
}