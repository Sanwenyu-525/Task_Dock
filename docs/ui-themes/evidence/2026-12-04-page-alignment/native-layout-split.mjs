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
const out=path.resolve(process.env.FW_NATIVE_OUT_DIR ?? "docs/ui-themes/evidence/2026-12-04-page-alignment");
const evidence=path.join(out,"native-"+Date.now());
const scratchBase=path.resolve("tmp");
fs.mkdirSync(scratchBase,{recursive:true}); fs.mkdirSync(evidence,{recursive:true});
const scratch=fs.mkdtempSync(path.join(scratchBase,"td-ui-alignment-"));
const src=path.join(scratch,"synthetic-source"), dst=path.join(scratch,"synthetic-target");
const data=path.join(scratch,"data"), profile=path.join(scratch,"webview");
for(const dir of [src,dst,data,profile]) fs.mkdirSync(dir);
const categories=["skip","replace","keep"];
for(const prefix of ["copy","move"]) for(const strategy of categories) {
  const name=prefix+"-"+strategy+".txt";
  fs.writeFileSync(path.join(src,name),"source:"+name); fs.writeFileSync(path.join(dst,name),"target:"+name);
}
const affected=["src/styles.css","src/components/actions/actions-workspace.css","src/components/widgets/widgets-shell.css","src/components/widgets/widgets-config.css","src/components/workflows/workflows-page.css","src/components/workflows/WorkflowsPanel.tsx"];
const fingerprint=async()=>Object.fromEntries(await Promise.all(affected.map(async f=>[f,await checksum(f)])));
const report={head:execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim(),exeSha256,source:await fingerprint(),
 startedAt:new Date().toISOString(),steps:[],screenshots:[],pageErrors:[]};
const pause=ms=>new Promise(ok=>setTimeout(ok,ms));
const state=dir=>Object.fromEntries(fs.readdirSync(dir).sort().map(f=>[f,fs.readFileSync(path.join(dir,f),"utf8")]));
const initial={src:state(src),dst:state(dst)};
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
const box=()=>page.getByRole("dialog",{name:"同名冲突处理",exact:true});
const button=(where,name)=>where.getByRole("button",{name,exact:true});
const quoted=value=>'"'+value.replaceAll("\\","\\\\").replaceAll('"','\\"')+'"';
const pane=dir=>page.locator('.fw-pane[data-fw-accept='+quoted(dir)+']');
const fileRow=(where,name)=>where.locator("[data-fw-path]").filter({hasText:name}).first();
async function openFolder(dir,mode){
  await button(page,"打开方式").first().click({timeout:12000});
  await page.getByText("手动输入路径…",{exact:true}).click();
  const dlg=page.getByRole("dialog",{name:"打开文件夹",exact:true});
  await dlg.getByRole("radio",{name:mode,exact:true}).click();
  await dlg.locator("input.fw-path-input").fill(dir);
  await button(dlg,"打开此路径").click();
  await pane(dir).waitFor();
}
async function enterBatch(prefix,key){
  const source=pane(src);
  for(const [index,category] of categories.entries()) {
    const file=prefix+"-"+category+".txt";
    await fileRow(source,file).click(index?{modifiers:["Control"]}:{});
  }
  await page.keyboard.press(key);
  const picker=page.locator(".fw-transfer-target").filter({has:page.locator(".fw-transfer-target-path[title="+quoted(dst)+"]")});
  await until(async()=>await box().isVisible() || await picker.isVisible(),"conflicts or target picker",10000);
  if(await picker.isVisible()) await picker.click();
  await box().waitFor();
  assert.equal(await box().locator("select").count(),categories.length);
  assert(await button(box(),"按选项执行").isEnabled(),"pinned backend did not expose decision version");
}
async function choose(name,strategy){
  const row=box().locator("li").filter({hasText:name});
  await row.getByRole("combobox").selectOption(strategy);
}
async function runTransfer(prefix,key){
  const before={src:state(src),dst:state(dst)};
  await enterBatch(prefix,key);
  for(const [category,strategy] of [["skip","skip"],["replace","overwrite"],["keep","rename"]])
    await choose(prefix+"-"+category+".txt",strategy);
  assert.deepEqual({src:state(src),dst:state(dst)},before,"selection mutated files before confirmation");
  await shot(prefix+"-mixed-choices");
  await button(box(),"按选项执行").click();
  await box().waitFor({state:"hidden"});
  await until(()=>{
    const target=state(dst), source=state(src);
    const renamed=Object.keys(target).find(name=>name!==prefix+"-keep.txt" && target[name]==="source:"+prefix+"-keep.txt");
    return target[prefix+"-replace.txt"]==="source:"+prefix+"-replace.txt" && renamed &&
      (prefix==="copy" || (!source[prefix+"-keep.txt"]&&!source[prefix+"-replace.txt"]));
  },prefix+" native filesystem write");
  const target=state(dst),source=state(src);
  assert.equal(target[prefix+"-skip.txt"],"target:"+prefix+"-skip.txt");
  assert.equal(target[prefix+"-keep.txt"],"target:"+prefix+"-keep.txt");
  assert.equal(source[prefix+"-skip.txt"],"source:"+prefix+"-skip.txt");
  const created=Object.keys(target).filter(name=>target[name]==="source:"+prefix+"-keep.txt");
  assert.equal(created.length,1,"keep both must produce exactly one additional file");
  assert.notEqual(created[0],prefix+"-keep.txt");
  assert.equal(Object.keys(target).length,Object.keys(before.dst).length+1);
  if(prefix==="copy") assert.deepEqual(source,before.src);
  else assert.deepEqual(source,Object.fromEntries(Object.entries(before.src).filter(([name])=>![prefix+"-replace.txt",prefix+"-keep.txt"].includes(name))));
  await shot(prefix+"-directory-result");
  return {skipped:prefix+"-skip.txt",replaced:prefix+"-replace.txt",keptBoth:created[0],sourceRemoved:prefix==="move"};
}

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
  await page.setViewportSize({width:1650,height:850});
  await route('actions',70321);
  await page.locator('.action-workspace').waitFor();
  const actions=await page.locator('.action-workspace').evaluate(el=>{
    const s=getComputedStyle(el);
    return [s.paddingTop,s.paddingRight,s.paddingBottom,s.paddingLeft];
  });
  assert.deepEqual(actions,['16px','20px','16px','20px']);
  const coverage=page.locator('.coverage-head').first();
  if(await coverage.count()){
    await coverage.click();
    const expanded=page.locator('.coverage-list');
    await expanded.waitFor();
    assert.equal(await coverage.getAttribute('aria-expanded'),'true');
  }
  await shot('actions-padded');
  report.steps.push({name:'行动中心统一留白和覆盖展开',result:'PASS',detail:actions});
  await route('widgets',70322);
  await page.locator('.widgets-main .widgets-stat-grid').waitFor();
  const widgets=await page.locator('.widgets-main').evaluate(el=>{
    const css=getComputedStyle(el);
    const rects=[...el.querySelectorAll('.widgets-grid .widget-card')].map(c=>{const r=c.getBoundingClientRect();return {y:r.y,w:r.width,h:r.height};});
    return {pad:[css.paddingTop,css.paddingRight,css.paddingBottom,css.paddingLeft],rects};
  });
  assert.deepEqual(widgets.pad,['16px','20px','16px','20px']);
  assert(widgets.rects.length>=2);
  for(const a of widgets.rects)for(const b of widgets.rects){if(Math.abs(a.y-b.y)<1)assert(Math.abs(a.h-b.h)<1&&Math.abs(a.w-b.w)<1,JSON.stringify(widgets));}
  await shot('widgets-equal-card-grid');
  report.steps.push({name:'微件统一留白、同行等高等宽',result:'PASS',detail:widgets});
  await route('workflows',70323);
  await page.locator('.wf-main .wf-current').waitFor();
  await page.setViewportSize({width:1800,height:850});
  await page.waitForFunction(()=>document.querySelector('.wf-body').getBoundingClientRect().width>880);
  const wf=await page.locator('.wf-body').evaluate(el=>{
    const r=s=>el.querySelector(s).getBoundingClientRect();const rr=[r('.wf-list-col'),r('.wf-detail-empty'),r('.wf-current')];
    const heads=[...el.querySelectorAll('.wf-stat-row .wf-stat-chip')].slice(0,4).map(e=>e.getBoundingClientRect());
    return {heights:rr.map(x=>x.height), tops:rr.map(x=>x.top),
     align:[rr[0].left-heads[0].left,rr[0].right-heads[0].right,rr[1].left-heads[1].left,rr[1].right-heads[2].right,
     rr[2].left-heads[3].left,rr[2].right-heads[3].right], rowGap:rr[0].top-heads[0].bottom};
  });
  assert(wf.align.every(n=>Math.abs(n)<1),JSON.stringify(wf));
  assert(wf.heights.every(n=>Math.abs(n-wf.heights[0])<1)&&wf.tops.every(n=>Math.abs(n-wf.tops[0])<1),JSON.stringify(wf));
  assert(wf.rowGap>=15,JSON.stringify(wf));
  await shot('workflows-shared-tracks');
  report.steps.push({name:'工作流统计与主区共轨、同行等高',result:'PASS',detail:wf});
}catch(error){
  console.error(error);
  report.steps.push({name:step,result:"FAIL",error:String(error?.stack ?? error)});
  if(page)await shot("failure").catch(()=>{});
  process.exitCode=1;
}finally{
  await browser?.close().catch(()=>{});
  child?.kill();
  if(logger!==undefined)fs.closeSync(logger);
  report.finishedAt=new Date().toISOString();
  fs.writeFileSync(path.join(evidence,"results.json"),JSON.stringify(report,null,2)+"\n");
  console.log("evidence",evidence);
}

