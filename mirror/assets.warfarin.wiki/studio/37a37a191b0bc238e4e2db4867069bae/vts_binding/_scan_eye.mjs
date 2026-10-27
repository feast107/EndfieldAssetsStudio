// _scan_eye.mjs — 扫描眼睑 gain 组合，找最干净的闭眼参数
import { execSync } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
const WebSocket = globalThis.WebSocket;
const httpGet = (url) => { try { return execSync(`curl -s "${url}" --max-time 5`).toString(); } catch (e) { return ''; } };
const PORT = process.argv[2] || '9399';
const OUT = process.argv[3] || '.';
const MODEL = process.argv[4] || 'lastrite';
const URL_PAGE = 'http://127.0.0.1:8765/viewer.html?_t=' + Date.now();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const SRC = readFileSync(OUT + '/face_rig.js', 'utf8');
  const ver = JSON.parse(httpGet(`http://127.0.0.1:${PORT}/json/version`));
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  let id = 0, sessId = null; const pending = new Map();
  function raw(method, params, useSession = true) {
    return new Promise((res) => { const i = ++id; const msg = { id: i, method, params: params || {} };
      if (useSession && sessId) msg.sessionId = sessId; pending.set(i, res); ws.send(JSON.stringify(msg)); });
  }
  async function ev(expr) {
    const m = await raw('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (m.result && m.result.exceptionDetails) return 'EXC:' + ((m.result.exceptionDetails.exception && m.result.exceptionDetails.exception.description) || m.result.exceptionDetails.text);
    const r = m.result && m.result.result; return r ? r.value : undefined;
  }
  async function shot(name) { const m = await raw('Page.captureScreenshot', { format: 'png' }); if (m.result && m.result.data) { writeFileSync(OUT + '/' + name, Buffer.from(m.result.data, 'base64')); return 'ok'; } return 'FAIL'; }
  ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch (_) { return; } if (m.id && pending.has(m.id)) { const cb = pending.get(m.id); pending.delete(m.id); cb(m); } };
  const waitLoaded = () => ev(`new Promise(res=>{const t0=Date.now();const tick=()=>{const s=document.getElementById('status');if(s&&/已加载/.test(s.textContent))return res('loaded');if(Date.now()-t0>180000)return res('timeout');setTimeout(tick,500);};tick();})`);

  ws.onopen = async () => {
    const tgt = (await raw('Target.createTarget', { url: 'about:blank' }, false)).result.targetId;
    sessId = (await raw('Target.attachToTarget', { targetId: tgt, flatten: true }, false)).result.sessionId;
    await raw('Page.enable'); await raw('Runtime.enable');
    await raw('Emulation.setDeviceMetricsOverride', { width: 700, height: 700, deviceScaleFactor: 1, mobile: false });
    await raw('Page.navigate', { url: URL_PAGE });
    await waitLoaded();
    await ev(`(function(){ const sel=document.getElementById('modelSelect');
      const o=[...sel.options].find(o=>new RegExp('${MODEL}','i').test(o.textContent));
      if(o){ sel.value=o.value; sel.dispatchEvent(new Event('change')); } return 'sw'; })()`);
    await sleep(2500);
    await waitLoaded();
    await ev(`(function(){ for(const id of ['ui','status']){const el=document.getElementById(id); if(el) el.style.display='none';} document.querySelectorAll('.hint').forEach(e=>e.style.display='none'); return 'ok'; })()`);
    await ev(SRC);
    console.log('INIT: ' + await ev(`(function(){
      const v=window.__viewer; v.controls.autoRotate=false;
      const r=window.FaceRig.create(); r.cfg.smooth=0; r.init(v); r.snap(); window.__rig=r; return 'ok';
    })()`));
    // 取景到左眼（近距）
    await ev(`(function(){ const v=window.__viewer,T=v.THREE;
      const b={}; v.scene.traverse(o=>{if(o.isBone) b[o.name]=o;});
      const k=b['eyeLf03Joint']||b['eyeLf01Joint'];
      const e=k.getWorldPosition(new T.Vector3());
      v.camera.position.set(e.x, e.y, e.z+0.10);
      v.camera.near=0.005; v.camera.far=40; v.camera.updateProjectionMatrix();
      v.controls.target.copy(e); v.controls.update(); return 'framed'; })()`);
    await sleep(500);
    console.log('open=' + await shot('sc_open.png'));

    const combos = [0.45, 0.60, 0.75, 0.90, 1.00];
    for (const d of combos) {
      await ev(`(function(){ const r=window.__rig; r.cfg.eyeClose=${d};
        r.setEyeOpen('both',0); r.snap(); return 'set'; })()`);
      await sleep(420);
      const tag = 'c' + String(Math.round(d * 100));
      console.log(tag + '=' + await shot('sc_' + tag + '.png'));
    }
    console.log('DONE');
    ws.close(); process.exit(0);
  };
  ws.onerror = (e) => { console.error('WS_ERR', e.message || e); process.exit(1); };
  setTimeout(() => { console.error('TIMEOUT'); process.exit(1); }, 420000);
})();
