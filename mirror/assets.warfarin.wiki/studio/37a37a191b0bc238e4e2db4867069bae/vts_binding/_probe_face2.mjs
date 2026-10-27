// _probe_face2.mjs — 确认面部骨骼是否真的参与蒙皮（在 skin 里）+ 骨链层级/世界坐标
import { execSync } from 'node:child_process';
const WebSocket = globalThis.WebSocket;
const httpGet = (url) => { try { return execSync(`curl -s "${url}" --max-time 5`).toString(); } catch (e) { return ''; } };
const PORT = process.argv[2] || '9399';
const URL_PAGE = 'http://127.0.0.1:8765/viewer.html?_t=' + Date.now();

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
  ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch (_) { return; } if (m.id && pending.has(m.id)) { const cb = pending.get(m.id); pending.delete(m.id); cb(m); } };
  ws.onopen = async () => {
    const tgt = (await raw('Target.createTarget', { url: 'about:blank' }, false)).result.targetId;
    sessId = (await raw('Target.attachToTarget', { targetId: tgt, flatten: true }, false)).result.sessionId;
    await raw('Page.enable'); await raw('Runtime.enable');
    await raw('Page.navigate', { url: URL_PAGE });
    console.log('READY: ' + await ev(`new Promise(res=>{const t0=Date.now();const tick=()=>{const s=document.getElementById('status');if(s&&/已加载/.test(s.textContent))return res('loaded');if(Date.now()-t0>150000)return res('timeout');setTimeout(tick,500);};tick();})`));

    // 1) face mesh 的 skin 里有哪些面部骨 + 每个骨影响的顶点数（weight>0.05）
    console.log('\n=== FACE SKIN BONES + INFLUENCE ===');
    console.log(await ev(`(function(){
      const v=window.__viewer; let mesh=null;
      v.scene.traverse(o=>{ if(o.isMesh&&/face_01_lod0$/.test(o.name)) mesh=o; });
      if(!mesh) return 'NO_FACE_MESH';
      const sk=mesh.skeleton, g=mesh.geometry;
      const si=g.attributes.skinIndex, sw=g.attributes.skinWeight;
      const cnt=new Array(sk.bones.length).fill(0);
      for(let i=0;i<si.count;i++){
        const idx=[si.getX(i),si.getY(i),si.getZ(i),si.getW(i)];
        const wts=[sw.getX(i),sw.getY(i),sw.getZ(i),sw.getW(i)];
        for(let k=0;k<4;k++){ if(wts[k]>0.05) cnt[idx[k]]++; }
      }
      const out=[];
      sk.bones.forEach((b,i)=>{ if(/eye|lip|jaw|brow|Tongue|Cheek|Nose|face|head_|mask/i.test(b.name)) out.push([b.name,i,cnt[i]]); });
      return JSON.stringify({totalBones:sk.bones.length, influenced:out.filter(a=>a[2]>0).length, list:out});
    })()`));

    // 2) 候选骨的世界坐标 + 父级
    console.log('\n=== FACE BONE WORLD POS / PARENT ===');
    console.log(await ev(`(function(){
      const v=window.__viewer,T=v.THREE; const out={};
      const want=/^(eyeLf0[1-8]Joint|eyeRt0[1-8]Joint|lip(M?up|M?dn|Lup[1-4]|Ldn[1-4]|Rup[1-4]|Rdn[1-4])Joint|jawJoint|faceMdJawDnJoint|TongueMd0[12]Joint|browLf0[1-5]Joint|browRt0[1-5]Joint|faceLfIrisJoint|faceRtIrisJoint|faceLfPupilJoint|faceRtPupilJoint|mask_jnt|head_mid_jnt)$/;
      v.scene.traverse(o=>{ if(o.isBone&&want.test(o.name)){
        const p=o.getWorldPosition(new T.Vector3());
        out[o.name]={p:p.toArray().map(n=>+n.toFixed(4)), parent:o.parent?o.parent.name:'', q:o.quaternion.toArray().map(n=>+n.toFixed(3))};
      }});
      return JSON.stringify(out);
    })()`));

    console.log('\nDONE');
    ws.close(); process.exit(0);
  };
  ws.onerror = (e) => { console.error('WS_ERR', e.message || e); process.exit(1); };
  setTimeout(() => { console.error('TIMEOUT'); process.exit(1); }, 260000);
})();
