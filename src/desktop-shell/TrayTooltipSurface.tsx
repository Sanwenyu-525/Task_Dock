import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { clampPopoverLeft } from "./dockModel";
import { requestTrayTooltip, useTrayTooltipSnapshot, type TrayTipSnapshot } from "./trayTooltipTransport";
import { useShellTheme } from "./useShellTheme";

// Render only the passive tooltip, never DockPop interactive contents.
function MeasuredTip({ snapshot }: { snapshot: TrayTipSnapshot }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ stageW: number; tipW: number } | null>(null);
  const spec = snapshot.spec!;
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const tip = tipRef.current;
    if (!stage || !tip) return;
    const measure = () => {
      const stageW = Math.floor(stage.getBoundingClientRect().width);
      const tipW = Math.ceil(tip.getBoundingClientRect().width);
      setSize(previous => stageW > 0 && tipW > 0
        ? previous?.stageW === stageW && previous.tipW === tipW ? previous : { stageW, tipW }
        : null);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(stage); observer.observe(tip);
    return () => observer.disconnect();
  }, []);
  const measured = size !== null;
  useEffect(() => {
    // Only a current measured React layout may reveal a previously hidden
    // native surface. The native epoch/seq gate rejects a stale callback.
    if (measured) void requestTrayTooltip({ action: "layoutReady", epoch: snapshot.epoch, seq: snapshot.seq }).catch(() => {});
  }, [measured, size?.stageW, size?.tipW, snapshot.epoch, snapshot.seq]);
  return <div className="ds-window ds-tray-window">
    <div ref={stageRef} className="ds-dockpop-stage">
      <div ref={tipRef} className="ds-island-tip" role="tooltip" style={{
        left: size ? clampPopoverLeft(size.stageW, size.tipW, size.stageW / 2 - spec.anchorRight) : 0,
        bottom: spec.above,
        visibility: measured ? "visible" : "hidden",
        maxWidth: "min(var(--ds-tip-max-w), calc(100% - 16px))",
        boxSizing: "border-box",
      }}>{spec.text}</div>
    </div>
  </div>;
}

export default function TrayTooltipSurface() {
  useShellTheme();
  const snapshot = useTrayTooltipSnapshot("surface");
  // A new exact spec starts with a fresh measurement, not a previous tooltip's width.
  if (!snapshot.active || !snapshot.spec) return null;
  return <MeasuredTip key={`${snapshot.epoch}:${snapshot.seq}`} snapshot={snapshot} />;
}
