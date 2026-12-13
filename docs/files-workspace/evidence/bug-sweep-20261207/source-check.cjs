const fs = require("node:fs");
const ts = require("typescript");
const assert = require("node:assert/strict");
const paths = [
 "src/components/files/FilesWorkspacePanel.tsx", "src/components/files/FilePane.tsx",
 "src/components/files/FilesWorkspacePanel.keyboardSafety.test.tsx",
 "src/components/files/FileList.tsx", "src/components/files/FileList.marquee.test.tsx",
 "src/lib/filesWorkspace/interactions.ts", "src/lib/filesWorkspace/interactions.test.ts",
 "src/lib/filesWorkspace/fileJobs.ts", "src/lib/filesWorkspace/fileJobs.test.ts", "src/components/files/preview/csvParse.test.ts", "src/lib/filesWorkspace/events.ts", "src/lib/filesWorkspace/workspaceSearch.ts",
 "src/lib/filesWorkspace/workspaceSearch.test.ts", "src/lib/filesWorkspace/persist.ts",
 "src/store/useFilesWorkspaceStore.ts", "src/store/useFilesWorkspaceStore.test.ts",
 "src/components/files/preview/csvParse.ts", "src/locales/en-US/files-inspection.ts", "src/locales/zh-CN/files-inspection.ts"
];
const options = {jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS};
for (const name of paths) {
  const result = ts.transpileModule(fs.readFileSync(name, "utf8"), { fileName: name, reportDiagnostics: true, compilerOptions: options });
  assert.deepEqual(result.diagnostics, [], name);
  console.log("TS syntax OK", name);
}
const interact = fs.readFileSync(paths[5], "utf8");
const clipboardSource = interact.match(/export interface FwClipboardPayload[\s\S]*?(?=export function getFwClipboardOperation)/)[0];
const clipboard = {};
new Function("exports",ts.transpileModule(clipboardSource,{compilerOptions:options}).outputText)(clipboard);
clipboard.setFwClipboard({mode:"cut",paths:["placeholder-A"]});
const old = clipboard.getFwClipboard();
clipboard.setFwClipboard({mode:"copy",paths:["placeholder-B"]});
const current = clipboard.getFwClipboard();
clipboard.stampFwClipboardSequence(old.paths, 5);
assert.equal(clipboard.getFwClipboard(), current);
clipboard.stampFwClipboardSequence(current.paths, 9);
assert.equal(clipboard.getFwClipboard().paths, current.paths);
assert.equal(clipboard.getFwClipboard().sysSeqAtSet, 9);
clipboard.clearFwClipboard();
clipboard.stampFwClipboardSequence(current.paths, 10);
assert.equal(clipboard.getFwClipboard(), null);
console.log("Clipboard ownership: delayed metadata cannot restore earlier or cleared paths");
const panel = fs.readFileSync(paths[0],"utf8");
const undo = panel.match(/(const paneId = store\.getState\(\)\.activePaneId;\s*const unhandled = window\.dispatchEvent\(new CustomEvent\(FW_EVENT\.undoDelete, \{ detail: paneId, cancelable: true \}\)\);)/)[1];
let sent;
new Function("store","window","CustomEvent","FW_EVENT",undo)({getState:() => ({activePaneId:"active"})},{dispatchEvent:event=>{sent=event;return true}},function(type,options){this.type=type;Object.assign(this,options)},{undoDelete:"undo"});
assert.deepEqual([sent.detail,sent.cancelable],["active",true]);
assert.match(panel,/detail: \{ paneId, paths: \[\.\.\.selection\], permanent: e\.shiftKey \}/);
assert.doesNotMatch(panel,/setDeletePermanent|deletePathsRef/);
console.log("Keyboard wiring: Ctrl+Z targets current pane; Delete mode travels with each action");
const cut = panel.match(/(if \(getFwClipboard\(\)\?\.paths !== clip\.paths\) return;[\s\S]*?setFwClipboard\([\s\S]*?\);)/)[1];
clipboard.setFwClipboard({mode:"copy",paths:["placeholder-C"]});
new Function("getFwClipboard","setFwClipboard","remainingSourcesAfterTransfer","clip","report",cut)(clipboard.getFwClipboard,clipboard.setFwClipboard,()=>[],old,null);
assert.deepEqual(clipboard.getFwClipboard().paths,["placeholder-C"]);
console.log("Cut completion cannot clear a newer copy.");
