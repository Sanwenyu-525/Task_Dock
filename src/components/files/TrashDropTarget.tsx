//! 顶栏垃圾桶拖放目标：只负责「文件拖拽经过时把落点登记为 trash」。
//! 实际删除由 FilesWorkspacePanel 的统一任务出口执行，组件不直接发 IPC。

import { useEffect, useState, useRef } from "react";
import { Trash2 } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import {
  getFwDragState,
  subscribeFwDrag,
  TRASH_DROP_PANE_ID,
  updateFwHover,
} from "../../lib/filesWorkspace/interactions";

interface Props {
  /** 回收站数据源下没有文件拖拽，禁用且不显示落点。 */
  enabled: boolean;
  /** 点击（非拖拽）打开回收站；拖拽落点在 pointerup 时由面板处理。 */
  onOpenRecycle: () => void;
}

export default function TrashDropTarget({ enabled, onOpenRecycle }: Props) {
  const { t } = useLocale();
  const ref = useRef<HTMLButtonElement>(null);
  const [drag, setDrag] = useState(getFwDragState);
  useEffect(() => subscribeFwDrag(setDrag), []);
  const armed = enabled && drag.payload?.kind === "files";
  const over = armed && drag.hover?.type === "trash";

  useEffect(() => {
    if (!armed) {
      if (getFwDragState().hover?.type === "trash") {
        updateFwHover(null, TRASH_DROP_PANE_ID);
      }
      return;
    }
    const rect = ref.current?.getBoundingClientRect();
    // 视觉上是 30×30，命中区向四周扩 6px，拖动时不必精确压住图标。
    const pad = 6;
    const inside =
      rect !== undefined &&
      drag.x >= rect.left - pad &&
      drag.x <= rect.right + pad &&
      drag.y >= rect.top - pad &&
      drag.y <= rect.bottom + pad;
    if (inside) {
      if (drag.hover?.type !== "trash") {
        updateFwHover({ type: "trash", paneId: TRASH_DROP_PANE_ID }, TRASH_DROP_PANE_ID);
      }
    } else if (drag.hover?.type === "trash") {
      // 只清自己拥有的落点：进入其它窗格时由该窗格上报新落点，不能在这里抢清。
      updateFwHover(null, TRASH_DROP_PANE_ID);
    }
  }, [armed, drag.hover, drag.x, drag.y]);

  useEffect(
    () => () => {
      if (getFwDragState().hover?.type === "trash") {
        updateFwHover(null, TRASH_DROP_PANE_ID);
      }
    },
    [],
  );

  return (
    <button
      ref={ref}
      type="button"
      className={`fw-trash-drop${armed ? " is-armed" : ""}${over ? " is-over" : ""}`}
      data-fw-trash-drop
      data-tip={t("fw.drag.trashHint")}
      aria-label={t("fw.drag.trashHint")}
      onClick={onOpenRecycle}
    >
      <Trash2 size={15} strokeWidth={1.75} aria-hidden="true" />
    </button>
  );
}
