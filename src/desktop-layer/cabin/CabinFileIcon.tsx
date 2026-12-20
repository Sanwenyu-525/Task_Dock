//! 桌面文件图标：可见时才向现有 `fs_thumbnail` 取本机文件类型图标/缩略图；
//! 取不到或系统不支持时按分区/扩展名回退内置线性图标。不使用 CDN 图片。

import { useEffect, useRef, useState } from "react";
import { AppWindow, File, FileCode2, FileText, Folder, type LucideIcon } from "lucide-react";
import type { DesktopFileItem } from "../../lib/bridge/desktopLayer";
import { fsThumbnail } from "../../lib/bridge/files";

const cache = new Map<string, string | null>();
const inflight = new Map<string, Promise<string | null>>();

function loadThumbnail(path: string): Promise<string | null> {
  if (cache.has(path)) return Promise.resolve(cache.get(path) ?? null);
  const existing = inflight.get(path);
  if (existing) return existing;
  // 优先取缩略图；文档/文件夹/快捷方式无缩略图处理器时由后端回退 Shell 真实类型图标。
  const task = fsThumbnail(path, 64, true)
    .then((url) => {
      const value = url && url.length > 0 ? url : null;
      cache.set(path, value);
      return value;
    })
    .catch(() => {
      cache.set(path, null);
      return null;
    })
    .finally(() => inflight.delete(path));
  inflight.set(path, task);
  return task;
}

function fallbackIcon(item: DesktopFileItem): { icon: LucideIcon; tone: string } {
  if (item.is_dir) return { icon: Folder, tone: "is-folder" };
  if (item.zone === "apps") return { icon: AppWindow, tone: "is-app" };
  if (item.ext === "html" || item.ext === "htm") return { icon: FileCode2, tone: "is-web" };
  if (item.zone === "dev") return { icon: FileCode2, tone: "is-dev" };
  if (item.zone === "docs") return { icon: FileText, tone: "is-doc" };
  return { icon: File, tone: "is-other" };
}

export default function CabinFileIcon({
  item,
  overlay,
}: {
  item: DesktopFileItem;
  /** Windows Shell 叠标（快捷方式箭头 / 同步状态等）PNG data URL。 */
  overlay?: string | null;
}) {
  const holderRef = useRef<HTMLSpanElement>(null);
  const [thumb, setThumb] = useState<string | null>(() => cache.get(item.path) ?? null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const node = holderRef.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || cache.get(item.path) !== undefined) return;
    let alive = true;
    void loadThumbnail(item.path).then((url) => {
      if (alive) setThumb(url);
    });
    return () => {
      alive = false;
    };
  }, [visible, item.path]);

  const fallback = fallbackIcon(item);
  const Fallback = fallback.icon;
  return (
    <span ref={holderRef} className={`dlc-file-icon ${fallback.tone}`} aria-hidden="true">
      {thumb ? <img src={thumb} alt="" draggable={false} /> : <Fallback size={30} strokeWidth={1.6} />}
      {overlay ? (
        <img className="dli-file-badge" src={overlay} alt="" draggable={false} data-testid="desktop-layer-file-badge" />
      ) : null}
    </span>
  );
}