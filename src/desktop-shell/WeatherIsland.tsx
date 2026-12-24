//! 左天气岛（`desktop-shell-weather`）：158×56 胶囊，显示真实天气；点击开合天气面板。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopShellTogglePanel,
  desktopShellWeather,
  type WeatherNow,
} from "../lib/bridge";
import ShellIcon from "./shellIcons";
import { useActivePanel } from "./useActivePanel";
import { useElementSize } from "./useElementSize";
import { useGlassSpotlight } from "./useGlassSpotlight";
import { IslandGlass } from "./IslandGlass";
import { useIslandTooltip, islandTipStyle } from "./useIslandTooltip";
import { useIslandMetrics, useShellBackdrop } from "./useShellMetrics";
import { useShellTheme } from "./useShellTheme";
import { aqiBadgeTone } from "./shellDataModel";
import { weatherIconName } from "./weatherIcon";
import { isWeatherCompactScreenWidth } from "./weatherViewport";

export default function WeatherIsland() {
  const [weather, setWeather] = useState<WeatherNow | null>(null);
  const [failed, setFailed] = useState(false);
  const [compact, setCompact] = useState(() =>
    typeof window !== "undefined" && isWeatherCompactScreenWidth(window.screen?.width ?? 0),
  );
  const pillRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const activePanel = useActivePanel();
  const backdrop = useShellBackdrop("weather");
  useShellTheme();
  useGlassSpotlight(pillRef);

  // 对齐原型 ≤1180px：独立窗口按逻辑屏幕宽度切换紧凑布局，屏幕缩放/分辨率变化时同步。
  useEffect(() => {
    const sync = () => setCompact(isWeatherCompactScreenWidth(window.screen?.width ?? 0));
    sync();
    window.addEventListener("resize", sync);
    const screenTarget = window.screen as Screen & { addEventListener?: (type: string, listener: () => void) => void; removeEventListener?: (type: string, listener: () => void) => void };
    screenTarget.addEventListener?.("change", sync);
    return () => {
      window.removeEventListener("resize", sync);
      screenTarget.removeEventListener?.("change", sync);
    };
  }, []);
  // 主题化提示气泡（AQI 徽标等）：气泡尺寸计入舞台，由窗口向上临时扩展承载。
  const tooltip = useIslandTooltip({ scopeRef: pillRef, stageRef });
  const pillSize = useElementSize(pillRef, []);
  const stageW = pillSize.w > 0 ? Math.max(pillSize.w, tooltip.extraW) : 0;
  const stageH = pillSize.h > 0 ? pillSize.h + tooltip.extraH : 0;
  const stageStyle = pillSize.w > 0 ? { width: stageW, height: stageH } : undefined;
  const tipStyle = islandTipStyle(tooltip.tip, tooltip.size, pillSize.w > 0 ? stageW : 0);
  useIslandMetrics(stageRef, [stageW, stageH]);

  useEffect(() => {
    let alive = true;
    void desktopShellWeather(false)
      .then((data) => {
        if (alive) setWeather(data);
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const toggle = useCallback(() => {
    void desktopShellTogglePanel("weather").catch(() => {});
  }, []);

  const expanded = activePanel === "weather";
  const available = Boolean(weather?.available);
  const temp = available && weather?.temperature != null ? `${Math.round(weather.temperature)}°` : "--°";
  const desc = failed ? "天气暂不可用" : weather ? `${weather.description} · ${weather.city}` : "获取天气…";
  const aqiLevel = available && weather?.aqi_level ? weather.aqi_level : null;
  const aqiTip = weather?.aqi != null ? `空气质量 AQI ${weather.aqi}` : undefined;

  return (
    <div className={`ds-window ds-weather-window${compact ? " ds-weather-compact" : ""}`}>
      <div ref={stageRef} className="ds-weather-stage" style={stageStyle}>
        <div
          ref={pillRef}
          className={`ds-island ds-weather${backdrop ? " has-backdrop" : ""}`}
        >
          <IslandGlass kind="weather" backdrop={backdrop} pillRef={pillRef} />
          <button
            type="button"
            className="ds-weather-btn"
            aria-label={`天气：${desc} ${temp}`}
            aria-expanded={expanded}
            onClick={toggle}
          >
            <span className="ds-w-icon">
              <ShellIcon name={weatherIconName(weather?.icon_key ?? "cloud")} size={18} />
            </span>
            <span className="ds-w-copy">
              <span className="ds-w-temp-row">
                <span className="ds-w-temp">{temp}</span>
                {aqiLevel ? (
                  <span
                    className="ds-w-aqi"
                    data-tone={aqiBadgeTone(aqiLevel)}
                    data-tip={aqiTip}
                  >
                    {aqiLevel === "优" || aqiLevel === "良" ? aqiLevel : aqiLevel.slice(0, 2)}
                  </span>
                ) : null}
              </span>
              <span className="ds-w-desc">{desc}</span>
            </span>
          </button>
        </div>
        {tooltip.tip ? (
          <div ref={tooltip.tipRef} className="ds-island-tip" role="tooltip" style={tipStyle}>
            {tooltip.tip.text}
          </div>
        ) : null}
      </div>
    </div>
  );
}