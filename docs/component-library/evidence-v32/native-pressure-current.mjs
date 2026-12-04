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
const sourceList=["src/components/component-library/ComponentLibraryPanel.tsx","src/components/component-library/ComponentPreview.tsx","src/components/component-library/CatalogWorkbench.tsx","src/components/component-library/FocusWorkbench.tsx","src/components/component-library/preview/PreviewHost.tsx","src/components/component-library/preview/PreviewStage.tsx","src/components/component-library/styles/preview.css","src/components/component-library/styles/workbench.css","src/components/ui/ExpandableSideNavigation.tsx","src/styles-ui/chrome.css","src/styles-themes.css","src/components/component-library/styles/responsive.css","src/workbench/WorkbenchShell.tsx"];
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




  // Replace only the generated data response inside this isolated WebView.
  const source=fs.readFileSync("src/lib/componentLibrary/builtinManifest.generated.ts","utf8");
  const manifest=JSON.parse(source.slice(source.indexOf("= {")+2,source.lastIndexOf(" as const;")).trim());
  manifest.hooks=Array.from({length:3000},(_,i)=>{
    const name="usePressure"+String(i).padStart(4,"0");
    return {id:"hook:qa:"+i,name,description:"Synthetic WebView2 fixture",modulePath:"src/synthetic/pressure.ts",moduleGroup:"pressure"};
  });
  manifest.assets=[]; manifest.styleAssets=[];
  let intercepts=0;
  await page.route(/builtinManifest\.generated\.ts(?:\?|$)/,async r=>{
    intercepts++;
    await r.fulfill({contentType:"application/javascript",body:"export const BUILTIN_MANIFEST="+JSON.stringify(manifest)+";"});
  });
  const lib=page.locator('[data-nav-entry="component-library"] .wb-nav-page');
  if(await lib.isVisible())await lib.click();
  else{
    await page.getByRole('button',{name:'更多功能入口',exact:true}).click();
    await page.getByRole('menuitemradio',{name:'组件库',exact:true}).click();
  }
  const tabs=page.locator('.cl-tabsbar');
  const catalog=page.locator('.cl-v32-layout');
  await tabs.waitFor();
  await page.setViewportSize({width:1672,height:941});
  
  await tabs.getByRole('tab',{name:'工程索引',exact:true}).click(); await catalog.waitFor();
  const last='usePressure2999';
  await record('3000 项列表保持虚拟化，滚动到底可选末项',async()=>{
    await page.locator('.cl-view-switch').getByRole('button',{name:'列表',exact:true}).click();
    const list=catalog.locator('.cl-asset-list');
    await list.waitFor();
    assert(intercepts>0,'fixture was not delivered');
    assert.equal(await list.getAttribute('aria-rowcount'),'3001');
    const before=await list.locator('.cl-virtual-row-item').count();
    assert(before>0&&before<100,String(before));
    const box=await list.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.wheel(0,200000);
    const lastItem=list.getByText(last,{exact:true}).first();
    await lastItem.waitFor();
    await lastItem.click();
    const after=await list.locator('.cl-virtual-row-item').count();
    assert(after>0&&after<100,String(after));
    await shot('3000-engineering-list');
    return {total:3000,before,after};
  });
  await record('3000 项分组保留单一滚动与末项定位',async()=>{
    await page.locator('.cl-view-switch').getByRole('button',{name:'分组',exact:true}).click();
    const scroll=catalog.locator('.cl-browser-scroll.is-virtual');
    await scroll.waitFor(); assert.equal(await scroll.count(),1);
    const box=await scroll.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.wheel(0,200000);
    await scroll.getByText(last,{exact:true}).first().waitFor();
    const mounted=await scroll.locator('.cl-virtual-row-item').count();
    assert(mounted>0&&mounted<100,String(mounted));
    await shot('3000-engineering-group');
    return {total:3000,mounted};
  });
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

