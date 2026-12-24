// 小说只读页的纯展示函数：字数、更新时间、章节号、封面字与正文分段。
// 不依赖 React Native / SQLite，可独立单测（与原型文案保持一致：1.2 万字 / 今天 14:30 / 12 月 18 日）。

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** 字数：≥ 1 万显示「x.x 万字」（去掉多余的 .0），否则「2,340 字」。 */
export function formatNovelWords(count: number): string {
  const safe = Number.isFinite(count) && count > 0 ? Math.round(count) : 0;
  if (safe >= 10000) {
    const wan = (safe / 10000).toFixed(1).replace(/\.0$/, "");
    return `${wan} 万字`;
  }
  return `${String(safe).replace(/\B(?=(\d{3})+(?!\d))/g, ",")} 字`;
}

/** 更新时间：今天 / 昨天带时刻，更早只显示日期；跨年补年份。 */
export function formatNovelUpdatedAt(timestamp: number, now: number = Date.now()): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  const date = new Date(timestamp);
  const current = new Date(now);
  const startOfDay = (value: Date): number =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(current) - startOfDay(date)) / 86_400_000);
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (dayDiff === 0) return `今天 ${time}`;
  if (dayDiff === 1) return `昨天 ${time}`;
  const monthDay = `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  if (date.getFullYear() !== current.getFullYear()) return `${date.getFullYear()} 年 ${monthDay}`;
  return monthDay;
}

/** 「第 n 章」标签。 */
export function formatChapterNo(no: number): string {
  return `第 ${no > 0 ? Math.trunc(no) : 1} 章`;
}

/** 目录里的两位数序号（01 / 02 …）。 */
export function formatChapterOrdinal(no: number): string {
  return no >= 10 ? String(Math.trunc(no)) : `0${Math.max(1, Math.trunc(no))}`;
}

/** 封面字块：取书名第一个非空白字符，不拆代理对。 */
export function novelCoverChar(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "书";
  const [first] = Array.from(trimmed);
  return first ?? "书";
}

/** 正文按空行 / 换行切成段落，去掉首尾空白与空段。 */
export function splitNovelParagraphs(content: string): string[] {
  return content
    .split(/\r?\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** 封面配色档位（1..3），按 id 稳定散列，同一本书刷新不换色。 */
export function novelTone(id: string): 1 | 2 | 3 {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) % 9973;
  }
  return ((hash % 3) + 1) as 1 | 2 | 3;
}

/** 状态文案：与原型一致，active → 进行中，其余（archived 等）→ 已归档。 */
export function novelStatusLabel(status: string): string {
  return status === "active" ? "进行中" : "已归档";
}