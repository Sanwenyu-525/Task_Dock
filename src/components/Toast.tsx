//! 轻量 Toast 栈，独立显示操作反馈，支持四种状态及可选的操作按钮。
//!
//! 交互契约：
//! - 点击正文不关闭（无操作意义的关闭容易被误触）；关闭只走关闭按钮；
//! - hover / 按钮聚焦时暂停自动消失计时器，移开后重新计时；
//! - 错误/警告停留更久（8s），普通提示 4s，带操作按钮 6s；
//! - 自动消失计时器随卸载清理，不泄漏；动画尊重 prefers-reduced-motion（CSS）。

import { useEffect, useState } from "react";
import { X, CheckCircle2, AlertCircle, AlertTriangle, Info } from "lucide-react";
import { useUiStore, type ToastData } from "../store/useUiStore";

const KIND_ICON = {
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  error: AlertCircle,
} as const;

const EXIT_MS = 240;

function durationFor(toast: ToastData): number {
  if (toast.action) return 6000;
  if (toast.kind === "error" || toast.kind === "warning") return 8000;
  return 4000;
}

function ToastItem({ toast, onDismiss }: { toast: ToastData; onDismiss: (id: number) => void }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [exiting, setExiting] = useState(false);
  const paused = !exiting && (hovered || focused);
  const { id } = toast;
  const duration = durationFor(toast);

  useEffect(() => {
    if (paused) return;
    const fade = window.setTimeout(() => setExiting(true), duration - EXIT_MS);
    const dismiss = window.setTimeout(() => onDismiss(id), duration);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(dismiss);
    };
  }, [duration, id, onDismiss, paused]);

  const Icon = KIND_ICON[toast.kind] ?? Info;
  const diagnostic =
    toast.kind === "error" || toast.kind === "warning"
      ? [toast.code, toast.detail].filter((value) => value && value !== toast.message)
      : [];

  return (
    <div
      className={`toast kind-${toast.kind}`}
      // 错误用 alert（立即播报），其余用 status；Toast 不是导航目标，不抢焦点
      role={toast.kind === "error" ? "alert" : "status"}
      aria-atomic="true"
      data-phase={exiting ? "exiting" : undefined}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      <Icon size={13} className="toast-icon" aria-hidden="true" />
      <span
        className="toast-message"
        data-tip={diagnostic.join(" · ") || undefined}
        onMouseEnter={(event) => {
          const message = event.currentTarget;
          const parts = message.scrollWidth > message.clientWidth + 1
            ? [toast.message, ...diagnostic]
            : diagnostic;
          if (parts.length) message.dataset.tip = parts.join(" · ");
          else delete message.dataset.tip;
        }}
      >
        {toast.message}
      </span>
      {toast.action && (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            // 操作本身失败不能把异常抛进事件处理链（会触发未处理异常兜底）
            try {
              toast.action?.run();
            } catch {
              // 具体失败由 action 内部统一上报
            }
            onDismiss(toast.id);
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button
        type="button"
        className="toast-close"
        aria-label="关闭提示"
        onClick={() => onDismiss(toast.id)}
      >
        <X size={12} aria-hidden="true" />
      </button>
    </div>
  );
}

export interface ToastProps {
  /** 受控预览快照；生产不传，继续读取全局 Store。 */
  toasts?: readonly ToastData[];
  /** 受控预览关闭回调；生产不传，继续调用 Store。 */
  onDismiss?: (id: number) => void;
  /** 位置：top 顶部居中滑入（默认）；corner 右下角浮卡，适合需要停留或带操作的长提示。 */
  placement?: ToastPlacement;
}

/** Toast 位置（2026-12-18 选型 11：B 顶部滑入是默认，D 浮卡带关闭走右下角）。 */
export type ToastPlacement = "top" | "corner";

export default function Toast({
  toasts: controlledToasts,
  onDismiss,
  placement = "top",
}: ToastProps = {}) {
  const storeToasts = useUiStore((s) => s.toasts);
  const storeDismiss = useUiStore((s) => s.dismissToast);
  const list = controlledToasts ?? storeToasts;
  const dismiss = onDismiss ?? storeDismiss;

  if (list.length === 0) return null;
  return (
    <div
      className="toast-stack"
      role="region"
      aria-label="操作提示"
      data-placement={placement}
    >
      {list.map((toast) => (
        <ToastItem key={toast.id} toast={toast} onDismiss={dismiss} />
      ))}
    </div>
  );
}
