// probe_bones.mjs — 硬数值：转头前后读蒙皮子骨(head_up_jnt/head_dn_jnt)世界坐标，证明网格骨架真的动了
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const WebSocket = globalThis.WebSocket;
const httpGet = (url) => { try { return execSync(`curl -s "${url}" --max-time 5`).toString(); } catch (e) { return ''; } };
const PORT = process.argv[2] || '9341';
const OUT = process.argv[3] || '.';
const URL = 'http://127.0.0.1:8765/viewer.html?_t=' + Date.now();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const ver = JSON.parse(httpGet(`http://127.0.0.1:${PORT}/json/version`));
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  let id = 0, sessId = null; const pending = new Map();
  function raw(method, params, useSession = true) {
    return new Promise((res) => { const i = ++id; const msg = { id: i, method, params: params || {} };
      if (useSession && sessId) msg.sessionId = sessId; pending.set(i, res); ws.send(JSON.stringify(msg)); });
  }
  async function ev(expr) {
    const m = await raw('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (m.result && m.result.exceptionDetails) return 'EXC:' + (m.result.exceptionDetails.exception && m.result.exceptionDetails.exception.description || m.result.exceptionDetails.text);
    const r = m.result && m.result.result; return r ? r.value : undefined;
  }
  async function shot(name) { const m = await raw('Page.captureScreenshot', { format: 'png' }); if (m.result && m.result.data) { writeFileSync(OUT + '/' + name, Buffer.from(m.result.data, 'base64')); return 'ok'; } return 'FAIL'; }
  ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch (_) { return; } if (m.id && pending.has(m.id)) { const cb = pending.get(m.id); pending.delete(m.id); cb(m); } };
  ws.onopen = async () => {
    const tgt = (await raw('Target.createTarget', { url: 'about:blank' }, false)).result.targetId;
    sessId = (await raw('Target.attachToTarget', { targetId: tgt, flatten: true }, false)).result.sessionId;
    await raw('Page.enable'); await raw('Runtime.enable');
    await raw('Emulation.setDeviceMetricsOverride', { width: 900, height: 1200, deviceScaleFactor: 1, mobile: false });
    await raw('Page.navigate', { url: URL });
    // 等模型 + NPR 材质都就绪（状态含「已加载」）
    console.log('READY: ' + await ev(`new Promise(res=>{const t0=Date.now();const tick=()=>{const s=document.getElementById('status');const ok=s&&/已加载/.test(s.textContent);if(ok)return res('loaded: '+s.textContent.slice(0,60));if(Date.now()-t0>90000)return res('timeout: '+(s&&s.textContent.slice(0,80)));setTimeout(tick,400);};tick();})`));
    console.log('SETUP: ' + await ev(`(function(){ const v=window.__viewer; v.controls.autoRotate=false; v.controls.update();
      if(!window.__tb){const b=window.VTSBinding.create(); b.init(v); window.__tb=b;} window.__tb.cfg.head.smoothing=0;
      return JSON.stringify({bone: window.__tb.bone.name}); })()`));
    // 把相机对到头部（等比取景），否则截图可能拍到脚
    console.log('FRAME: ' + await ev(`(function(){ const v=window.__viewer,T=v.THREE; let hp=null;
      v.scene.traverse(o=>{ if(o.name==='head_mid_jnt') hp=o.getWorldPosition(new T.Vector3()); });
      if(hp){ v.controls.target.copy(hp); v.camera.position.set(hp.x, hp.y+0.05, hp.z+0.62); v.camera.lookAt(hp); v.controls.update(); }
      return JSON.stringify(hp?hp.toArray().map(n=>+n.toFixed(3)):null); })()`));
    await sleep(500);
    const readBones = `(function(){ const v=window.__viewer,T=v.THREE; const o={};
      v.scene.traverse(n=>{ if(n.name==='head_up_jnt'||n.name==='head_dn_jnt'||n.name==='head_mid_jnt') o[n.name]=n.getWorldPosition(new T.Vector3()).toArray().map(x=>+x.toFixed(4)); });
      return JSON.stringify(o); })()`;
    console.log('BASE:   ' + await ev(readBones));
    console.log('shotBase=' + await shot('bones_base.png'));
    // 偏航 40°
    console.log('TURN:   ' + await ev(`(function(){ window.__tb.update({faceFound:true, angleY:40, angleX:0, angleZ:0}); return JSON.stringify(window.__tb.smoothed); })()`));
    await sleep(700);
    console.log('AFTER:  ' + await ev(readBones));
    console.log('shotTurn=' + await shot('bones_turned.png'));
    // 反向 -40
    await ev(`(function(){ window.__tb.update({faceFound:true, angleY:-40, angleX:0, angleZ:0}); return 'ok'; })()`);
    await sleep(700);
    console.log('REV:    ' + await ev(readBones));
    console.log('shotRev=' + await shot('bones_rev.png'));
    console.log('DONE');
    ws.close(); process.exit(0);
  };
  ws.onerror = (e) => { console.error('WS_ERR', e.message || e); process.exit(1); };
  setTimeout(() => { console.error('TIMEOUT'); process.exit(1); }, 220000);
})();
