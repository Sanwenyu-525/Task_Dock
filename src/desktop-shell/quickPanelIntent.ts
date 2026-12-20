//! 跨壳层窗口的「快速设置直达意图」：右键菜单让快速设置打开时直接进入指定子页或展开音量混合器。
//! 使用同源 localStorage（Tauri 各壳层窗口共享 origin），消费后立即清除，避免后续手动打开误跳转。

export type QuickSubKind = "wifi" | "bt" | "audio" | "power";

export interface QuickPanelIntent {
  sub?: QuickSubKind;
  mixer?: boolean;
}

export const QUICK_PANEL_INTENT_KEY = "taskdock.desktopShell.quickIntent";

const SUBS: readonly QuickSubKind[] = ["wifi", "bt", "audio", "power"];

export function setQuickPanelIntent(intent: QuickPanelIntent): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(QUICK_PANEL_INTENT_KEY, JSON.stringify(intent));
  } catch {
    // 存储不可用时退化为普通打开快速设置。
  }
}

export function readQuickPanelIntent(): QuickPanelIntent | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(QUICK_PANEL_INTENT_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const data = parsed as Record<string, unknown>;
    const sub = typeof data.sub === "string" && SUBS.includes(data.sub as QuickSubKind)
      ? (data.sub as QuickSubKind)
      : undefined;
    const mixer = data.mixer === true ? true : undefined;
    if (!sub && !mixer) return null;
    return { sub, mixer };
  } catch {
    return null;
  }
}

export function clearQuickPanelIntent(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(QUICK_PANEL_INTENT_KEY);
  } catch {
    // 忽略存储异常。
  }
}

export function consumeQuickPanelIntent(): QuickPanelIntent | null {
  const intent = readQuickPanelIntent();
  clearQuickPanelIntent();
  return intent;
}