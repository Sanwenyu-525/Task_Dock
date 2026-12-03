//! 网站图标（真实 Favicon）：前端只负责状态与展示，网络与缓存全部在后端。
//!
//! 并发控制：同一 WebView 内最多 4 个并发请求；同一 origin 共享结果，
//! 多张卡片不会重复请求。失败回退统一 Globe 图标，不阻塞卡片与打开操作。

import { useEffect, useRef, useState } from "react";
import { Globe } from "lucide-react";
import { navWebsiteFavicon } from "../../../lib/navigation";
import { useLocale } from "../../../hooks/useLocale";

const MAX_CONCURRENT = 4;
const MAX_CACHE_ENTRIES = 200;

/** origin → 已成功加载的 data URL（只缓存成功结果；失败不缓存，允许重试）。 */
const resolved = new Map<string, string>();
const inflight = new Map<string, Promise<string>>();
let active = 0;
const queue: Array<() => void> = [];

function originKey(url: string): string {
  try {
    return new URL(url).origin.toLowerCase();
  } catch {
    return url.trim().toLowerCase();
  }
}

function pump(): void {
  while (active < MAX_CONCURRENT && queue.length > 0) {
    const run = queue.shift();
    run?.();
  }
}

function withSlot<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const run = () => {
      active += 1;
      task()
        .then(resolve, reject)
        .finally(() => {
          active = Math.max(0, active - 1);
          pump();
        });
    };
    if (active < MAX_CONCURRENT) run();
    else queue.push(run);
  });
}

function remember(origin: string, dataUrl: string): void {
  resolved.set(origin, dataUrl);
  if (resolved.size > MAX_CACHE_ENTRIES) {
    const oldest = resolved.keys().next().value;
    if (oldest !== undefined) resolved.delete(oldest);
  }
}

function load(url: string, force: boolean): Promise<string> {
  const origin = originKey(url);
  if (!force) {
    const hit = resolved.get(origin);
    if (hit) return Promise.resolve(hit);
    const pending = inflight.get(origin);
    if (pending) return pending;
    const task = withSlot(() =>
      navWebsiteFavicon(url, false).then((data) => {
        remember(origin, data.data_url);
        return data.data_url;
      }),
    );
    inflight.set(origin, task);
    return task.finally(() => {
      if (inflight.get(origin) === task) inflight.delete(origin);
    });
  }
  return withSlot(() =>
    navWebsiteFavicon(url, true).then((data) => {
      remember(origin, data.data_url);
      return data.data_url;
    }),
  );
}

type IconState =
  | { status: "loading" }
  | { status: "ready"; src: string }
  | { status: "fallback" };

interface Props {
  url: string;
  /** 手动「刷新图标」时递增；变化后强制绕过缓存并重新抓取。 */
  refreshKey?: number;
  /** 视觉尺寸（CSS px）；默认 28。 */
  size?: number;
  /** 手动刷新（refreshKey>0）的最终结果：成功/失败由调用方给出 Toast。 */
  onResult?: (ok: boolean) => void;
}

export default function WebsiteFavicon({ url, refreshKey = 0, size = 28, onResult }: Props) {
  const { t } = useLocale();
  const [state, setState] = useState<IconState>({ status: "loading" });
  const onResultRef = useRef(onResult);
  onResultRef.current = onResult;

  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    if (!url.trim()) {
      setState({ status: "fallback" });
      return () => {
        alive = false;
      };
    }
    const force = refreshKey > 0;
    load(url, force)
      .then((dataUrl) => {
        if (!alive) return;
        setState({ status: "ready", src: dataUrl });
        if (force) onResultRef.current?.(true);
      })
      .catch(() => {
        if (!alive) return;
        setState({ status: "fallback" });
        if (force) onResultRef.current?.(false);
      });
    return () => {
      alive = false;
    };
  }, [url, refreshKey]);

  const dimension = { width: size, height: size } as const;

  if (state.status === "ready") {
    return (
      <img
        className="website-favicon is-ready"
        style={dimension}
        src={state.src}
        alt=""
        width={size}
        height={size}
        draggable={false}
        loading="lazy"
      />
    );
  }
  if (state.status === "fallback") {
    return (
      <span
        className="website-favicon is-fallback"
        style={dimension}
        title={t("browser.card.iconUnavailable")}
        aria-hidden="true"
      >
        <Globe size={Math.max(12, Math.round(size * 0.55))} strokeWidth={1.7} />
      </span>
    );
  }
  return (
    <span
      className="website-favicon is-loading"
      style={dimension}
      aria-hidden="true"
    />
  );
}
