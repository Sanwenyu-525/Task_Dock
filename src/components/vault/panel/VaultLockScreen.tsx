//! 自 VaultPanel.tsx 原样拆出的子组件：VaultLockScreen。

import { useState, FormEvent } from "react";
import { AlertTriangle, KeyRound, Lock } from "lucide-react";
import Spinner from "../../ui/Spinner";
import { errorMessage } from "../../../lib/errors";
import { vaultApi } from "../../../lib/vault";
import { useVaultStore } from "../../../store/useVaultStore";

export function VaultLockScreen({ startupError }: { startupError?: string }) {
  const lastLockReason = useVaultStore((s) => s.status?.lastLockReason);
  const [mode, setMode] = useState<"password" | "recovery">("password");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function unlock(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await vaultApi.unlock(mode, value);
      setValue("");
      await useVaultStore.getState().refreshAll();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="vault-shell vault-locked">
      <div className="vault-lock-card">
        <div className="vault-lock-icon">
          <Lock size={28} />
        </div>
        <h1>安全保险箱已锁定</h1>
        <p className="vault-muted">
          {mode === "password"
            ? "输入主密码解锁。闲置或进入后台后会自动锁定。"
            : "恢复密钥适合主密码丢失时使用。解锁后只能查看，必须先设置新的主密码。"}
        </p>
        <div className="vault-tabs" role="tablist" data-tab-appearance="segmented">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "password"}
            className={mode === "password" ? "active" : ""}
            onClick={() => {
              setMode("password");
              setValue("");
              setError(null);
            }}
          >
            主密码
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "recovery"}
            className={mode === "recovery" ? "active" : ""}
            onClick={() => {
              setMode("recovery");
              setValue("");
              setError(null);
            }}
          >
            恢复密钥
          </button>
        </div>
        {startupError ? <div className="vault-error">启动检查：{startupError}</div> : null}
        {lastLockReason === "crash" ? (
          <div className="vault-banner warning">
            <AlertTriangle size={15} />
            上次进程未正常锁定即退出，本次启动已按崩溃场景保持锁定。
          </div>
        ) : null}
        <form onSubmit={unlock} className="vault-form">
          {mode === "password" ? (
            <input
              className="input vault-unlock-input"
              type="password"
              autoComplete="current-password"
              placeholder="主密码"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              autoFocus
            />
          ) : (
            <textarea
              className="input vault-unlock-input vault-recovery-input"
              placeholder="8 组 4 字符，例如 ABCD-EFGH-…"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              rows={3}
            />
          )}
          {error ? <div className="vault-error">{error}</div> : null}
          <button type="submit" className="btn primary vault-wide" disabled={busy || !value.trim()}>
            {busy ? <Spinner size={15} /> : <KeyRound size={15} />}
            解锁
          </button>
        </form>
        <p className="vault-footnote">
          连续输错会短暂冷却；冷却时间随失败次数增加。冷却只能阻止应用内尝试，不能阻止离线攻击。
        </p>
      </div>
    </div>
  );
}
