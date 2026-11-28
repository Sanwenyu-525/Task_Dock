//! W6 独立核验表单；核验人与回执提交人的分离校验由容器执行。
import type { Dispatch, SetStateAction } from "react";
import { AlertTriangle } from "lucide-react";

import Select from "../../../components/ui/Select";
import {
  GAME_DELIVERY_VERIFICATION_OUTCOMES,
} from "./types";
import type {
  GameDeliveryReport,
  GameDeliveryVerificationOutcome,
} from "./types";
import type { VerifyDraft } from "./handoffModel";

interface GameHandoffVerifyFormProps {
  latestReport: GameDeliveryReport;
  verifyForm: VerifyDraft;
  setVerifyDraft: Dispatch<SetStateAction<VerifyDraft | null>>;
  formError: string | null;
  busy: boolean;
  submitVerify: () => Promise<void>;
}

export default function GameHandoffVerifyForm({
  latestReport,
  verifyForm,
  setVerifyDraft,
  formError,
  busy,
  submitVerify,
}: GameHandoffVerifyFormProps) {
  return (
                  <div className="gc-form gc-handoff-form" data-testid="handoff-verify-form">
                    <h5>独立核验最新回执</h5>
                    <p className="gc-muted">
                      核验人是 {latestReport.submittedBy}；必须换一个核验人复跑/核对，不能自报自验。
                    </p>
                    <div className="gc-form-grid">
                      <label>
                        <span>核验结论</span>
                        <Select<GameDeliveryVerificationOutcome>
                          ariaLabel="核验结论"
                          value={verifyForm.outcome}
                          options={GAME_DELIVERY_VERIFICATION_OUTCOMES.map((row) => ({
                            value: row.value,
                            label: row.label,
                          }))}
                          onChange={(value) =>
                            setVerifyDraft((prev) => ({
                              ...(prev ?? verifyForm),
                              outcome: value,
                            }))
                          }
                          size="sm"
                          block
                        />
                      </label>
                      <label>
                        <span>核验人 *</span>
                        <input
                          value={verifyForm.verifiedBy}
                          onChange={(event) =>
                            setVerifyDraft((prev) => ({
                              ...(prev ?? verifyForm),
                              verifiedBy: event.target.value,
                            }))
                          }
                          maxLength={120}
                          placeholder="独立核验人"
                        />
                      </label>
                      <label className="gc-form-full">
                        <span>核验说明 *</span>
                        <textarea
                          value={verifyForm.note}
                          onChange={(event) =>
                            setVerifyDraft((prev) => ({
                              ...(prev ?? verifyForm),
                              note: event.target.value,
                            }))
                          }
                          rows={3}
                          maxLength={4000}
                          placeholder="复跑了哪些命令、核对了哪些证据、哪些范围仍未验证"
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
                        onClick={() => void submitVerify()}
                        disabled={busy}
                      >
                        提交核验
                      </button>
                      <button
                        type="button"
                        className="ws-btn ws-btn-quiet"
                        onClick={() => setVerifyDraft(null)}
                        disabled={busy}
                      >
                        取消
                      </button>
                    </div>
                  </div>
  );
}
