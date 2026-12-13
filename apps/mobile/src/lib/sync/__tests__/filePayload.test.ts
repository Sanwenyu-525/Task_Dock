import { describe, expect, it, vi } from "vitest";

import { parseFilePayload, parseListPayload, type RemoteFile } from "../filePayload";

const validFile: RemoteFile = {
  id: "a".repeat(32), direction: "to_phone", name: "available.txt", size: 10,
  sha256: "b".repeat(64), status: "ready", chunk_size: 8, chunks: 2, received_chunks: 2,
  created_at: "2026-12-06T00:00:00Z", updated_at: "2026-12-06T00:00:00Z", completed_at: null,
};

describe("文件列表逐条校验", () => {
  it("拒绝历史示例 ID，保留前后的合法文件并报告数量", () => {
    const onRejected = vi.fn();
    const secondFile = { ...validFile, id: "c".repeat(32), name: "second.txt" };
    expect(parseListPayload({ files: [validFile, { ...validFile, id: "demo-file" }, secondFile] }, onRejected))
      .toEqual([validFile, secondFile]);
    expect(onRejected).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("全部拒绝与真实空列表通过拒绝数量区分，后续正常响应重置为零", () => {
    const onRejected = vi.fn();
    expect(parseListPayload({ files: [null, { ...validFile, id: "../bad" }] }, onRejected)).toEqual([]);
    expect(onRejected).toHaveBeenLastCalledWith(2);
    expect(parseListPayload({ files: [] }, onRejected)).toEqual([]);
    expect(onRejected).toHaveBeenLastCalledWith(0);
  });

  it.each([null, [], {}, { files: {} }])("列表信封结构错误仍拒绝整次响应：%j", (payload) => {
    const onRejected = vi.fn();
    expect(() => parseListPayload(payload, onRejected)).toThrow();
    expect(onRejected).not.toHaveBeenCalled();
  });

  it("非 ID 字段无效也只拒绝该记录", () => {
    const onRejected = vi.fn();
    expect(parseListPayload({ files: [{ ...validFile, size: "10" }, validFile] }, onRejected)).toEqual([validFile]);
    expect(onRejected).toHaveBeenCalledExactlyOnceWith(1);
  });

  it("详情与创建共用的单条解析继续严格拒绝非法 ID", () => {
    expect(() => parseFilePayload({ file: { ...validFile, id: "demo-file" } })).toThrow();
    expect(parseFilePayload({ file: validFile })).toEqual(validFile);
  });
});
