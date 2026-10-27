// _probe_blink.mjs — 实测眨眼/张嘴：尝试世界空间平移与旋转，量顶点收敛并截图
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

  ws.onopen = async () => {
    const tgt = (await raw('Target.createTarget', { url: 'about:blank' }, false)).result.targetId;
    sessId = (await raw('Target.attachToTarget', { targetId: tgt, flatten: true }, false)).result.sessionId;
    await raw('Page.enable'); await raw('Runtime.enable');
    await raw('Emulation.setDeviceMetricsOverride', { width: 1000, height: 1000, deviceScaleFactor: 1, mobile: false });
    await raw('Page.navigate', { url: URL_PAGE });
    console.log('READY: ' + await ev(`new Promise(res=>{const t0=Date.now();const tick=()=>{const s=document.getElementById('status');if(s&&/已加载/.test(s.textContent))return res('loaded');if(Date.now()-t0>150000)return res('timeout');setTimeout(tick,500);};tick();})`));
    // 隐藏 UI，截图更干净
    await ev(`(function(){ for(const id of ['ui','status','hint']){ const el=document.getElementById(id); if(el) el.style.display='none'; } document.querySelectorAll('.hint').forEach(e=>e.style.display='none'); return 'ui-hidden'; })()`);

    // ---- 注入实验工具：记录 rest 姿态、世界空间偏移、顶点统计、取景 ----
    console.log('INIT: ' + await ev(`(function(){
      const v=window.__viewer, T=v.THREE;
      v.controls.autoRotate=false;
      let face=null; v.scene.traverse(o=>{ if(o.isMesh&&/face_01_lod0$/.test(o.name)) face=o; });
      if(!face) return 'NO_FACE';
      const sk=face.skeleton, g=face.geometry;
      const si=g.attributes.skinIndex, sw=g.attributes.skinWeight;
      // 每个顶点的主骨
      const prim=new Int32Array(si.count);
      for(let i=0;i<si.count;i++){
        let bi=0,bw=-1;
        const idx=[si.getX(i),si.getY(i),si.getZ(i),si.getW(i)];
        const wts=[sw.getX(i),sw.getY(i),sw.getZ(i),sw.getW(i)];
        for(let k=0;k<4;k++){ if(wts[k]>bw){bw=wts[k];bi=idx[k];} }
        prim[i]=bi;
      }
      // 保存 rest
      const rest=[];
      v.scene.traverse(o=>{ if(o.isBone) rest.push({b:o, p:o.position.clone(), q:o.quaternion.clone()}); });
      const byName={}; rest.forEach(r=>{ byName[r.b.name]=r; });
      window.__X={v,T,face,sk,g,prim,rest,byName,parents:{}};
      // 顶点世界坐标（rest）
      face.updateMatrixWorld(true); sk.update();
      const pos=g.attributes.position;
      const restPos=[];
      for(let i=0;i<pos.count;i++){ const t=new T.Vector3(); face.applyBoneTransform(i, t.fromBufferAttribute(pos,i)); face.localToWorld(t); restPos.push(t); }
      window.__X.restPos=restPos;
      return JSON.stringify({faceVerts:pos.count, bones:sk.bones.length});
    })()`));

    // ---- 取景：正对面部（从面具前方看眼孔） ----
    console.log('FRAME: ' + await ev(`(function(){
      const {v,T,byName}=window.__X;
      const e=byName['eyeLf03Joint'].b.getWorldPosition(new T.Vector3());
      const m=byName['head_mid_jnt'].b.getWorldPosition(new T.Vector3());
      v.camera.position.set(m.x, m.y+0.012, m.z+0.30);
      v.camera.near=0.005; v.camera.far=30; v.camera.updateProjectionMatrix();
      v.controls.target.set(m.x, m.y+0.012, m.z); v.controls.update();
      return JSON.stringify({eye:e.toArray().map(n=>+n.toFixed(3)), mid:m.toArray().map(n=>+n.toFixed(3))});
    })()`));
    await sleep(600);
    console.log('base=' + await shot('face_blink_0.png'));

    // ---- 方案 A：世界空间平移（上睑下压 / 下睑上提） ----
    const setTranslate = (k, gain) => `(function(){
      const {v,T,byName}=window.__X;
      const kk=${k}, gg=${gain};
      const names=['eyeLf01Joint','eyeLf02Joint','eyeLf03Joint','eyeLf04Joint','eyeLf05Joint','eyeLf06Joint','eyeLf07Joint','eyeLf08Joint'];
      const ys=names.map(n=>byName[n].b.getWorldPosition(new T.Vector3()).y);
      const ye=ys.slice().sort((a,b)=>a-b).reduce((a,b)=>a+b,0)/ys.length;
      const info=[];
      for(const n of names){
        const r=byName[n]; const b=r.b;
        b.position.copy(r.p); b.quaternion.copy(r.q);
        const wp=b.getWorldPosition(new T.Vector3());
        const dy=(ye-wp.y)*kk*gg;
        const qp=b.parent.getWorldQuaternion(new T.Quaternion());
        const dw=new T.Vector3(0,dy,0).applyQuaternion(qp.invert());
        b.position.add(dw);
        info.push([n, +wp.y.toFixed(4), +dy.toFixed(5)]);
      }
      v.scene.updateMatrixWorld(true);
      return JSON.stringify({ye:+ye.toFixed(4), info});
    })()`;

    console.log('T50: ' + await ev(setTranslate(1.0, 0.55)));
    await sleep(500);
    console.log('blink50=' + await shot('face_blink_50.png'));

    console.log('T100: ' + await ev(setTranslate(1.0, 1.0)));
    await sleep(500);
    console.log('blink100=' + await shot('face_blink_100.png'));

    // ---- 方案 B：绕世界 Z 轴旋转 ----
    const setRotate = (deg) => `(function(){
      const {v,T,byName}=window.__X;
      const dd=${deg};
      const names=['eyeLf01Joint','eyeLf02Joint','eyeLf03Joint','eyeLf04Joint','eyeLf05Joint','eyeLf06Joint','eyeLf07Joint','eyeLf08Joint'];
      const ys=names.map(n=>byName[n].b.getWorldPosition(new T.Vector3()).y);
      const ye=ys.reduce((a,b)=>a+b,0)/ys.length;
      const rad=dd*Math.PI/180;
      for(const n of names){
        const r=byName[n]; const b=r.b;
        b.position.copy(r.p); b.quaternion.copy(r.q);
        const wp=b.getWorldPosition(new T.Vector3());
        const sgn=(wp.y>ye)?1:-1;
        const qp=b.parent.getWorldQuaternion(new T.Quaternion());
        const dqW=new T.Quaternion().setFromAxisAngle(new T.Vector3(0,0,1), sgn*rad);
        const dqL=qp.clone().invert().multiply(dqW).multiply(qp);
        b.quaternion.premultiply(dqL);
      }
      v.scene.updateMatrixWorld(true);
      return 'rot'+dd;
    })()`;
    console.log('R: ' + await ev(setRotate(35)));
    await sleep(500);
    console.log('blinkRot=' + await shot('face_blink_rot.png'));

    // ---- 恢复 + 张嘴测试 ----
    console.log('RESTORE: ' + await ev(`(function(){ const {v,rest}=window.__X; for(const r of rest){ r.b.position.copy(r.p); r.b.quaternion.copy(r.q);} v.scene.updateMatrixWorld(true); return 'ok'; })()`));
    await sleep(400);

    // 相机拉到嘴
    console.log('FRAME_MOUTH: ' + await ev(`(function(){
      const {v,T,byName}=window.__X;
      const e=byName['lipMupJoint'].b.getWorldPosition(new T.Vector3());
      v.camera.position.set(e.x, e.y-0.004, e.z+0.10);
      v.controls.target.copy(e); v.controls.update();
      return JSON.stringify(e.toArray().map(n=>+n.toFixed(3)));
    })()`));
    await sleep(600);
    console.log('mouth0=' + await shot('face_mouth_0.png'));

    // 张嘴：jaw 绕世界 X 轴下旋 + 下唇下移 + 上唇微上提
    console.log('OPEN: ' + await ev(`(function(){
      const {v,T,byName}=window.__X;
      const rad=-14*Math.PI/180;
      const j=byName['jawJoint'].b;
      const qp=j.parent.getWorldQuaternion(new T.Quaternion());
      const dqW=new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0), rad);
      j.quaternion.premultiply(qp.clone().invert().multiply(dqW).multiply(qp));
      const mv=(n,dy)=>{ const b=byName[n].b; const p=b.parent.getWorldQuaternion(new T.Quaternion());
        b.position.add(new T.Vector3(0,dy,0).applyQuaternion(p.invert())); };
      mv('lipMdnJoint',-0.0035); mv('lipLdn1Joint',-0.003); mv('lipLdn2Joint',-0.0035); mv('lipLdn3Joint',-0.004); mv('lipLdn4Joint',-0.0035);
      mv('lipRdn1Joint',-0.003); mv('lipRdn2Joint',-0.0035); mv('lipRdn3Joint',-0.004); mv('lipRdn4Joint',-0.0035);
      mv('lipMupJoint',0.001);
      v.scene.updateMatrixWorld(true);
      return 'opened';
    })()`));
    await sleep(600);
    console.log('mouthOpen=' + await shot('face_mouth_open.png'));

    console.log('DONE');
    ws.close(); process.exit(0);
  };
  ws.onerror = (e) => { console.error('WS_ERR', e.message || e); process.exit(1); };
  setTimeout(() => { console.error('TIMEOUT'); process.exit(1); }, 300000);
})();
