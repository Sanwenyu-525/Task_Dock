//! 从 ClipboardWorkspace 拆出：删除/清空的离场反馈链。
//!
//! 职责：后端确认前的在途标记、聚焦相邻行锚点记录、离场结束后的静默补位与焦点交接、
//! 统一删除反馈（按后端真实报数，不演成功）、确认框焦点锚点。
//! 定时器在卸载时统一回收；不做常驻轮询。列表/搜索框 ref 由父组件持有并传入。

import { useEffect, useRef, useState } from "react";
import { EXIT_MS, prefersReducedMotion } from "../../lib/motion";
import { errorMessage } from "../../lib/errors";
import type { DeleteReport } from "../../lib/bridge";
import type { AskConfirm } from "./types";

interface ExitFlowOptions {
  listRef: React.RefObject<HTMLDivElement | null>;
  searchRef: React.RefObject<HTMLInputElement | null>;
  load: (opts?: { append?: boolean; silent?: boolean }) => Promise<void>;
  showToast: (message: string, opts: { kind: "warning" | "error" | "success" | "info" }) => void;
  beginExit: (ids: string[], kind: "item" | "group") => void;
  endExit: (ids: string[]) => void;
}

export function useExitFlow({ listRef, searchRef, load, showToast, beginExit, endExit }: ExitFlowOptions) {
  /** 后端尚未确认：目标卡片显示执行中并挡住重复提交 */
  const [pendingIds, setPendingIds] = useState<string[]>([]);
  /** 发起操作时用户所在的卡片：确认框会抢走焦点，等到确认后再取就拿不到了 */
  const confirmAnchor = useRef<string | null>(null);
  const exitTimers = useRef<number[]>([]);
  useEffect(
    () => () => {
      exitTimers.current.forEach((t) => window.clearTimeout(t));
      exitTimers.current = [];
    },
    [],
  );

  /** 焦点在被删卡片上时，先记下相邻行的 id，供离场结束后接管焦点。 */
  function captureFocusAnchor(ids: string[]): string | null {
    const active = document.activeElement;
    let card =
      active instanceof HTMLElement ? active.closest<HTMLElement>("[data-clip-id]") : null;
    // 「更多操作」菜单渲染在 portal 里：触发删除时焦点已不在卡片内。
    // 单条删除按目标 id 反查卡片，否则键盘用户确认后会掉回 body。
    if (!card && ids.length === 1) {
      card =
        Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-clip-id]") ?? []).find(
          (el) => el.dataset.clipId === ids[0],
        ) ?? null;
    }
    if (!card) return null;
    const gone = new Set(ids);
    const rows = Array.from(
      card.parentElement?.querySelectorAll<HTMLElement>("[data-clip-id]") ?? [],
    );
    const self = rows.indexOf(card);
    const alive = (el: HTMLElement) => !gone.has(el.dataset.clipId ?? "");
    const next = rows.slice(self + 1).find(alive);
    const prev = rows.slice(0, Math.max(self, 0)).reverse().find(alive);
    return (next ?? prev)?.dataset.clipId ?? null;
  }

  /** 离场结束：放手让列表补位、静默刷新，并把焦点交还给相邻卡片或搜索框。 */
  function scheduleExitEnd(ids: string[], anchorId: string | null, after?: () => void) {
    const timer = window.setTimeout(
      () => {
        exitTimers.current = exitTimers.current.filter((t) => t !== timer);
        endExit(ids);
        void load({ silent: true });
        if (anchorId) {
          const selector = `[data-clip-id="${CSS.escape(anchorId)}"]`;
          const el = listRef.current?.querySelector<HTMLElement>(selector);
          // 卡片根节点不再是按钮（也不再吃键盘事件），焦点必须落到卡内真实入口：
          // 条目的主预览按钮，分组则退回第一个可用动作按钮，最后才是搜索框。
          const main = el?.querySelector<HTMLElement>(".clip-item-main");
          if (main && main.tagName === "BUTTON") {
            main.focus();
          } else {
            (el?.querySelector<HTMLElement>("button:not([disabled])") ?? searchRef.current)?.focus();
          }
        }
        after?.();
      },
      prefersReducedMotion() ? 0 : EXIT_MS,
    );
    exitTimers.current.push(timer);
  }

  /**
   * 删除的统一反馈链。`countOf` 决定「后端到底删掉了几个目标对象」：
   * 条目看 `deleted`，分组看命令是否成功（`deleted` 只统计连带删除的条目）。
   * 数量为 0 时如实提示并刷新，绝不演一场成功。
   */
  async function runDelete(
    ids: string[],
    kind: "item" | "group",
    invokeDelete: () => Promise<DeleteReport>,
    countOf: (r: DeleteReport) => number,
    report: (deleted: number) => void,
    after?: () => void,
  ) {
    setPendingIds((prev) => [...prev, ...ids]);
    // 优先用发起操作时记下的相邻行；没有（例如批量操作在工具栏发起）就不接管焦点
    const anchorId = confirmAnchor.current ?? captureFocusAnchor(ids);
    confirmAnchor.current = null;
    try {
      const r = await invokeDelete();
      const deleted = countOf(r);
      if (deleted <= 0) {
        showToast("这些内容已经不存在，列表已刷新", { kind: "warning" });
        void load({ silent: true });
        return;
      }
      if (deleted < ids.length) {
        // 后端只删掉一部分，而且报告里说不清是哪几条：整批演离场等于把没删掉的
        // 也伪装成已删除。如实报数并按服务端结果重新同步，剩下由刷新来定性。
        showToast(`选中 ${ids.length} 条，实际删除 ${deleted} 条，其余仍在列表中`, { kind: "warning" });
        void load({ silent: true });
        return;
      }
      beginExit(ids, kind);
      report(deleted);
      scheduleExitEnd(ids, anchorId, after);
    } catch (e) {
      showToast(`删除剪贴板项失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setPendingIds((prev) => prev.filter((x) => !ids.includes(x)));
    }
  }

  const askConfirm: AskConfirm = (opts) => {
    // 确认框打开后会夺走焦点，此刻还没删任何东西，先记下相邻卡片
    confirmAnchor.current = captureFocusAnchor([]);
    setConfirmState({
      title: opts.title,
      detail: opts.detail,
      confirmLabel: opts.confirmLabel ?? "确认",
      danger: opts.danger,
      run: opts.run,
    });
  };

  // 确认框状态由父组件渲染 ConfirmDialog；这里只持有内容，避免 askConfirm
  // 与确认框打开/关闭散落在两处。
  const [confirmState, setConfirmState] = useState<{
    title: string;
    detail?: string;
    confirmLabel: string;
    danger?: boolean;
    run: () => void | Promise<void>;
  } | null>(null);

  function clearConfirmAnchor() {
    confirmAnchor.current = null;
  }

  return {
    pendingIds,
    confirm: confirmState,
    setConfirm: setConfirmState,
    askConfirm,
    runDelete,
    scheduleExitEnd,
    clearConfirmAnchor,
  };
}
