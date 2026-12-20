//! 自 VaultPanel.tsx 原样拆出的子组件：VaultOnboarding。

import { useEffect, useState, FormEvent } from "react";
import { AlertTriangle, Check, ClipboardCopy, LockKeyhole, ShieldCheck } from "lucide-react";
import Spinner from "../../ui/Spinner";
import { errorMessage } from "../../../lib/errors";
import { vaultApi, VaultStrength } from "../../../lib/vault";
import { useVaultStore } from "../../../store/useVaultStore";

export function VaultOnboarding({ startupError }: { startupError?: string }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [strength, setStrength] = useState<VaultStrength | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{
    recoveryGroups: string[];
    recoveryCode: string;
    vaultId: string;
  } | null>(null);
  const [acked, setAcked] = useState(false);

  useEffect(() => {
    if (!password) {
      setStrength(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void vaultApi.evaluateStrength(password).then(setStrength).catch(() => setStrength(null));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [password]);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (password !== confirm) {
      setError("两次输入的主密码不一致");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await vaultApi.create(password);
      setCreated({
        recoveryGroups: result.recoveryGroups,
        recoveryCode: result.recoveryCode,
        vaultId: result.vaultId,
      });
      setPassword("");
      setConfirm("");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    if (!acked) return;
    setBusy(true);
    try {
      await vaultApi.confirmRecovery(true);
      await useVaultStore.getState().refreshAll();
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  if (created) {
    return (
      <div className="vault-shell vault-onboarding">
        <div className="vault-onboarding-card">
          <div className="vault-seal">
            <ShieldCheck size={26} />
          </div>
          <h1>恢复密钥已生成</h1>
          <p className="vault-muted">
            这是<strong>唯一</strong>能在主密码丢失时恢复数据的凭据。它只显示这一次，不会写入磁盘，
            也不会进入日志。请抄写到离线介质并妥善保管。
          </p>
          <div className="vault-recovery-grid" aria-label="恢复密钥">
            {created.recoveryGroups.map((group, index) => (
              <span key={`${group}-${index}`} className="vault-recovery-group">
                <em>{index + 1}</em>
                {group}
              </span>
            ))}
          </div>
          <div className="vault-recovery-actions">
            <button
              type="button"
              className="btn ghost"
              onClick={() => void navigator.clipboard.writeText(created.recoveryCode)}
            >
              <ClipboardCopy size={15} /> 复制完整密钥
            </button>
            <span className="vault-warn">
              <AlertTriangle size={14} /> 剪贴板可能被其他程序读取，抄写后请立即清空
            </span>
          </div>
          <label className="vault-check">
            <input
              type="checkbox"
              checked={acked}
              onChange={(event) => setAcked(event.target.checked)}
            />
            我已抄写恢复密钥，并理解丢失后数据不可恢复
          </label>
          {error ? <div className="vault-error">{error}</div> : null}
          <button
            type="button"
            className="btn primary vault-wide"
            disabled={!acked || busy}
            onClick={() => void finish()}
          >
            {busy ? <Spinner size={15} /> : <Check size={15} />}
            进入安全保险箱
          </button>
          <details className="vault-details">
            <summary>技术细节</summary>
            <p>
              保险箱 ID：<code>{created.vaultId}</code>
              <br />
              加密：AES-256-GCM；主密码派生：Argon2id（64 MiB / 3 次 / 1 并行）。
            </p>
          </details>
        </div>
      </div>
    );
  }

  return (
    <div className="vault-shell vault-onboarding">
      <div className="vault-onboarding-card">
        <div className="vault-seal">
          <LockKeyhole size={26} />
        </div>
        <h1>创建安全保险箱</h1>
        <p className="vault-muted">
          Task Dock 会为保险箱创建<strong>独立加密数据库</strong>，与普通任务、笔记、剪贴板数据完全隔离。
          主密码和恢复密钥不会上传，也不会进入 Agent / MCP / CLI。
        </p>
        {startupError ? (
          <div className="vault-error">
            上次打开保险箱失败：{startupError}。请检查数据目录后重试。
          </div>
        ) : null}
        <form onSubmit={create} className="vault-form">
          <label className="vault-label">
            主密码（8–128 字符）
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoFocus
            />
          </label>
          <label className="vault-label">
            再次输入
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
            />
          </label>
          {strength ? (
            <div className={`vault-strength level-${strength.level}`}>
              <span>强度：{strength.level === "weak" ? "弱" : strength.level === "fair" ? "一般" : strength.level === "good" ? "良好" : "强"}</span>
              <span className="vault-strength-track">
                <i style={{ width: `${Math.max(6, strength.score)}%` }} />
              </span>
              <span>{strength.score}/100</span>
            </div>
          ) : null}
          {error ? <div className="vault-error">{error}</div> : null}
          <button type="submit" className="btn primary vault-wide" disabled={busy}>
            {busy ? <Spinner size={15} /> : <ShieldCheck size={15} />}
            创建并生成恢复密钥
          </button>
        </form>
        <p className="vault-footnote">
          主密码忘记且恢复密钥丢失时，数据<strong>无法恢复</strong>。Task Dock 不提供绕过加密的后台重置。
        </p>
      </div>
    </div>
  );
}
