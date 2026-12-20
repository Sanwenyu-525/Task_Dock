//! 自 AgentPanel.tsx 原样拆出的子组件：AgentOnboardView。

import { useEffect, useRef } from "react";
import { CheckCircle2, AlertTriangle, ArrowLeft } from "lucide-react";
import Spinner from "../../ui/Spinner";
import { onboardBusy, type OnboardState } from "../../../store/useAgentOnboardingStore";

export function AgentOnboardView({
  state,
  onDismiss,
  onRetryPreview,
  onInstall,
  onRetryVerify,
  onRollback,
}: {
  state: OnboardState;
  onDismiss: () => void;
  onRetryPreview: () => void;
  onInstall: () => void;
  onRetryVerify: () => void;
  onRollback: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const busy = onboardBusy(state);
  const p = state.preview ?? {};
  const files =
    (p.hook_files as string[] | undefined) ??
    (p.plugin_file ? [p.plugin_file as string] : p.plugin_dir ? [p.plugin_dir as string] : []);
  const events = (p.events as string[] | undefined) ?? [];
  const verify = state.verify;

  // 页内视图没有焦点陷阱：进入时把焦点放在区域容器，Escape 仅在非运行态返回。
  useEffect(() => {
    containerRef.current?.focus();
  }, []);

  return (
    <div
      ref={containerRef}
      className="agent-onboard-view wf-subpage"
      role="region"
      aria-label={`接入向导：${state.agent.display_name}`}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !busy) {
          e.stopPropagation();
          onDismiss();
        }
      }}
    >
      <header className="wf-subpage-head">
        <button
          type="button"
          className="btn sm"
          onClick={onDismiss}
          disabled={busy}
          aria-label="返回接入列表"
          data-tip={busy ? "安装 / 验证进行中，完成后可返回；切换主 Tab 不会取消操作" : undefined}
        >
          <ArrowLeft size={13} aria-hidden="true" /> 返回接入列表
        </button>
        <h2 className="wf-subpage-title">接入 {state.agent.display_name}</h2>
        {busy ? (
          <span className="wf-subpage-note" role="status">
            <Spinner size={12} aria-hidden="true" />{" "}
            {state.step === "uninstalling" ? "正在回滚…" : "操作进行中，离开此页或切换主 Tab 不会取消"}
          </span>
        ) : null}
      </header>

      {state.step === "preview" && (
        <>
          <div className="wizard-step-tag">第 1 步 · 配置预览（尚未写入任何文件）</div>
          <ul className="wizard-preview">
            <li>将修改的文件：{files.length ? files.map((f) => <code key={f}>{f}</code>) : "无"}</li>
            <li>注册事件：{events.length ? events.join(" · ") : "（无自动事件通道）"}</li>
            <li>写入前自动备份，第三方 hooks 原样保留，失败自动回滚</li>
            {(p.limitations as string[] | undefined)?.map((l, i) => (
              <li key={i} className="wizard-warn">
                <AlertTriangle size={11} /> {l}
              </li>
            ))}
          </ul>
          {state.previewError ? (
            <div className="wizard-error" role="alert">
              <AlertTriangle size={12} /> 配置预览失败：{state.previewError}
              <button className="btn sm" onClick={onRetryPreview}>
                重新预览
              </button>
            </div>
          ) : null}
          <div className="wizard-actions">
            <button className="btn" onClick={onDismiss}>
              取消
            </button>
            <button className="btn primary" onClick={onInstall} disabled={!state.preview}>
              确认并安装
            </button>
          </div>
          <div className="wizard-note">
            安装会写入上方列出的第三方配置文件；这是本步骤唯一的写入授权，确认后才执行。
          </div>
        </>
      )}

      {state.step === "installing" && (
        <div className="empty-hint" role="status">
          <Spinner size={13} aria-hidden="true" /> 正在写入配置（备份 → 原子写入 → 校验）…
        </div>
      )}
      {state.step === "verifying" && (
        <div className="empty-hint" role="status">
          <Spinner size={13} aria-hidden="true" /> 正在执行真实链路验证（Hook 脚本 → Task Dock → 数据库）…
        </div>
      )}
      {state.step === "uninstalling" && (
        <div className="empty-hint" role="status">
          <Spinner size={13} aria-hidden="true" /> 正在卸载 Task Dock 写入的配置（第三方配置保留）…
        </div>
      )}

      {state.step === "result" && (
        <>
          <div className="wizard-step-tag">第 3 步 · 接入结果</div>
          {state.installError ? (
            <div className="wizard-error" role="alert">
              <AlertTriangle size={12} /> 安装失败：{state.installError}
              <div className="wizard-note">若已写入部分内容，后端已按契约自动回滚；可返回列表重新扫描确认。</div>
            </div>
          ) : null}
          {state.installOk && verify ? (
            <div className={verify.ok ? "wizard-ok" : "wizard-warn"} role={verify.ok ? "status" : "alert"}>
              {verify.ok ? (
                <>
                  <CheckCircle2 size={13} /> 链路验证通过：测试事件已真实抵达数据库（{verify.received_at ?? ""}）
                  <div className="wizard-note">
                    {verify.note ?? "自测事件只证明链路可达，不代表宿主已产生真实事件。"}
                  </div>
                </>
              ) : (
                <>
                  <AlertTriangle size={13} /> 验证未通过：{verify.reason ?? "未知原因"}
                  <button className="btn sm" onClick={onRetryVerify} disabled={busy}>
                    重试验证
                  </button>
                </>
              )}
            </div>
          ) : null}
          {state.installOk && state.verifyError ? (
            <div className="wizard-error" role="alert">
              <AlertTriangle size={12} /> 验证失败：{state.verifyError}
              <button className="btn sm" onClick={onRetryVerify} disabled={busy}>
                重试验证
              </button>
            </div>
          ) : null}
          {state.rollbackError ? (
            <div className="wizard-error" role="alert">
              <AlertTriangle size={12} /> 回滚失败：{state.rollbackError}
              <div className="wizard-note">配置可能仍保留；可重试回滚，或到来源卡用「卸载」再次执行。</div>
            </div>
          ) : null}
          <div className="wizard-actions">
            {state.installOk ? (
              <button className="btn danger" onClick={onRollback} disabled={busy}>
                回滚（卸载刚安装的配置）
              </button>
            ) : null}
            <button className="btn primary" onClick={onDismiss} disabled={busy}>
              完成
            </button>
          </div>
        </>
      )}
    </div>
  );
}
