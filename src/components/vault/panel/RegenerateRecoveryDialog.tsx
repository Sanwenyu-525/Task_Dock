//! 自 VaultPanel.tsx 原样拆出的子组件：RegenerateRecoveryDialog。

import { useState } from "react";
import { Dialog } from "../../ui";
import { errorMessage } from "../../../lib/errors";
import { vaultApi } from "../../../lib/vault";

export function RegenerateRecoveryDialog({
  open,
  onClose,
  onDone,
  onError,
}: {
  open: boolean;
  onClose: () => void;
  onDone: () => void;
  onError: (message: string) => void;
}) {
  const [groups, setGroups] = useState<string[] | null>(null);
  const [acked, setAcked] = useState(false);
  const [busy, setBusy] = useState(false);

  async function generate() {
    setBusy(true);
    try {
      setGroups(await vaultApi.regenerateRecoveryKey());
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title="重新生成恢复密钥" size="md">
      {!groups ? (
        <div className="vault-form">
          <p>
            旧恢复密钥将<strong>立即失效</strong>。确认你仍有当前主密码可用，再继续。新密钥只显示一次。
          </p>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void generate()}>
            生成新恢复密钥
          </button>
        </div>
      ) : (
        <div className="vault-form">
          <div className="vault-recovery-grid">
            {groups.map((group, index) => (
              <span key={`${group}-${index}`} className="vault-recovery-group">
                <em>{index + 1}</em>
                {group}
              </span>
            ))}
          </div>
          <label className="vault-check">
            <input type="checkbox" checked={acked} onChange={(event) => setAcked(event.target.checked)} />
            我已抄写并确认旧密钥失效
          </label>
          <button type="button" className="btn primary" disabled={!acked} onClick={onDone}>
            完成
          </button>
        </div>
      )}
    </Dialog>
  );
}
