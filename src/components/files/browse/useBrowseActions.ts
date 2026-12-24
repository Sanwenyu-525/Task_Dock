//! 浏览动作共享执行器：胶囊文件面板与完整页文件工作区共用同一套复制 / 系统动作
//! 调用表、忙态互斥与失败归因出口。
//!
//! 单一实现位置：
//! - 剪贴板写入：`copyText`（`lib/clipboard`）只在这里被包一层成功/失败反馈；
//! - 系统动作 IPC：`fsOpen / fsReveal / fsOpenTerminal / fsShowProperties` 的调用表只在此处；
//! - 失败归因：完整页注入 `onSystemFailure`（诊断 + `fw.error.systemAction` toast）；
//!   胶囊缺省时走 `messages.systemFailed` 的内联文案。
//!
//! 不在本 hook 内做：上下文校验（菜单打开后目录/选区是否仍成立由调用方 guard）、
//! 终端错误码翻译（完整页经 `describeSystemError` 注入）。

import { useCallback, useRef, useState } from "react";
import {
  fsOpen,
  fsOpenTerminal,
  fsReveal,
  fsShowProperties,
} from "../../../lib/bridge";
import { copyText as copyTextToClipboard } from "../../../lib/clipboard";
import { errorMessage } from "../../../lib/errors";
import type { TerminalKind } from "../../../lib/filesWorkspace/addressInput";
import { basename } from "../../../lib/filesWorkspace/pathUtils";
import type { MessageKey, MessageParams } from "../../../i18n";
import type { UseLocaleResult } from "../../../hooks/useLocale";

/** 可走系统动作调用表的动作 ID。 */
export type BrowseSystemActionId = "open" | "reveal" | "terminal" | "properties";

export type BrowseActionFeedbackKind = "success" | "error";

/** 两侧各自的文案键表：胶囊用 `capsule.files.*`，完整页用 `fw.*`。 */
export interface BrowseActionMessages {
  /** 复制整条路径成功（胶囊「已复制路径」/ 完整页「已复制 N 条完整路径」）。 */
  copyPathDone: MessageKey;
  /** 复制目录名成功。 */
  copyDirNameDone: MessageKey;
  /** 复制文件名成功。 */
  copyFileNameDone: MessageKey;
  /** 复制失败。 */
  copyFailed: MessageKey;
  /** 各系统动作失败的兜底文案键（完整页会被 `onSystemFailure` 接管）。 */
  systemFailed: Record<BrowseSystemActionId, MessageKey>;
}

/** 胶囊口径：文案与现网逐字一致（见 `src/locales/zh-CN/capsule-shell.ts`）。 */
export const CAPSULE_BROWSE_MESSAGES: BrowseActionMessages = {
  copyPathDone: "capsule.files.copied",
  copyDirNameDone: "capsule.files.copiedDirName",
  copyFileNameDone: "capsule.files.copiedName",
  copyFailed: "capsule.files.copyFailed",
  systemFailed: {
    open: "capsule.files.openFailed",
    reveal: "capsule.files.revealFailed",
    terminal: "capsule.files.terminalFailed",
    properties: "capsule.files.propertiesFailed",
  },
};

/**
 * 完整页口径：复制成功区分菜单「已复制 N 项文本」与操作条「已复制 N 条完整路径」；
 * 系统动作失败由注入的 `onSystemFailure` 接管诊断与 `fw.error.systemAction` toast，
 * 这里的 `systemFailed` 仅作占位。
 */
export const FULL_PAGE_BROWSE_MESSAGES: BrowseActionMessages = {
  copyPathDone: "fw.quick.pathsCopied",
  copyDirNameDone: "fw.menu.copyTextSuccess",
  copyFileNameDone: "fw.menu.copyTextSuccess",
  copyFailed: "fw.quick.copyFailed",
  systemFailed: {
    open: "fw.error.systemAction",
    reveal: "fw.error.systemAction",
    terminal: "fw.error.systemAction",
    properties: "fw.error.systemAction",
  },
};

/** 系统动作 IPC 调用表：全仓只有这一处直接引用四个 fs* 系统动作。 */
const SYSTEM_ACTION_RUNNERS: Record<
  BrowseSystemActionId,
  (path: string, kind?: TerminalKind) => Promise<unknown>
> = {
  open: (path) => fsOpen(path),
  reveal: (path) => fsReveal(path),
  terminal: (path, kind) =>
    kind === undefined ? fsOpenTerminal(path) : fsOpenTerminal(path, kind),
  properties: (path) => fsShowProperties(path),
};

/** 裸执行系统动作 IPC（不含忙态/反馈）；供完整页既有封装复用，保证调用表只有一份。 */
export function runBrowseSystemAction(
  action: BrowseSystemActionId,
  path: string,
  kind?: TerminalKind,
): Promise<unknown> {
  return SYSTEM_ACTION_RUNNERS[action](path, kind);
}

/** 裸写剪贴板（不含反馈）；返回是否写入成功。 */
export function copyBrowseText(text: string): Promise<boolean> {
  return copyTextToClipboard(text);
}

export interface UseBrowseActionsArgs {
  t: UseLocaleResult["t"];
  messages: BrowseActionMessages;
  /** 复制成功/失败与兜底系统失败提示：胶囊 → flash 内联；完整页 → showToast。 */
  notify: (text: string, kind: BrowseActionFeedbackKind) => void;
  /** 系统动作失败统一出口（完整页注入 recordSystemActionFailure；缺省走 messages.systemFailed + notify error）。 */
  onSystemFailure?: (
    action: BrowseSystemActionId,
    error: unknown,
    fallbackText: string,
  ) => void;
  /** 系统动作错误展示文案翻译（完整页注入终端错误码翻译；缺省用原始错误信息）。 */
  describeSystemError?: (
    action: BrowseSystemActionId,
    error: unknown,
    kind?: TerminalKind,
  ) => string;
}

export interface BrowseCopyOptions {
  /** 成功提示计数（`{count}` 插值）。 */
  count?: number;
  /** 覆盖默认成功提示键。 */
  doneKey?: MessageKey;
}

export function useBrowseActions(args: UseBrowseActionsArgs) {
  const { messages } = args;
  const [busyPath, setBusyPath] = useState<string | null>(null);
  const busyRef = useRef<string | null>(null);

  // 回调闭包读到最新的注入参数，避免 notify/t 内联重建导致过期闭包。
  const argsRef = useRef(args);
  argsRef.current = args;

  const copyText = useCallback(
    (text: string, opts?: BrowseCopyOptions) => {
      void copyTextToClipboard(text).then((ok) => {
        const current = argsRef.current;
        if (ok) {
          const vars: MessageParams | undefined =
            opts?.count != null ? { count: opts.count } : undefined;
          current.notify(
            current.t(opts?.doneKey ?? current.messages.copyPathDone, vars),
            "success",
          );
        } else {
          current.notify(current.t(current.messages.copyFailed), "error");
        }
      });
    },
    [],
  );

  const copyPath = useCallback(
    (path: string) => {
      copyText(path, { doneKey: messages.copyPathDone });
    },
    [copyText, messages],
  );

  const copyName = useCallback(
    (path: string, isDir: boolean) => {
      copyText(basename(path), {
        doneKey: isDir ? messages.copyDirNameDone : messages.copyFileNameDone,
      });
    },
    [copyText, messages],
  );

  const runSystem = useCallback(
    async (action: BrowseSystemActionId, path: string, kind?: TerminalKind): Promise<boolean> => {
      if (busyRef.current) return false;
      busyRef.current = path;
      setBusyPath(path);
      try {
        await SYSTEM_ACTION_RUNNERS[action](path, kind);
        return true;
      } catch (error) {
        const current = argsRef.current;
        const display =
          current.describeSystemError?.(action, error, kind) ?? errorMessage(error);
        if (current.onSystemFailure) {
          current.onSystemFailure(action, error, display);
        } else {
          current.notify(current.t(current.messages.systemFailed[action]), "error");
        }
        return false;
      } finally {
        busyRef.current = null;
        setBusyPath(null);
      }
    },
    [],
  );

  const open = useCallback((path: string) => runSystem("open", path), [runSystem]);
  const reveal = useCallback((path: string) => runSystem("reveal", path), [runSystem]);
  const terminal = useCallback(
    (path: string, kind?: TerminalKind) => runSystem("terminal", path, kind),
    [runSystem],
  );
  const properties = useCallback(
    (path: string) => runSystem("properties", path),
    [runSystem],
  );

  return {
    busyPath,
    copyPath,
    copyName,
    copyText,
    open,
    reveal,
    terminal,
    properties,
  };
}
