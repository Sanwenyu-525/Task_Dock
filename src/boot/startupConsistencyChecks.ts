import { checkNavigationLayout } from "../lib/consistencyChecks";
import { useSettingsStore } from "../store/useSettingsStore";

let installed = false;

/**
 * 安装一次性一致性校验：设置首次加载完成后执行一次，然后立即退订。
 *
 * 幂等：重复调用（HMR / 多入口）不会重复注册。
 */
export function installStartupConsistencyChecks(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  let unsubscribe: (() => void) | null = null;
  const runOnce = () => {
    const state = useSettingsStore.getState();
    if (!state.settings) return false;
    try {
      checkNavigationLayout(state.settings.navigation_layout);
    } finally {
      unsubscribe?.();
      unsubscribe = null;
    }
    return true;
  };

  if (runOnce()) return;
  try {
    unsubscribe = useSettingsStore.subscribe(() => {
      runOnce();
    });
  } catch {
    // 订阅失败时放弃本次校验（不影响启动）。
  }
}
