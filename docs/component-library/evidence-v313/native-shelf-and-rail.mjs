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
const out=path.resolve(process.env.FW_NATIVE_OUT_DIR ?? "docs/component-library/evidence-v313");
const evidence=path.join(out,"native-"+Date.now());
const scratchBase=path.resolve("tmp");
fs.mkdirSync(scratchBase,{recursive:true}); fs.mkdirSync(evidence,{recursive:true});
const scratch=fs.mkdtempSync(path.join(scratchBase,"td-ui-alignment-"));
const data=path.join(scratch,'data'), profile=path.join(scratch,'webview');
for(const dir of [data,profile]) fs.mkdirSync(dir);
const sourceList=["src/components/component-library/ComponentLibraryPanel.tsx","src/components/component-library/ComponentPreview.tsx","src/components/component-library/CatalogWorkbench.tsx","src/components/component-library/FocusWorkbench.tsx","src/components/component-library/preview/PreviewHost.tsx","src/components/component-library/preview/PreviewStage.tsx","src/components/component-library/styles/preview.css","src/components/component-library/styles/workbench.css","src/components/ui/ExpandableSideNavigation.tsx","src/styles-ui/chrome.css","src/styles-themes.css","src/components/workbench/devWorkbenchPanel.css","src/components/shelf/ShelfDetail.tsx","src/components/shelf/shelf-ui.css","src/components/ui/NavIcons.tsx","src/workbench/workbench.css","src/components/apps/AppsPanel.tsx","src/components/apps/apps-page.css"];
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




  await page.setViewportSize({width:1750,height:850});
  await route('settings',85101);
  const nav=page.locator('.expandable-side-nav');
  await nav.waitFor();
  const controls=await nav.locator('button[aria-expanded=true]').first().getAttribute('aria-controls');
  assert(controls);
  const trigger=nav.locator('button[aria-controls='+JSON.stringify(controls)+']');
  const group=nav.locator('[id='+JSON.stringify(controls)+']');
  await shot("sidebar-icons-and-settings");
  const rail=await group.evaluate(el=>{
    const r=el.getBoundingClientRect(), icon=el.parentElement.querySelector('.expandable-side-nav-icon').getBoundingClientRect();
    return {line:r.left+parseFloat(getComputedStyle(el).borderLeftWidth)/2,icon:icon.left+icon.width/2};
  });
  assert(Math.abs(rail.line-rail.icon)<0.6,JSON.stringify(rail));
  await trigger.click(); await group.waitFor({state:'hidden'});
  await trigger.focus(); await trigger.press('Enter'); await group.waitFor();
  await shot('settings-expandable-rail');
  report.steps.push({name:'可展开左栏',result:'PASS',detail:rail});
  const fixture=path.join(scratch,'preview-layout-fixture.py');
  fs.writeFileSync(fixture,Array.from({length:210},(_,i)=>'# Visual layout fixture line '+(i+1)+' - sample content for a scrollable read-only preview').join('\n'));
  await page.evaluate(p=>window.__TAURI_INTERNALS__.invoke("shelf_add_paths",{paths:[p],storageMode:"reference",sourceKind:"manual",groupId:null,traceId:null}),fixture);
  await page.setViewportSize({width:1040,height:850});
  await route('shelf',85102);
  const shelfTab=page.getByRole('tab',{name:'文件暂存',exact:true});
  if(await shelfTab.isVisible().catch(()=>false))await shelfTab.click();
  const card=page.getByRole('button',{name:'预览 preview-layout-fixture.py',exact:true});
  await card.click();
  const detail=page.locator('.shelf-detail').filter({has:page.locator('.shelf-text-pre')}).first();
  await detail.waitFor();
  const preview=detail.locator('.shelf-detail-text');
  const inline=await preview.evaluate(el=>({client:el.clientHeight,scroll:el.scrollHeight,text:el.textContent.includes('Visual layout fixture line 210')}));
  assert(inline.client>=300&&inline.scroll>inline.client&&inline.text,JSON.stringify(inline));


  const stable=await detail.evaluate(root=>{
    const head=root.querySelector('.shelf-detail-head'), scrolling=root.querySelector('.shelf-detail-body');
    const rect=()=>head.getBoundingClientRect();
    const before=rect().top;scrolling.scrollTop=310;
    const y=rect().top, scroll=scrolling.scrollTop;
    const bodyStartsBelowHeader=scrolling.getBoundingClientRect().top>=rect().bottom-0.3;
    const atTop=root.getBoundingClientRect().top;
    return {before,y,scroll,bodyStartsBelowHeader,paintStartsAtTop:Math.abs(atTop-before)<0.3,bodyOverflow:getComputedStyle(scrolling).overflowY};
  });
  assert(stable.scroll>100&&stable.bodyStartsBelowHeader&&stable.paintStartsAtTop&&Math.abs(stable.before-stable.y)<0.3,JSON.stringify(stable));
  await shot('shelf-fixed-after-scroll');
  await detail.locator('.shelf-detail-body').evaluate(el=>{el.scrollTop=0;});
  report.steps.push({name:'文件详情头部固定且正文不能越界露出',result:'PASS',detail:stable});

  await shot('shelf-inline-preview');
  const expand=detail.getByRole('button',{name:'放大预览'});
  await expand.click();
  const dialog=page.getByRole('dialog',{name:'文件内容预览'});
  await dialog.waitFor();
  const large=await dialog.locator('.ui-dialog-body').evaluate(el=>{
    el.scrollTop=el.scrollHeight;
    return {client:el.clientHeight,scroll:el.scrollHeight,width:el.clientWidth,position:el.scrollTop};
  });
  assert(large.width>=700&&large.client>inline.client&&large.position>0,JSON.stringify(large));
  await shot('shelf-expanded-reader');
  await page.keyboard.press('Escape'); await dialog.waitFor({state:'hidden'});
  await expand.evaluate(el=>{if(document.activeElement!==el)throw Error('did not restore focus');});
  report.steps.push({name:'文件暂存：内联加高、大预览及 Esc 返回',result:'PASS',detail:{inline,large}});

  const demoExe=path.join(process.env.SystemRoot,'System32','notepad.exe');
  await page.evaluate(exe_path=>window.__TAURI_INTERNALS__.invoke('nav_save_target',{input:{target_type:'application',display_name:'测试应用',category:'dev',exe_path}}),demoExe);
  await route('apps',85103);
  const viewHeading=page.getByRole('heading',{name:'视图',exact:true});
  const categoryHeading=page.getByRole('heading',{name:'分类',exact:true});
  await viewHeading.waitFor();
  await categoryHeading.waitFor();
  const hierarchy=await viewHeading.evaluate(el=>{
    const hd=getComputedStyle(el), row=getComputedStyle(el.parentElement.querySelector('.apps-rail-item'));
    const cat=el.parentElement.nextElementSibling;
    return {headingSize:parseFloat(hd.fontSize),optionSize:parseFloat(row.fontSize),
      headWeight:Number(hd.fontWeight),separator:getComputedStyle(cat).borderTopWidth,headings:[...el.closest('aside').querySelectorAll('.apps-rail-label svg')].length};
  });
  assert(hierarchy.headingSize>hierarchy.optionSize&&hierarchy.headWeight>=700&&parseFloat(hierarchy.separator)>0,JSON.stringify(hierarchy));
  await shot('apps-view-and-category');
  await page.getByRole('button',{name:'分类：开发',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'分类：开发',exact:true}).getAttribute('aria-pressed'),'true');
  report.steps.push({name:'应用侧栏视图、分类与选项层级',result:'PASS',detail:hierarchy});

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

