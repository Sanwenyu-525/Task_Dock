//! 分钟对齐的时钟：只在分钟边界重绘，不用每秒计时；`active` 为假时完全停掉。

import { useEffect, useState } from "react";
import type { LocaleCode } from "../i18n";
import { formatClock, msUntilNextMinute } from "./layerModel";

export function useMinuteClock(active: boolean, locale: LocaleCode) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    let timer = 0;
    // 每次重绘后重新对齐分钟边界，不累积漂移。
    const schedule = () => {
      timer = window.setTimeout(() => {
        setNow(Date.now());
        schedule();
      }, msUntilNextMinute(Date.now()));
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, [active]);

  return formatClock(now, locale);
}
