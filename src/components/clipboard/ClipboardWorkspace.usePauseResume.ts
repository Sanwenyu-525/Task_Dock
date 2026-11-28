//! 从 ClipboardWorkspace.useManageActions 拆出：监听暂停/恢复动作。
//!
//! 职责：经生命周期适配层切换剪贴板暂停意图，写库成功后回读实际监听状态再反馈；
//! 在途期间禁用按钮避免并发意图。状态文案严格区分「已暂停收尾 / 已暂停 / 未确认 /
//! 监听线程未启动」，不冒充资源已释放或监听已恢复。

import { useState } from "react";
import { clipboardStatus, type ClipboardStatus } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { useLifecycleStore } from "../../store/useLifecycleStore";
import type { CopyReportToast } from "./ClipboardWorkspace.copyReport";

interface UsePauseResumeOptions {
  /** 当前派生的暂停意图态（来自监听状态派生） */
  paused: boolean;
  setStatus: (s: ClipboardStatus) => void;
  setStatusError: (e: string | null) => void;
  showToast: CopyReportToast;
}

export function usePauseResume({ paused, setStatus, setStatusError, showToast }: UsePauseResumeOptions) {
  /** 暂停/恢复在途：按钮禁用并显示 loading，避免快速连点制造并发意图。 */
  const [pauseBusy, setPauseBusy] = useState(false);

  async function togglePause() {
    if (pauseBusy) return;
    const nextPaused = !paused;
    setPauseBusy(true);
    try {
      // 统一走生命周期适配层（内部写既有 clipboard_paused 设置键）：
      // 设置页、胶囊与资源管理使用同一份意图，不存在第二套暂停状态。
      const result = await useLifecycleStore.getState().setPaused("clipboard", nextPaused);
      if (result === "failed") {
        const reason = useLifecycleStore.getState().errors.clipboard;
        showToast(`切换失败：${reason ?? "未知错误"}`, { kind: "error" });
        return;
      }
      // 写库成功不等于线程已退出/已重建：回读实际状态后再给出反馈。
      const s = await clipboardStatus();
      setStatus(s);
      setStatusError(null);
      if (result === "unconfirmed") {
        // 配置已更新但状态查询失败：只报告“未确认”，不冒充资源已释放/监听已恢复。
        showToast("配置已更新，运行状态未确认（可稍后重试刷新）", { kind: "warning" });
      } else if (nextPaused) {
        const stillDraining = s.monitoring || s.maintenance || s.draining;
        showToast(
          stillDraining
            ? "已暂停记录新内容，采集线程正在安全收尾"
            : "已暂停记录新的剪贴板内容（历史仍可查看）",
          { kind: stillDraining ? "info" : "success" },
        );
      } else if (s.monitoring) {
        showToast("已恢复监听", { kind: "success" });
      } else {
        // 不把「配置已恢复」冒充成「监听已启动」。
        showToast("已恢复记录，监听线程尚未启动，正在重试", { kind: "warning" });
      }
    } catch (e) {
      showToast(`切换失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setPauseBusy(false);
    }
  }

  return { pauseBusy, togglePause };
}
