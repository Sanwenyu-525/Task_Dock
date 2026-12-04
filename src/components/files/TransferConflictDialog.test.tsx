// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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
  const choice = (index: number) => screen.getByRole("combobox", { name: "fw.conflict.itemChoice:" + conflicts[index].source });
  return { confirm, cancel, choice };
}

describe("top-level transfer conflict decisions", () => {
  it("keeps safe defaults, captures different decisions, submits exactly once", () => {
    const { choice, confirm } = setup();
    expect((choice(3) as HTMLSelectElement).value).toBe("rename");
    fireEvent.change(choice(0), { target: { value: "overwrite" } });
    fireEvent.change(choice(1), { target: { value: "skip" } });
    fireEvent.click(screen.getByRole("button",{name:"fw.conflict.confirm"}));
    fireEvent.click(screen.getByRole("button",{name:"fw.conflict.confirm"}));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledWith([
      { source: conflicts[0].source, strategy: "overwrite", targetIdentity: "1:2:3:4" },
      { source: conflicts[1].source, strategy: "skip" },
      { source: conflicts[2].source, strategy: "rename" },
      { source: conflicts[3].source, strategy: "rename" },
    ]);
  });

  it("bulk actions only change choices, keep unverified and folders safe, allow cancel", () => {
    const { choice, confirm, cancel } = setup();
    fireEvent.click(screen.getByRole("button", { name: "fw.conflict.allEligibleReplace" }));
    expect((choice(0) as HTMLSelectElement).value).toBe("overwrite");
    expect(within(choice(2)).queryByRole("option", { name: "fw.conflict.replace" })).toBeNull();
    expect((choice(3) as HTMLSelectElement).value).toBe("rename");
    fireEvent.click(screen.getByRole("button",{name:"common.cancel"}));
    expect(cancel).toHaveBeenCalledOnce();
    expect(confirm).not.toHaveBeenCalled();
  });
  it("does not confirm what an older desktop cannot execute", () => {
    const { confirm } = setup(conflicts.map(c => ({ ...c, decisionVersion: 0 })));
    expect(screen.getByRole("alert").textContent).toBe("fw.conflict.versionRequired");
    fireEvent.click(screen.getByRole("button", { name: "fw.conflict.confirm" }));
    expect(confirm).not.toHaveBeenCalled();
  });

});
