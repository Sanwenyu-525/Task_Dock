import type { KnowledgeSourceCheck } from "../../../lib/bridge";
import { ConfirmDialog } from "../../ui";
import { formatCapabilityTime } from "../formatTime";
import type { Translator } from "./shared";

interface Props {
  t: Translator;
  review: { title: string; check: KnowledgeSourceCheck; error: string | null } | null;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function SourceUpdateDialog({ t, review, busy, onConfirm, onCancel }: Props) {
  return (
    <ConfirmDialog
      open={!!review}
      title={t("cap.kb.sourceHealth.updateTitle")}
      confirmFirst
      busy={busy}
      confirmLabel={t(busy ? "cap.kb.sourceHealth.updating" : "cap.kb.sourceHealth.update")}
      cancelLabel={t("common.cancel")}
      onConfirm={onConfirm}
      onCancel={onCancel}
      detail={review ? (
        <div className="kb-source-review">
          <p className="kb-source-review-name">{review.title}</p>
          <dl className="kb-source-review-facts">
            <dt>{t("cap.doc.indexedAt")}</dt><dd>{formatCapabilityTime(review.check.indexedAt)}</dd>
            <dt>{t("cap.kb.sourceHealth.checkedAt")}</dt><dd>{formatCapabilityTime(review.check.checkedAt)}</dd>
            <dt>{t("cap.kb.sourceHealth.hashComparison")}</dt><dd>{t("cap.kb.sourceHealth.hashChanged")}</dd>
          </dl>
          <p>{t("cap.kb.sourceHealth.updateImpact")}</p>
          {busy ? <p role="status">{t("cap.kb.sourceHealth.updatingHint")}</p> : null}
          {review.error ? <p className="cap-danger" role="alert">{review.error}</p> : null}
        </div>
      ) : null}
    />
  );
}
