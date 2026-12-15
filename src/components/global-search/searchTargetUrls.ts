//! 搜索结果 → 应用目标网址（取站点真实图标所需）。
//!
//! 搜索结果只携带目标 id，不含 URL；「网址」类应用的真实图标是站点 favicon，
//! 由浏览器工作区统一抓取与缓存（`WebsiteFavicon`）。这里从导航 Store 的权威目标
//! 清单里按 id 取 URL，不另建一份数据：
//! - 目标清单只读一次（模块级单飞），搜索面板反复打开不重复 IPC；
//! - 读取失败不弹错：resolve 到 "error" 或 promise reject 都不抛未捕获异常，
//!   仅复位单飞标志，让下一次打开面板可以重试；
//! - 应用列表页本身也会读同一份清单，命中后这里是纯内存查询。

import { useNavigationStore } from "../../store/useNavigationStore";
import type { NavTarget } from "../../lib/navigation";

let requested = false;

/** 测试用：复位「已请求过」单飞标志，避免跨用例污染。 */
export function resetTargetUrlsRequestForTests(): void {
  requested = false;
}

/**
 * 从目标清单按 id 取真实网址（纯函数）。
 * 清单未就绪（空数组）、id 未命中、URL 为空/纯空白时返回 null，
 * 由图标层保持字母头像回退，不向图标组件透传空网址。
 */
export function resolveTargetUrl(targets: NavTarget[], targetId: string | null): string | null {
  if (!targetId) return null;
  const target = targets.find((t) => t.id === targetId);
  const url = target?.url?.trim();
  return url ? url : null;
}

/** 确保目标清单已请求过（失败后允许下一次面板打开再试；单飞标志只挡并发重复）。 */
export function ensureTargetUrlsLoaded(): void {
  if (requested) return;
  requested = true;
  void useNavigationStore
    .getState()
    .loadTargets()
    .then((outcome) => {
      // 读取失败复位，下次打开可重试；stale/cancelled 由更新的请求负责，
      // 单飞标志本身不做失败后重试，避免在失败链路里循环打 IPC。
      if (outcome === "error") requested = false;
    })
    .catch(() => {
      // loadTargets reject 不得成为未捕获异常；复位后下次打开可重试。
      requested = false;
    });
}

/** 按导航目标 id 取真实网址；不是网址目标、目标清单未就绪时返回 null。 */
export function useSearchTargetUrl(targetId: string | null): string | null {
  return useNavigationStore((s) => resolveTargetUrl(s.targets, targetId));
}
