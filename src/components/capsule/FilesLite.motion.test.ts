//! 文件面板层级切换动效：方向判定纯函数契约（2026-12-15）。
//!
//! 锁定：进入下一层 / 返回上一层方向相反；首挂、刷新、同视图重载不带动效；
//! dir→dir 按严格子路径判定，兄弟 / 父目录一律按返回处理。

import { describe, expect, it } from "vitest";
import { resolveFilesViewMotion, type FilesViewMotion } from "./FilesLite.motion";
import type { FilesView } from "./FilesLite.useExplorer";

const home: FilesView = { kind: "home" };
const places: FilesView = { kind: "places" };
const dir = (path: string): FilesView => ({ kind: "dir", path });

const expectMotion = (
  result: FilesViewMotion,
  direction: "in" | "out" | "none",
  className: string,
  dataMotion: string,
) => {
  expect(result.direction).toBe(direction);
  expect(result.className).toBe(className);
  expect(result.dataMotion).toBe(dataMotion);
};

describe("文件面板层级切换方向判定", () => {
  it("首挂（prev 为 null）不带动效，不抢面板入场动画", () => {
    expectMotion(resolveFilesViewMotion(null, home), "none", "", "fs-none");
    expectMotion(resolveFilesViewMotion(null, dir("D:\\Projects")), "none", "", "fs-none");
  });

  it("同视图重载（刷新）不带动效", () => {
    expectMotion(
      resolveFilesViewMotion(dir("D:\\Projects"), dir("D:\\Projects")),
      "none",
      "",
      "fs-none",
    );
    expectMotion(resolveFilesViewMotion(places, places), "none", "", "fs-none");
  });

  it.each([
    ["home → 位置", home, places, "in"],
    ["home → 目录", home, dir("D:\\Projects"), "in"],
    ["位置 → 目录", places, dir("D:\\Projects"), "in"],
  ])("%s：进入下一层判 in", (_label, prev, next, direction) => {
    const result = resolveFilesViewMotion(prev, next);
    expect(result.direction).toBe(direction);
    expect(result.className).toBe("cap-fs-motion-in");
    expect(result.dataMotion).toBe("fs-in");
  });

  it.each([
    ["位置 → 首页", places, home, "out"],
    ["目录 → 首页", dir("D:\\Projects"), home, "out"],
    ["目录 → 位置", dir("D:\\Projects"), places, "out"],
  ])("%s：返回上一层判 out", (_label, prev, next, direction) => {
    const result = resolveFilesViewMotion(prev, next);
    expect(result.direction).toBe(direction);
    expect(result.className).toBe("cap-fs-motion-out");
    expect(result.dataMotion).toBe("fs-out");
  });

  it("dir → 严格子目录判 in（继续深入）", () => {
    const result = resolveFilesViewMotion(
      dir("D:\\Projects"),
      dir("D:\\Projects\\task-dock"),
    );
    expectMotion(result, "in", "cap-fs-motion-in", "fs-in");
  });

  it("dir → 父目录判 out（up 返回）", () => {
    const result = resolveFilesViewMotion(
      dir("D:\\Projects\\task-dock"),
      dir("D:\\Projects"),
    );
    expectMotion(result, "out", "cap-fs-motion-out", "fs-out");
  });

  it("dir → 兄弟目录判 out（按返回处理，不冒进）", () => {
    const result = resolveFilesViewMotion(
      dir("D:\\Projects\\alpha"),
      dir("D:\\Projects\\beta"),
    );
    expectMotion(result, "out", "cap-fs-motion-out", "fs-out");
  });

  it("目录前缀不构成父子：`Projects` 不包含 `ProjectsAB`", () => {
    const result = resolveFilesViewMotion(
      dir("D:\\Projects"),
      dir("D:\\ProjectsAB"),
    );
    expectMotion(result, "out", "cap-fs-motion-out", "fs-out");
  });

  it("深度随目录层级递增：home=0、places=1、嵌套目录按分量计数", () => {
    expect(resolveFilesViewMotion(home, places).depth).toBe(1);
    expect(resolveFilesViewMotion(home, dir("D:\\")).depth).toBe(0);
    expect(resolveFilesViewMotion(home, dir("D:\\Projects\\task-dock")).depth).toBe(2);
  });
});
