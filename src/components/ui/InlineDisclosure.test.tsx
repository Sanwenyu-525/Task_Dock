// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { InlineDisclosure } from "./InlineDisclosure";

afterEach(cleanup);

it("行内展开互相独立，键盘可达且保留草稿，不提交父表单", async () => {
  const submit = vi.fn();
  const user = userEvent.setup();
  render(<form onSubmit={submit}>
    <InlineDisclosure title="查看来源"><p>审核流程</p></InlineDisclosure>
    <InlineDisclosure title="可选项" defaultExpanded><input aria-label="备注" /></InlineDisclosure>
  </form>);
  const [origin, optional] = screen.getAllByRole("button");
  const panel = (el: HTMLElement) => document.getElementById(el.getAttribute("aria-controls")!)!;
  expect(panel(origin).hidden).toBe(true);
  expect(panel(optional).hidden).toBe(false);
  await user.tab();
  expect(document.activeElement).toBe(origin);
  await user.keyboard("{Enter}");
  expect(origin.getAttribute("aria-expanded")).toBe("true");
  expect(panel(origin).hidden).toBe(false);
  await user.type(screen.getByRole("textbox"), "保留");
  await user.click(optional);
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(panel(origin).hidden).toBe(false);
  await user.keyboard(" ");
  expect(screen.getByDisplayValue("保留")).toBeTruthy();
  expect(submit).not.toHaveBeenCalled();
});
