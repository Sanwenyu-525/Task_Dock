//! 统一搜索会话：把「防抖、取消、代际」收敛到一处，组件不再各自维护 AbortController。
//!
//! 契约见 `contracts.ts` 的 `FileSearchSession` / `SearchSessionService`：
//! - `generation` 单调递增，只有最新一代允许回写进度与结果；
//! - `cancel()` 立即失效当前代，已发出的单次 IPC 不可抢占，但晚到结果必须丢弃；
//! - 会话本身不缓存结果，避免大目录搜索长期占用内存。

import {
  searchWorkspace,
  type SearchOptions,
  type SearchProgress,
  type SearchResult,
  type SearchSource,
} from "./workspaceSearch";
import type { FsEntry } from "../bridge";
import type { FileSearchStatus } from "./contracts";

export interface FileSearchStartInput {
  sources: SearchSource[];
  options: SearchOptions;
  onProgress?: (progress: SearchProgress) => void;
  /** 调用方的补充判据，在计入命中上限前执行。 */
  acceptEntry?: (entry: FsEntry) => boolean;
}

/**
 * 单次会话控制器。一个实例同一时刻只允许一个有效代；`start` 会自动取消上一代。
 *
 * 调用方仍可保留自己的 UI 代际号，但结果/进度是否最新以本控制器的 generation 为准。
 */
export class FileSearchSessionController {
  private seq = 0;
  private controller: AbortController | null = null;
  private status: FileSearchStatus = "idle";

  get generation(): number {
    return this.seq;
  }

  get currentStatus(): FileSearchStatus {
    return this.status;
  }

  /** 开始新一代；返回 null 表示本次已被更新的代取代或取消。 */
  async start(input: FileSearchStartInput): Promise<SearchResult | null> {
    const generation = ++this.seq;
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.status = "running";

    try {
      const result = await searchWorkspace(
        input.sources,
        input.options,
        (progress) => {
          if (generation === this.seq) input.onProgress?.(progress);
        },
        controller.signal,
        input.acceptEntry,
      );
      if (generation !== this.seq) return null;
      this.status = result.cancelled
        ? "cancelled"
        : result.truncated || result.failedDirs > 0
          ? "incomplete"
          : "completed";
      return result;
    } catch (error) {
      if (generation !== this.seq) return null;
      const name = (error as { name?: string }).name;
      this.status = name === "AbortError" ? "cancelled" : "failed";
      throw error;
    } finally {
      if (generation === this.seq) this.controller = null;
    }
  }

  /** 取消当前代；晚到的结果和进度都不得再回写。 */
  cancel(): void {
    if (this.status !== "running") return;
    this.seq += 1;
    this.controller?.abort();
    this.controller = null;
    this.status = "cancelled";
  }

  /** 页面关闭/组件卸载时调用：取消并释放引用。 */
  dispose(): void {
    this.cancel();
    this.controller = null;
  }
}
