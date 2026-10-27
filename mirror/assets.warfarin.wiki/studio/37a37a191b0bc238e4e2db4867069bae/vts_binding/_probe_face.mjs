// _probe_face.mjs — 探测模型的面部能力：morph target / 面部骨骼 / 眼嘴几何与贴图
import { execSync } from 'node:child_process';
const WebSocket = globalThis.WebSocket;
const httpGet = (url) => { try { return execSync(`curl -s "${url}" --max-time 5`).toString(); } catch (e) { return ''; } };
const PORT = process.argv[2] || '9341';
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
  ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch (_) { return; } if (m.id && pending.has(m.id)) { const cb = pending.get(m.id); pending.delete(m.id); cb(m); } };
  ws.onopen = async () => {
    const tgt = (await raw('Target.createTarget', { url: 'about:blank' }, false)).result.targetId;
    sessId = (await raw('Target.attachToTarget', { targetId: tgt, flatten: true }, false)).result.sessionId;
    await raw('Page.enable'); await raw('Runtime.enable');
    await raw('Page.navigate', { url: URL_PAGE });
    console.log('READY: ' + await ev(`new Promise(res=>{const t0=Date.now();const tick=()=>{const s=document.getElementById('status');const ok=s&&/已加载/.test(s.textContent);if(ok)return res('loaded');if(Date.now()-t0>150000)return res('timeout: '+(s&&s.textContent.slice(0,80)));setTimeout(tick,500);};tick();})`));

    console.log('\n=== BONES (all) ===');
    console.log(await ev(`(function(){ const b=[]; window.__viewer.scene.traverse(o=>{ if(o.isBone) b.push(o.name); }); return b.join(' | '); })()`));

    console.log('\n=== MESHES ===');
    console.log(await ev(`(function(){
      const out=[]; window.__viewer.scene.traverse(o=>{
        if(!o.isMesh) return;
        const g=o.geometry, pos=g&&g.attributes&&g.attributes.position;
        out.push({n:o.name, t:o.type, vis:o.visible,
          v: pos?pos.count:0,
          tri: g&&g.index?Math.round(g.index.count/3):(pos?Math.round(pos.count/3):0),
          mo: g&&g.morphAttributes&&g.morphAttributes.position?g.morphAttributes.position.length:0,
          inf: o.morphTargetInfluences?o.morphTargetInfluences.length:0,
          mat: (o.material&&o.material.name)||'',
          map: !!(o.material&&o.material.map), skin: !!o.isSkinnedMesh});
      });
      return JSON.stringify(out);
    })()`));

    console.log('\n=== FACE-ish GEOMETRY ===');
    console.log(await ev(`(function(){
      const v=window.__viewer,T=v.THREE; const out=[];
      v.scene.traverse(o=>{
        if(!o.isMesh) return;
        if(!/face|iris|eye|brow|mouth|lip|head/i.test(o.name)) return;
        const g=o.geometry, pos=g&&g.attributes&&g.attributes.position, uv=g&&g.attributes&&g.attributes.uv;
        let bb=null, ub=null;
        if(pos){ g.computeBoundingBox(); const b=g.boundingBox; bb=[b.min.toArray().map(n=>+n.toFixed(3)), b.max.toArray().map(n=>+n.toFixed(3))]; }
        if(uv){ let u0=1e9,u1=-1e9,v0=1e9,v1=-1e9; for(let i=0;i<uv.count;i++){const u=uv.getX(i),w=uv.getY(i); if(u<u0)u0=u; if(u>u1)u1=u; if(w<v0)v0=w; if(w>v1)v1=w;} ub=[+u0.toFixed(3),+v0.toFixed(3),+u1.toFixed(3),+v1.toFixed(3)]; }
        out.push({n:o.name, v:pos?pos.count:0, uv:uv?uv.count:0, bbox:bb, uvb:ub,
          mat:o.material&&o.material.name, side:o.material&&o.material.side,
          tex:(o.material&&o.material.map&&o.material.map.image)?{w:o.material.map.image.width,h:o.material.map.image.height,src:(o.material.map.image.currentSrc||o.material.map.image.src||'').slice(-90)}:null});
      });
      return JSON.stringify(out);
    })()`));

    console.log('\n=== FACE MATERIAL PARAMS ===');
    console.log(await ev(`(function(){
      const v=window.__viewer; const out=[];
      v.scene.traverse(o=>{
        if(!o.isMesh) return;
        if(!/face|iris|eye|brow|mouth|lip/i.test(o.name)) return;
        const m=o.material; if(!m) return;
        const t={};
        for(const k of ['map','normalMap','alphaMap','emissiveMap','aoMap','roughnessMap','metalnessMap']){
          if(m[k]&&m[k].image) t[k]={w:m[k].image.width,h:m[k].image.height,name:m[k].name||'',src:((m[k].image.currentSrc||m[k].image.src||'')+'').slice(-80)};
        }
        out.push({mesh:o.name, mat:m.name, type:m.type, transparent:m.transparent, alphaTest:m.alphaTest, allMaps:t});
      });
      return JSON.stringify(out);
    })()`));

    console.log('\nDONE');
    ws.close(); process.exit(0);
  };
  ws.onerror = (e) => { console.error('WS_ERR', e.message || e); process.exit(1); };
  setTimeout(() => { console.error('TIMEOUT'); process.exit(1); }, 260000);
})();
