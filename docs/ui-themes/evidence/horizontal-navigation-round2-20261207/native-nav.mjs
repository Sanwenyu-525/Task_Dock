import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { connectIsolatedCDP } from "../../../../scripts/acceptance/isolated-cdp.mjs";
import { openWorkbenchPage } from "../../../../scripts/acceptance/open-workbench-page.mjs";

assert.ok(process.env.TASK_DOCK_ACCEPTANCE_DESKTOP, "Must run on isolated Win32 desktop");
const out = process.argv[2];
const runRoot = path.resolve("tmp/acceptance/horizontal-navigation-round2-20261207");
fs.mkdirSync(runRoot, { recursive: true });
const run = fs.mkdtempSync(path.join(runRoot,"native-"));
const exe = path.resolve("src-tauri/target/debug/task-dock.exe");
const source = "src/styles-ui/chrome.css";
const digest = x => createHash("sha256").update(x).digest("hex");
const sourceBytes = fs.readFileSync(source,"utf8").replaceAll("\r\n","\n");
const readPort = net.createServer();
await new Promise((ok, fail) => readPort.once("error",fail).listen(0,"127.0.0.1",ok));
const port = readPort.address().port;
await new Promise(ok => readPort.close(ok));
process.env.NO_PROXY = "127.0.0.1,localhost";
const endpoint = "http://127.0.0.1:" + port;
const ui = ["http://localhost:1421", "http://127.0.0.1:1421"];
function launch(executable, args, log, env) {
  const fd=fs.openSync(path.join(run,log),"a");
  try { return spawn(executable,args,{windowsHide:true, env, stdio:["ignore",fd,fd]}); }
  finally {fs.closeSync(fd);}
}
async function until(fn, label, ms = 30000) {
  const deadline = Date.now()+ms;
  while(Date.now()<deadline) {
    const v=await fn().catch(()=>null);
    if(v) return v;
    await delay(150);
  }
  throw new Error("Timeout: " + label);
}
const http = url => fetch(url,{signal:AbortSignal.timeout(2000)});
let app, vite, browser, session;
try {
  console.log(JSON.stringify({exeSha256:digest(fs.readFileSync(exe)), chromeSha256Normalized:digest(sourceBytes), devRoot:ui[0]}));
  const before=(await http(ui[0]).catch(()=>null))?.ok;
  if (!before) {
    vite=launch(process.execPath,["node_modules/vite/bin/vite.js","--port","1421","--strictPort"],"vite.log",process.env);
    await until(async()=>(await http(ui[0])).ok,"Vite 1421");
  }
  assert.equal((await (await http(ui[0]+"/"+source+"?raw")).text()).includes("--horizontal-tab-indicator"),true,"Dev must serve the navigation CSS");
  app=launch(exe,["--autostart"],"app.log",{...process.env,
    TASK_DOCK_DATA_DIR:path.join(run,"data"), TASKDOCK_DB_PATH:path.join(run,"data","task-dock.db"),
    WEBVIEW2_USER_DATA_FOLDER:path.join(run,"webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--disable-renderer-backgrounding --disable-background-timer-throttling --disable-backgrounding-occluded-windows --remote-debugging-port="+port,
  });
  await until(async()=>(await (await http(endpoint+"/json/list")).json()).some(p=>ui.some(url=>p.url?.startsWith(url))),"Debug main Dev endpoint",45000);
  browser=await connectIsolatedCDP(endpoint,{timeout:20000});
  const main=await until(async()=>{
    for (const p of browser.contexts().flatMap(c=>c.pages())) {
      if(await p.evaluate(()=>window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label === "main" && !!window.__TAURI_INTERNALS__?.invoke && !!document.querySelector("#root")).catch(()=>false)) return p;
    }
  },"unique main host");
  const loaded=await main.evaluate(async()=> (await import("/src/styles-ui/chrome.css?raw")).default);
  assert.equal(loaded.replaceAll("\r\n","\n"),sourceBytes,"Runtime CSS mismatch");
  const routes = [
    ["capability",".ui-horizontal-tabs"],["files",".fw-source-switch"],["workbench",".ui-horizontal-tabs"],
    ["clipboard",".clip-side-sections"],["settings",".settings-nav-chips"],["mobile",".mobile-pane-tabs"],["vault",".vault-tabs"],
  ];
  let obtained=0;
  for (const [route,selector] of routes) {
    let page;
    try {
      page=await openWorkbenchPage(browser,route);
      const close=page.getByRole("button",{name:"关闭新手引导"});
      if(await close.isVisible().catch(()=>false)) await close.click({timeout:3000});
      if(route==="settings") {
        session=await page.context().newCDPSession(page);
        await session.send("Emulation.setDeviceMetricsOverride",{width:760,height:740,deviceScaleFactor:1,mobile:false});
      }
      const track=page.locator(selector).filter({visible:true}).first();
      await track.waitFor({state:"visible",timeout:5000});
      const data=await track.evaluate(root=>{
        const active=root.querySelector(":scope > [aria-selected=true], :scope > [aria-current=page], :scope > [aria-current=true], :scope > [aria-pressed=true], :scope > [data-active=true]");
        const pill=root.querySelector(":scope > .ui-tab-pill");
        const s=(el,pseudo)=>el&&getComputedStyle(el,pseudo);
        const mode=pill&&pill.dataset.variant;
        const track=s(root), a=s(active), render=s(mode==="underline"?pill:active,mode==="underline"?undefined:"::after");
        return {theme:document.documentElement.dataset.theme,preset:document.documentElement.dataset.preset,
          width:innerWidth,dpr:devicePixelRatio,label:active?.textContent?.trim(), pageTrack:root.classList.contains("ui-horizontal-tabs"),
          background:a?.backgroundColor,trackBackground:track.backgroundColor,pill:mode,
          indicator:render?.borderBottomWidth, color:render?.borderBottomColor,
          brand:track.getPropertyValue("--color-brand").trim()};
      });
      if(data.pageTrack) {
        assert.equal(data.background,"rgba(0, 0, 0, 0)");
        assert.ok(Math.abs(parseFloat(data.indicator) - 2) <= 1 / data.dpr, "line width within one physical pixel of the 2 CSS px contract");
      }
      await track.screenshot({path:path.join(out,"webview-"+route+".png"),timeout:6000});
      console.log(JSON.stringify({status:"PASS",route,...data})); obtained++;
    } catch(error) {
      console.log(JSON.stringify({status:"NOT_VERIFIED",route,error:String(error).slice(0,600)}));
    } finally {
      if(session) {
        await session.send("Emulation.clearDeviceMetricsOverride").catch(()=>{});
        await session.detach().catch(()=>{});
        session=undefined;
      }
    }
  }
  console.log("NATIVE_ROUTES="+obtained+"/"+routes.length);
  if(obtained!==routes.length) process.exitCode=1;
} finally {
  app?.kill();
  vite?.kill();
}
