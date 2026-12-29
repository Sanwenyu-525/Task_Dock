//! 小说工作空间级自动扫描生命周期：进入项目激活，离开/归档停用。
//! 绑定目录的默认来源登记由后端激活命令幂等完成。

import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";

import type { NovelSourceScanChangedEvent } from "../../../lib/contracts/models/novel-sources";
import { novelSourceAutoScanActivate, novelSourceAutoScanDeactivate } from "../../../lib/novelSources";
import { rememberNovelSourceAutoScan } from "./novelSourceAutoScanRegistry";

interface Options {
  projectId: string;
  archived: boolean;
  workspaceRootPath?: string | null;
}

function invokeQuiet(task: () => Promise<unknown>) {
  try {
    void Promise.resolve(task()).catch(() => {});
  } catch {
    // 非 Tauri 运行环境（单测/浏览器静态预览）下静默跳过。
  }
}

export function useNovelSourceAutoScan({ projectId, archived, workspaceRootPath = null }: Options): void {
  const activeProject = useRef<string | null>(null);

  useEffect(() => {
    if (!projectId || archived) {
      activeProject.current = null;
      return;
    }
    activeProject.current = projectId;
    invokeQuiet(() => novelSourceAutoScanActivate(projectId, workspaceRootPath));
  }, [projectId, archived, workspaceRootPath]);

  useEffect(() => {
    if (!projectId) return;
    return () => {
      if (activeProject.current !== projectId) return;
      activeProject.current = null;
      // 延后一拍：开发态 StrictMode 或同步换绑定目录会立即重新激活同一项目，不必先停再启。
      window.setTimeout(() => {
        if (activeProject.current === projectId) return;
        invokeQuiet(() => novelSourceAutoScanDeactivate(projectId));
      }, 0);
    };
  }, [projectId, archived]);

  useEffect(() => {
    if (!projectId || archived || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<NovelSourceScanChangedEvent>("novel-source-scan-changed", (event) => {
      if (event.payload.projectId === projectId && event.payload.trigger === "auto") {
        rememberNovelSourceAutoScan(event.payload.scanId);
      }
    }).then((off) => {
      if (disposed) off();
      else unlisten = off;
    }).catch(() => {});
    return () => { disposed = true; unlisten?.(); };
  }, [archived, projectId]);
}