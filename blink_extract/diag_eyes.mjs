import fs from 'node:fs';
const PORT='9333';
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find(t => t.type === 'page' && t.url.includes('viewer'));
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id=0; const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const call=(method,params={})=>new Promise(res=>{const n=++id;pending.set(n,res);ws.send(JSON.stringify({id:n,method,params}));});
const ev=async(expr)=>{const r=await call('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true});
  const d=r.result?.exceptionDetails; if(d) throw new Error((d.exception?.description||d.text||'').slice(0,600)); return r.result?.result?.value;};
await new Promise(r=>{ws.onopen=r;});
await call('Runtime.enable');

const out = await ev(`(() => {
  const v=window.__viewer, root=v.getCurrent(), T=v.THREE;
  const bones=new Map(); root.traverse(o=>{ if(o.isBone) bones.set(o.name,o); });
  const meshes=[];
  root.traverse(o=>{ if(o.isMesh||o.isSkinnedMesh){
    const mat=Array.isArray(o.material)?o.material[0]:o.material;
    meshes.push({name:o.name, skinned:!!o.isSkinnedMesh, mat:mat&&mat.name, verts:o.geometry&&o.geometry.attributes.position?o.geometry.attributes.position.count:0,
      transparent: !!(mat&&mat.transparent), visible:o.visible,
      skel: o.isSkinnedMesh && o.skeleton ? o.skeleton.bones.length : 0});
  }});
  // 检查眼睛骨是否影响 skin
  const res={meshCount:meshes.length, meshes:meshes.filter(m=>/eye|face|head/i.test(m.name||'')||/eye/i.test(m.mat||'')).slice(0,40),
    boneNames:[...bones.keys()].filter(n=>/eyeLf|eyeRt|Iris/i.test(n))};
  // 对每个 skinned mesh，统计哪些骨骼索引权重被闭眼骨使用
  const closeBones=['eyeLf08Joint','eyeLf07Joint','eyeLf06Joint','eyeLf04Joint','eyeLf03Joint','eyeLf02Joint','eyeRt08Joint','eyeRt07Joint','eyeRt06Joint','eyeRt04Joint','eyeRt03Joint','eyeRt02Joint'];
  const usage=[];
  root.traverse(o=>{ if(!o.isSkinnedMesh) return; const sk=o.skeleton; const names=sk.bones.map(b=>b.name);
    const idxs=closeBones.map(n=>names.indexOf(n)).filter(i=>i>=0);
    const g=o.geometry; const si=g.attributes.skinIndex, sw=g.attributes.skinWeight;
    let counts={};
    if(si&&sw){ const iset=new Set(idxs);
      for(let i=0;i<si.count;i++){ for(let k=0;k<4;k++){ const bi=si.getComponent(i,k); const w=sw.getComponent(i,k); if(w>0.001&&iset.has(bi)) counts[names[bi]]=(counts[names[bi]]||0)+1; } } }
    if(idxs.length) usage.push({mesh:o.name, mat:(Array.isArray(o.material)?o.material[0]:o.material)?.name, counts});
  });
  res.closeBoneUsage=usage;
  return res;
})()`);
console.log(JSON.stringify(out,null,1).slice(0,6000));
process.exit(0);
