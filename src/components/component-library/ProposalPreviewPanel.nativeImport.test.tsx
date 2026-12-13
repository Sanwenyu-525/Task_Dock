/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProposalPreviewPanel from "./ProposalPreviewPanel";
import type { ProposalDetail, ProposalVersion } from "../../lib/componentLibrary/designImportApi";

const ipc = vi.hoisted(() => ({ isTauri: vi.fn(), invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", async importOriginal => ({
  ...await importOriginal<typeof import("@tauri-apps/api/core")>(),
  ...ipc,
}));

afterEach(() => {
  cleanup();
  ipc.isTauri.mockReset();
  ipc.invoke.mockReset();
});

async function openSubmission(append = false) {
  const createdAt = "2026-12-12T00:00:00Z";
  const session = { id: "session", title: "提交测试", requirement: "需求", revision: 3, archived: false,
    selectedVersionId: null, createdAt, updatedAt: createdAt };
  const scheme = { id: "scheme", title: "原方案", createdAt };
  const parent: ProposalVersion = { id: "v1", schemeId: scheme.id, version: 1, parentVersionId: null, createdAt,
    name: scheme.title, description: "", requirement: session.requirement, visualFeatures: [], layoutDescription: "",
    interactionDescription: "", sourceType: "manual_import", previewIds: ["existing"] };
  const initial: ProposalDetail = { session, schemes: append ? [scheme] : [], versions: append ? [parent] : [] };
  const saved: ProposalVersion = { ...parent, id: "saved", name: "方案草稿", previewIds: ["main.png", "detail.png"],
    version: append ? 2 : 1, parentVersionId: append ? parent.id : null };
  const receipt = { type: "detail", committedVersionId: saved.id, detail: { session: { ...session, revision: 4 },
    schemes: [scheme], versions: [saved, ...initial.versions] } };
  const read = vi.fn().mockResolvedValue({ type: "detail", detail: initial });
  const stage = vi.fn().mockImplementation(({ input }) => ({ id: input.fileName }));
  const write = vi.fn().mockResolvedValue(receipt);
  ipc.isTauri.mockReturnValue(true);
  ipc.invoke.mockImplementation(async (command: string, args) => {
    if (command === "ui_design_proposal_read") return args.query.type === "list"
      ? { type: "list", sessions: [session], hasMore: false } : read(args);
    if (command === "ui_design_read_preview") return { mime: "image/png", base64: "aW1hZ2U=" };
    if (command === "ui_design_stage_preview") return stage(args);
    if (command === "ui_design_proposal_write") return write(args);
    throw new Error(command);
  });
  render(<ProposalPreviewPanel projectId="project" />);
  fireEvent.click(await screen.findByRole("button", { name: session.title }));
  const name = append ? "导入新版本" : "导入为新方案";
  fireEvent.click(await screen.findByRole("button", { name }));
  const form = within(screen.getByRole("dialog", { name }));
  const title = form.getByLabelText<HTMLInputElement>("方案标题");
  fireEvent.change(title, { target: { value: saved.name } });
  const files = saved.previewIds.map(fileName => {
    const file = new File(["fixture"], fileName, { type: "image/png" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array([1, 2, 3]).buffer });
    return file;
  });
  fireEvent.change(form.getByLabelText("图片文件"), { target: { files } });
  const submit = (button = "保存") => fireEvent.click(form.getByRole("button", { name: button }));
  return { form, title, read, stage, write, initial, saved, receipt, submit };
}

describe("方案预览真实入口的手动导入 IPC", () => {
  it("明确拒绝后保留并解锁草稿；修正特点及标题不能复用旧版本请求或图片元数据", async () => {
    const { form, title, stage, write, saved, submit } = await openSubmission();
    write.mockRejectedValueOnce({ code: "VALIDATION_ERROR", message: "视觉特征最多填写 16 条" });
    fireEvent.click(form.getByText("设计细节（选填）"));
    const features = form.getByLabelText<HTMLTextAreaElement>("视觉特点（每行一项）");
    const invalid = Array.from({ length: 17 }, (_, index) => String(index)).join("\n");
    fireEvent.change(features, { target: { value: invalid } });
    submit();
    await form.findByText("视觉特征最多填写 16 条");
    expect(title.disabled).toBe(false);
    expect(features.value).toBe(invalid);
    expect(form.getByLabelText<HTMLInputElement>("图片文件").files).toHaveLength(2);
    fireEvent.change(features, { target: { value: "修正" } });
    fireEvent.change(title, { target: { value: "新标题" } });
    saved.name = "新标题";
    saved.visualFeatures = ["修正"];
    submit();
    await screen.findByRole("heading", { name: "新标题 · V1" });
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1][0].requestId).not.toBe(write.mock.calls[0][0].requestId);
    expect(write.mock.calls[1][0].action).toMatchObject({ name: "新标题", visualFeatures: ["修正"] });
    expect(stage.mock.calls.map(([args]) => args.input.title)).toEqual(["方案草稿", "方案草稿", "新标题", "新标题"]);
    expect(new Set(stage.mock.calls.map(([args]) => args.uploadId)).size).toBe(4);
  });

  it.each(["CONFLICT", "NOT_FOUND"])("%s：刷新会话但不自动重提，逐张重验并只替换失效图片", async code => {
    const { form, title, stage, write, read, initial, saved, receipt, submit } = await openSubmission(true);
    write.mockRejectedValueOnce({ code, message: "本次提交已拒绝" });
    read.mockResolvedValueOnce({ type: "detail", detail: { ...initial, session: { ...initial.session, revision: 6 } } });
    submit();
    await form.findByText("本次提交已拒绝");
    expect(title.disabled).toBe(false);
    expect(title.value).toBe("方案草稿");
    expect(write).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenLastCalledWith({ projectId: "project", query: { type: "detail", sessionId: "session" } });
    stage.mockResolvedValueOnce({ id: "main.png" }).mockRejectedValueOnce({ code, message: "图片已丢失" })
      .mockResolvedValueOnce({ id: "new-detail" });
    saved.previewIds = ["main.png", "new-detail"];
    receipt.detail.session.revision = 7;
    submit();
    await screen.findByRole("heading", { name: "方案草稿 · V2" });
    const uploads = stage.mock.calls.map(([args]) => args.uploadId);
    expect(uploads).toHaveLength(5);
    expect(uploads.slice(2, 4)).toEqual(uploads.slice(0, 2));
    expect(uploads.slice(0, 4)).not.toContain(uploads[4]);
    expect(write.mock.calls[1][0].requestId).not.toBe(write.mock.calls[0][0].requestId);
    expect(write.mock.calls[1][0].action).toMatchObject({ expectedRevision: 6, parentVersionId: "v1", previewIds: ["main.png", "new-detail"] });
  });

  it("旧式错误、回执缺失或错配只允许精确重放；重放不要求已提交版本仍是最新版本", async () => {
    const { form, title, stage, write, saved, receipt, initial, submit } = await openSubmission(true);
    const detail = receipt.detail;
    const invalid = [
      undefined,
      { type: "detail", detail },
      { ...receipt, committedVersionId: "v1" },
      { ...receipt, detail: { ...detail, session: { ...detail.session, id: "other" } } },
      ...[{ schemeId: "other" }, { parentVersionId: null }, { version: 3 }, { previewIds: ["detail.png", "main.png"] },
        { description: "另一份内容" }].map(change => ({ ...receipt, detail: { ...detail, versions: [{ ...saved, ...change }, ...initial.versions] } })),
    ];
    write.mockRejectedValueOnce(new Error("版本冲突")).mockRejectedValueOnce({ code: "TIMEOUT" });
    for (const result of invalid) write.mockResolvedValueOnce(result);
    for (let attempt = 0; attempt < invalid.length + 2; attempt += 1) {
      submit(attempt ? "重试" : "保存");
      await form.findByText(/未确认是否保存/);
      expect(title.disabled).toBe(true);
      expect(write).toHaveBeenCalledTimes(attempt + 1);
    }
    const latest = { ...saved, version: 3, id: "latest", parentVersionId: "saved", name: "后续版本" };
    write.mockResolvedValueOnce({ ...receipt, replayed: true, detail: { ...detail, versions: [latest, ...detail.versions],
      session: { ...detail.session, revision: 6, selectedVersionId: "v1" } } });
    submit("重试");
    await screen.findByRole("heading", { name: "后续版本 · V3" });
    expect(stage).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[0][0].requestId).toBeTruthy();
    for (const call of write.mock.calls) expect(call).toEqual(write.mock.calls[0]);
  });

  it("历史导入折叠，只读已存在图片，按当前项目和 ID 读取预览", async () => {
    const projectId = "project-only";
    const record = { id: "local-image", title: "目录草图", requirement: "缩短标题", fileName: "preview.png",
      mime: "image/png", width: 1, height: 1, createdAt: "2026-12-12T00:00:00Z" };
    const base64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    ipc.isTauri.mockReturnValue(true);
    ipc.invoke.mockImplementation(async (command: string) => {
      if (command === "ui_design_proposal_read") return { type: "list", sessions: [], hasMore: false, readOnly: false };
      if (command === "ui_design_list") return [record];
      if (command === "ui_design_read_preview") return { mime: record.mime, base64 };
      throw new Error(command);
    });
    render(<ProposalPreviewPanel projectId={projectId} />);

    expect(ipc.invoke).not.toHaveBeenCalledWith("ui_design_list", { projectId });
    fireEvent.click(screen.getByRole("button", { name: "历史导入图片" }));
    fireEvent.click(await screen.findByRole("button", { name: "放大图片：目录草图" }));
    expect(ipc.invoke).toHaveBeenCalledWith("ui_design_list", { projectId });
    expect(screen.queryByRole("button", { name: "导入图片" })).toBeNull();
    expect((await screen.findByRole("img", { name: record.title })).getAttribute("src")).toBe(`data:image/png;base64,${base64}`);
    expect(ipc.invoke).toHaveBeenCalledWith("ui_design_read_preview", { projectId, id: record.id });
  });

  it("浏览器不给模拟导入；旧桌面后端错误不给伪装空列表", async () => {
    ipc.isTauri.mockReturnValue(false);
    const browser = render(<ProposalPreviewPanel projectId={null} />);
    expect(screen.getByText(/手动导入和预览需要使用/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "导入图片" })).toBeNull();
    expect(ipc.invoke).not.toHaveBeenCalled();
    browser.unmount();

    ipc.isTauri.mockReturnValue(true);
    ipc.invoke.mockRejectedValue(new Error("unknown command"));
    render(<ProposalPreviewPanel projectId={null} />);
    fireEvent.click(screen.getByRole("button", { name: "历史导入图片" }));
    expect(await screen.findByText("无法读取已导入图片。")).toBeTruthy();
    expect(screen.queryByText("还没有导入的图片。")).toBeNull();
    expect(screen.queryByRole("button", { name: "导入图片" })).toBeNull();
    expect(ipc.invoke).toHaveBeenCalledWith("ui_design_list", { projectId: null });
  });

  it("比较确切版本；多图重试保留上传顺序、浏览下一张且不改选中的旧版本", async () => {
    const projectId = "phase1a";
    const createdAt = "2026-12-12T00:00:00Z";
    const raster = { mime: "image/png", base64: "aW1hZ2U=" };
    const make = (id: string): ProposalVersion => ({ id, schemeId: id, parentVersionId: null, version: 1, name: id,
      description: `说明 ${id}`, requirement: "需求", visualFeatures: [], layoutDescription: "", interactionDescription: "",
      sourceType: "manual_import", previewIds: [`img-${id}`], createdAt });
    const detail: ProposalDetail = { session: { id: "session", title: "测试会话", requirement: "需求", revision: 3, archived: false,
      selectedVersionId: null, createdAt, updatedAt: createdAt }, schemes: ["A", "B", "C"].map(id => ({ id, title: id, createdAt })),
      versions: [make("A"), make("B"), make("C")] };
    const imageAttempts: { name: string; uploadId: string }[] = [];
    let firstAppend = true;
    ipc.isTauri.mockReturnValue(true);
    ipc.invoke.mockImplementation(async (command: string, args) => {
      if (command === "ui_design_list") return [];
      if (command === "ui_design_read_preview") return raster;
      if (command === "ui_design_stage_preview") {
        const name = args.input.fileName;
        imageAttempts.push({ name, uploadId: args.uploadId });
        if (name === "b2-detail.png" && imageAttempts.length === 2) throw new Error("第二张暂时写入失败");
        return { id: `uploaded-${name}` };
      }
      if (command === "ui_design_proposal_read") {
        if (args.query.type === "list") return { type: "list", sessions: args.projectId === projectId ? [detail.session] : [], hasMore: false, readOnly: false };
        if (args.query.type === "detail") return { type: "detail", detail: { ...detail }, readOnly: false };
        return { type: "compare", sessionId: detail.session.id, versions: detail.versions.filter(row => args.query.versionIds.includes(row.id)).reverse() };
      }
      if (command === "ui_design_proposal_write") {
        if (args.action.type === "selectVersion") detail.session = { ...detail.session, selectedVersionId: args.action.versionId, revision: 4 };
        if (args.action.type === "appendVersion" && firstAppend) {
          firstAppend = false;
          detail.session = { ...detail.session, revision: 5 };
          detail.versions = [...detail.versions, { ...make("B"), id: "b2", version: 2,
            parentVersionId: args.action.parentVersionId, previewIds: args.action.previewIds }];
          throw new Error("保存成功，但未收到回执");
        }
        if (args.action.type === "appendVersion") return { type: "detail", detail: { ...detail }, committedVersionId: "b2", replayed: true, readOnly: false };
        return { type: "detail", detail: { ...detail }, readOnly: false };
      }
      throw new Error(command);
    });
    const view = render(<ProposalPreviewPanel projectId={projectId} />);
    const session = await screen.findByRole("button", { name: "测试会话" });
    fireEvent.click(session);
    const history = within(screen.getByRole("region", { name: "方案历史" }));
    await history.findByRole("heading", { name: "C · V1" });
    history.getAllByRole("checkbox", { name: "加入对比" }).forEach(checkbox => fireEvent.click(checkbox));
    fireEvent.click(history.getByRole("button", { name: "对比方案（3）" }));
    const compare = within(await screen.findByRole("dialog", { name: "方案对比" }));
    expect(compare.getAllByRole("heading", { level: 4 }).map(node => node.textContent)).toEqual(["A · V1", "B · V1", "C · V1"]);
    const b = within(compare.getByRole("heading", { name: "B · V1" }).closest("article")!);
    fireEvent.click(b.getByRole("button", { name: "选中此版本" }));
    await b.findByText("已选定");
    expect(ipc.invoke).toHaveBeenCalledWith("ui_design_proposal_write", { projectId, action: {
      type: "selectVersion", sessionId: "session", expectedRevision: 3, versionId: "B",
    } });
    fireEvent.click(compare.getByRole("button", { name: "关闭" }));
    const original = within(history.getByRole("heading", { name: "B · V1" }).closest("article")!);
    fireEvent.click(original.getByRole("button", { name: "导入新版本" }));
    const form = within(screen.getByRole("dialog", { name: "导入新版本" }));
    const file = new File(["fixture"], "b2.png", { type: "image/png" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => new Uint8Array([1, 2, 3]).buffer });
    const secondary = new File(["fixture"], "b2-detail.png", { type: "image/png" });
    Object.defineProperty(secondary, "arrayBuffer", { value: async () => new Uint8Array([4, 5, 6]).buffer });
    const input = form.getByLabelText<HTMLInputElement>("图片文件");
    expect(input.multiple).toBe(true);
    fireEvent.change(input, { target: { files: Array.from({ length: 9 }, () => file) } });
    expect(form.getByRole<HTMLButtonElement>("button", { name: "保存" }).disabled).toBe(true);
    expect(imageAttempts).toEqual([]);
    fireEvent.change(input, { target: { files: [file, secondary] } });
    expect(within(form.getByRole("list", { name: "图片导入顺序" })).getAllByRole("listitem").map(node => node.textContent)).toEqual([file.name, secondary.name]);
    fireEvent.click(form.getByRole("button", { name: "保存" }));
    await form.findByRole("alert");
    expect(history.queryByRole("heading", { name: "B · V2" })).toBeNull();
    fireEvent.click(form.getByRole("button", { name: "保存" }));
    await form.findByText(/未确认是否保存/);
    expect(history.queryByRole("heading", { name: "B · V2" })).toBeNull();
    expect(form.getByLabelText<HTMLInputElement>("方案标题").disabled).toBe(true);
    fireEvent.click(form.getByRole("button", { name: "重试" }));
    await history.findByRole("heading", { name: "B · V2" });
    expect(imageAttempts.map(attempt => attempt.name)).toEqual([file.name, secondary.name, secondary.name]);
    expect(imageAttempts[1].uploadId).toBe(imageAttempts[2].uploadId);
    expect(original.getByText("已选定")).toBeTruthy();
    const appendAttempts = ipc.invoke.mock.calls.filter(([command, input]) => command === "ui_design_proposal_write" && input.action.type === "appendVersion");
    expect(appendAttempts).toHaveLength(2);
    expect(appendAttempts[0]).toEqual(appendAttempts[1]);
    expect(ipc.invoke).toHaveBeenCalledWith("ui_design_proposal_write", { projectId, requestId: expect.any(String), action: expect.objectContaining({
      type: "appendVersion", sessionId: "session", expectedRevision: 4, schemeId: "B", parentVersionId: "B", previewIds: ["uploaded-b2.png", "uploaded-b2-detail.png"],
    }) });

    expect(ipc.invoke).not.toHaveBeenCalledWith("ui_design_read_preview", { projectId, id: "uploaded-b2-detail.png" });
    fireEvent.click(history.getByRole("button", { name: "放大图片：B · V2" }));
    const enlarged = within(await screen.findByRole("dialog", { name: "B · V2" }));
    expect(enlarged.getByText("第 1 / 2 张")).toBeTruthy();
    fireEvent.click(enlarged.getByRole("button", { name: "下一张" }));
    expect(enlarged.getByText("第 2 / 2 张")).toBeTruthy();
    expect(enlarged.getByRole<HTMLButtonElement>("button", { name: "下一张" }).disabled).toBe(true);
    await enlarged.findByRole("img", { name: "B · V2" });
    expect(ipc.invoke).toHaveBeenCalledWith("ui_design_read_preview", { projectId, id: "uploaded-b2-detail.png" });

    view.unmount();
    const reopened = render(<ProposalPreviewPanel projectId={projectId} />);
    fireEvent.click(await screen.findByRole("button", { name: "测试会话" }));
    const saved = await screen.findByRole("heading", { name: "B · V1" });
    expect(within(saved.closest("article")!).getByText("已选定")).toBeTruthy();
    reopened.rerender(<ProposalPreviewPanel projectId="other" />);
    await screen.findByText("还没有设计会话。");
    expect(screen.queryByText("B · V1")).toBeNull();
  });

  it("归档项目拒绝编辑；可写项目的删除确认失败不移除当前会话", async () => {
    const createdAt = "2026-12-12T00:00:00Z";
    const detail: ProposalDetail = { session: { id: "session", title: "待删除会话", requirement: "保留", revision: 5,
      selectedVersionId: null, archived: false, createdAt, updatedAt: createdAt }, schemes: [], versions: [] };
    ipc.isTauri.mockReturnValue(true);
    ipc.invoke.mockImplementation(async (command: string, args) => {
      if (command === "ui_design_list") return [];
      const readOnly = args.projectId === "archived";
      if (command === "ui_design_proposal_read") return args.query.type === "list"
        ? { type: "list", sessions: [detail.session], hasMore: false, readOnly }
        : { type: "detail", detail, readOnly };
      if (args.action.type === "prepareDelete") return { type: "deleteConfirmation", token: "test-token", expiresAt: createdAt };
      throw new Error("temporary write failure");
    });
    const view = render(<ProposalPreviewPanel projectId="archived" />);
    fireEvent.click(await screen.findByRole("button", { name: "待删除会话" }));
    await screen.findByRole("heading", { name: "待删除会话" });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "删除会话" }).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "导入为新方案" })).toBeNull();
    expect(screen.queryByRole("button", { name: "导入图片" })).toBeNull();
    expect(ipc.invoke.mock.calls.some(([name]) => name === "ui_design_proposal_write")).toBe(false);

    view.rerender(<ProposalPreviewPanel projectId="active" />);
    fireEvent.click(await screen.findByRole("button", { name: "待删除会话" }));
    await screen.findByRole("heading", { name: "待删除会话" });
    fireEvent.click(screen.getByRole("button", { name: "删除会话" }));
    const dialog = within(await screen.findByRole("dialog", { name: "确认删除会话" }));
    expect(ipc.invoke.mock.calls.filter(([name]) => name === "ui_design_proposal_write")).toHaveLength(1);
    fireEvent.click(dialog.getByRole("button", { name: "确认删除会话" }));
    expect(await dialog.findByRole("alert")).toBeTruthy();
    expect(ipc.invoke).toHaveBeenCalledWith("ui_design_proposal_write", { projectId: "active", action: {
      type: "deleteSession", sessionId: "session", expectedRevision: 5, token: "test-token",
    } });
    fireEvent.click(dialog.getByRole("button", { name: "关闭" }));
    expect(screen.getByRole("heading", { name: "待删除会话" })).toBeTruthy();
  });

  it("从同域历史关联图片，不重复上传，且没有第二个新增入口", async () => {
    const projectId = "legacy-proposal";
    const createdAt = "2026-12-12T00:00:00Z";
    const session = { id: "session", title: "图片复用会话", requirement: "复用", revision: 0,
      selectedVersionId: null, archived: false, createdAt, updatedAt: createdAt };
    const version: ProposalVersion = { id: "version", schemeId: "scheme", parentVersionId: null, version: 1,
      name: "关联旧图", description: "", requirement: "复用", visualFeatures: [], layoutDescription: "", interactionDescription: "",
      sourceType: "manual_import", previewIds: ["legacy-picture"], createdAt };
    ipc.isTauri.mockReturnValue(true);
    ipc.invoke.mockImplementation(async (command: string, args) => {
      expect(args.projectId).toBe(projectId);
      if (command === "ui_design_list") return [{ id: "legacy-picture", title: "历史设计", fileName: "saved.png",
        requirement: "", mime: "image/png", width: 4, height: 4, createdAt }];
      if (command === "ui_design_read_preview") return { mime: "image/png", base64: "aW1hZ2U=" };
      if (command === "ui_design_proposal_read") return args.query.type === "list"
        ? { type: "list", sessions: [session], hasMore: false, readOnly: false }
        : { type: "detail", detail: { session, schemes: [], versions: [] }, readOnly: false };
      if (command === "ui_design_proposal_write") return { type: "detail", committedVersionId: version.id, readOnly: false,
        detail: { session: { ...session, revision: 1 }, schemes: [{ id: version.schemeId, title: version.name, createdAt }], versions: [version] } };
      throw new Error(command);
    });
    render(<ProposalPreviewPanel projectId={projectId} />);
    fireEvent.click(await screen.findByRole("button", { name: session.title }));
    fireEvent.click(await screen.findByRole("button", { name: "导入为新方案" }));
    const form = within(screen.getByRole("dialog", { name: "导入为新方案" }));
    fireEvent.change(form.getByLabelText("方案标题"), { target: { value: version.name } });
    fireEvent.click(form.getByRole("button", { name: "关联历史图片" }));
    fireEvent.click(await form.findByRole("checkbox", { name: "历史设计 · saved.png" }));
    fireEvent.click(form.getByRole("button", { name: "保存" }));
    await screen.findByRole("heading", { name: `${version.name} · V1` });
    expect(ipc.invoke).toHaveBeenCalledWith("ui_design_proposal_write", { projectId, requestId: expect.any(String), action: expect.objectContaining({
      type: "createScheme", sessionId: session.id, previewIds: ["legacy-picture"],
    }) });
    expect(ipc.invoke.mock.calls.some(([command]) => command === "ui_design_import" || command === "ui_design_stage_preview")).toBe(false);
  });
});
