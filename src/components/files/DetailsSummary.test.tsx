// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "zh-CN",
    preference: "zh-CN",
    setPreference: vi.fn(),
    t: (key: string, params?: Record<string, string | number>) => {
      if (key === "fw.details.selected") return `已选择 ${params?.count} 项`;
      if (key === "fw.details.breakdown") return `文件 ${params?.files} · 文件夹 ${params?.dirs}`;
      if (key === "fw.details.totalSize") return `总计 ${params?.size}`;
      if (key === "fw.details.knownSize") return `已知大小 ${params?.size}`;
      if (key === "fw.details.unknownCount") return `${params?.count} 项大小未知`;
      if (key === "fw.details.dirsExcluded") return "文件夹未计入大小";
      if (key === "fw.details.open") return "详细信息";
      if (key === "fw.details.title") return "文件摘要";
      if (key === "fw.details.empty") return "选择一个文件查看摘要";
      return key;
    },
  }),
}));

import DetailsSummary from "./DetailsSummary";
import type { SelectionMetadata } from "../../lib/filesWorkspace/contracts";

afterEach(cleanup);

function summary(overrides: Partial<SelectionMetadata> = {}): SelectionMetadata {
  return {
    count: 0,
    files: 0,
    dirs: 0,
    totalBytes: 0,
    unknownSizeCount: 0,
    byCategory: {},
    ...overrides,
  };
}

describe("DetailsSummary", () => {
  it("无选择时显示空态，不显示详细信息按钮", () => {
    render(<DetailsSummary entry={null} summary={summary()} onOpenDetails={vi.fn()} />);
    expect(screen.getByText("选择一个文件查看摘要")).toBeTruthy();
    expect(screen.queryByText("详细信息")).toBeNull();
  });

  it("单选显示名称/类型/大小/修改时间，缺失字段回退为 —", () => {
    const onOpen = vi.fn();
    render(
      <DetailsSummary
        entry={{
          name: "main.ts",
          kind: "file",
          ext: "ts",
          size: null,
          modifiedMs: null,
          hidden: false,
          category: "code",
        }}
        summary={summary({ count: 1, files: 1, unknownSizeCount: 1 })}
        onOpenDetails={onOpen}
      />,
    );
    expect(screen.getByText("main.ts")).toBeTruthy();
    expect(screen.getByText("代码")).toBeTruthy();
    expect(screen.getAllByText("—")).toHaveLength(2);
    fireEvent.click(screen.getByText("详细信息"));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("所有文件大小已知时显示完整总计", () => {
    render(
      <DetailsSummary
        entry={null}
        summary={summary({ count: 3, files: 3, totalBytes: 2048 })}
        onOpenDetails={vi.fn()}
      />,
    );
    expect(screen.getByText("已选择 3 项")).toBeTruthy();
    expect(screen.getByText("文件 3 · 文件夹 0")).toBeTruthy();
    expect(screen.getByText("总计 2.0 KB")).toBeTruthy();
    expect(screen.queryByText(/大小未知/)).toBeNull();
    expect(screen.queryByText("文件夹未计入大小")).toBeNull();
  });

  it("一个文件大小未知时显示已知大小，不冒充完整总计", () => {
    render(
      <DetailsSummary
        entry={null}
        summary={summary({ count: 2, files: 2, totalBytes: 1024, unknownSizeCount: 1 })}
        onOpenDetails={vi.fn()}
      />,
    );
    expect(screen.getByText("已知大小 1.0 KB")).toBeTruthy();
    expect(screen.getByText("1 项大小未知")).toBeTruthy();
    expect(screen.queryByText("总计 1.0 KB")).toBeNull();
  });

  it("多个文件大小未知时累加未知计数", () => {
    render(
      <DetailsSummary
        entry={null}
        summary={summary({ count: 4, files: 4, totalBytes: 0, unknownSizeCount: 3 })}
        onOpenDetails={vi.fn()}
      />,
    );
    expect(screen.getByText("已知大小 0 B")).toBeTruthy();
    expect(screen.getByText("3 项大小未知")).toBeTruthy();
  });

  it("文件与目录混合选择时分别计数，目录不递归统计", () => {
    render(
      <DetailsSummary
        entry={null}
        summary={summary({ count: 3, files: 2, dirs: 1, totalBytes: 4096 })}
        onOpenDetails={vi.fn()}
      />,
    );
    expect(screen.getByText("文件 2 · 文件夹 1")).toBeTruthy();
    expect(screen.getByText("已知大小 4.0 KB")).toBeTruthy();
    expect(screen.getByText("文件夹未计入大小")).toBeTruthy();
  });

  it("大目录选择只显示目录计数，不显示伪造的 0 总大小", () => {
    render(
      <DetailsSummary
        entry={null}
        summary={summary({ count: 1000, files: 0, dirs: 1000 })}
        onOpenDetails={vi.fn()}
      />,
    );
    expect(screen.getByText("已选择 1000 项")).toBeTruthy();
    expect(screen.getByText("文件 0 · 文件夹 1000")).toBeTruthy();
    expect(screen.getByText("已知大小 0 B")).toBeTruthy();
    expect(screen.getByText("文件夹未计入大小")).toBeTruthy();
  });
});
