
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, createWriteStream, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const exe=process.env.GRAPH_NATIVE_EXE;
if (!exe) throw Error('GRAPH_NATIVE_EXE is required');
const sha=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
const actual=sha(exe);
assert.equal(actual,process.env.GRAPH_NATIVE_SHA);
const srcPaths=['src-tauri/src/commands/novel_workspace.rs','src-tauri/src/commands/novel_workspace/relations.rs','src/components/graph-canvas/GraphCanvas.tsx','src/components/collab/editors/GraphEditor.tsx','src/workbench/creative/novel/SettingsGraphPanel.tsx','src/workbench/creative/novel/relationIpc.ts'];
const fingerprint=()=>Object.fromEntries(srcPaths.map(p=>[p,sha(p)]));
mkdirSync(resolve('tmp'),{recursive:true}); const data=mkdtempSync(join(resolve('tmp'),'task-dock-graph-native-'));
const out=resolve(process.env.GRAPH_NATIVE_OUT || 'tmp/graph-native');
mkdirSync(out,{recursive:true});
const port=await new Promise((ok,fail)=>{const s=net.createServer();s.on('error',fail);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>ok(p));});});
const env={...process.env,TASK_DOCK_DATA_DIR:join(data,'data'),WEBVIEW2_USER_DATA_FOLDER:join(data,'web'),WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port='+port,NO_PROXY:'127.0.0.1,localhost'};
const log=createWriteStream(join(data,'native.log'));
const proc=spawn(exe,[],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
proc.stdout.pipe(log); proc.stderr.pipe(log,{end:false});
const result={head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),exeSha256:actual,source:fingerprint(),scenarios:[],pageErrors:[]};
let browser, page;
const wait=(ms)=>new Promise(ok=>setTimeout(ok,ms));
async function poll(fn,name,ms=60000){
  const end=Date.now()+ms;let error;
  do{try{const x=await fn(); if(x)return x;}catch(e){error=e;} await wait(180);}while(Date.now()<end);
  throw Error(name+' timeout'+(error?': '+error:''));
}
const invoke=(p,cmd,args={})=>p.evaluate(async ({cmd,args})=>await window.__TAURI_INTERNALS__.invoke(cmd,args),{cmd,args});
async function getPage(name) {
  for(const p of browser.contexts().flatMap(c=>c.pages())){
    if (await p.evaluate(()=>window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label).catch(()=>null)===name) return p;
  }
}
async function scenario(name,fn) {
  try{const evidence=await fn(); result.scenarios.push({name,status:'PASS',evidence}); console.log('PASS',name);}
  catch(e){result.scenarios.push({name,status:'FAIL',error:String(e)}); console.error('FAIL',name,e); process.exitCode=1;}
}
try{
  const url='http://127.0.0.1:'+port;
  await poll(async()=>(await fetch(url+'/json/list',{signal:AbortSignal.timeout(1000)})).ok,'WebView2 endpoint',90000);
  browser=await chromium.connectOverCDP(url);
  const main=await poll(()=>getPage('main'),'main WebView');
  await poll(()=>readFileSync(join(data,'native.log'),'utf8').includes('窗口辅助模块初始化完成'),'Tauri setup',90000);
  const skip=main.getByRole('button',{name:'跳过引导',exact:true});
  if(await skip.isVisible()) await skip.click();
  const project=await invoke(main,'project_create',{input:{name:'画布工程原生验收',kind:'novel',clientRequestId:'native-graph-fixture',directoryMode:'metadata_only'}});
  const id=project.project.id;
  const characters=[];
  for(let i=0;i<6;i++){
    const x=await invoke(main,'novel_character_save',{id:null,projectId:id,name:'验收人物'+i.toString().padStart(2,'0'),aliases:'',intro:'用于关系来源验收的合成材料',appearance:'',background:'',motivation:'',faction:i===0?'验收组织':'',status:'active',notes:'',tags:[],sortOrder:null,expectedRevision:null});
    characters.push(x.character);
  }
  await invoke(main,'novel_worldview_save',{id:null,projectId:id,kind:'faction',name:'验收组织',description:'唯一精确匹配',tags:[],sortOrder:null,expectedRevision:null});
  for(let i=0;i<5;i++) await invoke(main,'novel_character_relation_save',{id:null,projectId:id,fromCharacterId:characters[i].id,toCharacterId:characters[i+1].id,relationType:'friend',description:'验收来源说明'+i,expectedRevision:null});
  if(!process.env.GRAPH_FRONTEND_ONLY) await scenario('Rust Tauri 旧列表与分页兼容',async()=>{
    const legacy=await invoke(main,'novel_character_relation_list',{projectId:id});
    assert.equal(legacy.relations.length,5); assert(!Object.hasOwn(legacy,'total'));
    const p0=await invoke(main,'novel_character_relation_list',{projectId:id,limit:2,offset:0});
    const p1=await invoke(main,'novel_character_relation_list',{projectId:id,limit:2,offset:2});
    const p2=await invoke(main,'novel_character_relation_list',{projectId:id,limit:2,offset:4});
    assert.deepEqual([p0.total,p1.total,p2.total],[5,5,5]); assert.deepEqual([p0.hasMore,p1.hasMore,p2.hasMore],[true,true,false]);
    assert.deepEqual([...p0.relations,...p1.relations,...p2.relations].map(r=>r.id),legacy.relations.map(r=>r.id));
    return {loaded:[2,2,1],total:5};
  });
  await invoke(main,'workspace_set_active_project',{projectId:id});
  if (!await getPage('workspace')) {
    await main.getByRole('button',{name:'工作空间',exact:true}).first().click({timeout:5000}).catch(()=>{});
  }
  const useWorkspace=await getPage('workspace');
  if (!useWorkspace) void invoke(main,'open_project_workspace_window',{projectId:id,requestId:541}).catch(e=>console.log('open fallback',String(e)));
  page=await poll(()=>getPage('workspace'),'workspace WebView',90000);
  page.on('pageerror',e=>result.pageErrors.push(e.message));
  await page.setViewportSize({width:1440,height:900});
  await page.locator(".wb-topbar").first().waitFor({timeout:90000});
  await page.reload({waitUntil:'domcontentloaded',timeout:30000});
  await page.getByRole('button',{name:'打开快速创建菜单',exact:true}).waitFor({timeout:35000});
  const projectPicker=page.locator('.wb-topbar-context').getByRole('combobox');
  if (!(await projectPicker.innerText()).includes('画布工程原生验收')) {
    await projectPicker.click();
    await page.getByRole('option').filter({hasText:'画布工程原生验收'}).first().click();
  }
  await poll(async()=>(await projectPicker.innerText()).includes('画布工程原生验收'),'selected project');
  const openRoot=page.getByRole('button',{name:'打开项目页',exact:true});
  if(await openRoot.isVisible()) await openRoot.click();
  else if(!(await page.locator('.section-nav').isVisible())) await page.getByRole('button',{name:'工作空间',exact:true}).first().click();
  const graphNav=page.locator(".section-nav").getByRole("button",{name:"关系图谱",exact:true});
  const groupNav=page.getByRole("button",{name:"人物与世界观",exact:true});
  await poll(async()=>await graphNav.first().isVisible() || await groupNav.first().isVisible(),"novel project navigation",30000);
  if(!(await graphNav.first().isVisible()) && await groupNav.first().isVisible()) await groupNav.first().click();
  await graphNav.first().click({timeout:25000});
  const frame=page.locator('.novel-global-viewport');
  const group=page.getByRole('group',{name:'已加载子图的全局关系网络'});
  const node=group.getByRole('button',{name:/人物 验收人物00/});
  const edge=group.getByRole('button',{name:'验收人物00 → 好友 → 验收人物01'});
  const detail=page.getByTestId('graph-detail');
  await scenario('真数据全局子图，键盘选节点与边来源',async()=>{
    await node.first().waitFor({timeout:30000});
    assert.equal(await group.getByRole('button',{name:/人物 验收人物/}).count(),6);
    await node.first().focus(); await page.keyboard.press('Enter');
    await detail.getByText('验收人物00',{exact:true}).first().waitFor();
    await edge.focus(); await page.keyboard.press('Enter');
    await detail.getByText('验收来源说明0',{exact:true}).waitFor();
  });
  await scenario('缩放、快捷工具且不改业务关系',async()=>{
    const world=frame.locator('.shared-graph-world').first();
    const before=await world.evaluate(e=>getComputedStyle(e).transform);
    await page.getByRole('button',{name:'放大图谱'}).click();
    const after=await world.evaluate(e=>getComputedStyle(e).transform);
    assert.notEqual(after,before);
    await page.getByRole('button',{name:'适应画布'}).click();
    const r=await invoke(page,'novel_character_relation_list',{projectId:id});
    assert.equal(r.relations.length,5);
  });
  for(const theme of ['light','dark']) for(const width of [320,520,690,1040,1440]){
    await scenario(theme+' '+width+' CSS px',async()=>{
      await page.setViewportSize({width,height:820});
      await page.evaluate(t=>{document.documentElement.dataset.theme=t;},theme);
      await frame.waitFor();
      await wait(220);
      const rect=await frame.boundingBox();
      const sizes=await page.evaluate(()=>({window:innerWidth,document:document.documentElement.scrollWidth,dpr:devicePixelRatio}));
      assert(rect?.width>=110,JSON.stringify(rect));
      assert(sizes.document<=sizes.window+1,JSON.stringify(sizes));
      await page.screenshot({path:join(out,theme+'-'+width+'.png'),animations:'disabled'});
      return {rect,sizes,themeMethod:'html data-theme'};
    });
  }
}catch(e){console.error(e); if(page) await page.screenshot({path:join(out,'isolated-blocker.png'),timeout:5000}).catch(()=>{}); result.startupError=String(e); process.exitCode=1;}
finally{
  result.sourceUnchanged=JSON.stringify(result.source)===JSON.stringify(fingerprint());
  if(!result.sourceUnchanged || result.pageErrors.length) process.exitCode=1;
  result.exitCode=process.exitCode||0;
  writeFileSync(join(out,'evidence.json'),JSON.stringify(result,null,2));
  if(browser) await browser.close().catch(()=>{});
  if(!proc.killed)proc.kill();
  log.end();
}

