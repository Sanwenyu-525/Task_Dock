//! 顶栏垃圾桶拖放目标：只负责「文件拖拽经过时把落点登记为 trash」。
//! 实际删除由 FilesWorkspacePanel 的统一任务出口执行，组件不直接发 IPC。
//! 职责边界（架构 §2.5.4）：点击导航回收站已归还「文件/回收站」Tabs，
//! 组件是非导航容器，只保留 data-tip 与拖放状态语义（armed/over 两级强调）。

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
}

export default function TrashDropTarget({ enabled }: Props) {
  const { t } = useLocale();
  const ref = useRef<HTMLDivElement>(null);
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
    // 视觉边界即命中区（44×44），只留 4px 容差，不再依赖更大的隐形外扩。
    const pad = 4;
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
    <div
      ref={ref}
      className={`fw-trash-drop${armed ? " is-armed" : ""}${over ? " is-over" : ""}`}
      data-fw-trash-drop
      data-tip={t("fw.drag.trashHint")}
      aria-hidden="true"
    >
      <Trash2 size={22} strokeWidth={1.6} aria-hidden="true" />
    </div>
  );
}
