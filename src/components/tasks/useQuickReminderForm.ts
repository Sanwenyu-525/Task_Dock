//! 快速提醒的表单逻辑（完整页与胶囊面板共用，唯一一份校验/创建口径）。
//!
//! 只负责状态与提交：预设/自定义校验、1–1440 分钟边界、创建在途锁、
//! 调用 `useTasksStore.create({ title, remind_at })`（绝对时间由调度器负责）。
//! 视觉与反馈（Toast / 内联提示）由调用方决定，本 hook 不写全局 Toast。

import { useRef, useState } from "react";
import { useTasksStore } from "../../store/useTasksStore";
import { useLocale } from "../../hooks/useLocale";
import { localizedErrorMessage } from "../../i18n/errors";
import type { Task } from "../../lib/bridge";

/** 预设分钟数；文案在渲染时本地化（1 小时仍按分钟存储）。 */
export const QUICK_REMINDER_PRESETS = [5, 10, 15, 30, 60] as const;

/** 自定义上限：24 小时（与后端 snooze 钳制一致）。 */
export const QUICK_REMINDER_MAX_MINUTES = 24 * 60;

export interface QuickReminderFormCallbacks {
  /** 创建成功：调用方据此决定 Toast 或内联提示；hook 已清空标题并收起自定义行。 */
  onCreated?: (task: Task) => void;
  /** 任意失败（校验/创建）时同步回调，便于调用方补内联提示；`error` 状态同时有值。 */
  onError?: (message: string) => void;
}

export function useQuickReminderForm(callbacks: QuickReminderFormCallbacks = {}) {
  const { t } = useLocale();
  const create = useTasksStore((s) => s.create);
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;

  const [title, setTitle] = useState("");
  const [customOpen, setCustomOpen] = useState(false);
  const [hours, setHours] = useState(0);
  const [minutes, setMinutes] = useState(10);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);

  const fail = (message: string) => {
    setError(message);
    callbacksRef.current.onError?.(message);
  };

  async function start(minutesFromNow: number) {
    if (creating) return;
    if (
      !Number.isFinite(minutesFromNow) ||
      minutesFromNow < 1 ||
      minutesFromNow > QUICK_REMINDER_MAX_MINUTES
    ) {
      fail(t("quickReminder.errorRange"));
      return;
    }
    setCreating(true);
    setError("");
    try {
      const remindAt = new Date(Date.now() + minutesFromNow * 60_000).toISOString();
      const task = await create({
        title: title.trim() || t("quickReminder.defaultTitle"),
        remind_at: remindAt,
      });
      setTitle("");
      setCustomOpen(false);
      callbacksRef.current.onCreated?.(task);
    } catch (e) {
      fail(localizedErrorMessage(e));
    } finally {
      setCreating(false);
    }
  }

  function startCustom() {
    const h = Math.round(hours);
    const m = Math.round(minutes);
    if (!(h >= 0 && h <= 23) || !(m >= 0 && m <= 59)) {
      fail(t("quickReminder.errorCustom"));
      return;
    }
    const total = h * 60 + m;
    if (total < 1) {
      fail(t("quickReminder.errorMin"));
      return;
    }
    void start(total);
  }

  function clearError() {
    setError("");
  }

  return {
    title,
    setTitle,
    customOpen,
    setCustomOpen,
    hours,
    setHours,
    minutes,
    setMinutes,
    error,
    creating,
    start,
    startCustom,
    clearError,
  };
}
