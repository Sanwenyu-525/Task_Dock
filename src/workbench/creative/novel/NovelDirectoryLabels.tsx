import type { ReactNode } from "react";
import "./manuscriptDirectory.css";

export function NovelDirectoryVolumeBadge({ volume }: { volume: boolean }) {
  return <span className="manuscript-node-kind" data-kind={volume ? "volume" : "unfiled"} aria-hidden="true">
    {volume ? "卷" : "章"}
  </span>;
}

export function NovelDirectoryChapterLine({
  as: Element = "div", className, ordinal, leading, children,
}: {
  as?: "div" | "span";
  className?: string;
  /** One-based within the original volume; undefined hides it in filter mode. */
  ordinal?: number | null;
  leading?: ReactNode;
  children: ReactNode;
}) {
  return <Element className={className}>
    {leading}
    {ordinal !== undefined && <span className="manuscript-chapter-index" aria-hidden="true">{ordinal ?? "·"}</span>}
    {children}
  </Element>;
}

export function NovelDirectoryWordCount({ count }: { count: number }) {
  return <span className="manuscript-count">{count} 字</span>;
}
