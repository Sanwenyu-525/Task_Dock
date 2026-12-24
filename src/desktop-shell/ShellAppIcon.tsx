//! 真实应用图标：复用 `nav_app_icon`（按已保存目标 id 提取真实图标；
//! Windows 任务栏固定项未匹配应用库时改用真实 exe 路径提取），
//! 全壳层共享内存缓存 + 并发上限 2；失败或无图标时回退首字母色块。

import { useEffect, useState, type CSSProperties } from "react";
import { navAppIcon, type AppIconData } from "../lib/navigation";
import { fallbackIconHue, fallbackIconInitial } from "./shellModel";

const cache = new Map<string, AppIconData | null>();
const inflight = new Map<string, Promise<AppIconData | null>>();
const queue: Array<() => void> = [];
let active = 0;
const MAX_CONCURRENCY = 2;

function pump(): void {
  while (active < MAX_CONCURRENCY && queue.length > 0) {
    const run = queue.shift();
    if (run) run();
  }
}

function loadAppIcon(targetId: string, exePath?: string, appKey?: string): Promise<AppIconData | null> {
  const cached = cache.get(targetId);
  if (cached !== undefined) return Promise.resolve(cached);
  if (targetId.startsWith("running:hwnd:")) {
    cache.set(targetId, null);
    return Promise.resolve(null);
  }
  const existing = inflight.get(targetId);
  if (existing) return existing;
  const identity = targetId.startsWith("winpin:")
    ? {
        // 未入库固定项：经典快捷方式 / 隐式快捷方式用解析出的 exe；打包应用只有 AUMID。
        exePath: (exePath ?? "").trim() || undefined,
        appKey: (appKey ?? "").trim() || undefined,
      }
    : targetId.startsWith("running:")
      ? { exePath: (exePath ?? "").trim() }
      : targetId.startsWith("installed:")
        ? {
            appKey: (appKey ?? "").trim() || undefined,
            exePath: (exePath ?? "").trim() || undefined,
          }
        : { targetId };
  const task = new Promise<AppIconData | null>((resolve) => {
    queue.push(() => {
      active += 1;
      void navAppIcon(identity)
        .then((icon) => {
          const value = icon && typeof icon.url === "string" && icon.url ? icon : null;
          cache.set(targetId, value);
          resolve(value);
        })
        .catch(() => {
          cache.set(targetId, null);
          resolve(null);
        })
        .finally(() => {
          active -= 1;
          inflight.delete(targetId);
          pump();
        });
    });
    pump();
  });
  inflight.set(targetId, task);
  return task;
}

export function useAppIcon(
  targetId: string,
  displayName: string,
  exePath?: string,
  appKey?: string,
) {
  const [icon, setIcon] = useState<AppIconData | null | undefined>(() => cache.get(targetId));
  useEffect(() => {
    let alive = true;
    const cached = cache.get(targetId);
    if (cached !== undefined) {
      setIcon(cached);
    } else {
      setIcon(undefined);
      void loadAppIcon(targetId, exePath, appKey).then((value) => {
        if (alive) setIcon(value);
      });
    }
    return () => {
      alive = false;
    };
  }, [targetId, exePath, appKey]);
  return { icon: icon ?? null, ready: icon !== undefined, displayName };
}

interface Props {
  targetId: string;
  name: string;
  size: number;
  exePath?: string;
  appKey?: string;
  className?: string;
}

/** 应用图标：有真实图标渲染图片（浅色图标加克制底衬），否则首字母渐变块。 */
export default function ShellAppIcon({ targetId, name, size, exePath, appKey, className }: Props) {
  const { icon } = useAppIcon(targetId, name, exePath, appKey);
  const baseStyle = { "--sz": `${size}px` } as CSSProperties;
  if (icon) {
    const light = Boolean(icon.light);
    return (
      <span
        className={`ds-icon ds-icon--img${light ? " ds-icon--light" : ""}${className ? ` ${className}` : ""}`}
        style={baseStyle}
      >
        <img src={icon.url} alt="" draggable={false} />
      </span>
    );
  }
  const hue = fallbackIconHue(name);
  const style = {
    ...baseStyle,
    "--a": `hsl(${hue} 72% 58%)`,
    "--b": `hsl(${(hue + 34) % 360} 70% 42%)`,
  } as CSSProperties;
  return (
    <span
      className={`ds-icon ds-icon--fallback${className ? ` ${className}` : ""}`}
      style={style}
      aria-hidden="true"
    >
      {fallbackIconInitial(name)}
    </span>
  );
}