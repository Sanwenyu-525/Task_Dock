import { describe, expect, it } from "vitest";
import type { CopyReport } from "../../lib/bridge";
import { copyReportMessage } from "./ClipboardGroupDetail.compute";
import { copyReportStatus } from "./ClipboardWorkspace.copyReport";

function report(extra: Partial<CopyReport> = {}): CopyReport {
  return {
    mode: "html",
    bytes: 1024,
    warnings: [],
    item_count: 3,
    sequence: 7,
    stats_recorded: true,
    ...extra,
  };
}

describe("copyReportStatus", () => {
  it("complete 可以同时有 notices，仍显示成功", () => {
    const status = copyReportStatus(
      report({ outcome: "complete", notices: ["目标应用若不支持 HTML 会退回纯文本"] }),
    );
    expect(status.partial).toBe(false);
    expect(status.kind).toBe("success");
    expect(status.message).toContain("已复制");
    expect(status.message).not.toContain("部分成功");
    expect(status.message).toContain("提示：");
    expect(status.message).toContain("目标应用若不支持 HTML");
  });

  it("partial + warning 显示部分成功并保留失败原因", () => {
    const status = copyReportStatus(
      report({ outcome: "partial", warnings: ["第 2 项：图片资产不存在"] }),
    );
    expect(status.partial).toBe(true);
    expect(status.kind).toBe("info");
    expect(status.message).toContain("已复制（部分成功）");
    expect(status.message).toContain("图片资产不存在");
  });

  it("HTML 降级（degraded_formats 非空）不得显示完全成功", () => {
    const status = copyReportStatus(
      report({
        outcome: "complete",
        image_failed: 1,
        degraded_formats: ["HTML"],
        warnings: ["富文本格式未写入系统剪贴板"],
      }),
    );
    expect(status.partial).toBe(true);
    expect(status.kind).toBe("info");
    expect(status.message).toContain("部分成功");
  });

  it("旧后端缺 outcome 时按 warnings/stats/image_failed/degraded 兼容推断", () => {
    expect(copyReportStatus(report({ warnings: ["失败"] })).partial).toBe(true);
    expect(copyReportStatus(report({ stats_recorded: false })).partial).toBe(true);
    expect(copyReportStatus(report({ image_failed: 1 })).partial).toBe(true);
    expect(copyReportStatus(report({ degraded_formats: ["HTML"] })).partial).toBe(true);
    expect(copyReportStatus(report()).partial).toBe(false);
  });

  it("complete + warnings 必须显示部分成功（warnings 只代表真实失败/缺失/降级）", () => {
    const status = copyReportStatus(
      report({ outcome: "complete", warnings: ["第 2 项：文件已不存在"] }),
    );
    expect(status.partial).toBe(true);
    expect(status.kind).toBe("info");
    expect(status.message).toContain("部分成功");
    expect(status.message).toContain("文件已不存在");
  });

  it("complete + image_failed>0 必须显示部分成功", () => {
    const status = copyReportStatus(report({ outcome: "complete", image_failed: 2 }));
    expect(status.partial).toBe(true);
    expect(status.kind).toBe("info");
  });

  it("complete + degraded_formats 非空必须显示部分成功", () => {
    const status = copyReportStatus(
      report({ outcome: "complete", degraded_formats: ["HTML"] }),
    );
    expect(status.partial).toBe(true);
    expect(status.kind).toBe("info");
  });

  it("complete + stats_recorded=false 必须显示部分成功", () => {
    const status = copyReportStatus(report({ outcome: "complete", stats_recorded: false }));
    expect(status.partial).toBe(true);
    expect(status.kind).toBe("info");
  });

  it("partial + notices 仍是部分成功，notices 不改变判定", () => {
    const status = copyReportStatus(
      report({ outcome: "partial", notices: ["可改用逐项粘贴保留顺序"] }),
    );
    expect(status.partial).toBe(true);
    expect(status.kind).toBe("info");
    expect(status.message).toContain("部分成功");
    expect(status.message).toContain("提示：");
  });

  it("旧后端无 outcome：无任何异常信号时显示成功", () => {
    const status = copyReportStatus(report());
    expect(status.partial).toBe(false);
    expect(status.kind).toBe("success");
  });

  it("notices 不得被转换成 warnings，也不产生部分成功", () => {
    const status = copyReportStatus(
      report({ outcome: "complete", notices: ["目标应用若不支持 HTML 会退回纯文本"] }),
    );
    expect(status.partial).toBe(false);
    expect(status.detail).toBe("");
    expect(status.notice).toContain("目标应用若不支持 HTML");
  });

  it("分组详情与完整工作区对同一报告给出一致结果", () => {
    const r = report({
      outcome: "partial",
      warnings: ["第 1 项：图片损坏"],
      notices: ["可改用逐项粘贴"],
    });
    const status = copyReportStatus(r);
    const detail = copyReportMessage(r);
    expect(detail.text).toBe(status.message);
    expect(detail.kind).toBe(status.kind);
  });
});
