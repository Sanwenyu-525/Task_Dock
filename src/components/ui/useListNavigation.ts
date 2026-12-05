import { useRef } from "react";

/** label 为 undefined 的项不参与导航。索引始终对应原列表，焦点和选中值由控件管理。 */
export function useListNavigation<T>(items: readonly T[], labelOf: (item: T) => string | undefined) {
  const typed = useRef({ text: "", at: 0 });

  function step(from: number, direction: 1 | -1, prefix = "") {
    let index = from;
    // 列表可能在展开期间被替换。从列表之外开始时，向前取首项、向后取末项。
    if (index < 0 || index >= items.length) index = direction === 1 ? -1 : 0;
    for (let visited = 0; visited < items.length; visited++) {
      index = (index + direction + items.length) % items.length;
      const label = labelOf(items[index]);
      if (label !== undefined && (!prefix || label.toLowerCase().startsWith(prefix))) return index;
    }
    return -1;
  }

  function typeahead(from: number, key: string) {
    const now = Date.now();
    const text = now - typed.current.at > 600 ? key : typed.current.text + key;
    typed.current = { text, at: now };
    const match = step(from, 1, text.toLowerCase());
    return match >= 0 ? match : from;
  }

  return { first: () => step(-1, 1), last: () => step(-1, -1), step, typeahead };
}
