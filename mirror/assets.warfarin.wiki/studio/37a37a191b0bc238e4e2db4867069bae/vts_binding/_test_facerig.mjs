// _test_facerig.mjs — 在 lastrite 上验证 FaceRig：眨眼 / 张嘴 / 眼球转动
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
    await raw('Emulation.setDeviceMetricsOverride', { width: 900, height: 900, deviceScaleFactor: 1, mobile: false });
    await raw('Page.navigate', { url: URL_PAGE });
    console.log('READY1: ' + await waitLoaded());
    if (MODEL !== 'endminm') {
      console.log('SWITCH: ' + await ev(`(function(){ const sel=document.getElementById('modelSelect');
        const o=[...sel.options].find(o=>new RegExp('${MODEL}','i').test(o.textContent));
        if(!o) return 'NOT_FOUND'; sel.value=o.value; sel.dispatchEvent(new Event('change')); return o.textContent; })()`));
      await sleep(2500);
      console.log('READY2: ' + await waitLoaded());
    }
    await ev(`(function(){ for(const id of ['ui','status']){const el=document.getElementById(id); if(el) el.style.display='none';} document.querySelectorAll('.hint').forEach(e=>e.style.display='none'); window.__logs=[]; const ol=console.log; console.log=function(){ window.__logs.push([].slice.call(arguments).join(' ')); ol.apply(console,arguments); }; return 'ok'; })()`);

    // 注入 face_rig.js
    console.log('INJECT: ' + await ev(SRC + '\n;typeof FaceRig'));
    console.log('INIT: ' + await ev(`(function(){
      const v=window.__viewer; v.controls.autoRotate=false;
      const r=window.FaceRig.create(); r.cfg.smooth=0; r.init(v); r.snap();
      window.__rig=r;
      return JSON.stringify({type:typeof window.FaceRig, face:r.face.name});
    })()`));
    console.log('LOG: ' + await ev(`JSON.stringify((window.__logs||[]).filter(s=>/FaceRig/.test(s)))`));
    console.log('EYEGEOM: ' + await ev(`(function(){
      const r=window.__rig, L=r.eye.L;
      const m=r.eyelids.L.mesh;
      const wp=m.getWorldPosition(new r.THREE.Vector3());
      return JSON.stringify({w:+L.w.toFixed(4), h:+L.h.toFixed(4),
        center:L.center.toArray().map(n=>+n.toFixed(4)),
        lidPos:wp.toArray().map(n=>+n.toFixed(4)),
        lidScale:m.scale.toArray().map(n=>+n.toFixed(4))});
    })()`));

    // 取景：眼睛
    const frameEye = `(function(){ const v=window.__viewer,T=v.THREE;
      const b={}; v.scene.traverse(o=>{if(o.isBone) b[o.name]=o;});
      const k=b['eyeLf03Joint']||b['eyeLf01Joint']||b['head_mid_jnt']||b['Bip001_Head'];
      const e=k.getWorldPosition(new T.Vector3());
      v.camera.position.set(e.x, e.y, e.z+0.10);
      v.camera.near=0.005; v.camera.far=40; v.camera.updateProjectionMatrix();
      v.controls.target.copy(e); v.controls.update();
      return JSON.stringify(e.toArray().map(n=>+n.toFixed(3))); })()`;
    console.log('FRAME_EYE: ' + await ev(frameEye));
    await sleep(600);

    console.log('e100=' + await shot('fr_eye_open.png'));
    await ev(`(function(){ window.__rig.setEyeOpen('both',0.5).snap(); return 'half'; })()`);
    await sleep(500);
    console.log('e50=' + await shot('fr_eye_half.png'));
    await ev(`(function(){ window.__rig.setEyeOpen('both',0).snap(); return 'closed'; })()`);
    await sleep(500);
    console.log('e0=' + await shot('fr_eye_closed.png'));
    // 单眼眨（左闭右开）
    await ev(`(function(){ const r=window.__rig; r.setEyeOpen('L',0); r.setEyeOpen('R',1); r.snap(); return 'wink'; })()`);
    await sleep(500);
    console.log('wink=' + await shot('fr_eye_wink.png'));

    // 恢复 + 眼球转动
    await ev(`(function(){ window.__rig.reset(); return 'reset'; })()`);
    await sleep(300);
    await ev(`(function(){ window.__rig.setEyeLook(1,0).snap(); return 'look'; })()`);
    await sleep(500);
    console.log('look=' + await shot('fr_eye_look.png'));
    await ev(`(function(){ window.__rig.setEyeLook(0,0).snap(); return 'look0'; })()`);

    // 取景：嘴
    console.log('FRAME_MOUTH: ' + await ev(`(function(){ const v=window.__viewer,T=v.THREE;
      const b={}; v.scene.traverse(o=>{if(o.isBone) b[o.name]=o;});
      const k=b['lipMupJoint']||b['lipMdnJoint'];
      const e=k.getWorldPosition(new T.Vector3());
      v.camera.position.set(e.x, e.y, e.z+0.115);
      v.controls.target.set(e.x, e.y-0.006, e.z); v.controls.update();
      return JSON.stringify(e.toArray().map(n=>+n.toFixed(3))); })()`));
    await sleep(600);
    console.log('m0=' + await shot('fr_mouth_closed.png'));
    await ev(`(function(){ window.__rig.setMouthOpen(0.5).snap(); return 'm50'; })()`);
    await sleep(500);
    console.log('m50=' + await shot('fr_mouth_half.png'));
    await ev(`(function(){ window.__rig.setMouthOpen(1).snap(); return 'm100'; })()`);
    await sleep(500);
    console.log('m100=' + await shot('fr_mouth_open.png'));

    console.log('DONE');
    ws.close(); process.exit(0);
  };
  ws.onerror = (e) => { console.error('WS_ERR', e.message || e); process.exit(1); };
  setTimeout(() => { console.error('TIMEOUT'); process.exit(1); }, 420000);
})();
