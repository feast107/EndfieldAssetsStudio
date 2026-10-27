const list = await (await fetch('http://127.0.0.1:9333/json/list')).json();
const page = list.find(t=>t.type==='page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id=0; const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const call=(me,p={})=>new Promise(res=>{const n=++id;pending.set(n,res);ws.send(JSON.stringify({id:n,method:me,params:p}));});
const ev=async(e)=>{const r=await call('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});
  const d=r.result?.exceptionDetails; if(d) throw new Error((d.exception?.description||d.text||'').slice(0,700)); return r.result?.result?.value;};
await new Promise(r=>{ws.onopen=r;}); await call('Runtime.enable');
await call('Page.bringToFront');
await ev(`(()=>{const c=document.getElementById('autoBlink'); c.checked=true; c.dispatchEvent(new Event('change')); return window.__face.blinkEnabled;})()`);
console.log('enabled, simulate 60fps 12s:', await ev(`(()=>{
  const f=window.__face; let blinks=0, was=false, maxClose=0; const trail=[];
  for(let i=0;i<720;i++){
    f.update(1/60);
    const b=f.blinking;
    if(b&&!was){ blinks++; trail.push((i/60).toFixed(2)); }
    was=b;
  }
  return JSON.stringify({blinks, at:trail});
})()`));
// 真实耗时观察（rAF 是否被节流）
console.log('rAF rate:', await ev(`(async()=>{
  let n=0; const t0=performance.now();
  await new Promise(res=>{ function tick(){ n++; if(performance.now()-t0<2000) requestAnimationFrame(tick); else res(); } requestAnimationFrame(tick); });
  return (n/((performance.now()-t0)/1000)).toFixed(1)+' fps';
})()`));
process.exit(0);
