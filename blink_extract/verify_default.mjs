import fs from 'node:fs';
const list = await (await fetch('http://127.0.0.1:9333/json/list')).json();
const page = list.find(t=>t.type==='page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id=0; const pending=new Map(); const logs=[];
ws.onmessage=e=>{const m=JSON.parse(e.data);
  if(m.method==='Runtime.exceptionThrown') logs.push('EXC: '+(m.params.exceptionDetails?.exception?.description||''));
  if(m.method==='Runtime.consoleAPICalled'&&m.params.type==='error') logs.push('ERR: '+(m.params.args||[]).map(a=>a.value??a.description).join(' '));
  if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const call=(me,p={})=>new Promise(res=>{const n=++id;pending.set(n,res);ws.send(JSON.stringify({id:n,method:me,params:p}));});
const ev=async(e)=>{const r=await call('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});
  const d=r.result?.exceptionDetails; if(d) throw new Error((d.exception?.description||d.text||'').slice(0,700)); return r.result?.result?.value;};
await new Promise(r=>{ws.onopen=r;}); await call('Runtime.enable'); await call('Page.enable');
await call('Page.navigate',{url:'http://127.0.0.1:8765/viewer.html?_t='+Date.now()});
let st='';
for(let i=0;i<90;i++){ st=await ev(`(document.getElementById('blinkStatus')||{}).textContent||''`); if(/面部：/.test(st)&&!/加载中/.test(st)) break; await new Promise(r=>setTimeout(r,1000)); }
console.log('default model blinkStatus:', st);
console.log('model:', await ev(`document.getElementById('modelSelect').selectedOptions[0].textContent`));
await ev(`(()=>{const c=document.getElementById('autoBlink'); c.checked=false; c.dispatchEvent(new Event('change'));
  const v=window.__viewer,T=v.THREE,root=v.getCurrent();
  const m=new Map(); root.traverse(o=>{if(o.isBone)m.set(o.name,o)});
  const l=m.get('eyeLfJoint')||m.get('eyeLf03Joint'), r=m.get('eyeRtJoint')||m.get('eyeRt03Joint');
  const c2=l.getWorldPosition(new T.Vector3()).add(r.getWorldPosition(new T.Vector3())).multiplyScalar(0.5);
  v.camera.position.set(c2.x,c2.y+0.002,c2.z+0.28);
  v.camera.near=0.001;v.camera.far=100;v.camera.updateProjectionMatrix();
  v.camera.lookAt(c2);v.camera.updateMatrixWorld(true);v.controls.target.copy(c2);v.controls.update();})()`);
for(const [nm,t] of [['open',0],['closed',0.2]]){
  await ev(`window.__face.seekBlink(${t})`);
  await new Promise(r=>setTimeout(r,500));
  const s=await call('Page.captureScreenshot',{format:'png'});
  fs.writeFileSync(`shots/default_${nm}.png`, Buffer.from(s.result.data,'base64'));
  console.log('wrote default_'+nm+'.png');
}
console.log('errors:', logs.join(' | ')||'(none)');
process.exit(0);
