//! W6 成果回执只读列表；核验状态、测试逐条结果与证据均保留原样。
import {
  gameDeliveryResultLabel,
  gameDeliveryVerificationOutcomeLabel,
} from "./types";
import type { GameDeliveryReport } from "./types";
import { formatTime } from "./handoffModel";

interface GameHandoffReportListProps {
  selectedReports: GameDeliveryReport[];
}

export default function GameHandoffReportList({
  selectedReports,
}: GameHandoffReportListProps) {
  return (
                  <ul className="gc-handoff-report-list">
                    {selectedReports.map((report) => {
                      const verificationTone = report.verificationOutcome
                        ? report.verificationOutcome
                        : "pending";
                      return (
                        <li
                          key={report.id}
                          className={`gc-handoff-report gc-handoff-report-${verificationTone}`}
                        >
                          <div className="gc-handoff-report-head">
                            <span className="gc-handoff-chip">
                              {gameDeliveryResultLabel(report.result)}
                            </span>
                            <span
                              className={`gc-handoff-chip gc-handoff-chip-${verificationTone}`}
                            >
                              {report.verificationOutcome
                                ? gameDeliveryVerificationOutcomeLabel(
                                    report.verificationOutcome,
                                  )
                                : "待独立核验"}
                            </span>
                            <span className="gc-muted">
                              {report.submittedBy} · {formatTime(report.createdAt)}
                            </span>
                          </div>
                          <p>{report.summary}</p>
                          {report.completedItems.length ? (
                            <p className="gc-muted">
                              <b>完成：</b> {report.completedItems.join("；")}
                            </p>
                          ) : null}
                          {report.changedFiles.length ? (
                            <p className="gc-muted">
                              <b>变更：</b> {report.changedFiles.join("；")}
                            </p>
                          ) : null}
                          {report.commitRefs.length ? (
                            <p className="gc-muted">
                              <b>提交：</b> {report.commitRefs.join(" · ")}
                            </p>
                          ) : null}
                          {report.testCommands.length ? (
                            <ul className="gc-handoff-tests">
                              {report.testCommands.map((command, index) => (
                                <li key={`${report.id}-test-${index}`}>
                                  <code>{command}</code>
                                  <span>
                                    {report.testResults[index] || "未记录结果"}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                          {report.evidence.length ? (
                            <p className="gc-muted">
                              <b>证据：</b> {report.evidence.join("；")}
                            </p>
                          ) : null}
                          <p className="gc-muted">
                            <b>未验证范围：</b> {report.unverifiedScope || "未填写"}
                          </p>
                          {report.deviations ? (
                            <p className="gc-muted">
                              <b>偏差：</b> {report.deviations}
                            </p>
                          ) : null}
                          {report.risks ? (
                            <p className="gc-handoff-danger">
                              <b>剩余风险：</b> {report.risks}
                            </p>
                          ) : null}
                          {report.rollbackPlan ? (
                            <p className="gc-muted">
                              <b>回滚：</b> {report.rollbackPlan}
                            </p>
                          ) : null}
                          {report.verificationOutcome ? (
                            <div className="gc-handoff-verification">
                              <b>
                                {report.verifiedBy} ·{" "}
                                {gameDeliveryVerificationOutcomeLabel(
                                  report.verificationOutcome,
                                )}
                              </b>
                              <span>{report.verificationNote}</span>
                              <span className="gc-muted">
                                {formatTime(report.verifiedAt || "")}
                              </span>
                            </div>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
  );
}
