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
  const [saving, setSaving] = useState(false);
  const savedRef = useRef<ShellAppearance>(DEFAULT_APPEARANCE);
  const timerRef = useRef<number | null>(null);

  const persist = useCallback(async (next: ShellAppearance) => {
    setSaving(true);
    try {
      const persisted = await desktopShellSetAppearance(next);
      savedRef.current = persisted;
      setDraft(persisted);
      setSaveFailed(false);
    } catch (error) {
      reportError(error, { operation: "desktop_shell_set_appearance" });
      // 保存失败：回滚到上次已保存值，不留假预览。
      setDraft(savedRef.current);
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  }, []);

  const schedulePersist = useCallback(
    (next: ShellAppearance) => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => void persist(next), 400);
    },
    [persist],
  );

  // 启动回读后端外观；失败沿用默认，不阻塞设置页。
  useEffect(() => {
    let alive = true;
    desktopShellAppearanceGet()
      .then((appearance) => {
        if (!alive) return;
        const normalized = normalizeAppearance(appearance);
        savedRef.current = normalized;
        setDraft(normalized);
      })
      .catch((error) => reportError(error, { operation: "desktop_shell_appearance_get" }));
    return () => {
      alive = false;
    };
  }, []);

  // 订阅其他窗口 / 自身保存后的广播，实时同步外观。
  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    void onDesktopShellAppearance((next) => {
      const normalized = normalizeAppearance(next);
      savedRef.current = normalized;
      setDraft(normalized);
      setSaveFailed(false);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, []);

  useEffect(
    () => () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const updateDraft = (patch: Partial<ShellAppearance>) => {
    const next = normalizeAppearance({ ...draft, ...patch });
    setDraft(next);
    schedulePersist(next);
  };

  const toggleWave = (enabled: boolean) => {
    const next = normalizeAppearance({ ...draft, wave_enabled: enabled });
    setDraft(next);
    // 开关即时保存，避免防抖期间状态不一致。
    void persist(next);
  };

  const setDockPosition = (position: DockPosition) => {
    if (draft.dock_position === position) return;
    const next = normalizeAppearance({ ...draft, dock_position: position });
    setDraft(next);
    // 位置属于离散选项，点击即保存并让壳层按新位置重排。
    void persist(next);
  };

  const resetDefaults = () => {
    void persist(normalizeAppearance(DEFAULT_APPEARANCE));
  };

  return (
    <div className="ds-appearance-section" data-testid="appearance-section">
      <div className="ds-appearance-group">
        <div className="ds-appearance-group-title">{t("settings.desktopShell.appearanceGlassGroup")}</div>
        <SliderRow
          label={t("settings.desktopShell.appearanceClarity")}
          desc={t("settings.desktopShell.appearanceClarityDesc")}
          value={draft.clarity}
          min={APPEARANCE_RANGES.clarity.min}
          max={APPEARANCE_RANGES.clarity.max}
          unit="%"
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
                disabled={saving}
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
            disabled={saving}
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
          disabled={!draft.wave_enabled}
          ariaLabel={t("settings.desktopShell.appearanceWaveGain")}
          onChange={(value) => updateDraft({ wave_gain: value })}
        />
      </div>

      <div className="ds-appearance-actions">
        <button
          type="button"
          className="btn sm"
          data-testid="appearance-reset"
          disabled={saving}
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
