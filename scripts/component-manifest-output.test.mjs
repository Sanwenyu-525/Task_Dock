import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { builtinDetailShard, normalizeGeneratedDate, renderManifestOutputs } from "./component-manifest-output.mjs";
import { writeManifestOutputs } from "./component-manifest-files.mjs";
import ts from "typescript";

const fixture = () => ({
  meta: { generatedAt: "2026-12-05", sourceHash: "source" },
  components: [], hooks: [{ id: "taskdock:src/hooks/useRow.ts#useRow", name: "useRow", signature: "HOOK_SIGNATURE_DETAIL",
    dataContract: { declaration: "HOOK_DATA_CONTRACT", unresolved: [] } }], tokens: [], styleAssets: [],
  assets: [{ id: "taskdock:src/components/files/Row.tsx#Row", name: "Row", modulePath: "src/components/files/Row.tsx",
    visibility: "module", props: [{ name: "value", type: "PreciseProps", description: "FULL_PROP_DETAIL" }],
    propsTypeName: "PreciseProps", propsExtends: "HTMLProps", usageNotes: "FULL_USAGE_DETAIL",
    usageLocations: [{ path: "src/workbench/Other.tsx", line: 3 }], dependencyModules: ["FULL_DEPENDENCY"],
    declarationHash: "hash", aliases: ["RowAlias"], description: "真实摘要", category: "unknown",
    dataContract: { declaration: "FULL_DATA_CONTRACT", unresolved: ["FULL_UNRESOLVED_DETAIL"] },
    portableView: { structure: ["FULL_VIEW_STRUCTURE"], actions: ["FULL_VIEW_ACTIONS"] } }],
});

test("目录保留别名、分类和跨模块范围，重型字段只出现在详情", () => {
  const output = renderManifestOutputs(fixture());
  for (const text of ["RowAlias", "真实摘要", "shared", "unknown"]) assert.ok(output.catalog.includes(text));
  for (const text of ["FULL_PROP_DETAIL", "FULL_USAGE_DETAIL", "FULL_DEPENDENCY", "PreciseProps", "HTMLProps", "FULL_DATA_CONTRACT", "FULL_UNRESOLVED_DETAIL", "FULL_VIEW_STRUCTURE", "FULL_VIEW_ACTIONS", "HOOK_SIGNATURE_DETAIL", "HOOK_DATA_CONTRACT"]) {
    assert.ok(!output.catalog.includes(text));
    assert.ok(output.shards.some((shard) => shard.text.includes(text)));
  }
  assert.ok(!output.catalog.includes("builtinDetails."));
  assert.ok(!output.catalog.includes("builtinManifest.generated"));
  assert.ok(!output.loader.includes("FULL_PROP_DETAIL"));
});

test("名称不同的巨大联合类型共享属性正文，解码后完整字段与顺序无损", async () => {
  const manifest = fixture();
  const values = Array.from({ length: 6912 }, (_, index) => `message.key.${index}`);
  const body = { type: values.map((value) => JSON.stringify(value)).join(" | "), required: true,
    description: "真实属性说明", values, control: "readonly", defaultValue: null };
  const props = ["title", "loading", "error", "empty", "retryLabel"].map((name) => ({ name, ...body }));
  props.push({ ...props[0], name: "optionalLabel", required: false, defaultValue: "\"message.key.0\"" });
  manifest.assets[0].props = props;
  const rendered = renderManifestOutputs(manifest);
  const shard = rendered.shards.find((entry) => entry.key === builtinDetailShard("react-component", manifest.assets[0].id));
  const payload = shard.text.match(/JSON\.parse\(("(?:[^"\\]|\\.)*")\)/)[1];
  const packed = JSON.parse(JSON.parse(payload));
  assert.equal(packed.components.properties.length, 6);
  assert.equal(packed.components.propertyBodies.length, 2);
  assert.deepEqual(packed.components.properties.slice(0, 5), props.slice(0, 5).map((prop) => [prop.name, 0]));
  // 用真实运行时解码器回读生成器结果，避免只测试打包结构。
  const codec = readFileSync(new URL("../src/lib/componentLibrary/manifestCodec.ts", import.meta.url), "utf8");
  const javascript = ts.transpileModule(codec, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  const { decodeBuiltinDetails } = await import(`data:text/javascript;base64,${Buffer.from(javascript).toString("base64")}`);
  assert.deepEqual(decodeBuiltinDetails(packed).assets, manifest.assets);
});

test("分片位置不随插入顺序或其他资产新增变化，日期是唯一忽略的内容", () => {
  const manifest = fixture();
  const shard = builtinDetailShard("react-component", manifest.assets[0].id);
  const first = renderManifestOutputs(manifest);
  const next = renderManifestOutputs({ ...manifest, meta: { ...manifest.meta, generatedAt: "2026-12-06" } });
  assert.equal(normalizeGeneratedDate(first.catalog), normalizeGeneratedDate(next.catalog));
  assert.equal(first.shards.find((entry) => entry.key === shard)?.text, next.shards.find((entry) => entry.key === shard)?.text);
  manifest.assets.push({ ...manifest.assets[0], id: "taskdock:src/New.tsx#New" });
  assert.equal(builtinDetailShard("react-component", manifest.assets[0].id), shard);
  assert.notEqual(first.catalog, renderManifestOutputs(manifest).catalog);
});

test("检查识别详情内容漂移、缺失分片与额外分片，不静默清理", (context) => {
  const directory = mkdtempSync(join(tmpdir(), "taskdock-manifest-output-"));
  context.after(() => {
    assert.ok(resolve(directory).startsWith(resolve(tmpdir()) + "\\") || resolve(directory).startsWith(resolve(tmpdir()) + "/"));
    rmSync(directory, { recursive: true, force: true });
  });
  const rendered = renderManifestOutputs(fixture());
  writeManifestOutputs(directory, rendered);
  assert.doesNotThrow(() => writeManifestOutputs(directory, rendered, { check: true }));
  const path = join(directory, rendered.shards[0].filename);
  writeFileSync(path, "drift");
  assert.throws(() => writeManifestOutputs(directory, rendered, { check: true }), /不同步/);
  unlinkSync(path);
  assert.throws(() => writeManifestOutputs(directory, rendered, { check: true }), /缺失/);
  writeFileSync(path, rendered.shards[0].text);
  writeFileSync(join(directory, "builtinDetails.extra.generated.ts"), "preserve");
  assert.throws(() => writeManifestOutputs(directory, rendered, { check: true }), /非预期/);
  assert.throws(() => writeManifestOutputs(directory, rendered), /非预期/);
});
