// @vitest-environment node
// 只对操作人选择的制品做离线检查，不运行安装程序。
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { extname } from "node:path";
import { describe, expect, it } from "vitest";

const file = process.env.TASKDOCK_ARTIFACT_PATH ?? "";
describe.skipIf(!file)("交付文件", () => {
  it("文件非空且完整摘要与构建台账一致", async () => {
    const info = await stat(file);
    expect(info.isFile()).toBe(true);
    expect(info.size).toBeGreaterThan(0);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    expect(hash.digest("hex")).toBe(process.env.TASKDOCK_ARTIFACT_SHA256);
  }, 60000);

  it("文件头符合安装包格式", async () => {
    const handle = await open(file, "r");
    try {
      const header = Buffer.alloc(64);
      const { bytesRead } = await handle.read(header, 0, header.length, 0);
      const suffix = extname(file).toLowerCase();
      if (suffix === ".exe") {
        expect(bytesRead).toBe(64);
        expect(header.toString("hex", 0, 2)).toBe("4d5a");
        const signature = Buffer.alloc(4);
        expect((await handle.read(signature, 0, 4, header.readUInt32LE(60))).bytesRead).toBe(4);
        expect(signature.toString("hex")).toBe("50450000");
      } else if (suffix === ".msi") {
        expect(header.toString("hex", 0, 8)).toBe("d0cf11e0a1b11ae1");
      } else if (suffix === ".apk" || suffix === ".zip") {
        expect(header.toString("hex", 0, 4)).toBe("504b0304");
      } else {
        throw new Error("当前仓库尚未定义该格式的制品测试，请补充对应断言");
      }
    } finally { await handle.close(); }
  });
});
