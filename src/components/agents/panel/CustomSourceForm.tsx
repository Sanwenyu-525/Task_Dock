//! 自 AgentPanel.tsx 原样拆出的子组件：CustomSourceForm。

import { useMemo, useState } from "react";
import { Trash2 } from "lucide-react";
import { createSource, deleteSource } from "../../../lib/bridge";
import { useAgentsStore } from "../../../store/useAgentsStore";
import { errorMessage } from "../../../lib/errors";
import { PRESET_SOURCE_IDS } from "./shared";

export function CustomSourceForm({ onCreated, showToast }: { onCreated: () => Promise<void>; showToast: (m: string, o?: { kind?: "info" | "success" | "error" }) => void }) {
  const [id, setId] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const snapshot = useAgentsStore((s) => s.snapshot);

  const mySources = useMemo(
    () =>
      (snapshot?.sources ?? [])
        .filter((x) => !PRESET_SOURCE_IDS.has(x.id))
        .map((x) => ({ id: x.id, display_name: x.display_name })),
    [snapshot],
  );

  // 表单随外层分组展开，本层不再维护「添加 / 收起」，避免内外两层开合打架
  return (
    <>
      <div className="custom-source-form">
        <input className="input sm" placeholder="来源 ID（如 my-agent）" value={id} onChange={(e) => setId(e.target.value)} />
        <input className="input sm" placeholder="显示名称" value={name} onChange={(e) => setName(e.target.value)} />
        <button
          className="btn sm primary"
          disabled={busy || !id.trim() || !name.trim()}
          onClick={async () => {
            setBusy(true);
            try {
              await createSource(id.trim(), name.trim());
              showToast(`已注册来源 ${id.trim()}：可用 HTTP/文件以 source_id=${id.trim()} 上报`, { kind: "success" });
              setId("");
              setName("");
              await onCreated();
            } catch (e) {
              showToast(`注册 Agent 来源失败：${errorMessage(e)}`, { kind: "error" });
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "注册中…" : "注册"}
        </button>
      </div>
      <div className="endpoint-hint custom-source-note">
        自定义来源不写入任何宿主配置；注册后用 HTTP / 文件投递上报，source_id 必须与注册值一致。
      </div>
      {mySources.length > 0 ? (
        <div className="custom-source-list">
          {mySources.map((s) => (
            <span key={s.id} className="chip">
              {s.display_name}（{s.id}）
              <button
                className="icon-btn sm"
                data-tip="删除来源（保留关联任务与历史链接）"
                aria-label={`删除来源 ${s.id}`}
                onClick={async () => {
                  try {
                    await deleteSource(s.id, false);
                    showToast(`已删除来源 ${s.id}（普通任务不受影响）`, { kind: "success" });
                    await onCreated();
                  } catch (e) {
                    showToast(`删除 Agent 来源失败：${errorMessage(e)}`, { kind: "error" });
                  }
                }}
              >
                <Trash2 size={11} />
              </button>
            </span>
          ))}
        </div>
      ) : (
        <div className="empty-hint">尚未注册自定义来源</div>
      )}
    </>
  );
}
