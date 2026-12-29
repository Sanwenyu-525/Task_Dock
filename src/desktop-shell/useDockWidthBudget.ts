//! 原生 Dock 余宽的读回：事件使在途结果失效，定时读作丢事件兜底。
import { useEffect, useState } from "react";
import { desktopShellStatus, onDesktopShellStatusChanged } from "../lib/bridge";
import { DOCK_CAPTURE_WIDTH_CSS, LEGACY_DOCK_CAPTURE_WIDTH_CSS } from "./dockModel";

export interface DockBudget {
  width: number | null | undefined;
  state: "initial" | "legacy" | "confirmed" | "unverified";
}

export function useDockWidthBudget(): DockBudget {
  const [budget, setBudget] = useState<DockBudget>({ width: undefined, state: "initial" });
  useEffect(() => {
    let alive = true;
    let epoch = 0;
    let pending = false;
    let queued = false;
    let off: (() => void) | undefined;

    const unverified = () => {
      setBudget((old) => {
        // 未知不能把较小的已确认容量扩大，也不能把旧后端缺省误当作数值 0。
        const width = typeof old.width === "number" ? Math.min(old.width, LEGACY_DOCK_CAPTURE_WIDTH_CSS) : null;
        return old.state === "unverified" && old.width === width ? old : { width, state: "unverified" };
      });
    };
    const request = (invalidate = false) => {
      if (!alive) return;
      if (pending) {
        if (invalidate) { ++epoch; queued = true; }
        return;
      }
      pending = true;
      const current = ++epoch;
      void Promise.resolve().then(desktopShellStatus).then((status) => {
        if (!alive || epoch !== current) return;
        const width = status.dock_width_budget_css;
        if (typeof width === "number" && Number.isFinite(width)) {
          const confirmed = Math.min(DOCK_CAPTURE_WIDTH_CSS, Math.max(0, width));
          setBudget((old) => old.state === "confirmed" && old.width === confirmed
            ? old : { width: confirmed, state: "confirmed" });
        } else if (width === undefined) {
          setBudget((old) => {
            if (typeof old.width === "number") return { width: Math.min(old.width, LEGACY_DOCK_CAPTURE_WIDTH_CSS), state: "unverified" };
            return old.state === "legacy" ? old : { width: undefined, state: "legacy" };
          });
        } else unverified();
      }).catch(() => {
        if (alive && epoch === current) unverified();
      }).finally(() => {
        pending = false;
        if (queued && alive) { queued = false; request(); }
      });
    };
    const invalidate = () => request(true);
    // 不等待事件订阅完成才首次读；订阅完成后补读，覆盖期间遗漏的事件。
    void Promise.resolve().then(() => onDesktopShellStatusChanged((reason) => {
      if (reason === "dock-width-budget") invalidate();
    })).then((fn) => {
      if (!alive) { fn(); return; }
      off = fn;
      invalidate();
    }).catch(() => {});
    request();
    const timer = window.setInterval(() => request(), 2000);
    window.addEventListener("resize", invalidate);
    document.addEventListener("visibilitychange", invalidate);
    return () => {
      alive = false;
      ++epoch;
      off?.();
      window.clearInterval(timer);
      window.removeEventListener("resize", invalidate);
      document.removeEventListener("visibilitychange", invalidate);
    };
  }, []);
  return budget;
}
