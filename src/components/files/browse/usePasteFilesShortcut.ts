//! 文件面板「Ctrl+V 粘贴系统剪贴板文件到目录」共享内核。
//!
//! 快捷键守卫复用 `lib/pasteShortcut`（与暂存架 InboxDropPane / shelf 同一套
//! `shouldHandleShelfPaste` 规则：仅 Ctrl+V、放行输入框/编辑中/弹层/长按 repeat），
//! 不在组件里另写一份键位判断；本 hook 是唯一的监听器实现，组件只提供回调。
//!
//! 读剪贴板走 `lib/filesWorkspace/clipboardPaste`（与完整页共用归一与来源内核）。

import { useEffect, useRef } from "react";
import { shouldHandleShelfPaste } from "../../../lib/pasteShortcut";
import { readSystemClipboardFiles } from "../../../lib/filesWorkspace/clipboardPaste";

export interface PasteFilesShortcutOptions {
  /** 只有当前面板处于「目录可接收粘贴」状态时才启用（首页/位置页/确认视图为 false）。 */
  enabled: boolean;
  /** 复制/预演进行中忽略重复触发（busy 也会让 `shouldHandleShelfPaste` 直接放行）。 */
  busy?: boolean;
  /** 剪贴板文件列表（已归一，恒复制语义）。 */
  onFiles: (files: string[]) => void;
  /** 剪贴板没有文件（纯文本/图片/空）时的内联提示。 */
  onNoFiles?: () => void;
  /** 读取剪贴板失败时的内联提示。 */
  onReadError?: (error: unknown) => void;
}

export function usePasteFilesShortcut({
  enabled,
  busy = false,
  onFiles,
  onNoFiles,
  onReadError,
}: PasteFilesShortcutOptions): void {
  const latest = useRef({ onFiles, onNoFiles, onReadError });
  latest.current = { onFiles, onNoFiles, onReadError };
  const inFlight = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // 快捷键守卫与暂存架共用：输入框内/弹层打开/长按重复/非 Ctrl+V 一律放行。
      if (shouldHandleShelfPaste(event, { busy: busy || inFlight.current })) {
        event.preventDefault();
        inFlight.current = true;
        void (async () => {
          try {
            const source = await readSystemClipboardFiles();
            if (!source) {
              latest.current.onNoFiles?.();
              return;
            }
            latest.current.onFiles(source.files);
          } catch (error) {
            latest.current.onReadError?.(error);
          } finally {
            inFlight.current = false;
          }
        })();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, busy]);
}