//! W6 新建交接包表单；受控草稿由容器持有，提交校验与 IPC 在容器完成。
import type { Dispatch, SetStateAction } from "react";
import { AlertTriangle } from "lucide-react";

import Select from "../../../components/ui/Select";
import type { WorkspaceItem } from "../../../lib/bridge";
import type { GameContentDesignVersion, GameContentImplementationRef } from "./types";
import type { HandoffCreateDraft } from "./handoffModel";

interface GameHandoffCreateFormProps {
  objectRevision: number;
  createDraft: HandoffCreateDraft;
  setCreateDraft: Dispatch<SetStateAction<HandoffCreateDraft>>;
  usingItems: WorkspaceItem[];
  approvedVersions: GameContentDesignVersion[];
  activeRefs: GameContentImplementationRef[];
  implementationError: string | null;
  implementationLoading: boolean;
  onRetryImplementation: () => void;
  formError: string | null;
  busy: boolean;
  submitCreate: () => Promise<void>;
  setCreateOpen: (open: boolean) => void;
}

export default function GameHandoffCreateForm({
  objectRevision,
  createDraft,
  setCreateDraft,
  usingItems,
  approvedVersions,
  activeRefs,
  implementationError,
  implementationLoading,
  onRetryImplementation,
  formError,
  busy,
  submitCreate,
  setCreateOpen,
}: GameHandoffCreateFormProps) {
  return (
        <div className="gc-form gc-handoff-form" data-testid="handoff-create-form">
          <h5>新建对象交接包</h5>
          <p className="gc-muted">
            交接固化当前对象 revision {objectRevision}；保存后对象再变更，该交接将不可回执/核验。
          </p>
          <div className="gc-form-grid">
            <label>
              <span>交接任务 *</span>
              <Select<string>
                ariaLabel="交接任务"
                value={createDraft.taskItemId}
                options={[
                  { value: "", label: "选择未归档制作事项" },
                  ...usingItems.map((item) => ({
                    value: item.id,
                    label: `${item.title}${item.stage ? ` · ${item.stage}` : ""}`,
                  })),
                ]}
                onChange={(value) =>
                  setCreateDraft((prev) => ({ ...prev, taskItemId: value }))
                }
                size="sm"
                block
              />
            </label>
            <label>
              <span>设计版本</span>
              <Select<string>
                ariaLabel="交接设计版本"
                value={createDraft.designVersionId}
                options={[
                  { value: "", label: "不绑定设计版本（明确缺失）" },
                  ...approvedVersions.map((version) => ({
                    value: version.id,
                    label: `v${version.versionNo} · ${version.summary || "无摘要"}`,
                  })),
                ]}
                onChange={(value) =>
                  setCreateDraft((prev) => ({ ...prev, designVersionId: value }))
                }
                size="sm"
                block
              />
            </label>
            <label>
              <span>执行方（可填 Agent ID）</span>
              <input
                value={createDraft.targetAgentId}
                onChange={(event) =>
                  setCreateDraft((prev) => ({
                    ...prev,
                    targetAgentId: event.target.value,
                  }))
                }
                maxLength={120}
                placeholder="留空表示人工交接"
              />
            </label>
            <label>
              <span>上下文预算（1000–30000）</span>
              <input
                type="number"
                min={1000}
                max={30000}
                step={500}
                value={createDraft.contextBudget}
                onChange={(event) =>
                  setCreateDraft((prev) => ({
                    ...prev,
                    contextBudget: event.target.value,
                  }))
                }
              />
            </label>
            <label className="gc-form-full">
              <span>交接摘要 *</span>
              <textarea
                value={createDraft.summary}
                onChange={(event) =>
                  setCreateDraft((prev) => ({ ...prev, summary: event.target.value }))
                }
                rows={2}
                maxLength={2000}
                placeholder="这次要交付什么，为什么现在做"
              />
            </label>
            <label>
              <span>目标（每行一条）</span>
              <textarea
                value={createDraft.goals}
                onChange={(event) =>
                  setCreateDraft((prev) => ({ ...prev, goals: event.target.value }))
                }
                rows={3}
              />
            </label>
            <label>
              <span>非目标（每行一条）</span>
              <textarea
                value={createDraft.nonGoals}
                onChange={(event) =>
                  setCreateDraft((prev) => ({ ...prev, nonGoals: event.target.value }))
                }
                rows={3}
              />
            </label>
            <label>
              <span>允许修改范围（每行一条）</span>
              <textarea
                value={createDraft.allowedScope}
                onChange={(event) =>
                  setCreateDraft((prev) => ({
                    ...prev,
                    allowedScope: event.target.value,
                  }))
                }
                rows={3}
                placeholder="例如 src/combat/dodge.rs"
              />
            </label>
            <label>
              <span>禁止操作（每行一条）</span>
              <textarea
                value={createDraft.forbiddenActions}
                onChange={(event) =>
                  setCreateDraft((prev) => ({
                    ...prev,
                    forbiddenActions: event.target.value,
                  }))
                }
                rows={3}
                placeholder="默认禁止执行引擎、Shell 与任意文件访问"
              />
            </label>
            <label className="gc-form-full">
              <span>验收标准 *（每行一条）</span>
              <textarea
                value={createDraft.acceptanceCriteria}
                onChange={(event) =>
                  setCreateDraft((prev) => ({
                    ...prev,
                    acceptanceCriteria: event.target.value,
                  }))
                }
                rows={3}
                placeholder="独立核验人可复跑、可核对的标准"
              />
            </label>
            <label className="gc-form-full">
              <span>交接人</span>
              <input
                value={createDraft.createdBy}
                onChange={(event) =>
                  setCreateDraft((prev) => ({ ...prev, createdBy: event.target.value }))
                }
                maxLength={120}
              />
            </label>
          </div>

          <div className="gc-handoff-refs">
            <h6>授权工程引用</h6>
            {implementationLoading ? (
              <p className="gc-muted" role="status">正在读取授权工程引用…</p>
            ) : implementationError !== null ? (
              <div className="gc-acceptance-error" role="alert">
                <AlertTriangle size={13} /> 读取授权工程引用失败：{implementationError}
                <button type="button" className="ws-btn ws-btn-quiet" onClick={onRetryImplementation} disabled={busy}>
                  重试读取工程引用
                </button>
              </div>
            ) : activeRefs.length === 0 ? (
              <p className="gc-muted">
                当前对象没有可用的实现引用；交接仍可创建，但 Agent 不应猜测文件路径。
              </p>
            ) : (
              <ul>
                {activeRefs.map((ref) => (
                  <li key={ref.id}>
                    <label className="gc-handoff-check">
                      <input
                        type="checkbox"
                        checked={createDraft.authorizedRefIds.includes(ref.id)}
                        onChange={(event) =>
                          setCreateDraft((prev) => ({
                            ...prev,
                            authorizedRefIds: event.target.checked
                              ? [...prev.authorizedRefIds, ref.id]
                              : prev.authorizedRefIds.filter((id) => id !== ref.id),
                          }))
                        }
                      />
                      <span>
                        <b>{ref.targetTitle || ref.assetKind}</b>
                        <span className="gc-muted">
                          {ref.role || "未标注角色"} · {ref.targetPath || "相对路径缺失"}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {formError ? (
            <p className="gc-acceptance-error" role="alert">
              <AlertTriangle size={13} /> {formError}
            </p>
          ) : null}
          <div className="gc-form-actions">
            <button
              type="button"
              className="ws-btn"
              onClick={() => void submitCreate()}
              disabled={busy}
            >
              创建交接包
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              onClick={() => setCreateOpen(false)}
              disabled={busy}
            >
              取消
            </button>
          </div>
        </div>
  );
}
