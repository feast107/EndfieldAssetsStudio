import fs from 'node:fs';
const PORT='9333';
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find(t=>t.type==='page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id=0; const pending=new Map(); const logs=[];
ws.onmessage=e=>{const m=JSON.parse(e.data);
  if(m.method==='Runtime.consoleAPICalled'){ logs.push(m.params.type+': '+(m.params.args||[]).map(a=>a.value??a.description).join(' ')); }
  if(m.method==='Runtime.exceptionThrown'){ logs.push('EXC: '+(m.params.exceptionDetails?.exception?.description||m.params.exceptionDetails?.text)); }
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
console.log('face:', await ev(`JSON.stringify({ok:window.__face?.ok, bones:window.__face?.bones.filter(Boolean).length, emotion:window.__face?.emotion, missing:window.__face?.missing})`));
// 关自动眨眼，手动取帧
await ev(`document.getElementById('autoBlink').checked=false; document.getElementById('autoBlink').dispatchEvent(new Event('change'));`);
// 面部特写
await ev(`(()=>{const v=window.__viewer,T=v.THREE,root=v.getCurrent();
  const m=new Map(); root.traverse(o=>{if(o.isBone)m.set(o.name,o)});
  const l=m.get('eyeLfJoint')||m.get('eyeLf03Joint'), r=m.get('eyeRtJoint')||m.get('eyeRt03Joint');
  const c=l.getWorldPosition(new T.Vector3()).add(r.getWorldPosition(new T.Vector3())).multiplyScalar(0.5);
  v.camera.position.set(c.x,c.y+0.002,c.z+0.19);
  v.camera.near=0.001;v.camera.far=100;v.camera.updateProjectionMatrix();
  v.camera.lookAt(c);v.camera.updateMatrixWorld(true);
  v.controls.target.copy(c);v.controls.update();})()`);
const shots=[['open',`window.__face.seekBlink(0)`],['t120',`window.__face.seekBlink(0.12)`],['t200',`window.__face.seekBlink(0.20)`],['t400',`window.__face.seekBlink(0.40)`]];
for(const [nm,code] of shots){
  await ev(code);
  await new Promise(r=>setTimeout(r,350));
  const s=await call('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(`shots/viewer_${nm}.png`, Buffer.from(s.result.data,'base64'));
  console.log('wrote viewer_'+nm+'.png');
}
await ev(`window.__face.reset()`);
console.log('--- console logs ---');
console.log(logs.slice(-25).join('\n') || '(none)');
process.exit(0);
