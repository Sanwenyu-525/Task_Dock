//! 浏览写操作共享内核（新建文件夹 / 重命名）：能力开关门控 + 名称校验 + IPC 调用
//! + 成功提示 + 成功后刷新通知。
//!
//! 权限规则来自 `BrowseCapabilities`（`CAPSULE_BROWSE` 放行 write、禁止 delete）：
//! 胶囊与完整页都只问 `isBrowseActionAllowed`，不在组件里散落面板类型判断。
//! 失败不吞错：返回 `{ ok: false, reason, message }` 供调用方在行内输入旁展示，允许改名重试。

import { useCallback, useRef, useState } from "react";
import { fsCreateDir, fsRename } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import type { MessageKey } from "../../../i18n";
import type { UseLocaleResult } from "../../../hooks/useLocale";
import { checkEntryName, type EntryNameRejection } from "../../../lib/filesWorkspace/entryName";
import { basename, parentOf } from "../../../lib/filesWorkspace/pathUtils";
import { isBrowseActionAllowed, type BrowseCapabilities } from "./capabilities";

export type BrowseWriteAction = "newFolder" | "rename";

export interface BrowseWriteMessages {
  newFolderOk: MessageKey;
  newFolderFailed: MessageKey;
  renameOk: MessageKey;
  renameFailed: MessageKey;
  nameEmpty: MessageKey;
  nameInvalid: MessageKey;
  nameDuplicate: MessageKey;
  denied: MessageKey;
  busy: MessageKey;
}

/** 胶囊口径文案（见 `src/locales/zh-CN/capsule-shell.ts`）。 */
export const CAPSULE_WRITE_MESSAGES: BrowseWriteMessages = {
  newFolderOk: "capsule.files.newFolderCreated",
  newFolderFailed: "capsule.files.newFolderFailed",
  renameOk: "capsule.files.renamed",
  renameFailed: "capsule.files.renameFailed",
  nameEmpty: "capsule.files.nameEmpty",
  nameInvalid: "capsule.files.nameInvalid",
  nameDuplicate: "capsule.files.nameDuplicate",
  denied: "capsule.files.writeDenied",
  busy: "capsule.files.writeBusy",
};

/** 完整页口径文案：成功提示沿用完整页既有报告键，校验/失败文案与胶囊共用同一套键。 */
export const FULL_PAGE_WRITE_MESSAGES: BrowseWriteMessages = {
  newFolderOk: "fw.report.created",
  newFolderFailed: "capsule.files.newFolderFailed",
  renameOk: "fw.report.renamed",
  renameFailed: "capsule.files.renameFailed",
  nameEmpty: "capsule.files.nameEmpty",
  nameInvalid: "capsule.files.nameInvalid",
  nameDuplicate: "capsule.files.nameDuplicate",
  denied: "capsule.files.writeDenied",
  busy: "capsule.files.writeBusy",
};

export type BrowseWriteResult =
  | { ok: true; name: string; unchanged?: boolean }
  | {
      ok: false;
      reason: EntryNameRejection | "denied" | "busy" | "failed";
      message: string;
    };

export interface UseBrowseWriteOpsArgs {
  t: UseLocaleResult["t"];
  messages?: BrowseWriteMessages;
  /** 成功/拒绝/忙碌提示出口（胶囊 → 内联提示 flash）。 */
  notify: (text: string, kind: "success" | "error" | "info") => void;
  /** 写入成功后通知刷新目录。 */
  onChanged: (dir: string) => void;
  capabilities: BrowseCapabilities;
}

export function useBrowseWriteOps({
  t,
  messages = CAPSULE_WRITE_MESSAGES,
  notify,
  onChanged,
  capabilities,
}: UseBrowseWriteOpsArgs) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const notifyRef = useRef(notify);
  const changedRef = useRef(onChanged);
  const tRef = useRef(t);
  notifyRef.current = notify;
  changedRef.current = onChanged;
  tRef.current = t;

  const run = useCallback(
    async (
      action: BrowseWriteAction,
      rawName: string,
      ctx: { dir: string; path?: string; existingNames: readonly string[]; currentName?: string },
    ): Promise<BrowseWriteResult> => {
      const translate = tRef.current;
      if (!isBrowseActionAllowed(action, capabilities)) {
        return { ok: false, reason: "denied", message: translate(messages.denied) };
      }
      if (busyRef.current) {
        return { ok: false, reason: "busy", message: translate(messages.busy) };
      }
      const currentName =
        action === "rename" ? ctx.currentName ?? (ctx.path ? basename(ctx.path) : undefined) : undefined;
      const check = checkEntryName(rawName, { existingNames: ctx.existingNames, currentName });
      if (!check.ok) {
        const key =
          check.reason === "empty"
            ? messages.nameEmpty
            : check.reason === "invalid"
              ? messages.nameInvalid
              : messages.nameDuplicate;
        return { ok: false, reason: check.reason, message: translate(key) };
      }
      // 重命名为原名：无变化，不产生 IPC/提示/刷新，直接关闭编辑态。
      if (action === "rename" && currentName !== undefined && check.name === currentName.trim()) {
        return { ok: true, name: check.name, unchanged: true };
      }
      if (action === "rename" && !ctx.path) {
        return { ok: false, reason: "failed", message: translate(messages.renameFailed) };
      }
      busyRef.current = true;
      setBusy(true);
      try {
        if (action === "newFolder") {
          await fsCreateDir(ctx.dir, check.name);
        } else {
          await fsRename(ctx.path!, check.name);
        }
        notifyRef.current(
          translate(action === "newFolder" ? messages.newFolderOk : messages.renameOk, {
            name: check.name,
          }),
          "success",
        );
        const changedDir =
          action === "rename" && ctx.path ? parentOf(ctx.path) ?? ctx.dir : ctx.dir;
        changedRef.current(changedDir);
        return { ok: true, name: check.name };
      } catch (e) {
        const raw = errorMessage(e).trim();
        return {
          ok: false,
          reason: "failed",
          message:
            raw ||
            translate(action === "newFolder" ? messages.newFolderFailed : messages.renameFailed),
        };
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [capabilities, messages],
  );

  const createFolder = useCallback(
    (rawName: string, ctx: { dir: string; existingNames: readonly string[] }) =>
      run("newFolder", rawName, ctx),
    [run],
  );

  const renameEntry = useCallback(
    (
      rawName: string,
      ctx: { dir: string; path: string; existingNames: readonly string[]; currentName?: string },
    ) => run("rename", rawName, ctx),
    [run],
  );

  return { busy, createFolder, renameEntry };
}