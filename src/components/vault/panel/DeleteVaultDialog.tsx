//! 自 VaultPanel.tsx 原样拆出的子组件：DeleteVaultDialog。

import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Dialog } from "../../ui";
import { errorMessage } from "../../../lib/errors";
import { vaultApi } from "../../../lib/vault";

export function DeleteVaultDialog({
  open,
  onClose,
  onDeleted,
  onError,
}: {
  open: boolean;
  onClose: () => void;
  onDeleted: () => void;
  onError: (message: string) => void;
}) {
  const [confirm, setConfirm] = useState("");
  return (
    <Dialog open={open} onClose={onClose} title="删除本机保险箱" size="sm">
      <div className="vault-form">
        <p className="vault-warn">
          <AlertTriangle size={15} /> 此操作不可撤销，且不会自动保留备份。
        </p>
        <label className="vault-label">
          输入 <code>DELETE VAULT</code> 确认
          <input className="input" value={confirm} onChange={(event) => setConfirm(event.target.value)} />
        </label>
        <button
          type="button"
          className="btn danger"
          onClick={async () => {
            try {
              await vaultApi.deleteVault(confirm);
              onDeleted();
            } catch (e) {
              onError(errorMessage(e));
            }
          }}
        >
          永久删除
        </button>
      </div>
    </Dialog>
  );
}
