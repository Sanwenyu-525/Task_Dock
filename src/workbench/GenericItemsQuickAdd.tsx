//! 通用事项快速新增：输入草稿、提交互斥与模块离开守卫由本组件统一持有。
import { useRef, useState, type RefObject } from "react";
import { ClipboardList, Plus } from "lucide-react";
import { useModuleGuard } from "../lib/moduleGuard";
import type { WorkspaceActionResult } from "../workspace/workspaceProjectContextTypes";
import type { WorkspaceKind } from "../lib/contracts/models";

interface GenericItemsQuickAddProps {
  kind: WorkspaceKind;
  archived: boolean;
  itemsNoun: string;
  stageHint: string;
  stages: string[];
  titleInputRef: RefObject<HTMLInputElement | null>;
  onAddItem: (title: string, stage: string) => Promise<WorkspaceActionResult | undefined>;
}

export default function GenericItemsQuickAdd({
  kind, archived, itemsNoun, stageHint, stages, titleInputRef, onAddItem,
}: GenericItemsQuickAddProps) {
  // 小说 kind 按 round37 原型使用固定占位文案；其余 kind 沿用调用方传入的提示。
  const isNovel = kind === "novel";
  const titlePlaceholder = isNovel ? "事项标题" : `${itemsNoun}标题`;
  const stagePlaceholder = isNovel ? "阶段（可选）" : stageHint;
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
    <section className="ws-items-quick" aria-label={`添加${itemsNoun}`}>
      <div className="ws-items-quick-head">
        <ClipboardList size={14} className="ws-items-quick-ic" aria-hidden="true" />
        <strong className="ws-items-quick-title">添加{itemsNoun}</strong>
      </div>
      <div className="ws-items-quick-form">
        <input
          ref={titleInputRef}
          className="ws-input ws-items-title"
          placeholder={titlePlaceholder}
          aria-label={titlePlaceholder}
          value={newItemTitle}
          onChange={(e) => setNewItemTitle(e.target.value)}
          disabled={archived || adding}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            // 输入法组合中的 Enter 只用于上屏，不提交（与项目其他输入框一致）。
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            void submit();
          }}
        />
        <input
          className="ws-input ws-items-stage"
          placeholder={stagePlaceholder}
          aria-label="阶段"
          list="ws-item-stage-options"
          value={newItemStage}
          onChange={(e) => setNewItemStage(e.target.value)}
          disabled={archived || adding}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            // 输入法组合中的 Enter 只用于上屏，不提交（与项目其他输入框一致）。
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            void submit();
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
          aria-label={isNovel ? `添加${itemsNoun}` : undefined}
        >
          <Plus size={12} aria-hidden="true" /> {adding ? "添加中…" : "添加"}
        </button>
      </div>
    </section>
  );
}
