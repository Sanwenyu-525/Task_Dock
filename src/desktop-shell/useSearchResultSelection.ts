//! 两个壳层搜索入口共用：显式选中绑定结果 key，而不是异步结果中的数字位置。

import { useCallback, useEffect, useState } from "react";
import { moveSelection } from "./shellModel";

type Selection =
  | { kind: "automatic" }
  | { kind: "explicit"; key: string }
  | { kind: "cleared" };

const AUTOMATIC: Selection = { kind: "automatic" };
const CLEARED: Selection = { kind: "cleared" };

function resolveIndex(rows: readonly { key: string }[], selection: Selection): number {
  if (rows.length === 0 || selection.kind === "cleared") return -1;
  if (selection.kind === "automatic") return 0;
  return rows.findIndex(row => row.key === selection.key);
}

export function useSearchResultSelection(rows: readonly { key: string }[]) {
  const [selection, setSelection] = useState<Selection>(AUTOMATIC);
  const selectedIndex = resolveIndex(rows, selection);

  useEffect(() => {
    // 选中对象消失后立即不执行 Enter，也不能等同 key 再出现时自动重选。
    if (selection.kind === "explicit" && selectedIndex < 0) {
      setSelection(current => current === selection ? CLEARED : current);
    }
  }, [selection, selectedIndex]);

  const resetSelection = useCallback(() => setSelection(AUTOMATIC), []);
  const selectIndex = useCallback((index: number) => {
    const row = rows[index];
    if (row) setSelection({ kind: "explicit", key: row.key });
  }, [rows]);
  const moveSelected = useCallback((delta: 1 | -1) => {
    if (rows.length === 0) return;
    setSelection(current => {
      const index = resolveIndex(rows, current);
      const next = index < 0
        ? delta > 0 ? 0 : rows.length - 1
        : moveSelection(index, delta, rows.length);
      return { kind: "explicit", key: rows[next].key };
    });
  }, [rows]);

  return { selectedIndex, resetSelection, selectIndex, moveSelected };
}
