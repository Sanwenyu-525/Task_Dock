/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("../../../lib/bridge", () => ({ novelChapterGet: read }));
import { useManuscriptConflict } from "./useManuscriptConflict";

afterEach(() => { cleanup(); vi.resetAllMocks(); });

it.each(["missing-base", "editor-retired"] as const)("冲突载入的 %s 不能宣称已丢弃本地草稿", async reason => {
  const draft = { current: "未经替换的草稿" };
  const onReload = vi.fn(() => false), onNotice = vi.fn(), setOpen = vi.fn();
  read.mockResolvedValue({chapter:{id:"c",projectId:"p",content:"正式稿",contentSha256:reason === "missing-base" ? null : "sha"}});

  function Harness() {
    const c = useManuscriptConflict({ project:{current:"p"}, selected:{current:"c"}, draft, mounted:{current:true},
      archived:{current:false}, open:true, onReload, onNotice, setOpen, review:async () => {}, reviewBusy:false });
    return <>{c.notice(false)}{c.confirmation}</>;
  }
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", {name:"载入最新正文"}));
  fireEvent.click(screen.getByRole("button", {name:"丢弃并载入最新正文"}));
  await waitFor(() => expect(onNotice).toHaveBeenCalled());
  if (reason === "missing-base") {
    expect(onReload).not.toHaveBeenCalled();
    expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("版本信息缺失"));
  } else {
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(onNotice).toHaveBeenCalledWith("info", expect.stringContaining("未替换或丢弃本地草稿"));
  }
  expect(draft.current).toBe("未经替换的草稿");
  expect(setOpen).not.toHaveBeenCalledWith(false);
  expect(onNotice).not.toHaveBeenCalledWith("ok", expect.anything());
});
