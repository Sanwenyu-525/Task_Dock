//! 外部项目 Worker 解析编排：虚拟 TypeScript 语义图、声明资产和 CSS 定义。
//! 仅分析授权文本，不执行用户代码；预算耗尽不得伪装成完整覆盖。
import type { ScanFilePayload } from "./ipc";
import type { ExternalAssetMeta } from "./externalTypes";
import { buildScanProgram, isExcludedPath, isSource, virtualPath, type TsModule } from "./scanProgram";
import { collectDeclarations } from "./scanDeclarations";
import { parseCssAssets, type ParsedToken } from "./scanCss";
export type { ParsedToken } from "./scanCss";

let cachedTs: TsModule | null = null;
async function loadTypeScript(): Promise<TsModule> {
  if (cachedTs) return cachedTs;
  const module = await import("typescript");
  cachedTs = (module as { default?: TsModule }).default ?? module;
  return cachedTs;
}

export interface ScanParseCache { sourceFiles: Map<string, import("typescript").SourceFile> }
export function createScanParseCache(): ScanParseCache { return { sourceFiles: new Map() }; }
export interface ParseScanOptions {
  budgetMs?: number;
  signal?: AbortSignal;
  shouldCancel?: () => boolean;
  cache?: ScanParseCache;
  onProgress?: (done: number, total: number) => void;
}
export interface ParseScanResult {
  components: ExternalAssetMeta[];
  tokens: ParsedToken[];
  declarations: number;
  filesParsed: number;
  filesSkipped: number;
  reusedFiles: number;
  budgetExceeded: boolean;
  skippedReasons: Record<string, number>;
  importsResolved: number;
  importsUnresolved: number;
  errors: string[];
}

export async function parseScanFiles(files: ScanFilePayload[], options: ParseScanOptions = {}): Promise<ParseScanResult> {
  const deadline = performance.now() + (options.budgetMs ?? 30_000);
  const shouldCancel = () => Boolean(options.signal?.aborted || options.shouldCancel?.());
  const checkCancel = () => {
    if (shouldCancel()) { const error = new Error("扫描已取消"); error.name = "AbortError"; throw error; }
  };
  const ts = await loadTypeScript();
  checkCancel();
  const graph = buildScanProgram(ts, files, (options.cache ?? createScanParseCache()).sourceFiles);
  const pass = collectDeclarations(ts, graph.program, files, deadline, shouldCancel);
  const errors = [...graph.diagnostics, ...pass.diagnostics];
  const components = [...pass.records];
  const tokens: ParsedToken[] = [];
  const skippedReasons: Record<string, number> = {};
  let filesParsed = 0;
  let filesSkipped = 0;
  let budgetExceeded = pass.budgetExceeded;
  let importsResolved = 0;
  const unresolved = new Set<string>();
  for (let index = 0; index < files.length; index++) {
    checkCancel();
    if (performance.now() > deadline) { budgetExceeded = true; break; }
    const file = files[index];
    if (isExcludedPath(file.relativePath) || (!isSource(file.relativePath) && !file.relativePath.endsWith(".css"))) {
      filesSkipped++;
      const reason = isExcludedPath(file.relativePath) ? "excluded" : "type-or-config";
      skippedReasons[reason] = (skippedReasons[reason] ?? 0) + 1;
      continue;
    }
    if (file.relativePath.endsWith(".css")) {
      const css = parseCssAssets(file);
      components.push(...css.assets);
      tokens.push(...css.tokens);
      errors.push(...css.errors);
    } else {
      const source = graph.program.getSourceFile(virtualPath(file.relativePath));
      if (source) {
        errors.push(...graph.program.getSyntacticDiagnostics(source).map((item) => `${file.relativePath}: ${ts.flattenDiagnosticMessageText(item.messageText, " ")}`));
        for (const statement of source.statements) {
          if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
          const specifier = statement.moduleSpecifier.text;
          const cssPath = specifier.startsWith(".") && /\.css(?:[?#]|$)/.test(specifier)
            ? new URL(specifier.split(/[?#]/)[0], `https://scan.invalid/${file.relativePath}`).pathname.slice(1) : null;
          if (cssPath && files.some((item) => item.relativePath === cssPath)) { importsResolved++; continue; }
          const resolved = ts.resolveModuleName(specifier, source.fileName, graph.program.getCompilerOptions(), graph.host).resolvedModule;
          if (resolved) importsResolved++;
          else {
            unresolved.add(`${file.relativePath}:${specifier}`);
            const aliases = graph.program.getCompilerOptions().paths ?? {};
            if (specifier.startsWith(".") || Object.keys(aliases).some((key) => specifier.startsWith(key.split("*")[0]))) errors.push(`${file.relativePath}: 无法解析项目导入 ${specifier}`);
          }
        }
      }
    }
    filesParsed++;
    if (index % 20 === 0) {
      options.onProgress?.(index + 1, files.length);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  if (performance.now() > deadline) budgetExceeded = true;
  return {
    components, tokens, declarations: pass.declarations, filesParsed, filesSkipped,
    reusedFiles: graph.reused, budgetExceeded, skippedReasons, importsResolved,
    importsUnresolved: unresolved.size, errors: [...new Set(errors)].slice(0, 100),
  };
}
