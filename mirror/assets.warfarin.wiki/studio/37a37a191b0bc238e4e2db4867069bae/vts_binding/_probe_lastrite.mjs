// _probe_lastrite.mjs — 切到 lastrite，探测面部骨并实测眨眼/张嘴
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const WebSocket = globalThis.WebSocket;
const httpGet = (url) => { try { return execSync(`curl -s "${url}" --max-time 5`).toString(); } catch (e) { return ''; } };
const PORT = process.argv[2] || '9399';
const OUT = process.argv[3] || '.';
const URL_PAGE = 'http://127.0.0.1:8765/viewer.html?_t=' + Date.now();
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
    if (m.result && m.result.exceptionDetails) return 'EXC:' + ((m.result.exceptionDetails.exception && m.result.exceptionDetails.exception.description) || m.result.exceptionDetails.text);
    const r = m.result && m.result.result; return r ? r.value : undefined;
  }
  async function shot(name) { const m = await raw('Page.captureScreenshot', { format: 'png' }); if (m.result && m.result.data) { writeFileSync(OUT + '/' + name, Buffer.from(m.result.data, 'base64')); return 'ok'; } return 'FAIL'; }
  ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch (_) { return; } if (m.id && pending.has(m.id)) { const cb = pending.get(m.id); pending.delete(m.id); cb(m); } };

  const waitLoaded = (extra) => ev(`new Promise(res=>{const t0=Date.now();const tick=()=>{
    const s=document.getElementById('status'); const st=s?s.textContent:'';
    const v=window.__viewer; let ok=${extra || '/已加载/.test(st)'};
    if(ok) return res('loaded: '+st.slice(0,50));
    if(Date.now()-t0>180000) return res('timeout: '+st.slice(0,80));
    setTimeout(tick,500);};tick();})`);

  ws.onopen = async () => {
    const tgt = (await raw('Target.createTarget', { url: 'about:blank' }, false)).result.targetId;
    sessId = (await raw('Target.attachToTarget', { targetId: tgt, flatten: true }, false)).result.sessionId;
    await raw('Page.enable'); await raw('Runtime.enable');
    await raw('Emulation.setDeviceMetricsOverride', { width: 1000, height: 1000, deviceScaleFactor: 1, mobile: false });
    await raw('Page.navigate', { url: URL_PAGE });
    console.log('READY1: ' + await waitLoaded());

    // ---- 切到 lastrite ----
    console.log('SWITCH: ' + await ev(`(function(){
      const sel=document.getElementById('modelSelect'); if(!sel) return 'NO_SELECT';
      const o=[...sel.options].find(o=>/lastrite/i.test(o.textContent));
      if(!o) return 'NOT_FOUND:'+[...sel.options].map(x=>x.textContent).join(',');
      sel.value=o.value; sel.dispatchEvent(new Event('change')); return 'switched -> '+o.textContent;
    })()`));
    await sleep(2500);
    console.log('READY2: ' + await waitLoaded());

    // 隐藏 UI
    await ev(`(function(){ for(const id of ['ui','status']){const el=document.getElementById(id); if(el) el.style.display='none';} document.querySelectorAll('.hint').forEach(e=>e.style.display='none'); return 'ok'; })()`);

    // ---- 确认模型 & 骨骼 ----
    console.log('MESH: ' + await ev(`(function(){
      const v=window.__viewer; const names=[];
      v.scene.traverse(o=>{ if(o.isMesh && o.name) names.push(o.name.replace(/^S_actor_lastrite_/,'').replace(/^S_actor_/,'')); });
      return JSON.stringify([...new Set(names)].slice(0,20));
    })()`));

    console.log('FACE_BONES: ' + await ev(`(function(){
      const v=window.__viewer; const all=[];
      v.scene.traverse(o=>{ if(o.isBone) all.push(o.name); });
      const hi=all.filter(n=>/eye|lip|jaw|brow|Tongue|Cheek|Nose|^face|head_|mask/i.test(n));
      return JSON.stringify({total:all.length, face:hi});
    })()`));

    // ---- 初始化实验上下文 ----
    console.log('INIT: ' + await ev(`(function(){
      const v=window.__viewer, T=v.THREE; v.controls.autoRotate=false;
      let face=null; v.scene.traverse(o=>{ if(o.isMesh && /face/i.test(o.name) && !/shadow/i.test(o.name)) { if(!face || o.geometry.attributes.position.count>face.geometry.attributes.position.count) face=o; } });
      if(!face) return 'NO_FACE_MESH';
      const rest=[];
      v.scene.traverse(o=>{ if(o.isBone) rest.push({b:o,p:o.position.clone(),q:o.quaternion.clone(),n:o.name}); });
      const byName={}; rest.forEach(r=>{ byName[r.n]=r; });
      window.__X={v,T,face,rest,byName};
      return JSON.stringify({faceMesh:face.name, verts:face.geometry.attributes.position.count, bones:rest.length});
    })()`));

    // ---- 全景（确认脸是否可见） ----
    console.log('FRAME_FULL: ' + await ev(`(function(){
      const {v,T,byName}=window.__X;
      const m=byName['head_mid_jnt']?byName['head_mid_jnt'].b.getWorldPosition(new T.Vector3()):null;
      if(!m) return 'NO_HEAD_MID';
      v.camera.position.set(m.x, m.y+0.01, m.z+0.34);
      v.camera.near=0.005; v.camera.far=40; v.camera.updateProjectionMatrix();
      v.controls.target.set(m.x, m.y+0.01, m.z); v.controls.update();
      return JSON.stringify(m.toArray().map(n=>+n.toFixed(3)));
    })()`));
    await sleep(700);
    console.log('full=' + await shot('lr_full.png'));

    // ---- 眼近景 ----
    console.log('FRAME_EYE: ' + await ev(`(function(){
      const {v,T,byName}=window.__X;
      const k=byName['eyeLf03Joint']||byName['eyeLf01Joint']||byName['head_mid_jnt'];
      if(!k) return 'NO_EYE_BONE';
      const e=k.b.getWorldPosition(new T.Vector3());
      v.camera.position.set(e.x, e.y, e.z+0.10);
      v.controls.target.copy(e); v.controls.update();
      return JSON.stringify({bone:k.n, p:e.toArray().map(n=>+n.toFixed(3))});
    })()`));
    await sleep(700);
    console.log('eyeBase=' + await shot('lr_eye_0.png'));

    // ---- 眨眼：世界 y 平移 ----
    const translate = (g) => `(function(){
      const {v,T,byName}=window.__X, gg=${g};
      const names=Object.keys(byName).filter(n=>/^eye(Lf|Rt)0[1-8]Joint$/.test(n));
      if(!names.length) return 'NO_EYE_BONES';
      const ys={}; for(const n of names) ys[n]=byName[n].b.getWorldPosition(new T.Vector3()).y;
      const arr=names.map(n=>ys[n]).sort((a,b)=>a-b);
      const ye=(arr[3]+arr[4])/2;   // 中位数附近视为眼缝
      for(const n of names){
        const r=byName[n], b=r.b;
        b.position.copy(r.p); b.quaternion.copy(r.q);
        const wp=b.getWorldPosition(new T.Vector3());
        const dy=(ye-wp.y)*gg;
        const qp=b.parent.getWorldQuaternion(new T.Quaternion());
        b.position.add(new T.Vector3(0,dy,0).applyQuaternion(qp.invert()));
      }
      v.scene.updateMatrixWorld(true);
      return JSON.stringify({ye:+ye.toFixed(4), n:names.length});
    })()`;
    console.log('T50: ' + await ev(translate(0.55)));
    await sleep(500);
    console.log('e50=' + await shot('lr_eye_50.png'));
    console.log('T100: ' + await ev(translate(1.0)));
    await sleep(500);
    console.log('e100=' + await shot('lr_eye_100.png'));

    // 恢复
    console.log('RESTORE: ' + await ev(`(function(){const {v,rest}=window.__X; for(const r of rest){r.b.position.copy(r.p); r.b.quaternion.copy(r.q);} v.scene.updateMatrixWorld(true); return 'ok';})()`));
    await sleep(400);

    // ---- 嘴近景 + 张嘴 ----
    console.log('FRAME_MOUTH: ' + await ev(`(function(){
      const {v,T,byName}=window.__X;
      const k=byName['lipMupJoint']||byName['lipMdnJoint'];
      if(!k) return 'NO_LIP';
      const e=k.b.getWorldPosition(new T.Vector3());
      v.camera.position.set(e.x, e.y-0.002, e.z+0.105);
      v.controls.target.copy(e); v.controls.update();
      return JSON.stringify(e.toArray().map(n=>+n.toFixed(3)));
    })()`));
    await sleep(700);
    console.log('m0=' + await shot('lr_mouth_0.png'));

    console.log('OPEN: ' + await ev(`(function(){
      const {v,T,byName}=window.__X;
      const open=14*Math.PI/180;
      const j=byName['jawJoint'];
      if(j){ const qp=j.b.parent.getWorldQuaternion(new T.Quaternion());
        const dqW=new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0), -open);
        j.b.quaternion.premultiply(qp.clone().invert().multiply(dqW).multiply(qp)); }
      const mv=(n,dy)=>{ const r=byName[n]; if(!r) return; const b=r.b;
        const p=b.parent.getWorldQuaternion(new T.Quaternion());
        b.position.add(new T.Vector3(0,dy,0).applyQuaternion(p.invert())); };
      ['lipMdnJoint','lipLdn1Joint','lipLdn2Joint','lipLdn3Joint','lipLdn4Joint','lipRdn1Joint','lipRdn2Joint','lipRdn3Joint','lipRdn4Joint'].forEach(n=>mv(n,-0.0032));
      mv('lipMupJoint',0.0009);
      v.scene.updateMatrixWorld(true);
      return 'opened jaw='+!!j;
    })()`));
    await sleep(600);
    console.log('mOpen=' + await shot('lr_mouth_open.png'));

    console.log('DONE');
    ws.close(); process.exit(0);
  };
  ws.onerror = (e) => { console.error('WS_ERR', e.message || e); process.exit(1); };
  setTimeout(() => { console.error('TIMEOUT'); process.exit(1); }, 420000);
})();
