//! 快速设置「电源与电池」子页：电池状态沿用真实系统指标，
//! 电源方案来自 `powercfg /list`，点击方案切换活动电源方案。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopShellPowerState,
  desktopShellSetPowerPlan,
  type BatteryInfo,
  type DesktopShellPowerState,
} from "../../lib/bridge";
import ShellIcon from "../shellIcons";
import { batteryPercentLabel, formatRemainingMinutes } from "../shellDataModel";
import { SubHeader } from "./QuickSubViews";

interface PowerSubViewProps {
  onBack: () => void;
  onSettings: () => void;
  errorText: string | null;
  battery: BatteryInfo | null;
}

export default function PowerSubView({
  onBack,
  onSettings,
  errorText,
  battery,
}: PowerSubViewProps) {
  const [state, setState] = useState<DesktopShellPowerState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const aliveRef = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const next = await desktopShellPowerState();
      if (!aliveRef.current) return;
      setState(next);
      setError(null);
    } catch (cause) {
      if (aliveRef.current) setError(String(cause));
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    void refresh();
    return () => {
      aliveRef.current = false;
    };
  }, [refresh]);

  const choose = (id: string) => {
    if (busyId) return;
    setError(null);
    setBusyId(id);
    void desktopShellSetPowerPlan(id)
      .then((next) => {
        if (aliveRef.current) setState(next);
      })
      .catch((cause) => {
        if (aliveRef.current) setError(String(cause));
      })
      .finally(() => {
        if (aliveRef.current) setBusyId(null);
      });
  };

  const plans = state?.plans ?? [];
  const active = plans.find((plan) => plan.active);
  const subtitle = loading && !state
    ? "正在读取电源方案…"
    : active
      ? `当前：${active.name}`
      : state?.available
        ? "选择电源方案"
        : "打开系统设置";
  const percent =
    battery && battery.percent != null ? batteryPercentLabel(battery.percent) : null;
  const batteryStatus = battery
    ? battery.minutes_remaining
      ? `预计剩余 ${formatRemainingMinutes(battery.minutes_remaining)}`
      : battery.on_ac
        ? "当前由交流电源供电"
        : "剩余使用时间由系统估算"
    : "设备可能使用交流电源供电";
  const batteryHeadline = battery
    ? percent
      ? `${percent}${battery.charging ? " · 充电中" : battery.on_ac ? " · 接通电源" : ""}`
      : "电量未知"
    : "未检测到系统电池";
  const batteryChip = battery
    ? battery.charging || battery.on_ac
      ? "已接通电源"
      : "电池供电"
    : null;
  const shownError = error ?? errorText;

  return (
    <div className="ds-qs-sub ds-power-sub" aria-label="电源与电池">
      <SubHeader title="电源与电池" subtitle={subtitle} onBack={onBack} />
      <div className="ds-qs-subbody">
        <div className={`ds-power-hero${battery ? "" : " is-empty"}`}>
          <span className="ds-power-ic" aria-hidden="true">
            <ShellIcon name="battery" size={22} />
          </span>
          <span className="ds-power-info">
            <b data-tip={batteryHeadline}>{batteryHeadline}</b>
            <span data-tip={batteryStatus}>{batteryStatus}</span>
          </span>
          {batteryChip ? (
            <span
              className={`ds-power-chip${battery?.charging || battery?.on_ac ? "" : " is-battery"}`}
            >
              {batteryChip}
            </span>
          ) : null}
        </div>

        <div className="ds-qs-sec">
          <span>电源方案</span>
          <span>{plans.length}</span>
        </div>
        {loading && !state ? (
          <div className="ds-panel-empty">正在读取系统电源方案…</div>
        ) : plans.length > 0 ? (
          <div className="ds-dev-list" role="group" aria-label="电源方案">
            {plans.map((plan) => (
              <button
                key={plan.id}
                type="button"
                className={`ds-dev-row ds-choice${plan.active ? " is-active" : ""}`}
                aria-label={plan.name}
                aria-pressed={plan.active}
                disabled={busyId !== null && busyId !== plan.id}
                onClick={() => choose(plan.id)}
              >
                <span className="ds-dev-ic">
                  <ShellIcon name={plan.active ? "power" : "leaf"} size={18} />
                </span>
                <span className="ds-dev-info">
                  <b data-tip={plan.name}>{plan.name}</b>
                  <small>
                    {plan.active
                      ? "当前电源方案"
                      : busyId === plan.id
                        ? "正在切换…"
                        : "点击切换电源方案"}
                  </small>
                </span>
                {plan.active ? (
                  <span className="ds-choice-check" aria-hidden="true" />
                ) : (
                  <span className="ds-choice-hint">
                    {busyId === plan.id ? "切换中…" : "切换"}
                  </span>
                )}
              </button>
            ))}
          </div>
        ) : (
          <div className="ds-panel-empty ds-bt-empty">
            <strong>未能读取电源方案</strong>
            <span>
              {state?.message || "系统未返回可用电源方案，可在 Windows 电源设置中查看。"}
            </span>
          </div>
        )}
        {battery ? (
          <div className="ds-panel-note">
            节电模式与电池百分比阈值由 Windows 电源与电池设置管理。
          </div>
        ) : null}
      </div>
      <footer className="ds-qs-subfoot">
        <button type="button" className="ds-qs-link" onClick={onSettings}>
          电源与电池设置
        </button>
        <button type="button" className="ds-qs-link" onClick={() => void refresh()}>
          刷新
        </button>
      </footer>
      {shownError ? (
        <div className="ds-panel-error" role="alert">
          {shownError}
        </div>
      ) : null}
    </div>
  );
}