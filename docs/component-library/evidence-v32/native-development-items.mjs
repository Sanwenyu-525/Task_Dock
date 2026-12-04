import assert from "node:assert/strict";
import {spawn, execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import {chromium} from "playwright";

assert.equal(process.platform,"win32");
const exe=path.resolve(process.env.FW_NATIVE_EXE ?? "");
const pinned=process.env.FW_NATIVE_SHA256;
assert(pinned && /^[a-f0-9]{64}$/i.test(pinned) && exe.endsWith(".exe"),"Set FW_NATIVE_EXE and FW_NATIVE_SHA256");
const checksum=async file=>{
  const h=createHash("sha256");
  for await(const bytes of fs.createReadStream(file)) h.update(bytes);
  return h.digest("hex");
};
const exeSha256=await checksum(exe);
assert.equal(exeSha256,pinned.toLowerCase());
const repo=process.cwd();
const out=path.resolve(process.env.FW_NATIVE_OUT_DIR ?? "docs/component-library/evidence-v32");
const evidence=path.join(out,"native-"+Date.now());
const scratchBase=path.resolve("tmp");
fs.mkdirSync(scratchBase,{recursive:true}); fs.mkdirSync(evidence,{recursive:true});
const scratch=fs.mkdtempSync(path.join(scratchBase,"td-ui-alignment-"));
const data=path.join(scratch,'data'), profile=path.join(scratch,'webview');
for(const dir of [data,profile]) fs.mkdirSync(dir);
const sourceList=["src/components/component-library/ComponentLibraryPanel.tsx","src/components/component-library/ComponentPreview.tsx","src/components/component-library/CatalogWorkbench.tsx","src/components/component-library/FocusWorkbench.tsx","src/components/component-library/preview/PreviewHost.tsx","src/components/component-library/preview/PreviewStage.tsx","src/components/component-library/styles/preview.css","src/components/component-library/styles/workbench.css","src/components/ui/ExpandableSideNavigation.tsx","src/styles-ui/chrome.css","src/styles-themes.css","src/components/component-library/styles/responsive.css","src/workbench/WorkbenchShell.tsx","src/components/shelf/ShelfDetail.tsx","src/components/shelf/shelf-ui.css","src/components/apps/apps-page.css","src/components/agents/agents-layout.css","src/components/clipboard/clipboard-page.css","src/workbench/creative/development/ItemsPanel.tsx","src/workbench/creative/development/d1.css"];
const fingerprint=async()=>Object.fromEntries(await Promise.all(sourceList.map(async f=>[f,await checksum(f)])));
const report={head:execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim(),exeSha256,source:await fingerprint(),
 startedAt:new Date().toISOString(),steps:[],screenshots:[],pageErrors:[]};
const pause=ms=>new Promise(ok=>setTimeout(ok,ms));
let child,browser,page,logger,step="startup";
const until=async (fn, label, duration=30000)=>{
  const end=Date.now()+duration; let last;
  do {
    if(child?.exitCode!==null && child?.exitCode!==undefined) throw Error("native application exited: "+child.exitCode);
    try{const found=await fn(); if(found) return found;}catch(e){last=e;}
    await pause(130);
  }while(Date.now()<end);
  throw Error("Timed out: "+label+(last?" ("+last+")":""));
};
const record=async(name,fn)=>{
  step=name;
  const detail=await fn();
  report.steps.push({name,result:"PASS",detail}); console.log("PASS",name);
};
const shot=async(name)=>{await page.screenshot({path:path.join(evidence,name+".png"),timeout:7000,animations:"disabled"});report.screenshots.push(name+".png");};
const button=(where,name)=>where.getByRole("button",{name,exact:true});
try {
  const port=await new Promise((ok,fail)=>{const s=net.createServer();s.on("error",fail);s.listen(0,"127.0.0.1",()=>{const p=s.address().port;s.close(()=>ok(p));});});
  const cdp="http://127.0.0.1:"+port;
  const nativeLog=path.join(scratch,"tauri.log");
  logger=fs.openSync(nativeLog,"a");
  child=spawn(exe,[],{cwd:repo,env:{...process.env,TASK_DOCK_DATA_DIR:data,TASKDOCK_DB_PATH:path.join(data,"task-dock.db"),
   WEBVIEW2_USER_DATA_FOLDER:profile,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--remote-debugging-port="+port,
   NO_PROXY:"127.0.0.1,localhost"},windowsHide:true,stdio:["ignore",logger,logger]});
  child.on("error",e=>report.launchError=String(e));
  await until(async()=>(await fetch(cdp+"/json/list",{signal:AbortSignal.timeout(1200)})).ok,"WebView CDP",60000);
  browser=await chromium.connectOverCDP(cdp);
  const byLabel=async(label)=>{
    for(const p of browser.contexts().flatMap(c=>c.pages())) {
      if(await p.evaluate(()=>window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label).catch(()=>null)===label)return p;
    }
  };
  const main=await until(()=>byLabel("main"),"main",60000);
  await until(()=>fs.readFileSync(nativeLog,"utf8").includes("窗口辅助模块初始化完成"),"native setup log",60000);
  const skip=button(main,"跳过引导");
  if(await skip.isVisible().catch(()=>false))await skip.click({timeout:5000}).catch(()=>{});
  if(!await byLabel("workspace")){
    const open=button(main,"工作空间").first();
    if(await open.isVisible().catch(()=>false))await open.click({timeout:6000}).catch(()=>{});
    if(!await byLabel("workspace"))void main.evaluate(()=>window.__TAURI_INTERNALS__.invoke("open_project_workspace_window",{projectId:null,requestId:70104})).catch(()=>{});
  }
  page=await until(()=>byLabel("workspace"),"workspace",60000);
  page.setDefaultTimeout(12000);
  page.on("pageerror",e=>report.pageErrors.push(String(e)));
  await page.setViewportSize({width:1250,height:800});
  await page.locator(".wb-topbar").first().waitFor({timeout:30000});
  assert.equal(new URL(page.url()).port,"1420","must use current Vite Dev UI");
  const route=async(tab,n)=>{void main.evaluate(({tab,n})=>window.__TAURI_INTERNALS__.invoke("workbench_open_window",{target:{tab},requestId:n,projectId:null}),{tab,n}).catch(()=>{});};




  await page.setViewportSize({width:1120,height:880});
  const devProject=await page.evaluate(async()=>{
    const invoke=window.__TAURI_INTERNALS__.invoke;
    const {project}=await invoke('workspace_project_save',{id:null,name:'看板布局验证',kind:'development',rootPath:null,devProjectId:null,note:null});
    const sequence=[['待办事项 A','todo'],['很长的中文事项标题用于确认窄窗能够自然换行','doing'],['需要关注的受阻事项','blocked'],['归档验证项','archived']];
    for(const [title,status] of sequence)await invoke('workspace_item_save',{id:null,projectId:project.id,parentId:null,title,status,stage:null,sortOrder:null,metadataJson:null,expectedRevision:null});
    await invoke('workspace_instance_save',{projectId:project.id,activeModule:'items',layoutJson:null});
    await invoke('workspace_set_active_project',{projectId:project.id});
    return project.id;
  });
  await page.reload();
  await page.locator('.wb-topbar').first().waitFor();
  void main.evaluate(projectId=>window.__TAURI_INTERNALS__.invoke('workbench_open_window',{target:{tab:'workspace'},projectId,requestId:85106}),devProject).catch(()=>{});
  const board=page.locator('.d1-items-split .d1-board');
  if(!await board.isVisible()){
    const nav=page.getByText('开发事项',{exact:true});
    await nav.first().click({timeout:5000}).catch(()=>{});
  }
  await board.waitFor();
  await board.getByRole('button',{name:/事项 很长的中文事项标题/}).click();
  const spacing=await board.evaluate(el=>{
    const outer=el.getBoundingClientRect();
    const cols=[...el.querySelectorAll('.d1-board-col')].map(c=>c.getBoundingClientRect());
    return {items:cols.length,left:Math.min(...cols.map(c=>c.left))-outer.left,right:outer.right-Math.max(...cols.map(c=>c.right)),width:el.clientWidth,scrollWidth:el.scrollWidth};
  });
  assert(spacing.items===5&&spacing.left>=-1&&spacing.right>=-1&&spacing.scrollWidth<=spacing.width+1,JSON.stringify(spacing));
  await shot('development-items-no-lane-clipping');
  report.steps.push({name:'开发事项：详情打开也没有半条泳道',result:'PASS',detail:spacing});
  assert.equal(report.pageErrors.length,0,JSON.stringify(report.pageErrors));

}catch(error){
  console.error(error);
  report.steps.push({name:step,result:"FAIL",error:String(error?.stack ?? error)});
  if(page && !await page.locator(".vault-onboarding").isVisible().catch(()=>false))await shot("failure").catch(()=>{});
  process.exitCode=1;
}finally{
  await browser?.close().catch(()=>{});
  child?.kill();
  if(logger!==undefined)fs.closeSync(logger);
  report.finishedAt=new Date().toISOString();
  fs.writeFileSync(path.join(evidence,"results.json"),JSON.stringify(report,null,2)+"\n");
  console.log("evidence",evidence);
}

