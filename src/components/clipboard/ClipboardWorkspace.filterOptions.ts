//! 从 ClipboardWorkspace 拆出：侧栏/工具栏里的静态筛选与排序选项常量。
//!
//! 纯数据定义，不含交互逻辑；选项文案与后端筛选键一一对应，改动前先核对 store 查询条件。

/** 内容类型筛选 chips（侧栏「内容类型」）。 */
export const KIND_CHIPS: { id: string; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "text", label: "文字" },
  { id: "url", label: "链接" },
  { id: "html", label: "富文本" },
  { id: "image", label: "图片" },
  { id: "files", label: "文件" },
];

/** 时间范围筛选：0 表示不限；后端按 last_seen_at 截断，不扫描正文。 */
export const TIME_RANGES: { days: number; label: string }[] = [
  { days: 0, label: "全部时间" },
  { days: 1, label: "24 小时" },
  { days: 7, label: "7 天" },
  { days: 30, label: "30 天" },
];

export const SORT_OPTIONS: { id: "recent" | "most_used"; label: string; hint: string }[] = [
  { id: "recent", label: "最近记录", hint: "按采集时间，置顶条目仍优先" },
  { id: "most_used", label: "使用最多", hint: "按复制次数，置顶条目仍优先" },
];
