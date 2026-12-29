//! 运行期记录自动扫描的 scanId：扫描表不落 trigger，用事件标记让稍后打开的弹窗也保持安静。

const autoScanIds = new Set<string>();

export function rememberNovelSourceAutoScan(scanId: string): void {
  autoScanIds.add(scanId);
  if (autoScanIds.size > 100) {
    const oldest = autoScanIds.values().next().value;
    if (oldest) autoScanIds.delete(oldest);
  }
}

export function isNovelSourceAutoScan(scanId: string): boolean {
  return autoScanIds.has(scanId);
}