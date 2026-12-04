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
const affected=["src/styles.css","src/workbench/workbench.css","src/components/workbench/devWorkbenchPanel.css",
"src/components/clipboard/clipboard-page.css","src/components/help/help-center.css","src/components/help/HelpCenterPanel.tsx","src/components/resource/resource-workspace.css","src/components/settings/settings-page.css","src/components/settings/pages/ClipboardSettingsPage.tsx","src/workbench/WorkbenchHome.tsx"];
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
  const nav=async(name)=>{await page.getByText(name,{exact:true}).first().click();};
  const common=()=>page.evaluate(()=>{
    const q=s=>document.querySelector(s);
    const x=s=>q(s).getBoundingClientRect().x;
    const widths=s=>Array.from(q(s).children).map(el=>el.getBoundingClientRect().width);
    return {base:x('.wb-content'),header:x('.wb-page-header .wb-ph-icon'),
      pieces:widths('.wb-dev-grid--primary'),rows:[...document.querySelectorAll('.wb-dev-grid')].map(el=>[...el.children].map(c=>c.getBoundingClientRect().width)),
      gutter:getComputedStyle(q('.a02-dev-workbench')).getPropertyValue('--layout-page-gutter')};
  });
  await page.setViewportSize({width:1440,height:850});
  await nav('工作台');
  await page.locator('.a02-dev-workbench').waitFor();
  const dev=await common();
  assert(Math.abs(dev.header-dev.base-20)<1,JSON.stringify(dev));
  assert(dev.rows.every(row=>row.length===2 && Math.abs(row[0]-row[1])<1),JSON.stringify(dev));
  await shot('workbench-equal-width');
  report.steps.push({name:'开发工作台同宽列与 20px 基准',result:'PASS',detail:dev});
  await nav('剪贴板');
  await page.locator('.clipboard-page').waitFor();
  const clip=await page.evaluate(()=>{
    const x=s=>document.querySelector(s).getBoundingClientRect().x;
    const start=x('.wb-content');
    return ['.clipboard-page .wb-ph-icon','.clipboard-page .clip-toolbar','.clipboard-page .clip-page-main'].map(s=>x(s)-start);
  });
  assert(clip.every(x=>Math.abs(x-20)<1),JSON.stringify(clip));
  await shot('clipboard-aligned');
  report.steps.push({name:'剪贴板标题、工具条和主体同左缘',result:'PASS',detail:clip});
  void main.evaluate(()=>window.__TAURI_INTERNALS__.invoke("workbench_open_window",{target:{tab:"help"},requestId:70106,projectId:null})).catch(()=>{});
  await page.locator('.help-panel').waitFor();
  await page.waitForFunction(()=>getComputedStyle(document.querySelector('.help-workspace')).display==='grid',null,{timeout:8000}).catch(async error=>{
    report.helpStyleDiagnostic=await page.evaluate(()=>[...document.querySelectorAll('style[data-vite-dev-id]')].map(e=>e.dataset.viteDevId).filter(x=>x.includes('help')));
    throw error;
  });
  await page.locator('.help-item').first().click();
  const help=await page.evaluate(()=>{
    const q=s=>document.querySelector(s);
    const inner=q('.help-reader-scroll');const article=q('.help-reader-scroll > .help-article').getBoundingClientRect();
    const pane=inner.getBoundingClientRect();
    const selected=q('.help-item[aria-pressed="true"]');
    return {left:article.left-pane.left-inner.clientLeft,right:pane.left+inner.clientLeft+inner.clientWidth-article.right,
      button:q('.help-toolbar .onboarding-reopen-btn').getBoundingClientRect().height,
      input:q('.help-toolbar .ui-search').getBoundingClientRect().height,
      shadow:getComputedStyle(selected).boxShadow,fill:getComputedStyle(selected).background,expected:getComputedStyle(selected).getPropertyValue('--menu-active-face'),
      x:q('.help-toolbar').getBoundingClientRect().x-q('.wb-content').getBoundingClientRect().x};
  });
  assert(Math.abs(help.left-help.right)<1,JSON.stringify(help));assert(Math.abs(help.input-help.button)<1,JSON.stringify(help));
  assert(!help.shadow.includes('inset')&&help.expected.trim(),JSON.stringify(help));assert(Math.abs(help.x-20)<1,JSON.stringify(help));
  await shot('help-spacing-selection-controls');
  report.steps.push({name:'帮助正文居中、公共选中态与控件等高',result:'PASS',detail:help});
  await nav('工作台首页');
  await page.locator('.wb-home-grid').waitFor();
  await page.setViewportSize({width:1850,height:850});
  await page.waitForFunction(()=>document.querySelector('.wb-content').getBoundingClientRect().width >= 940);
  const home=await page.evaluate(()=>{
    const q=s=>document.querySelector(s).getBoundingClientRect();
    const project=q('.wb-panel--projects'), recent=q('.wb-panel--recent'),res=q('.wb-panel--resources');
    const focus=q('.wb-panel--focus'),agent=q('.wb-panel--agents'),workflow=q('.wb-panel--workflows');
    return {midDelta:project.left-recent.left,rightDelta:project.right-res.right,leftDelta:focus.left-agent.left,
      bottomDelta:workflow.right-res.right};
  });
  assert(Object.values(home).every(n=>Math.abs(n)<1),JSON.stringify(home));
  await shot('home-span-aligned');
  report.steps.push({name:'首页宽卡跨两个基础列并对齐',result:'PASS',detail:home});
  const route=async(tab,n)=>{void main.evaluate(({tab,n})=>window.__TAURI_INTERNALS__.invoke("workbench_open_window",{target:{tab},requestId:n,projectId:null}),{tab,n}).catch(()=>{});};
  await page.setViewportSize({width:1530,height:870});
  await route('resource',70121);
  await page.locator('.resource-overview').waitFor();
  const resource=await page.evaluate(()=>{
    const q=s=>document.querySelector(s); const c=q('.resource-page-body');const box=c.getBoundingClientRect();
    const a=q('.resource-freshness').getBoundingClientRect();
    const b=q('.resource-summary-grid').getBoundingClientRect();
    const d=q('.resource-dashboard').getBoundingClientRect();
    const style=getComputedStyle(c);return {
      top:a.top-box.top,left:a.left-box.left,right:box.left+c.clientWidth-a.right,
      pad:[style.paddingTop,style.paddingRight,style.paddingBottom,style.paddingLeft],
      summaryDelta:[b.left-a.left,b.right-a.right],dashboardDelta:[d.left-a.left,d.right-a.right],
    };
  });
  assert.deepEqual(resource.pad,['16px','20px','16px','20px'],JSON.stringify(resource));
  assert(resource.summaryDelta.every(n=>Math.abs(n)<1),JSON.stringify(resource));
  assert(resource.top>=15 && Math.abs(resource.right-resource.left)<1,JSON.stringify(resource));
  await shot('resource-body-gutters');
  report.steps.push({name:'资源管理当前读数四边留白',result:'PASS',detail:resource});
  await route('settings',70122);
  await page.locator('.settings-panel').waitFor();
  const clipboardSetting=page.locator('.settings-nav').getByText('智能剪贴板',{exact:true});
  if (!await clipboardSetting.isVisible()) await page.locator('.settings-nav').getByText('功能与应用',{exact:true}).click();
  await clipboardSetting.click();
  await page.getByRole('switch',{name:'自动识别图片文字'}).waitFor();
  const settings=await page.evaluate(()=>{
    const q=s=>document.querySelector(s);
    const left=q('.settings-nav').getBoundingClientRect();
    const right=q('.settings-page').getBoundingClientRect();
    return {topDelta:right.top-left.top,headerInside:q('.settings-page-head').parentElement===q('.settings-page'),
      fill:getComputedStyle(q('.settings-page')).backgroundColor};
  });
  assert(Math.abs(settings.topDelta)<1&&settings.headerInside,JSON.stringify(settings));
  await shot('settings-cards-aligned');
  const tip=page.locator('[aria-describedby="clipboard-ocr-auto-unavailable"]');
  await tip.hover();
  await page.getByRole('tooltip').filter({hasText:'目前仅支持手动提取文字'}).waitFor({timeout:6000});
  await shot('ocr-disabled-tooltip');
  report.steps.push({name:'设置两卡齐顶与禁用原因提示',result:'PASS',detail:settings});
  await nav('工作台首页');
  const rows=page.locator('.wb-resource-row');
  await rows.first().waitFor();
  assert.equal(await rows.count(),5);
  await rows.last().focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button',{name:/移除类型筛选：文本/}).waitFor({timeout:10000});
  await shot('resource-row-opens-filter');
  report.steps.push({name:'首页资源行用键盘跳转到实际筛选',result:'PASS'});
  await nav('工作台');
  await page.locator('.a02-dev-workbench').waitFor();
  await page.setViewportSize({width:680,height:800});
  await page.waitForFunction(()=>document.querySelector('.wb-content').getBoundingClientRect().width <= 620); 
  const narrow=await common();
  assert(narrow.rows.every(row=>row.length===2 && Math.abs(row[0]-row[1])<1),JSON.stringify(narrow));
  assert(Math.abs(narrow.header-narrow.base-16)<1,JSON.stringify(narrow));
  await shot('workbench-narrow');
  report.steps.push({name:'窄窗口走单列和紧凑留白',result:'PASS',detail:narrow});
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

