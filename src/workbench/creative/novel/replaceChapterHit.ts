import { focusResearchManuscript } from "./chapterResearchManuscript";

/** 只对父编辑器当前选中的命中执行一次原生编辑，沿用正文的输入、撤销和保存流程。 */
export function replaceChapterHit(
  input: HTMLTextAreaElement, draft: string, query: string, replacement: string, start: number,
): string | null {
  const text = draft.replace(/\r\n?/g, "\n");
  const end = start + query.length;
  const current = () => input.isConnected && !input.disabled && !input.readOnly && !input.closest("[inert]") &&
    input.value === text && input.selectionStart === start && input.selectionEnd === end;
  if (!query || !current() || text.slice(start, end) !== query) return "正文或选区已变化，请重新定位。";
  if (!replacement.trim() || replacement === query) return "请输入不同的替换词。";
  if (/[\r\n\0]/.test(replacement)) return "替换词不能包含换行或空字符。";

  const expected = text.slice(0, start) + replacement + text.slice(end);
  if (new TextEncoder().encode(expected).byteLength > 8 * 1024 * 1024) {
    return "替换后正文将超过单章 8 MiB 上限，请缩短替换词。";
  }

  const doc = input.ownerDocument;
  input.focus({ preventScroll: true });
  if (doc.activeElement !== input || !current()) return "正文或选区已变化，请重新定位。";
  // WebView2 的 insertText 将本次替换记入原生撤销栈。直接改 value 会丢失撤销记录。
  try {
    doc.execCommand("insertText", false, replacement);
  } catch {
    return "编辑器未能执行替换，请检查选区后手动修改。";
  }
  if (input.value !== expected) return "未能确认替换结果，请核对本章正文。";

  // 与本章查找一样按非重叠命中计数。跳过新写入的字词，章末不自动回绕。
  const caret = start + replacement.length;
  let next = expected.indexOf(query);
  while (next >= 0 && next < caret) next = expected.indexOf(query, next + query.length);
  if (next < 0) input.setSelectionRange(caret, caret);
  else focusResearchManuscript(input, { start: next, end: next + query.length, text: query });
  return null;
}
