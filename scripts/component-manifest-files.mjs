//! 生成产物集合的检查与写入；不删除不属于当前生成协议的文件。
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeGeneratedDate } from "./component-manifest-output.mjs";

export function manifestOutputFiles(rendered) {
  return [
    ["builtinManifest.generated.ts", rendered.manifest],
    ["builtinComponents.generated.ts", rendered.components],
    ["builtinStyles.generated.ts", rendered.styles],
    ["builtinCatalog.generated.ts", rendered.catalog],
    ["builtinDetailLoaders.generated.ts", rendered.loader],
    ...rendered.shards.map((shard) => [shard.filename, shard.text]),
  ];
}

export function writeManifestOutputs(directory, rendered, { check = false } = {}) {
  const outputs = manifestOutputFiles(rendered);
  const expected = new Set(rendered.shards.map((shard) => shard.filename));
  const unexpected = readdirSync(directory).filter((file) => /^builtinDetails\..+\.generated\.ts$/.test(file) && !expected.has(file));
  if (unexpected.length) throw new Error(`存在非预期的组件详情分片，请核对归属：${unexpected.join("、")}`);
  for (const [file, content] of outputs) {
    const path = join(directory, file);
    if (check) {
      let current;
      try { current = readFileSync(path, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"); }
      catch { throw new Error(`组件 Manifest 缺失：${file}，请运行 node scripts/component-manifest.mjs`); }
      if (normalizeGeneratedDate(current) !== normalizeGeneratedDate(content)) {
        throw new Error(`组件 Manifest 与源码不同步：${file}，请运行 node scripts/component-manifest.mjs`);
      }
    } else writeFileSync(path, content, "utf8");
  }
}
