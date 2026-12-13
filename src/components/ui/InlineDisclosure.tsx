import { useId, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import "./inline-disclosure.css";

export interface InlineDisclosureProps {
  title: ReactNode;
  children: ReactNode;
  defaultExpanded?: boolean;
  className?: string;
}

/** 在一行记录内展示补充信息，保留收起时的内容和表单草稿。 */
export function InlineDisclosure({ title, children, defaultExpanded = false, className }: InlineDisclosureProps) {
  const id = useId();
  const [open, setOpen] = useState(defaultExpanded);
  return <div className={`ui-inline-disclosure${className ? " " + className : ""}`}>
    <button className="ui-inline-toggle" type="button" aria-expanded={open} aria-controls={id}
      onClick={() => setOpen(value => !value)}>
      <ChevronRight size={14} className={`collapsible-chevron${open ? " is-open" : ""}`} aria-hidden="true" />
      <span>{title}</span>
    </button>
    <div id={id} hidden={!open} className="ui-inline-content">{children}</div>
  </div>;
}
