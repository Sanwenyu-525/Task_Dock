/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ExpandableSideNavigation from "./ExpandableSideNavigation";

const Icon = () => <svg />;
const groups = [
  { id: "alpha", label: "Alpha", icon: Icon, items: [{ id: "one", label: "One" }, { id: "two", label: "Two" }] },
  { id: "beta", label: "Beta", icon: Icon, items: [{ id: "three", label: "Three" }] },
] as const;
type Group = (typeof groups)[number]["id"];
type Item = (typeof groups)[number]["items"][number]["id"];

function Harness({ onSelect = () => {} }: { onSelect?: (id: Item) => void }) {
  const [expanded, setExpanded] = useState<ReadonlySet<Group>>(new Set(["alpha"]));
  const [active, setActive] = useState<Item>("one");
  return (
    <ExpandableSideNavigation<Group, Item>
      aria-label="Example"
      groups={groups}
      expandedIds={expanded}
      activeId={active}
      onSelect={(id) => { setActive(id); onSelect(id); }}
      onExpandedChange={(id, open) => {
        const next = new Set(expanded);
        if (open) next.add(id);
        else next.delete(id);
        setExpanded(next);
      }}
    />
  );
}

afterEach(cleanup);

describe("ExpandableSideNavigation", () => {
  it("toggles a controlled group without navigating and distinguishes the current leaf", () => {
    const select = vi.fn();
    render(<Harness onSelect={select} />);
    const beta = screen.getByRole("treeitem", { name: "Beta" });
    expect(document.getElementById(beta.getAttribute("aria-controls")!)?.hidden).toBe(true);
    fireEvent.click(beta);
    expect(beta.getAttribute("aria-expanded")).toBe("true");
    expect(beta.hasAttribute("aria-current")).toBe(false);
    expect(select).not.toHaveBeenCalled();
    const three = screen.getByRole("treeitem", { name: "Three" });
    fireEvent.click(three);
    expect(select).toHaveBeenCalledWith("three");
    expect(three.getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("treeitem", { name: "One" }).hasAttribute("aria-current")).toBe(false);
  });

  it("keeps one Tab stop and returns from any leaf to its parent with the collapse key", () => {
    const select = vi.fn();
    render(<Harness onSelect={select} />);
    const one = screen.getByRole("treeitem", { name: "One" });
    one.focus();
    fireEvent.keyDown(one, { key: "ArrowDown" });
    const two = screen.getByRole("treeitem", { name: "Two" });
    expect(document.activeElement).toBe(two);
    expect(two.tabIndex).toBe(0);
    expect(one.tabIndex).toBe(-1);
    expect(select).not.toHaveBeenCalled();
    fireEvent.keyDown(two, { key: "ArrowLeft" });
    const alpha = screen.getByRole("treeitem", { name: "Alpha" });
    expect(document.activeElement).toBe(alpha);
    fireEvent.keyDown(alpha, { key: "ArrowLeft" });
    expect(alpha.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("treeitem", { name: "Two" })).toBeNull();
  });
});
