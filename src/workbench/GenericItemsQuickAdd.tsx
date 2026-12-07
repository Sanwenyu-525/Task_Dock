//! 通用事项快速新增：输入草稿、提交互斥与模块离开守卫由本组件统一持有。
import { useRef, useState, type RefObject } from "react";
import { ClipboardList, Plus } from "lucide-react";
import { useModuleGuard } from "../lib/moduleGuard";
import type { WorkspaceActionResult } from "../workspace/workspaceProjectContextTypes";

interface GenericItemsQuickAddProps {
  archived: boolean;
  itemsNoun: string;
  stageHint: string;
  stages: string[];
  titleInputRef: RefObject<HTMLInputElement | null>;
  onAddItem: (title: string, stage: string) => Promise<WorkspaceActionResult | undefined>;
}

export default function GenericItemsQuickAdd({
  archived, itemsNoun, stageHint, stages, titleInputRef, onAddItem,
}: GenericItemsQuickAddProps) {
  const [newItemTitle, setNewItemTitle] = useState("");
  const [newItemStage, setNewItemStage] = useState("");
  const [adding, setAdding] = useState(false);
  const addingRef = useRef(false);

  // 复用壳层模块/项目离开保护；保存失败和旧项目回执都不清空草稿。
  useModuleGuard({
    id: "workspace-items-quick",
    label: `快速添加${itemsNoun}`,
    dirty: newItemTitle.trim() !== "" || newItemStage.trim() !== "" || adding,
    discard: () => {
      if (adding) return;
      setNewItemTitle("");
      setNewItemStage("");
    },
  });

  async function submit() {
    if (addingRef.current || archived) return;
    const title = newItemTitle.trim();
    if (!title) return;
    addingRef.current = true;
    setAdding(true);
    try {
      const result = await onAddItem(newItemTitle, newItemStage);
      if (result === "ok") {
        setNewItemTitle("");
        setNewItemStage("");
      }
    } finally {
      addingRef.current = false;
      setAdding(false);
    }
  }

  return (
    <section className="ws-items-quick" aria-label={`快速添加${itemsNoun}`}>
      <div className="ws-items-quick-head">
        <span className="ws-items-quick-icon" aria-hidden="true">
          <ClipboardList size={16} />
        </span>
        <strong>快速添加{itemsNoun}</strong>
        <span className="ws-meta">按阶段归组，点击状态可依次切换</span>
      </div>
      <div className="ws-items-quick-form">
        <input
          ref={titleInputRef}
          className="ws-input ws-items-title"
          placeholder={`输入${itemsNoun}标题`}
          aria-label={`${itemsNoun}标题`}
          value={newItemTitle}
          onChange={(e) => setNewItemTitle(e.target.value)}
          disabled={archived || adding}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
          }}
        />
        <input
          className="ws-input ws-items-stage"
          placeholder={stageHint}
          aria-label="阶段"
          list="ws-item-stage-options"
          value={newItemStage}
          onChange={(e) => setNewItemStage(e.target.value)}
          disabled={archived || adding}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
          }}
        />
        <datalist id="ws-item-stage-options">
          {stages.map((stage) => <option key={stage} value={stage} />)}
        </datalist>
        <button
          type="button"
          className="ws-btn ws-btn-primary ws-items-add"
          onClick={() => void submit()}
          disabled={archived || adding || !newItemTitle.trim()}
          data-tip={archived ? "项目已归档，恢复后可新增事项" : "添加事项（Enter 也可提交）"}
        >
          <Plus size={12} /> {adding ? "添加中…" : "添加"}
        </button>
      </div>
    </section>
  );
}
