import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const target = fileURLToPath(new URL("../public/office-preview/", import.meta.url));

// Keep worker modules and WASM next to their entry points in both Vite and packaged WebView2.
export function syncOfficePreviewAssets() {
  for (const [folder, entry] of Object.entries({
    core: "@silurus/ooxml/docx",
    legacy: "@silurus/ooxml-legacy-office/doc",
    odf: "@silurus/ooxml-opendocument/odt",
  })) {
    const dist = dirname(require.resolve(entry));
    const root = resolve(dist, "..");
    const dest = join(target, folder);
    const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
    const stamp = join(dest, ".version");
    if (existsSync(stamp) && readFileSync(stamp, "utf8") === version) continue;
    mkdirSync(dest, { recursive: true });
    for (const file of readdirSync(dist, { withFileTypes: true })) {
      if (file.name === "types" || file.name === "node.mjs") continue;
      const from = join(dist, file.name);
      const to = join(dest, file.name);
      if (folder !== "core" && /\.m?js$/.test(file.name)) {
        // The published companions have one bare ESM import. A standalone worker needs a local URL.
        const source = readFileSync(from, "utf8").replaceAll(
          '"@silurus/ooxml/internal/companion"', '"../core/internal-companion.mjs"',
        );
        writeFileSync(to, source);
      } else {
        cpSync(from, to, { recursive: file.isDirectory() });
      }
    }
    for (const name of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) cpSync(join(root, name), join(dest, name));
    writeFileSync(stamp, version);
  }
}
