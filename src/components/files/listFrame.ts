//! 动画帧调度工具：优先 requestAnimationFrame，退化为 16ms 超时（jsdom/隐藏窗口）。
//!
//! 表头列宽拖拽与框选自动滚动共用同一对函数，节流口径一致。

export function scheduleFrame(callback: FrameRequestCallback): number {
  if (typeof window.requestAnimationFrame === "function") return window.requestAnimationFrame(callback);
  return window.setTimeout(() => callback(Date.now()), 16);
}

export function cancelFrame(id: number): void {
  if (typeof window.cancelAnimationFrame === "function") window.cancelAnimationFrame(id);
  else window.clearTimeout(id);
}
