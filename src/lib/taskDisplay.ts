/** 在筛选前按列表内的真实任务标题判重，避免筛选后标识消失。 */
export function duplicateTaskTitles(titles: readonly string[]): Set<string> {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const title of titles) {
    if (seen.has(title)) repeated.add(title);
    seen.add(title);
  }
  return repeated;
}

export function taskCode(id: string): string {
  return /^[a-f0-9]{8}-[a-f0-9-]{27}$/i.test(id) ? id.slice(0, 8) : id;
}

export function taskLabel(title: string, id: string, duplicate: boolean): string {
  return duplicate ? `${title} · #${taskCode(id)}` : title;
}
