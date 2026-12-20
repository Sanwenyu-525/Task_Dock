//! 自 VaultPanel.tsx 原样拆出的子组件：CategoryRail。

import { VaultCategory } from "../../../lib/vault";

export function CategoryRail({
  title,
  rows,
  active,
  onSelect,
}: {
  title: string;
  rows: VaultCategory[];
  active?: string;
  onSelect: (id: string) => void;
}) {
  if (!rows.length) return null;
  return (
    <div className="vault-rail-section">
      <span className="vault-rail-title">{title}</span>
      {rows.map((row) => (
        <button
          key={row.id}
          type="button"
          className={active === row.id ? "vault-filter active" : "vault-filter"}
          onClick={() => onSelect(row.id)}
        >
          <span className="vault-dot" /> {row.name}
        </button>
      ))}
    </div>
  );
}
