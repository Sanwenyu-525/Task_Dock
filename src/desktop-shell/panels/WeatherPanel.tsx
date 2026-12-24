//! 天气面板：当前天气 + 逐小时预报（Open-Meteo，后端缓存 15 分钟）。

import { useCallback, useEffect, useState } from "react";
import { desktopShellWeather, type WeatherNow } from "../../lib/bridge";
import ShellIcon from "../shellIcons";
import { weatherIconName } from "../weatherIcon";

export default function WeatherPanel() {
  const [weather, setWeather] = useState<WeatherNow | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (refresh: boolean) => {
    setLoading(true);
    try {
      const next = await desktopShellWeather(refresh);
      setWeather(next);
      setError(null);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const available = Boolean(weather?.available);
  const temp = available && weather?.temperature != null ? `${Math.round(weather.temperature)}°` : "--°";

  return (
    <section className="ds-panel ds-weather-panel" role="dialog" aria-label="天气">
      <div className="ds-wp-top">
        <span className="ds-wp-big"><ShellIcon name={weatherIconName(weather?.icon_key)} size={30} /></span>
        <div className="ds-wp-summary">
          <div className="ds-wp-temp">{temp}</div>
          <div className="ds-wp-meta">
            {weather
              ? `${weather.city} · ${weather.description}`
              : loading
                ? "正在获取天气…"
                : "天气暂不可用"}
          </div>
          {available && weather?.aqi != null ? (
            <div className="ds-wp-aqi">
              空气质量 <b>{weather.aqi}</b> · {weather.aqi_level ?? "—"}
            </div>
          ) : null}
        </div>
        <button
          type="button"
          className="ds-wp-refresh"
          data-tip="刷新天气"
          aria-label="刷新天气"
          disabled={loading}
          onClick={() => void load(true)}
        >
          <ShellIcon name="restart" size={15} />
        </button>
      </div>
      {error ? <div className="ds-panel-error" role="alert">{error}</div> : null}
      {available && weather && weather.hourly.length > 0 ? (
        <div className="ds-wp-hours">
          {weather.hourly.map((hour) => (
            <div key={`${hour.time}-${hour.code}`} className="ds-wp-hour">
              <span>{hour.time}</span>
              <ShellIcon name={weatherIconName(hour.key)} size={17} />
              <b>{Math.round(hour.temperature)}°</b>
            </div>
          ))}
        </div>
      ) : (
        <div className="ds-panel-empty">
          {loading
            ? "正在读取逐小时预报…"
            : weather?.location_status === "denied" || weather?.location_status === "unavailable"
              ? "系统定位不可用或未授权；可在设置 → 桌面壳层 → 系统集成中填写手动回退城市。"
              : "离线或定位失败时显示占位；恢复网络后点击刷新即可。"}
        </div>
      )}
      <div className="ds-wp-foot">
        天气数据：Open-Meteo · 定位：
        {weather?.location_source === "manual"
          ? "手动城市"
          : weather?.location_source === "auto"
            ? "Windows 定位"
            : "不可用"}
        {" · "}缓存 15 分钟
      </div>
    </section>
  );
}