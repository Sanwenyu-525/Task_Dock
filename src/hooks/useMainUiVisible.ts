//! 完整业务页面只由工作台承载；主窗后台宿主没有完整页面消费者。
import { isWorkbenchHost, useWorkbenchPageActive } from "../lib/windowHost";

export function isMainUiVisible(): boolean { return isWorkbenchHost(); }
export function isFullViewVisible(): boolean { return isWorkbenchHost(); }
export function useMainUiVisible(): boolean {
  const active = useWorkbenchPageActive();
  return isWorkbenchHost() && active !== false;
}
export function useFullViewVisible(): boolean { return useMainUiVisible(); }
