/** 后端使用不经过 JS number 的十进制单调转换序号，避免大整数精度丢失。 */
export function panelTransitionSeq(value: unknown): string | null {
  return typeof value === "string" && /^(0|[1-9]\d*)$/.test(value) ? value : null;
}

export function newerPanelTransition(previous: string | null, incoming: string | null) {
  if (previous === null) return true;
  if (incoming === null) return false;
  return incoming.length > previous.length || (incoming.length === previous.length && incoming > previous);
}

/** 缺少协议序号或会话的旧版状态只能显示，不授权异步关闭操作。 */
export function confirmedPanelSession(sessionId: unknown, seq: string | null): string | null {
  return seq !== null && typeof sessionId === "string" && sessionId.length ? sessionId : null;
}

export interface PanelSessionGuard {
  sessionId: string | null;
  /** 由 Flyout 事件处理器同步推进，不等待 React 提交卸载。 */
  isCurrent: () => boolean;
}
