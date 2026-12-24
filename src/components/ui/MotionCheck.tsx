//! 带状态切换动效的勾选圆点（公共 UI）。
//!
//! 四种动效：
//! - `spring` 轻弹画勾：圆点轻弹 + 对勾描线；
//! - `ripple` 水波扩散：点击处扩出一圈水波；
//! - `flip` 完成归位：圆点翻转落位 + 对勾描线；
//! - `jelly` 果冻挤压：圆点压扁拉长回弹，对勾旋转弹入。
//!
//! 组件是受控的（`checked` + `onChange`），不读写任何业务状态；
//! 动效只由 `checked` 的真实变化触发，首次挂载不播放，尊重 `prefers-reduced-motion`。

import { useEffect, useRef, useState, type ReactNode } from "react";
import "./motion-check.css";

export type MotionCheckVariant = "spring" | "ripple" | "flip" | "jelly";

/** √ 对勾自身的出现 / 消失动效；省略时沿用圆圈变体的默认表现。 */
export type MotionCheckMarkMotion = "draw" | "stamp" | "flip" | "roll";

export interface MotionCheckProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** 动效种类，默认果冻挤压。 */
  variant?: MotionCheckVariant;
  /** 对勾自身动效，例如 `draw` 描线画勾；覆盖 variant 的默认对勾表现。 */
  markMotion?: MotionCheckMarkMotion;
  /** 可选显示在圆点右侧的标签文案（工作空间行内不传，使用自己的标题）。 */
  label?: ReactNode;
  disabled?: boolean;
  /** 写入在途：禁用点击并标记 aria-busy，不改变其他行状态。 */
  busy?: boolean;
  ariaLabel?: string;
  className?: string;
}

export function MotionCheck({
  checked,
  onChange,
  variant = "jelly",
  markMotion,
  label,
  disabled = false,
  busy = false,
  ariaLabel,
  className,
}: MotionCheckProps) {
  const previous = useRef(checked);
  const [motion, setMotion] = useState<{ direction: "in" | "out"; seq: number } | null>(null);

  useEffect(() => {
    if (previous.current === checked) return;
    previous.current = checked;
    setMotion((prev) => ({
      direction: checked ? "in" : "out",
      seq: (prev?.seq ?? 0) + 1,
    }));
  }, [checked]);

  const blocked = disabled || busy;

  return (
    <span
      className={`ui-motion-check-field${className ? " " + className : ""}`}
      data-checked={checked ? "true" : "false"}
    >
      <button
        type="button"
        className="ui-motion-check"
        aria-label={ariaLabel}
        aria-pressed={checked}
        aria-busy={busy || undefined}
        data-variant={variant}
        data-mark-motion={markMotion}
        data-motion={motion?.direction}
        disabled={blocked}
        onClick={() => {
          if (!blocked) onChange(!checked);
        }}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3.2 8.6 6.5 11.7 12.8 4.8" pathLength={1} />
        </svg>
        {variant === "ripple" && motion ? (
          <span
            key={motion.seq}
            className={`ui-motion-check-ripple${motion.direction === "out" ? " is-in" : ""}`}
            aria-hidden="true"
          />
        ) : null}
      </button>
      {label ? <span className="ui-motion-check-label">{label}</span> : null}
    </span>
  );
}

export default MotionCheck;