//! 图片灯箱的复制原图 / 另存为动作编排：受控复制链路、目标状态 fail-closed
//! 校验、应用内覆盖授权、in-flight 同步守卫与卸载保护。
//! 从 ImageLightbox.tsx 拆出；只处理这两条异步动作及其 busy 状态，不渲染 DOM、
//! 不参与分组切换与视图几何。

import { useEffect, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {
  clipboardCopyItem,
  clipboardPathStatus,
  clipboardSaveImage,
} from "../../lib/bridge";
import { formatBytes } from "../../lib/clipboardUi";
import { useClipboardStore } from "../../store/useClipboardStore";
import { useUiStore } from "../../store/useUiStore";
import type { AskConfirm } from "./types";

export interface UseSaveActionsOptions {
  /** 当前预览条目 id。 */
  currentId: string;
  /** 应用内覆盖确认通道；缺省时「目标已存在」一律按拒绝覆盖处理（绝不写盘）。 */
  askConfirm?: AskConfirm;
}

export interface UseSaveActionsResult {
  /** 动作在途：工具栏复制 / 另存为按钮禁用。 */
  busy: boolean;
  onCopy: () => Promise<void>;
  onSaveAs: () => Promise<void>;
}

export function useSaveActions({ currentId, askConfirm }: UseSaveActionsOptions): UseSaveActionsResult {
  const showToast = useUiStore((s) => s.showToast);
  const [busy, setBusy] = useState(false);
  /**
   * 另存为的同步 in-flight 守卫：busy 是异步 state，连点时第二次 click 可能赶在
   * 重渲染禁用按钮之前进入事件处理，只有 ref 能同步拦住重复写盘。
   */
  const savingRef = useRef(false);
  /**
   * 卸载标记：保存流程跨越原生对话框与后台 IPC，用户可能中途关闭灯箱。
   * 卸载后不再更新组件内的 busy 状态（React 会忽略，但保留旧状态是无意义的）；
   * 全局 Toast 仍展示，保存结果对用户依然可见。
   */
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  /** 只在挂载期更新本地状态。 */
  const setBusyIfMounted = (next: boolean) => {
    if (mountedRef.current) setBusy(next);
  };

  const onCopy = async () => {
    setBusy(true);
    try {
      const r = await clipboardCopyItem(currentId);
      const warn = r.warnings.length > 0 ? `；${r.warnings.join("；")}` : "";
      const partial = r.warnings.length > 0 || r.stats_recorded === false;
      // 写入成功即成功；统计失败等降级项显示「部分成功」，不报告成复制失败
      showToast(`已复制原图${partial ? "（部分成功）" : ""}（${formatBytes(r.bytes)}）${warn}`, {
        kind: partial ? "info" : "success",
      });
      // 统计没落库时不本地加次数，避免 UI 与数据库长期不一致
      if (r.stats_recorded !== false) useClipboardStore.getState().bumpItemCopy(currentId);
    } catch (e) {
      showToast(`复制失败：${String(e)}`, { kind: "error" });
    } finally {
      setBusy(false);
    }
  };

  /**
   * 另存为：系统对话框只负责选路径，覆盖授权属于应用层。
   * - missing  → 无覆盖写入（后端 create_new 原子排他；若目标恰在检查后出现则冲突失败，绝不覆盖）；
   * - ok       → 必须经应用内 ConfirmDialog 明确授权后才以 overwrite=true 交给后端安全替换；
   * - inaccessible / 未知 / 空 / IPC 异常 → fail-closed，绝不写盘。
   * 当前 rfd/IFileSaveDialog 不设置 FOS_OVERWRITEPROMPT，系统对话框成功返回路径不构成
   * 可验证的覆盖授权，因此应用内确认是唯一可靠的授权来源（任务书 P2 授权兜底）。
   */
  const onSaveAs = async () => {
    if (savingRef.current) return; // 连点防护：重复进入直接丢弃，不再走第二次写盘
    savingRef.current = true;
    setBusy(true);
    try {
      const id8 = currentId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8) || "image";
      let chosen: string | null = null;
      try {
        chosen = await save({
          defaultPath: `task-dock-clipboard-${id8}.png`,
          filters: [{ name: "PNG 图片", extensions: ["png"] }],
        });
      } catch (e) {
        // 对话框创建/调用异常（插件不可用、宿主拒绝等）：明确报错，不查状态也不写盘。
        // 这里必须自行捕获：onSaveAs 直接挂在 onClick 上，抛出的 Promise rejection 无人处理。
        showToast(`打开保存对话框失败，未保存：${String(e)}`, { kind: "error" });
        return;
      }
      // 用户取消（原生返回 null/空）：不查状态、不写盘，也不视为错误。
      if (!chosen) return;
      const targetPath = chosen;
      // 目标状态是覆盖授权的唯一依据，必须严格校验：非数组、空数组、首元素非字符串、
      // 未知值、IPC 异常一律按 unknown 处理（fail-closed，不写盘）。
      let targetState: "ok" | "missing" | "inaccessible" | "unknown" = "unknown";
      try {
        const status = await clipboardPathStatus([targetPath]);
        if (Array.isArray(status) && typeof status[0] === "string") {
          const st: string = status[0];
          if (st === "ok" || st === "missing" || st === "inaccessible") targetState = st;
        }
      } catch {
        // 查询失败不猜测目标状态；下方统一按 unknown 提示并拒绝写盘
      }
      if (targetState === "inaccessible") {
        showToast(`目标文件无访问权限，未保存：${targetPath}`, { kind: "error" });
        return;
      }
      if (targetState !== "ok" && targetState !== "missing") {
        showToast(`无法确认目标文件状态，未保存：${targetPath}`, { kind: "error" });
        return;
      }
      /** 真正写盘：错误原样展示，绝不因「目标文件已存在」冲突改用 overwrite=true 静默重试。 */
      const write = async (overwrite: boolean) => {
        savingRef.current = true;
        setBusyIfMounted(true);
        try {
          const bytes = await clipboardSaveImage(currentId, targetPath, overwrite);
          showToast(
            overwrite
              ? `已覆盖保存（${formatBytes(bytes)}）：${targetPath}`
              : `已保存（${formatBytes(bytes)}）：${targetPath}`,
            { kind: "success" },
          );
        } catch (e) {
          showToast(`保存失败：${String(e)}`, { kind: "error" });
        } finally {
          savingRef.current = false;
          setBusyIfMounted(false);
        }
      };
      if (targetState === "missing") {
        // 即使这里判定为 missing，后端仍以 create_new 排他创建；竞态出现的目标不会被覆盖。
        await write(false);
        return;
      }
      // 目标已存在：覆盖写入必须由用户显式授权；没有确认通道时按拒绝处理，绝不静默覆盖。
      if (!askConfirm) {
        showToast(`目标文件已存在，未覆盖：${targetPath}`, { kind: "info" });
        return;
      }
      askConfirm({
        title: "覆盖已存在的文件？",
        detail: `${targetPath} 已存在，覆盖后原文件内容将被替换。`,
        confirmLabel: "覆盖",
        danger: true,
        run: () => write(true),
      });
    } finally {
      savingRef.current = false;
      setBusyIfMounted(false);
    }
  };

  return { busy, onCopy, onSaveAs };
}
