import { ChevronRight } from "lucide-react";
import { useMemo } from "react";
import { parseLifecycleDescription } from "./lifecycleDescription";

const OVERVIEW_LIMIT = 144;
const ITEM_LIMIT = 28;
const GROUP_LIMIT = 4;
const GROUP_ITEM_LIMIT = 6;

function shorten(text: string, limit: number): string {
  const singleLine = text.replace(/\s+/gu, " ").trim();
  const glyphs = Array.from(singleLine);
  return glyphs.length <= limit ? singleLine : `${glyphs.slice(0, limit).join("").trimEnd()}…`;
}

function DescriptionToggle({ label }: { label: string }) {
  return <summary className="dwl-description-toggle">
    <ChevronRight className="collapsible-chevron dwl-description-chevron" size={16} aria-hidden="true" />
    <span>{label}</span>
  </summary>;
}

export function LifecycleDescriptionView({ description, title, expanded = false }: {
  description: string;
  title: string;
  expanded?: boolean;
}) {
  const { overview, sections } = useMemo(() => parseLifecycleDescription(description), [description]);
  if (!description.trim()) return null;

  // If the author explicitly marked a goal, prefer it to the source note in the preview.
  const goal = /(?:^|[。；;\n]\s*)目标\s*[:：]\s*([^\n]+)/u.exec(overview)?.[1];
  const preview = shorten(goal ?? overview, OVERVIEW_LIMIT);
  const visibleGroups = sections.slice(0, GROUP_LIMIT);
  const hasHiddenText = preview !== description.trim() || visibleGroups.length > 0;

  return <section className="lifecycle-object-summary-description dwl-description-ui" aria-label={title}>
    <h4>{title}</h4>
    {expanded ? <pre className="lifecycle-prose dwl-description-source">{description}</pre> : <>
      {preview && <p className="dwl-description-overview">{preview}</p>}
      {visibleGroups.length > 0 && <div className="dwl-description-groups">
        {visibleGroups.map((group, groupIndex) => (
          <section className="dwl-description-card ui-list-card" key={groupIndex} aria-label={group.title}>
            <h5>{group.title}</h5>
            <ul className="dwl-description-items ui-list-card-content" tabIndex={0}>
              {group.entries.slice(0, GROUP_ITEM_LIMIT).map(({ label, text }, entryIndex) => {
                const heading = label ?? shorten(text, ITEM_LIMIT);
                return <li key={entryIndex}>
                  {heading === text.trim() ? heading : <details>
                    <DescriptionToggle label={heading} />
                    <p>{text}</p>
                  </details>}
                </li>;
              })}
            </ul>
            {group.entries.length > GROUP_ITEM_LIMIT && <p className="lifecycle-meta">
              另有 {group.entries.length - GROUP_ITEM_LIMIT} 项，见原文
            </p>}
          </section>
        ))}
      </div>}
      {hasHiddenText && <details className="dwl-description-original">
        <DescriptionToggle label="查看原文" />
        <pre className="lifecycle-prose dwl-description-source">{description}</pre>
      </details>}
    </>}
  </section>;
}
