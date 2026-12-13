//! 搜索范围构造单测：来源顺序、稳定 ID、大小写不敏感去重、无效路径丢弃。

import { describe, expect, it } from "vitest";
import { buildWorkspaceSearchSources } from "./searchSources";

const folder = (id: string, path: string, label = "") => ({
  id,
  path,
  label,
  role: "source" as const,
  sortOrder: 0,
  createdAt: "2026-11-28T00:00:00Z",
});

describe("buildWorkspaceSearchSources", () => {
  it("已打开窗格优先，项目/注册/固定/最近目录依次补齐", () => {
    const list = buildWorkspaceSearchSources({
      paneSources: [{ paneId: "pane-1", label: "主窗格", path: "D:\\Work" }],
      project: { id: "p1", name: "项目 A", rootPath: "D:\\ProjectA" },
      projectFolders: [{
        projectId: "p1",
        folderId: "f1",
        path: "D:\\ProjectA\\assets",
        role: "assets",
        sortOrder: 1,
        createdAt: "2026-11-28T00:00:00Z",
      }],
      workspaceFolders: [folder("f1", "D:\\Registered", "素材库")],
      pinnedDirs: ["D:\\Pinned"],
      recentDirs: ["D:\\Recent"],
    });
    expect(list.map((source) => source.paneId)).toEqual([
      "pane-1",
      "project:p1",
      "project-folder:p1:D:\\ProjectA\\assets",
      "workspace-folder:f1",
      "favorite:D:\\Pinned",
      "recent:D:\\Recent",
    ]);
    expect(list[3]).toMatchObject({ label: "素材库", path: "D:\\Registered" });
  });

  it("路径大小写不敏感去重，保留首次标签；空路径/空标签回退目录名", () => {
    const list = buildWorkspaceSearchSources({
      paneSources: [
        { paneId: "pane-1", label: "第一个", path: "D:\\Work" },
        { paneId: "pane-2", label: "重复", path: "d:\\work" },
      ],
      workspaceFolders: [folder("f1", "D:\\WORK", ""), folder("f2", "", "")],
      pinnedDirs: ["", "D:\\Work"],
      recentDirs: ["D:\\Only\\Name"],
    });
    expect(list).toHaveLength(2);
    expect(list[0].label).toBe("第一个");
    expect(list[1]).toMatchObject({ paneId: "recent:D:\\Only\\Name", label: "Name" });
  });

  it("保留窗格来源，同一目录的分隔符和尾斜杠写法不重复列出", () => {
    const pane = { paneId: "open-pane", label: "主窗格", path: "D:\\Work" };
    const list = buildWorkspaceSearchSources({
      paneSources: [pane],
      project: { id: "p1", name: "项目", rootPath: "d:/work/" },
      workspaceFolders: [folder("registered", "D:\\Work\\")],
      pinnedDirs: ["D:/Work", " "],
      recentDirs: ["D:\\Work\\child"],
    });
    expect(list).toEqual([
      pane,
      { paneId: "recent:D:\\Work\\child", label: "child", path: "D:\\Work\\child" },
    ]);
  });

  it("无项目根或未注册目录时不产生空来源", () => {
    const list = buildWorkspaceSearchSources({ paneSources: [] });
    expect(list).toEqual([]);
    const withProject = buildWorkspaceSearchSources({
      paneSources: [],
      project: { id: null, name: "临时项目", rootPath: null },
    });
    expect(withProject).toEqual([]);
  });
});
