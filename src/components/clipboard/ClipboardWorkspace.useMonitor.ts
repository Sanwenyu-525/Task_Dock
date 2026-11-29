//! 从 ClipboardWorkspace 拆出：监听状态快照的读取与派生。
//!
//! 只负责「按活跃态拉一次后端状态 + 派生页头/页脚状态」；授权对话框回写状态
//! 需要复用 setter，因此一并返回，不把状态机复制到调用方。

import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { clipboardStatus, type ClipboardStatus } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { deriveMonitorStatus, type MonitorStatus } from "./ClipboardWorkspace.status";

interface MonitorSettings {
  clipboard_paused?: boolean;
  clipboard_enabled?: boolean;
}

export interface ClipboardMonitor {
  monitor: MonitorStatus;
  statusError: string | null;
  setStatus: Dispatch<SetStateAction<ClipboardStatus | null>>;
  setStatusError: Dispatch<SetStateAction<string | null>>;
}

export function useClipboardMonitor(
  uiActive: boolean,
  settings: MonitorSettings | null | undefined,
): ClipboardMonitor {
  const [status, setStatus] = useState<ClipboardStatus | null>(null);
  /** 状态读取失败：保留旧状态并标记过期，避免把「监听异常」显示成未知/正常 */
  const [statusError, setStatusError] = useState<string | null>(null);

  // 监听状态（区分「已暂停」与「监听线程未启动」）
  useEffect(() => {
    if (!uiActive) return;
    let alive = true;
    clipboardStatus()
      .then((s) => {
        if (alive) {
          setStatus(s);
          setStatusError(null);
        }
      })
      .catch((e) => {
        if (alive) setStatusError(errorMessage(e));
      });
    return () => {
      alive = false;
    };
  }, [uiActive]);

  return {
    monitor: deriveMonitorStatus(status, statusError, settings),
    statusError,
    setStatus,
    setStatusError,
  };
}
