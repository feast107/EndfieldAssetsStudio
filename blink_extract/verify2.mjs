import fs from 'node:fs';
const PORT='9333';
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find(t=>t.type==='page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id=0; const pending=new Map(); const logs=[];
ws.onmessage=e=>{const m=JSON.parse(e.data);
  if(m.method==='Runtime.consoleAPICalled') logs.push(m.params.type+': '+(m.params.args||[]).map(a=>a.value??a.description).join(' '));
  if(m.method==='Runtime.exceptionThrown') logs.push('EXC: '+(m.params.exceptionDetails?.exception?.description||m.params.exceptionDetails?.text));
  if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const call=(me,p={})=>new Promise(res=>{const n=++id;pending.set(n,res);ws.send(JSON.stringify({id:n,method:me,params:p}));});
const ev=async(e)=>{const r=await call('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});
  const d=r.result?.exceptionDetails; if(d) throw new Error((d.exception?.description||d.text||'').slice(0,700)); return r.result?.result?.value;};
await new Promise(r=>{ws.onopen=r;});
await call('Runtime.enable'); await call('Page.enable');
await call('Page.navigate',{url:'http://127.0.0.1:8765/viewer.html?_t='+Date.now()});
await new Promise(r=>setTimeout(r,4000));
await ev(`(()=>{const s=document.getElementById('modelSelect');
  const h=[...s.options].find(o=>(o.textContent||'').toLowerCase().includes('lastrite'));
  if(h){s.value=h.value;s.dispatchEvent(new Event('change'));}})()`);
let st='';
for(let i=0;i<90;i++){ st=await ev(`(document.getElementById('blinkStatus')||{}).textContent||''`); if(/面部：/.test(st)&&!/加载中/.test(st)) break; await new Promise(r=>setTimeout(r,1000)); }
console.log('blinkStatus:',st);

// —— 自动眨眼观测 6s ——
const eyeCloseSeries = await ev(`(async()=>{
  const out=[]; const t0=performance.now();
  while(performance.now()-t0 < 6000){
    out.push(window.__face.blinking?1:0);
    await new Promise(r=>setTimeout(r,50));
  }
  return {samples:out.length, blinkingFrames:out.reduce((a,b)=>a+b,0)};
})()`);
console.log('auto-blink 6s:', JSON.stringify(eyeCloseSeries));

// 面部特写 + 定格
await ev(`(()=>{const v=window.__viewer,T=v.THREE,root=v.getCurrent();
  document.getElementById('autoBlink').checked=false;document.getElementById('autoBlink').dispatchEvent(new Event('change'));
  const m=new Map(); root.traverse(o=>{if(o.isBone)m.set(o.name,o)});
  const l=m.get('eyeLfJoint')||m.get('eyeLf03Joint'), r=m.get('eyeRtJoint')||m.get('eyeRt03Joint');
  const c=l.getWorldPosition(new T.Vector3()).add(r.getWorldPosition(new T.Vector3())).multiplyScalar(0.5);
  v.camera.position.set(c.x,c.y+0.002,c.z+0.19);
  v.camera.near=0.001;v.camera.far=100;v.camera.updateProjectionMatrix();
  v.camera.lookAt(c);v.camera.updateMatrixWorld(true);
  v.controls.target.copy(c);v.controls.update();})()`);
for(const [nm,t] of [['open',0],['t100',0.10],['t130',0.133],['t200',0.20],['t300',0.30]]){
  await ev(`window.__face.seekBlink(${t})`);
  await new Promise(r=>setTimeout(r,400));
  const s=await call('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(`shots/v2_${nm}.png`, Buffer.from(s.result.data,'base64'));
  console.log('wrote v2_'+nm+'.png');
}
await ev(`window.__face.resume(); window.__face.reset();`);
console.log('--- logs ---'); console.log(logs.slice(-20).join('\n')||'(none)');
process.exit(0);
