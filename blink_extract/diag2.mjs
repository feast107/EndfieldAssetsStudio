const PORT='9333';
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find(t => t.type === 'page' && t.url.includes('viewer'));
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id=0; const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const call=(m,p={})=>new Promise(res=>{const n=++id;pending.set(n,res);ws.send(JSON.stringify({id:n,method:m,params:p}));});
const ev=async(e)=>{const r=await call('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});
  const d=r.result?.exceptionDetails; if(d) throw new Error((d.exception?.description||d.text||'').slice(0,600)); return r.result?.result?.value;};
await new Promise(r=>{ws.onopen=r;}); await call('Runtime.enable');
console.log(await ev(`(() => {
  const v=window.__viewer, root=v.getCurrent();
  const lines=[];
  root.traverse(o=>{ if(o.isMesh||o.isSkinnedMesh){
    const mat=Array.isArray(o.material)?o.material[0]:o.material;
    const tex=mat && mat.map ? (mat.map.name||mat.map.uuid.slice(0,8)) : '-';
    lines.push([o.name||'(noname)', (mat&&mat.name)||'-', o.geometry?.attributes?.position?.count||0, tex, o.visible?'V':'h'].join(' | '));
  }});
  return lines.join('\\n');
})()`));
process.exit(0);
