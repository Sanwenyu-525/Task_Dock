//! 自 VaultPanel.tsx 原样拆出的子组件：VaultSettingsDialog。

import { useEffect, useState } from "react";
import { Dialog } from "../../ui";
import { errorMessage } from "../../../lib/errors";
import { VaultLockSettings } from "../../../lib/vault";
import { useVaultStore } from "../../../store/useVaultStore";
import { formatDate } from "./shared";
import { SecurityTab } from "./SecurityTab";
import { GeneratorTab } from "./GeneratorTab";
import { BackupTab } from "./BackupTab";

export function VaultSettingsDialog({
  open,
  onClose,
  onDeleted,
}: {
  open: boolean;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const settings = useVaultStore((s) => s.settings);
  const audit = useVaultStore((s) => s.audit);
  const categories = useVaultStore((s) => s.categories);
  const tags = useVaultStore((s) => s.tags);
  const saveSettings = useVaultStore((s) => s.saveSettings);
  const refreshTaxonomy = useVaultStore((s) => s.refreshTaxonomy);
  const refreshAudit = useVaultStore((s) => s.refreshAudit);

  const [tab, setTab] = useState<"security" | "generator" | "backup" | "audit">("security");
  const [draft, setDraft] = useState<VaultLockSettings>({
    idleSecs: 300,
    backgroundSecs: 60,
    clipboardClearSecs: 30,
    revealSecs: 30,
  });
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (settings) setDraft(settings);
  }, [settings]);

  useEffect(() => {
    if (open) {
      void refreshTaxonomy();
      void refreshAudit();
    }
  }, [open, refreshAudit, refreshTaxonomy]);

  const badge = notice ? <div className="vault-banner info">{notice}</div> : null;

  return (
    <Dialog open={open} onClose={onClose} title="安全设置" size="lg" panelClassName="vault-settings">
      <div className="vault-tabs ui-horizontal-tabs" role="tablist">
        {[
          ["security", "锁定与剪贴板"],
          ["generator", "密码生成器"],
          ["backup", "备份与恢复"],
          ["audit", "审计"],
        ].map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            className={tab === value ? "active" : ""}
            onClick={() => setTab(value as typeof tab)}
          >
            <span className="ui-horizontal-tab-label">{label}</span>
          </button>
        ))}
      </div>
      {badge}
      {error ? <div className="vault-error">{error}</div> : null}

      {tab === "security" ? (
        <SecurityTab
          draft={draft}
          setDraft={setDraft}
          categories={categories}
          tags={tags}
          onNotice={setNotice}
          onError={setError}
          onDeleted={onDeleted}
          onSave={async () => {
            try {
              await saveSettings(draft);
              setNotice("安全设置已保存");
            } catch (e) {
              setError(errorMessage(e));
            }
          }}
        />
      ) : null}
      {tab === "generator" ? <GeneratorTab onNotice={setNotice} /> : null}
      {tab === "backup" ? (
        <BackupTab
          onNotice={setNotice}
          onError={setError}
          onImported={() => {
            useVaultStore.getState().resetAfterLock();
            void useVaultStore.getState().refreshAll();
          }}
        />
      ) : null}
      {tab === "audit" ? (
        <div className="vault-audit">
          {audit.length === 0 ? (
            <p className="vault-muted">暂无审计事件。审计不记录标题、字段值或搜索词。</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>时间</th>
                  <th>事件</th>
                  <th>结果</th>
                  <th>原因</th>
                </tr>
              </thead>
              <tbody>
                {audit.map((row) => (
                  <tr key={row.id}>
                    <td>{formatDate(row.at)}</td>
                    <td>{row.event}</td>
                    <td>{row.outcome}</td>
                    <td>{row.reasonCode ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : null}
    </Dialog>
  );
}
