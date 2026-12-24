import { useCallback } from "react";
import type { UseLocaleResult } from "../../../hooks/useLocale";
import { isLogged, logEvent } from "../../../lib/diagnostics";
import { errorMessage } from "../../../lib/errors";
import { TERMINAL_SUGGESTIONS, type TerminalKind } from "../../../lib/filesWorkspace/addressInput";
import { useUiStore } from "../../../store/useUiStore";
import {
  FULL_PAGE_BROWSE_MESSAGES,
  useBrowseActions,
  type BrowseSystemActionId,
} from "../browse/useBrowseActions";

type ShowToast = ReturnType<typeof useUiStore.getState>["showToast"];

type UsePaneSystemActionsArgs = {
  t: UseLocaleResult["t"];
  showToast: ShowToast;
};

/** 系统动作在 toast 里展示的动作名（完整页口径，键透传）。 */
const SYSTEM_ACTION_LABEL_KEY: Record<BrowseSystemActionId, Parameters<UseLocaleResult["t"]>[0]> = {
  open: "fw.menu.open",
  reveal: "fw.menu.reveal",
  terminal: "fw.menu.openTerminal",
  properties: "fw.menu.nativeProps",
};

/**
 * 系统集成动作（用默认程序打开、资源管理器属性、终端启动）的统一出口。
 *
 * 失败不吞异常也不伪造成功：原始 Error 的归属标记保留，只有未被归属的错误补一条
 * 诊断；展示文案可翻译，但不重新包装 Error，避免同一故障重复记录。
 *
 * IPC 调用表与忙态互斥收敛在共享内核 `useBrowseActions`；本 hook 只负责完整页的
 * 失败归因（诊断 + `fw.error.systemAction` toast）与终端错误码翻译。
 */
export function usePaneSystemActions({ t, showToast }: UsePaneSystemActionsArgs) {
  /**
   * 系统动作失败反馈（FW-SYS-001）：原始错误已由 `invokeCommand` 归属（markLogged），
   * 只有未被归属的错误才补一条诊断；展示文案可翻译，但**不重新包装原始 Error**，
   * 否则会丢失归属标记并重复记录同一故障（R2）。
   */
  const recordSystemActionFailure = useCallback(
    (actionName: string, error: unknown, display: string): void => {
      if (!isLogged(error as object)) {
        logEvent({
          level: "ERROR",
          module: "fileWorkspace",
          action: "system_action",
          event: "system-action-failed",
          status: "failed",
          component: "文件工作区",
          message: `${actionName}失败`,
          metadata: { error: errorMessage(error) },
        });
      }
      showToast(t("fw.error.systemAction", { action: actionName, error: display }), {
        kind: "error",
      });
    },
    [showToast, t],
  );

  /** 终端展示名：建议项与错误文案共用同一份映射，避免两处各写一套。 */
  const terminalLabel = useCallback(
    (kind: TerminalKind): string => {
      const meta = TERMINAL_SUGGESTIONS.find((item) => item.terminal === kind);
      return meta ? t(meta.labelKey) : kind;
    },
    [t],
  );

  /**
   * 终端启动失败文案。Rust 返回稳定码 `FS_TERMINAL_NOT_INSTALLED:<kind>` /
   * `FS_TERMINAL_LAUNCH_FAILED:<kind>` / `FS_TERMINAL_UNC_UNSUPPORTED:cmd` /
   * `FS_TERMINAL_PATH_*`；未识别的错误原样透出（不吞异常、不伪造成功）。
   */
  const describeTerminalError = useCallback(
    (error: unknown, kind?: TerminalKind): string => {
      const raw = errorMessage(error);
      if (raw.includes("FS_TERMINAL_NOT_INSTALLED")) {
        return t("fw.terminal.notInstalled", {
          terminal: kind ? terminalLabel(kind) : t("fw.address.wt"),
        });
      }
      if (raw.includes("FS_TERMINAL_UNC_UNSUPPORTED")) {
        return t("fw.terminal.uncUnsupported");
      }
      if (raw.includes("FS_TERMINAL_PATH_NOT_FOUND")) {
        return t("fw.terminal.pathNotFound");
      }
      if (raw.includes("FS_TERMINAL_PATH_DENIED")) {
        return t("fw.terminal.pathDenied");
      }
      if (raw.includes("FS_TERMINAL_PATH_UNAVAILABLE")) {
        return t("fw.terminal.pathUnavailable");
      }
      if (raw.includes("FS_TERMINAL_LAUNCH_FAILED")) {
        return kind
          ? t("fw.terminal.launchFailed", { terminal: terminalLabel(kind) })
          : t("fw.terminal.launchFailedDefault");
      }
      return raw;
    },
    [t, terminalLabel],
  );

  const browse = useBrowseActions({
    t,
    messages: FULL_PAGE_BROWSE_MESSAGES,
    notify: (text, kind) => showToast(text, { kind }),
    onSystemFailure: (action, error, display) =>
      recordSystemActionFailure(t(SYSTEM_ACTION_LABEL_KEY[action]), error, display),
    describeSystemError: (action, error, kind) =>
      action === "terminal" ? describeTerminalError(error, kind) : errorMessage(error),
  });

  /**
   * 系统集成动作统一出口（FW-SYS-001）：不吞异常。
   * 失败转可读 toast；不改变 Rust 侧路径校验语义。
   */
  const runFileSystemAction = useCallback(
    (actionName: string, action: () => Promise<unknown>): void => {
      void (async () => {
        try {
          await action();
        } catch (e) {
          recordSystemActionFailure(actionName, e, errorMessage(e));
        }
      })();
    },
    [recordSystemActionFailure],
  );

  /**
   * 启动终端（目标由调用方固定：当前窗格目录或单个条目）。
   * 失败保留原始 Error 的归属标记，只翻译展示文案，不再 throw 新 Error。
   */
  const launchTerminalAt = useCallback(
    (target: string, kind?: TerminalKind): Promise<boolean> => browse.terminal(target, kind),
    [browse],
  );

  return {
    recordSystemActionFailure,
    runFileSystemAction,
    terminalLabel,
    describeTerminalError,
    launchTerminalAt,
  };
}
