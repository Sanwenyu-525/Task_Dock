// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import BackupRecord from "./BackupRecord";

it("在对应完整备份的记录里显示缺件原因，兼容不含原因字段的旧条目", () => {
  const entry = { name: "full.jsonl", kind: "full", modified: "", size: 24 };
  const warning = "已标明缺件的受管资料仅保留缓存：知识原件1项，Skill 0项。";
  const { rerender } = render(<BackupRecord entry={{ ...entry, partial_reasons: [warning] }} />);
  expect(screen.getByText(warning)).toBeTruthy();
  rerender(<BackupRecord entry={entry} />);
  expect(screen.queryByText(warning)).toBeNull();
  expect(screen.getByText(entry.name)).toBeTruthy();
});
