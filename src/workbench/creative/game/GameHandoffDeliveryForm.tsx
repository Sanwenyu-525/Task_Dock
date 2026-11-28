//! W6 成果回执表单；只收集 reported 回执，不执行命令、不打开文件。
import type { Dispatch, SetStateAction } from "react";
import { AlertTriangle } from "lucide-react";

import Select from "../../../components/ui/Select";
import {
  GAME_DELIVERY_RESULTS,
} from "./types";
import type { GameDeliveryResult, GameHandoff } from "./types";
import type { DeliveryDraft } from "./handoffModel";

interface GameHandoffDeliveryFormProps {
  selected: GameHandoff;
  deliveryDraft: DeliveryDraft;
  setDeliveryDraft: Dispatch<SetStateAction<DeliveryDraft | null>>;
  formError: string | null;
  busy: boolean;
  submitDelivery: () => Promise<void>;
}

export default function GameHandoffDeliveryForm({
  selected,
  deliveryDraft,
  setDeliveryDraft,
  formError,
  busy,
  submitDelivery,
}: GameHandoffDeliveryFormProps) {
  return (
                  <div className="gc-form gc-handoff-form" data-testid="handoff-delivery-form">
                    <h5>
                      {selected.status === "rejected" ? "重新提交回执" : "提交成果回执"}
                    </h5>
                    <p className="gc-muted">
                      回执先记为 reported；提交人不能同时作为独立核验人。对象 revision 必须仍为{" "}
                      {selected.objectRevision}。
                    </p>
                    <div className="gc-form-grid">
                      <label>
                        <span>结果</span>
                        <Select<GameDeliveryResult>
                          ariaLabel="回执结果"
                          value={deliveryDraft.result}
                          options={GAME_DELIVERY_RESULTS.map((row) => ({
                            value: row.value,
                            label: row.label,
                          }))}
                          onChange={(value) =>
                            setDeliveryDraft((prev) =>
                              prev ? { ...prev, result: value } : prev,
                            )
                          }
                          size="sm"
                          block
                        />
                      </label>
                      <label>
                        <span>提交人 *</span>
                        <input
                          value={deliveryDraft.submittedBy}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev
                                ? { ...prev, submittedBy: event.target.value }
                                : prev,
                            )
                          }
                          maxLength={120}
                        />
                      </label>
                      <label className="gc-form-full">
                        <span>回执摘要 *</span>
                        <textarea
                          value={deliveryDraft.summary}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev ? { ...prev, summary: event.target.value } : prev,
                            )
                          }
                          rows={2}
                          maxLength={2000}
                        />
                      </label>
                      <label>
                        <span>完成项（每行一条）</span>
                        <textarea
                          value={deliveryDraft.completedItems}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev
                                ? { ...prev, completedItems: event.target.value }
                                : prev,
                            )
                          }
                          rows={3}
                        />
                      </label>
                      <label>
                        <span>变更文件（每行一条）</span>
                        <textarea
                          value={deliveryDraft.changedFiles}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev
                                ? { ...prev, changedFiles: event.target.value }
                                : prev,
                            )
                          }
                          rows={3}
                        />
                      </label>
                      <label>
                        <span>提交引用（每行一条）</span>
                        <textarea
                          value={deliveryDraft.commitRefs}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev ? { ...prev, commitRefs: event.target.value } : prev,
                            )
                          }
                          rows={2}
                          placeholder="commit hash / PR / 构建 ID"
                        />
                      </label>
                      <label>
                        <span>证据引用（每行一条）</span>
                        <textarea
                          value={deliveryDraft.evidence}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev ? { ...prev, evidence: event.target.value } : prev,
                            )
                          }
                          rows={2}
                          placeholder="相对路径或记录 ID；不要粘贴敏感内容"
                        />
                      </label>
                      <label className="gc-form-full">
                        <span>测试命令（每行一条）</span>
                        <textarea
                          value={deliveryDraft.testCommands}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev
                                ? { ...prev, testCommands: event.target.value }
                                : prev,
                            )
                          }
                          rows={2}
                        />
                      </label>
                      <label className="gc-form-full">
                        <span>逐条测试结果（与命令一一对应）</span>
                        <textarea
                          value={deliveryDraft.testResults}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev
                                ? { ...prev, testResults: event.target.value }
                                : prev,
                            )
                          }
                          rows={2}
                        />
                      </label>
                      <label className="gc-form-full">
                        <span>未验证范围 *（completed 必填，没有写“无”）</span>
                        <textarea
                          value={deliveryDraft.unverifiedScope}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev
                                ? { ...prev, unverifiedScope: event.target.value }
                                : prev,
                            )
                          }
                          rows={2}
                        />
                      </label>
                      <label>
                        <span>偏差</span>
                        <textarea
                          value={deliveryDraft.deviations}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev ? { ...prev, deviations: event.target.value } : prev,
                            )
                          }
                          rows={2}
                        />
                      </label>
                      <label>
                        <span>剩余风险</span>
                        <textarea
                          value={deliveryDraft.risks}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev ? { ...prev, risks: event.target.value } : prev,
                            )
                          }
                          rows={2}
                        />
                      </label>
                      <label className="gc-form-full">
                        <span>回滚说明</span>
                        <textarea
                          value={deliveryDraft.rollbackPlan}
                          onChange={(event) =>
                            setDeliveryDraft((prev) =>
                              prev
                                ? { ...prev, rollbackPlan: event.target.value }
                                : prev,
                            )
                          }
                          rows={2}
                        />
                      </label>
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
                        onClick={() => void submitDelivery()}
                        disabled={busy}
                      >
                        追加回执
                      </button>
                      <button
                        type="button"
                        className="ws-btn ws-btn-quiet"
                        onClick={() => setDeliveryDraft(null)}
                        disabled={busy}
                      >
                        取消
                      </button>
                    </div>
                  </div>
  );
}
