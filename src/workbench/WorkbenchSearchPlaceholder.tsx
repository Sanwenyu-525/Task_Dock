//! 顶栏搜索框的占位文案轮播（悬停搜索字段时触发）。
//!
//! - 静止态显示完整占位句；悬停停顿片刻后，按检索范围匀速向左连续滑动；
//! - 轨道末尾克隆首项，整轮以 linear 动画走完一遍后无缝接回首项；
//! - 离开悬停 / 打开搜索面板时立即回到完整占位句的静止态；
//! - 减少动态效果或非精确悬停设备不启动轮播，只保留静止占位句。

import { useEffect, useState, type CSSProperties } from "react";

const HOVER_DELAY_MS = 700;
/** 每条文案匀速滑过视口的时间（毫秒）；整轮时长 = 条数 × 该值。 */
const SLIDE_DURATION_MS = 4000;

export interface WorkbenchSearchPlaceholderProps {
  /** 静止态完整占位句（也是轮播的首项）。 */
  hint: string;
  /** 悬停轮播的短提示（每条独占一屏宽度）。 */
  items: readonly string[];
  /** 外层搜索字段是否处于悬停态；搜索面板打开时应传 false。 */
  hovered: boolean;
}

function canAutoRoll(): boolean {
  if (typeof window.matchMedia !== "function") return true;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  return window.matchMedia("(hover: hover) and (pointer: fine)").matches;
}

export default function WorkbenchSearchPlaceholder({
  hint,
  items,
  hovered,
}: WorkbenchSearchPlaceholderProps) {
  const slides = [hint, ...items];
  const slideCount = slides.length;
  const [rolling, setRolling] = useState(false);

  useEffect(() => {
    if (!hovered || !canAutoRoll()) {
      setRolling(false);
      return;
    }
    const startTimer = window.setTimeout(() => setRolling(true), HOVER_DELAY_MS);
    return () => window.clearTimeout(startTimer);
  }, [hovered]);

  const trackStyle = {
    "--wb-search-ph-slide-count": String(slideCount),
    "--wb-search-ph-duration": `${(slideCount * SLIDE_DURATION_MS) / 1000}s`,
  } as CSSProperties;

  return (
    <span className="wb-search-ph">
      <span
        className={`wb-search-ph-track${rolling ? " is-rolling" : ""}`}
        style={trackStyle}
      >
        {slides.map((slide, i) => (
          <span className="wb-search-ph-item" key={i}>
            {slide}
          </span>
        ))}
        {rolling && (
          <span className="wb-search-ph-item" aria-hidden="true">
            {slides[0]}
          </span>
        )}
      </span>
    </span>
  );
}