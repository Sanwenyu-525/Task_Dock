/** Bounded, lossless display slices of the selected local snapshot, not editor pagination. */
const PAGE_UNITS = 3200;

function boundary(text: string, nominal: number): number {
  if (nominal <= 0 || nominal >= text.length) return Math.min(text.length, Math.max(0, nominal));
  const left = text.charCodeAt(nominal - 1);
  const right = text.charCodeAt(nominal);
  if ((left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff) ||
      (left === 13 && right === 10)) return nominal - 1;
  return nominal;
}

export function novelDraftPreviewPage(text: string, page: number) {
  const count = Math.max(1, Math.ceil(text.length / PAGE_UNITS));
  const index = Number.isInteger(page) ? Math.max(0, Math.min(count - 1, page)) : 0;
  return { index, count, body: text.slice(boundary(text, index * PAGE_UNITS), boundary(text, (index + 1) * PAGE_UNITS)) };
}
