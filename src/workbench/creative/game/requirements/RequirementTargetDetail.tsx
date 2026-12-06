import { Dialog } from "../../../../components/ui";
import { requirementKinds, requirementStatus, type RequirementTarget } from "./api";

export default function RequirementTargetDetail({ target, onClose }: { target: RequirementTarget; onClose: () => void }) {
  return <Dialog open onClose={onClose} title="关联内容" size="lg">
    <article className="gr-target-detail">
      <p className="gr-muted">{requirementKinds.find((row) => row.kind === target.kind)?.label}</p>
      <h3>{target.title}</h3><p className="gr-badge" data-status={target.status}>{requirementStatus(target.status)}</p>
      {!target.valid && <p className="gr-error" role="alert">{target.invalidReason || "来源已失效，请重新核对这条关联。"}</p>}
      <dl>{target.details.map((field, index) => <div key={`${field.label}:${index}`}>
        <dt>{field.label}</dt><dd>{field.value || "未记录"}</dd>
      </div>)}</dl>
    </article>
  </Dialog>;
}
