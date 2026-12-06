// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComponentSourceSummary } from "../../lib/componentLibrary/manifestTypes";
import SourceScanButton from "./SourceScanButton";

afterEach(cleanup);

it("已绑定来源继续按原ID触发扫描，并遵守扫描期间禁用", () => {
  const source: ComponentSourceSummary = {
    id: "existing", name: "原来源", sourceKind: "local_project", scope: "global", projectId: null,
    rootPath: "D:/ui", framework: "react", scanStatus: "idle", componentCount: 0, lastScanAt: null, lastError: null,
  };
  const scan = vi.fn();
  const view = render(<SourceScanButton source={source} projectId={null} scanning={false} onScan={scan} onRebound={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "重新扫描" }));
  expect(scan).toHaveBeenCalledWith("existing");
  view.rerender(<SourceScanButton source={source} projectId={null} scanning onScan={scan} onRebound={vi.fn()} />);
  expect((screen.getByRole("button", { name: "重新扫描" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "重新扫描" }));
  expect(scan).toHaveBeenCalledTimes(1);
});
