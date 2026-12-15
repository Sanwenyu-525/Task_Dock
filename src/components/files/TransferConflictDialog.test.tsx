// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TransferConflictDialog } from "./TransferConflictDialog";
import type { TransferConflict } from "../../lib/filesWorkspace/transfer";

const conflicts: TransferConflict[] = [
  { source: "D:\\a\\one.txt", target: "D:\\dest\\one.txt", targetKind: "file", targetIdentity: "1:2:3:4" },
  { source: "D:\\a\\two.txt", target: "D:\\dest\\two.txt", targetKind: "file", targetIdentity: "1:3:3:4" },
  { source: "D:\\a\\dir", target: "D:\\dest\\dir", targetKind: "dir" },
  { source: "D:\\b\\two.txt", target: "D:\\dest\\two.txt", targetKind: "file", batchCollision: true },
];
afterEach(cleanup);

function setup(items = conflicts.map(c => ({ ...c, decisionVersion: 1 }))) {
  const confirm = vi.fn(), cancel = vi.fn();
  const t = (key: string, values?: import("../../i18n/messages").MessageParams) => values?.path ? key + ":" + values.path : key;
  render(<TransferConflictDialog targetDir="D:\\dest" conflicts={items} t={t} onConfirm={confirm} onCancel={cancel} />);
  // 策略选择是全局 Select（combobox + listbox），不是原生 select。
  const choice = (index: number) => screen.getByRole("combobox", { name: "fw.conflict.itemChoice:" + conflicts[index].source });
  const shown = (index: number) => choice(index).textContent ?? "";
  const pick = async (index: number, label: string) => {
    await userEvent.click(choice(index));
    await userEvent.click(await screen.findByRole("option", { name: label }));
  };
  return { confirm, cancel, choice, shown, pick };
}

describe("top-level transfer conflict decisions", () => {
  it("keeps safe defaults, captures different decisions, submits exactly once", async () => {
    const { choice, confirm, shown, pick } = setup();
    // 默认保留副本；触发器把完整目标路径挂在 title 上（截断提示）。
    expect(shown(3)).toContain("fw.conflict.keepBoth");
    expect(choice(3).getAttribute("title")).toBe(conflicts[3].target);
    await pick(0, "fw.conflict.replace");
    await pick(1, "fw.conflict.skip");
    await userEvent.click(screen.getByRole("button",{name:"fw.conflict.confirm"}));
    await userEvent.click(screen.getByRole("button",{name:"fw.conflict.confirm"}));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith([
      { source: conflicts[0].source, strategy: "overwrite", targetIdentity: "1:2:3:4" },
      { source: conflicts[1].source, strategy: "skip" },
      { source: conflicts[2].source, strategy: "rename" },
      { source: conflicts[3].source, strategy: "rename" },
    ]);
  });

  it("bulk actions only change choices, keep unverified and folders safe, allow cancel", async () => {
    const { choice, confirm, cancel, shown } = setup();
    await userEvent.click(screen.getByRole("button", { name: "fw.conflict.allEligibleReplace" }));
    expect(shown(0)).toContain("fw.conflict.replace");
    await userEvent.click(choice(2));
    // 目录行没有 targetIdentity：替换项根本不下发，只留保留副本 / 跳过。
    expect(screen.queryByRole("option", { name: "fw.conflict.replace" })).toBeNull();
    expect(within(choice(2)).queryByText("fw.conflict.replace")).toBeNull();
    await userEvent.keyboard("{Escape}");
    expect(shown(3)).toContain("fw.conflict.keepBoth");
    await userEvent.click(screen.getByRole("button",{name:"common.cancel"}));
    expect(cancel).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
  });
  it("does not confirm what an older desktop cannot execute", () => {
    const { confirm } = setup(conflicts.map(c => ({ ...c, decisionVersion: 0 })));
    expect(screen.getByRole("alert").textContent).toBe("fw.conflict.versionRequired");
    screen.getByRole("button", { name: "fw.conflict.confirm" }).click();
    expect(confirm).not.toHaveBeenCalled();
  });

});