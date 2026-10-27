const list = await (await fetch('http://127.0.0.1:9333/json/list')).json();
const page = list.find(t=>t.type==='page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id=0; const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data); if(m.id&&pending.has(m.id)){pending.get(m.id)(m);pending.delete(m.id);}};
const call=(me,p={})=>new Promise(res=>{const n=++id;pending.set(n,res);ws.send(JSON.stringify({id:n,method:me,params:p}));});
const ev=async(e)=>{const r=await call('Runtime.evaluate',{expression:e,returnByValue:true,awaitPromise:true});
  const d=r.result?.exceptionDetails; if(d) throw new Error((d.exception?.description||d.text||'').slice(0,700)); return r.result?.result?.value;};
await new Promise(r=>{ws.onopen=r;}); await call('Runtime.enable');
console.log('state:', await ev(`JSON.stringify({
  hasFace: !!window.__face, blinkEnabled: window.__face && window.__face.blinkEnabled,
  blinking: window.__face && window.__face.blinking,
  emotion: window.__face && window.__face.emotion,
  driving: window.__vtsDrivingFace,
  autoBlinkChecked: document.getElementById('autoBlink').checked
})`));
console.log('manual step:', await ev(`(()=>{
  const f=window.__face; const r=[];
  for(let i=0;i<300;i++){ f.update(0.05); if(i%20===0) r.push(i+':'+(f.blinking?'B':'.')); }
  return r.join(' ');
})()`));
process.exit(0);
