/** @vitest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { NovelImportPlanDialog } from "./NovelImportPlanDialog";
import type { NovelImportPlan } from "../../../lib/bridge";

it("仅有双变冲突时提供明确的登记操作", () => {
  const plan: NovelImportPlan = {
    planId: "plan", planHash: "hash", projectId: "project", mode: "new_chapters", targetVolumeId: null,
    createdAt: "2026-12-06T00:00:00Z", expiresAt: "2026-12-06T00:10:00Z", files: [], items: [],
    summary: { total: 2, create: 0, update: 0, link: 0, skip: 0, conflict: 2 },
  };
  const apply = vi.fn();
  render(<NovelImportPlanDialog plan={plan} busy={false} error={null} onClose={vi.fn()} onApply={apply} />);
  fireEvent.click(screen.getByRole("button", { name: "登记冲突（2）" }));
  expect(apply).toHaveBeenCalledTimes(1);
});
