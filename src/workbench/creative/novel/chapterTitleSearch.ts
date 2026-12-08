const DIGITS = "零一二三四五六七八九";
const UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

function chapterNumber(token: string): number {
  if (/^\d+$/.test(token)) return Number(token);
  let total = 0;
  let digits = 0;
  for (const char of token) {
    const unit = UNITS[char];
    if (unit) {
      total += (digits || 1) * unit;
      digits = 0;
    } else {
      const digit = DIGITS.indexOf(char === "〇" ? "零" : char === "两" ? "二" : char);
      digits = digits * 10 + digit;
    }
  }
  return total + digits;
}

export function normalizeChapterSearch(text: string): string {
  return text.trim().normalize("NFKC").toLocaleLowerCase().replace(
    /第\s*([0-9]+|[零〇一二两三四五六七八九十百千]+)\s*([章回节])/g,
    (_, number: string, kind: string) => `第${chapterNumber(number)}${kind}`,
  );
}

export function matchesChapterSearch(title: string, normalizedQuery: string): boolean {
  const normalizedTitle = normalizeChapterSearch(title);
  if (!/^\d+$/.test(normalizedQuery)) return normalizedTitle.includes(normalizedQuery);

  const number = Number(normalizedQuery);
  const chapter = /第(\d+)[章回节]/.exec(normalizedTitle)?.[1];
  if (chapter !== undefined) return Number(chapter) === number;
  return (normalizedTitle.match(/\d+/g) ?? []).some((digits) => Number(digits) === number);
}
