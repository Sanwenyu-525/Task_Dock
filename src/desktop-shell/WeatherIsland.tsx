//! 左天气岛（`desktop-shell-weather`）：158×56 胶囊，显示真实天气；点击开合天气面板。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopShellTogglePanel,
  desktopShellWeather,
  type WeatherNow,
} from "../lib/bridge";
import ShellIcon from "./shellIcons";
import { useActivePanel } from "./useActivePanel";
import { useIslandMetrics, useShellBackdrop } from "./useShellMetrics";
import { useShellTheme } from "./useShellTheme";
import { weatherIconName } from "./weatherIcon";

export default function WeatherIsland() {
  const [weather, setWeather] = useState<WeatherNow | null>(null);
  const [failed, setFailed] = useState(false);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const activePanel = useActivePanel();
  const backdrop = useShellBackdrop("weather");
  useShellTheme();
  useIslandMetrics(pillRef);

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

  return (
    <div className="ds-window ds-weather-window">
      <div
        ref={pillRef}
        className={`ds-island ds-weather${backdrop ? " has-backdrop" : ""}`}
      >
        {backdrop ? (
          <>
            <div
              className="ds-island-backdrop ds-weather-backdrop"
              aria-hidden="true"
              style={{ backgroundImage: `url("${backdrop}")` }}
            />
            <div className="ds-island-tint" aria-hidden="true" />
          </>
        ) : null}
        <span className="ds-liquid-sheen" aria-hidden="true" />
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
            <span className="ds-w-temp">{temp}</span>
            <span className="ds-w-desc">{desc}</span>
          </span>
        </button>
      </div>
    </div>
  );
}