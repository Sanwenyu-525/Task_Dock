//! 桌面壳层外观设置区块：玻璃透明度 / 模糊强度 / 圆角 / Dock 波浪开关与强度。
//! 状态从后端回读；滑杆拖动实时预览并防抖保存，保存失败回滚到上次已保存值并提示。
//! 外观变更经 `desktop-shell://appearance` 广播，所有壳层窗口实时同步。

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { RotateCcw } from "lucide-react";
import { Switch } from "../ui";
import {
  desktopShellAppearanceGet,
  desktopShellSetAppearance,
  onDesktopShellAppearance,
  type ShellAppearance,
} from "../../lib/bridge/desktopShell";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { reportError } from "../../lib/errorReport";
import { useLocale } from "../../hooks/useLocale";
import {
  APPEARANCE_RANGES,
  DEFAULT_APPEARANCE,
  DOCK_POSITIONS,
  normalizeAppearance,
  type DockPosition,
} from "../../desktop-shell/shellAppearanceModel";
import "./DesktopShellAppearanceSection.css";

interface SliderRowProps {
  label: string;
  desc: string;
  value: number;
  min: number;
  max: number;
  unit: string;
  disabled?: boolean;
  ariaLabel: string;
  onChange: (value: number) => void;
}

function SliderRow({ label, desc, value, min, max, unit, disabled, ariaLabel, onChange }: SliderRowProps) {
  const fill = ((value - min) / (max - min)) * 100;
  return (
    <div className="ds-appearance-row">
      <span className="ds-appearance-label">
        {label}
        <span className="ds-appearance-desc">{desc}</span>
      </span>
      <input
        type="range"
        className="ds-appearance-range"
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        style={{ "--fill": `${fill}%` } as CSSProperties}
        onChange={(event) => onChange(Number(event.target.value))}
      />
      <span className="ds-appearance-value">{value}{unit}</span>
    </div>
  );
}

export default function DesktopShellAppearanceSection() {
  const { t } = useLocale();
  const [draft, setDraft] = useState<ShellAppearance>(DEFAULT_APPEARANCE);
  const [saveFailed, setSaveFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const draftRef = useRef<ShellAppearance>(DEFAULT_APPEARANCE);
  const savedRef = useRef<ShellAppearance>(DEFAULT_APPEARANCE);
  const pendingRef = useRef<ShellAppearance | null>(null);
  const inFlightRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const lifecycleRef = useRef(0);
  const aliveRef = useRef(false);

  const publishDraft = useCallback((next: ShellAppearance) => {
    draftRef.current = next;
    setDraft(next);
  }, []);

  // IPC 保存的是整份配置：只保留最新待提交值，绝不并行提交旧快照。
  const flushPending = useCallback(async () => {
    if (!aliveRef.current || inFlightRef.current || timerRef.current !== null || pendingRef.current === null) return;
    const lifecycle = lifecycleRef.current;
    const isCurrent = () => aliveRef.current && lifecycleRef.current === lifecycle;
    inFlightRef.current = true;
    setSaving(true);
    try {
      while (isCurrent() && timerRef.current === null && pendingRef.current !== null) {
        const next = pendingRef.current;
        pendingRef.current = null;
        try {
          const persisted = normalizeAppearance(await desktopShellSetAppearance(next));
          if (!isCurrent()) return;
          savedRef.current = persisted;
          // 用户可以在保存期间继续拖动滑杆；旧回包只更新回滚基准。
          if (pendingRef.current === null) {
            publishDraft(persisted);
            setSaveFailed(false);
          }
        } catch (error) {
          reportError(error, { operation: "desktop_shell_set_appearance" });
          if (!isCurrent()) return;
          // 较新的意图仍待写入时，不让旧请求的失败抹掉它。
          if (pendingRef.current === null) {
            publishDraft(savedRef.current);
            setSaveFailed(true);
          }
        }
      }
    } finally {
      if (isCurrent()) {
        inFlightRef.current = false;
        setSaving(false);
      }
    }
  }, [publishDraft]);

  // 先订阅再读快照；回读期间先收到广播时，迟到的初始值不能覆盖它。
  useEffect(() => {
    const lifecycle = ++lifecycleRef.current;
    aliveRef.current = true;
    const isCurrent = () => aliveRef.current && lifecycleRef.current === lifecycle;
    let received = false;
    let unlisten: UnlistenFn | undefined;
    const read = async () => {
      try {
        const appearance = await desktopShellAppearanceGet();
        if (!isCurrent() || received) return;
        const normalized = normalizeAppearance(appearance);
        savedRef.current = normalized;
        publishDraft(normalized);
      } catch (error) {
        if (isCurrent()) reportError(error, { operation: "desktop_shell_appearance_get" });
      } finally {
        if (isCurrent()) setLoading(false);
      }
    };
    void onDesktopShellAppearance((next) => {
      if (!isCurrent()) return;
      received = true;
      const normalized = normalizeAppearance(next);
      savedRef.current = normalized;
      if (!inFlightRef.current && pendingRef.current === null) {
        publishDraft(normalized);
        setSaveFailed(false);
      }
      setLoading(false);
    }).then((fn) => {
      if (!isCurrent()) {
        fn();
        return;
      }
      unlisten = fn;
      if (!received) void read();
    }).catch((error) => {
      if (!isCurrent()) return;
      reportError(error, { operation: "desktop_shell_appearance_listen" });
      if (!received) void read();
    });
    return () => {
      aliveRef.current = false;
      lifecycleRef.current++;
      unlisten?.();
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = null;
      pendingRef.current = null;
      inFlightRef.current = false;
    };
  }, [publishDraft]);

  const updateDraft = (patch: Partial<ShellAppearance>, debounce = true) => {
    if (loading) return;
    const next = normalizeAppearance({ ...draftRef.current, ...patch });
    publishDraft(next);
    pendingRef.current = next;
    setSaveFailed(false);
    // 即时开关/位置/重置合并待保存滑杆值，取消已过时的防抖回调。
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    if (debounce) {
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        void flushPending();
      }, 400);
    } else {
      void flushPending();
    }
  };

  const toggleWave = (enabled: boolean) => {
    updateDraft({ wave_enabled: enabled }, false);
  };

  const setDockPosition = (position: DockPosition) => {
    if (draftRef.current.dock_position === position) return;
    updateDraft({ dock_position: position }, false);
  };

  const resetDefaults = () => {
    updateDraft(DEFAULT_APPEARANCE, false);
  };

  return (
    <div className="ds-appearance-section" data-testid="appearance-section" aria-busy={loading || saving}>
      <div className="ds-appearance-group">
        <div className="ds-appearance-group-title">{t("settings.desktopShell.appearanceGlassGroup")}</div>
        <SliderRow
          label={t("settings.desktopShell.appearanceClarity")}
          desc={t("settings.desktopShell.appearanceClarityDesc")}
          value={draft.clarity}
          min={APPEARANCE_RANGES.clarity.min}
          max={APPEARANCE_RANGES.clarity.max}
          unit="%"
          disabled={loading}
          ariaLabel={t("settings.desktopShell.appearanceClarity")}
          onChange={(value) => updateDraft({ clarity: value })}
        />
        <SliderRow
          label={t("settings.desktopShell.appearanceBlur")}
          desc={t("settings.desktopShell.appearanceBlurDesc")}
          value={draft.blur}
          min={APPEARANCE_RANGES.blur.min}
          max={APPEARANCE_RANGES.blur.max}
          unit="px"
          disabled={loading}
          ariaLabel={t("settings.desktopShell.appearanceBlur")}
          onChange={(value) => updateDraft({ blur: value })}
        />
        <SliderRow
          label={t("settings.desktopShell.appearanceRadius")}
          desc={t("settings.desktopShell.appearanceRadiusDesc")}
          value={draft.radius}
          min={APPEARANCE_RANGES.radius.min}
          max={APPEARANCE_RANGES.radius.max}
          unit="px"
          disabled={loading}
          ariaLabel={t("settings.desktopShell.appearanceRadius")}
          onChange={(value) => updateDraft({ radius: value })}
        />
      </div>

      <div className="ds-appearance-group">
        <div className="ds-appearance-group-title">{t("settings.desktopShell.appearanceLayoutGroup")}</div>
        <div className="ds-appearance-row">
          <span className="ds-appearance-label">
            {t("settings.desktopShell.appearanceDockPosition")}
            <span className="ds-appearance-desc">{t("settings.desktopShell.appearanceDockPositionDesc")}</span>
          </span>
          <div
            className="ds-appearance-seg"
            role="group"
            aria-label={t("settings.desktopShell.appearanceDockPosition")}
          >
            {DOCK_POSITIONS.map((position) => (
              <button
                key={position}
                type="button"
                className={`ds-appearance-seg-btn${draft.dock_position === position ? " is-active" : ""}`}
                data-dock-position={position}
                aria-pressed={draft.dock_position === position}
                disabled={loading || saving}
                onClick={() => setDockPosition(position)}
              >
                {t(`settings.desktopShell.appearanceDockPosition_${position}`)}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="ds-appearance-group">
        <div className="ds-appearance-group-title">{t("settings.desktopShell.appearanceWaveGroup")}</div>
        <div className="ds-appearance-row">
          <span className="ds-appearance-label">
            {t("settings.desktopShell.appearanceWave")}
            <span className="ds-appearance-desc">{t("settings.desktopShell.appearanceWaveDesc")}</span>
          </span>
          <Switch
            checked={draft.wave_enabled}
            disabled={loading || saving}
            ariaLabel={t("settings.desktopShell.appearanceWave")}
            onChange={toggleWave}
          />
        </div>
        <SliderRow
          label={t("settings.desktopShell.appearanceWaveGain")}
          desc={t("settings.desktopShell.appearanceWaveGainDesc")}
          value={draft.wave_gain}
          min={APPEARANCE_RANGES.waveGain.min}
          max={APPEARANCE_RANGES.waveGain.max}
          unit="%"
          disabled={loading || !draft.wave_enabled}
          ariaLabel={t("settings.desktopShell.appearanceWaveGain")}
          onChange={(value) => updateDraft({ wave_gain: value })}
        />
      </div>

      <div className="ds-appearance-actions">
        <button
          type="button"
          className="btn sm"
          data-testid="appearance-reset"
          disabled={loading || saving}
          onClick={resetDefaults}
        >
          <RotateCcw size={12} aria-hidden="true" /> {t("settings.desktopShell.appearanceReset")}
        </button>
      </div>
      {saveFailed ? (
        <div className="setting-note" data-testid="appearance-save-failed" style={{ color: "var(--danger, #dc2626)" }}>
          {t("settings.desktopShell.appearanceSaveFailed")}
        </div>
      ) : null}
    </div>
  );
}
