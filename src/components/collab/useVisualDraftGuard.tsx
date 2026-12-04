import { useCallback, useEffect, useRef, useState } from "react";
import { Dialog } from "../ui";
import type { ReadVisualEditSession, VisualLeaveResult } from "./editors/visual-edit-session";

type Prompt = {
  action: string;
  mode: "leave" | "export";
  read: ReadVisualEditSession;
  settle: (result: VisualLeaveResult) => void;
};

/** One foreground decision per editor. A second route or export cannot piggyback on it. */
export function useVisualDraftGuard(readSession: () => ReadVisualEditSession | null) {
  const pending = useRef<Prompt | null>(null);
  const resolving = useRef(false);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [saving, setSaving] = useState(false);
  const ask = useCallback((action: string, mode: Prompt["mode"] = "leave"): Promise<VisualLeaveResult> => {
    if (pending.current || resolving.current) return Promise.resolve({ proceed: false });
    const read = readSession();
    const session = read?.();
    if (session?.saving) return Promise.resolve({ proceed: false });
    if (!read || !session?.dirty) return Promise.resolve({ proceed: true });
    return new Promise((settle) => {
      const next = { action, mode, read, settle };
      pending.current = next;
      setPrompt(next);
    });
  }, [readSession]);

  useEffect(() => () => { pending.current?.settle({ proceed: false }); pending.current = null; }, []);

  const choose = async (choice: "cancel" | "secondary" | "save") => {
    const next = pending.current;
    if (!next || resolving.current) return;
    resolving.current = true;
    let result: VisualLeaveResult = { proceed: false };
    try {
      const session = next.read();
      if (choice === "save") {
        setSaving(true);
        const document = await session.save();
        if (document) result = { proceed: true, document };
      } else if (choice === "secondary" && next.mode === "leave") {
        const document = await session.discard();
        result = { proceed: true, document };
      } else if (choice === "secondary") {
        result = { proceed: true };
      }
    } finally {
      if (pending.current === next) {
        pending.current = null;
        setPrompt(null);
        setSaving(false);
        next.settle(result);
      }
      resolving.current = false;
    }
  };

  const dialog = prompt ? (
    <Dialog open title="当前画布有未保存修改" size="sm" dismissOnScrim={false} onClose={() => void choose("cancel")}
      footer={<>
        <button type="button" className="btn small" data-autofocus disabled={saving} onClick={() => void choose("cancel")}>取消</button>
        <button type="button" className="btn small" disabled={saving} onClick={() => void choose("secondary")}>
          {prompt.mode === "export" ? "导出已保存版本" : "放弃修改并继续"}
        </button>
        <button type="button" className="btn primary small" disabled={saving} onClick={() => void choose("save")}>
          {saving ? "正在保存…" : prompt.mode === "export" ? "保存并导出" : "保存并继续"}
        </button>
      </>}>
      <p>{prompt.mode === "export" ? "未保存的草稿不会包含在已保存版本中。" : `请先决定如何处理草稿，再${prompt.action}。`}</p>
    </Dialog>
  ) : null;

  return { ask, dialog };
}
