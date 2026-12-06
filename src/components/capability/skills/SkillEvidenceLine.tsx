import type { ReactNode } from "react";
import { Code2, FileText, LayoutTemplate, MessageSquareText } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";

function resourceIcon(path: string) {
  switch (path.split("/")[0].toLowerCase()) {
    case "prompts": return MessageSquareText;
    case "templates": return LayoutTemplate;
    case "scripts": return Code2;
    default: return FileText;
  }
}

export default function SkillEvidenceLine({ line, references, onOpen }: {
  line: string;
  references: { path: string; label: string }[];
  onOpen: (path: string, origin: HTMLButtonElement) => void;
}) {
  const { t } = useLocale();
  const nodes: ReactNode[] = [];
  const extra: ReactNode[] = [];
  let offset = 0;
  for (const ref of references) {
    const Icon = resourceIcon(ref.path);
    const label = ref.label || ref.path;
    const button = (
      <button key={ref.path + nodes.length} type="button" className="sk-guide-link"
        aria-label={t("cap.skill.guide.openFile", { name: label, path: ref.path })}
        data-tip={ref.path} onClick={(event) => onOpen(ref.path, event.currentTarget)}>
        <Icon size={13} aria-hidden="true" />{label}
      </button>
    );
    const index = line.indexOf(label, offset);
    if (index < 0) {
      extra.push(button);
    } else {
      nodes.push(line.slice(offset, index), button);
      offset = index + label.length;
    }
  }
  return <>{nodes}{line.slice(offset)}{extra.length > 0 && <span className="sk-guide-extra">{extra}</span>}</>;
}
