import { useRef, useState } from "react";
import type { MessageKey, MessageParams } from "../../i18n";
import { Dialog, Select, type SelectOption } from "../ui";
import type { FsTransferDecision } from "../../lib/contracts/models/file-workspace";
import { basename } from "../../lib/filesWorkspace/pathUtils";
import type { ConflictStrategy, TransferConflict } from "../../lib/filesWorkspace/transfer";

type Translate = (key: MessageKey, values?: MessageParams) => string;
export interface TransferConflictDialogProps {
  targetDir: string;
  conflicts: TransferConflict[];
  t: Translate;
  onCancel: () => void;
  onConfirm: (values: FsTransferDecision[]) => void;
}

function canReplace(c: TransferConflict) {
  return c.targetKind === "file" && Boolean(c.targetIdentity) && !c.batchCollision;
}

/** One dialog, one batch: every displayed row can override the safe keep-both default. */
export function TransferConflictDialog({ targetDir, conflicts, t, onCancel, onConfirm }: TransferConflictDialogProps) {
  const [choices, setChoices] = useState(new Map<string, ConflictStrategy>());
  const submitted = useRef(false);
  const supported = conflicts.every(c => c.decisionVersion === 1);
  const applyAll = (value: ConflictStrategy) =>
    setChoices(new Map(conflicts.map(c => [c.source, value === "overwrite" && !canReplace(c) ? "rename" : value])));
  const confirm = () => {
    if (submitted.current || !supported) return;
    submitted.current = true;
    onConfirm(conflicts.map(c => {
      const choice = choices.get(c.source) ?? "rename";
      const strategy = choice === "overwrite" && !canReplace(c) ? "rename" : choice;
      return {
        source: c.source,
        strategy,
        ...(strategy === "overwrite" ? { targetIdentity: c.targetIdentity } : {}),
      };
    }));
  };
  const anyReplace = conflicts.some(canReplace);
  return (
    <Dialog open onClose={onCancel} title={t("fw.conflict.title", { count: conflicts.length })}
      size="md" dismissOnScrim={false} ariaLabel={t("fw.conflict.aria")} footer={<>
        <button type="button" className="btn primary" disabled={!supported} onClick={confirm}>{t("fw.conflict.confirm")}</button>
        <button type="button" className="btn" onClick={onCancel}>{t("common.cancel")}</button>
      </>}>
      <p>{t("fw.conflict.body", { target: targetDir })}</p>
      {!supported && <p role="alert">{t("fw.conflict.versionRequired")}</p>}
      <div className="ui-toolbar-row" role="group" aria-label={t("fw.conflict.applyAll")}>
        <button type="button" className="btn small" onClick={() => applyAll("rename")}>{t("fw.conflict.allKeep")}</button>
        <button type="button" className="btn small" onClick={() => applyAll("skip")}>{t("fw.conflict.allSkip")}</button>
        {anyReplace && <button type="button" className="btn small" onClick={() => applyAll("overwrite")}>{t("fw.conflict.allEligibleReplace")}</button>}
      </div>
      <p className="fw-template-hint">{t("fw.conflict.safeReplaceHint")}</p>
      <ul className="fw-conflict-list">
        {conflicts.map(c => {
          // 每行一个全局 Select：策略项随该行能否覆盖而变，不能用固定清单。
          const strategies: SelectOption<ConflictStrategy>[] = [
            { value: "rename", label: t("fw.conflict.keepBoth") },
            { value: "skip", label: t("fw.conflict.skip") },
          ];
          if (canReplace(c)) strategies.push({ value: "overwrite", label: t("fw.conflict.replace") });
          return (
          <li key={c.source}>
            <span className="fw-conflict-name" title={c.source}>{basename(c.source)} · {c.source}</span>
            <Select size="sm" ariaLabel={t("fw.conflict.itemChoice", { path: c.source })} title={c.target}
              value={choices.get(c.source) ?? "rename"}
              options={strategies}
              onChange={strategy => setChoices(current => new Map(current).set(c.source, strategy))} />
          </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
