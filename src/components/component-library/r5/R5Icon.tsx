//! R5 组件库使用的线性图标集合，路径与 `prototypes/component-library-r5` 保持一致。
//! 其中调色盘、拼图模式与弯锋毛笔样式图标为组件库既有视觉资产，其余为通用操作图标。
import type { CSSProperties } from "react";

const ICON_PATHS: Record<string, string> = {
  folder: '<path d="M3 6h7l2 2h9v12H3z"/>',
  boxes:
    '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>',
  refresh:
    '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  filter:
    '<path d="M4 6h16M7 12h10M10 18h4"/><circle cx="9" cy="6" r="2" fill="var(--surface)"/><circle cx="15" cy="12" r="2" fill="var(--surface)"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.1M3 12h.1M3 18h.1"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  code: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6m-3-13-2 14"/>',
  palette:
    '<path d="M20.52 13.22A9 9 0 1 0 17.68 18.63A3.3 3.3 0 0 1 20.52 13.22Z"/><circle cx="7.3" cy="10.8" r="1.15" fill="currentColor" stroke="none"/><circle cx="10.7" cy="6.8" r="1.15" fill="currentColor" stroke="none"/><circle cx="15.6" cy="7.7" r="1.15" fill="currentColor" stroke="none"/><circle cx="6.9" cy="15" r="1.15" fill="currentColor" stroke="none"/>',
  pattern:
    '<path d="M3.9 5.9h4.3a2.6 2.6 0 0 1 5.2 0h4.3a1 1 0 0 1 1 1v3.9a2.6 2.6 0 0 1 0 5.2V19.9a1 1 0 0 1-1 1H13.3a2.5 2.5 0 0 0-5 0H3.9a1 1 0 0 1-1-1V6.9a1 1 0 0 1 1-1Z"/>',
  style:
    '<g style="stroke-width:19.75" transform="translate(12.750 12.450) scale(0.08607) translate(-157.6 -160.5)"><g transform="rotate(45 160 160)"><path d="M146 126V48A14 14 0 0 1 174 48V126Z"/><path d="M148 124H172A3.8 3.8 0 0 1 175.7 127L180.8 147.2A5 5 0 0 1 181 152H139A5 5 0 0 1 139.2 147.2L144.3 127A3.8 3.8 0 0 1 148 124Z"/><path d="M134 152H186C191 152 195 156 196 163C201 184 201 208 194 230C189 254 171 278 124 288C132 270 127 251 129 239C130 227 120 216 120 202C120 184 126 160 134 152Z"/></g></g>',
  spark: '<path d="m12 2 2.6 7.4L22 12l-7.4 2.6L12 22l-2.6-7.4L2 12l7.4-2.6z"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  check: '<path d="m5 12 4 4 10-10"/>',
  file: '<path d="M5 3h9l5 5v13H5zM14 3v6h5M8 14h8M8 17h8"/>',
  image:
    '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8" cy="8" r="2"/><path d="m3 18 6-6 4 4 4-5 4 4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2-5.5-2.9L6.5 20l1-6.2L3 9.6l6.2-.9z"/>',
  historyClock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2M3 12a9 9 0 0 1 9-9"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  more: '<path d="M4 12h.1M12 12h.1M20 12h.1"/>',
  workflow:
    '<rect x="3" y="3" width="6" height="6" rx="1"/><rect x="15" y="15" width="6" height="6" rx="1"/><path d="M9 6h6v9M6 9v9h9"/>',
  home: '<path d="m3 10 9-7 9 7v10H3z"/><path d="M9 20v-6h6v6"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M19 5l-2 2M7 17l-2 2"/>',
};

export type R5IconName = keyof typeof ICON_PATHS;

export function R5Icon({
  name,
  size = 16,
  className,
  style,
}: {
  name: string;
  size?: number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
      style={style}
      dangerouslySetInnerHTML={{ __html: ICON_PATHS[name] ?? ICON_PATHS.boxes }}
    />
  );
}