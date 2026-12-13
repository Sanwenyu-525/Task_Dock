//! 数值与二进制工具（纯函数，无 Tauri / React 依赖）。

/** 把值夹到 `[min, max]`；`max < min` 时返回 `min`（调用方参数写反时不产出越界值）。 */
export function clamp(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * Uint8Array → base64。
 * 分块拼接（0x8000）避免 `String.fromCharCode(...)` 在超大数组上触发调用栈溢出。
 */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const CHUNK = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + CHUNK)));
  }
  return btoa(chunks.join(""));
}
