import { existsSync, readFileSync, readdirSync } from "node:fs";

// EigenPal bundles some third-party assets inside its published packages.
// Vite gathers package LICENSE files; include the accompanying asset notices as well.
export function fileEditorNotices() {
  return {
    name: "task-dock:file-editor-notices",
    apply: "build",
    generateBundle() {
      for (const name of ["core", "react", "i18n"]) {
        const base = new URL(`../node_modules/@docx-editor.dev/${name}/`, import.meta.url);
        const extra = new URL("licenses/", base);
        const files = ["THIRD_PARTY_NOTICES.md"];
        if (existsSync(extra)) files.push(...readdirSync(extra).map((file) => `licenses/${file}`));
        for (const file of files) {
          this.emitFile({ type: "asset", fileName: `licenses/eigenpal/${name}/${file}`, source: readFileSync(new URL(file, base)) });
        }
      }
    },
  };
}
