import type { ComponentPropsWithoutRef } from "react";
import { ArrowRight } from "lucide-react";

export type TextNavigationButtonProps = Omit<ComponentPropsWithoutRef<"button">, "type">;

/** Text-first navigation for an in-app route that does not have an href. */
export default function TextNavigationButton({ children, className, ...props }: TextNavigationButtonProps) {
  return (
    <button {...props} type="button" className={["ui-text-navigation", className].filter(Boolean).join(" ")}>
      <span>{children}</span>
      <ArrowRight size={12} aria-hidden="true" />
    </button>
  );
}
