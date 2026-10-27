// 验证：切换模型后头部骨骼会自动重绑（否则头完全不动）
// 用法: node verify_head_switch.mjs [模型A] [模型B]
import fs from 'node:fs';

const A = (process.argv[2] || 'lastrite').toLowerCase();
const B = (process.argv[3] || 'chen').toLowerCase();
const FAKE = 'http://127.0.0.1:8011';

const list = await (await fetch('http://127.0.0.1:9333/json/list')).json();
const page = list.find(t => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map(); const logs = [];
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.exceptionThrown') logs.push('EXC: ' + (m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text));
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') logs.push('ERR: ' + (m.params.args || []).map(a => a.value ?? a.description).join(' '));
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
const call = (me, p = {}) => new Promise(res => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method: me, params: p })); });
const ev = async (expr) => {
  const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  const d = r.result?.exceptionDetails;
  if (d) throw new Error((d.exception?.description || d.text || '').slice(0, 700));
  return r.result?.result?.value;
};
const shot = async (name) => {
  const s = await call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`shots/${name}.png`, Buffer.from(s.result.data, 'base64'));
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const setFake = q => fetch(FAKE + '/set?' + q).then(r => r.json());

const pick = (kw) => ev(`(() => { const s=document.getElementById('modelSelect');
  const h=[...s.options].find(o=>(o.textContent||'').toLowerCase().includes(${JSON.stringify(kw)}));
  if(!h) return 'not-found'; s.value=h.value; s.dispatchEvent(new Event('change')); return h.textContent; })()`);

const waitLoaded = async () => {
  for (let i = 0; i < 120; i++) {
    const j = JSON.parse(await ev(`JSON.stringify({ st:(document.getElementById('status')||{}).textContent||'',
      bones: window.__face ? window.__face.bones.filter(Boolean).length : 0 })`));
    if (/已加载/.test(j.st) && j.bones > 0) return j;
    await sleep(800);
  }
  return null;
};

/** 骨骼是否真的挂在当前 scene 上（能影响渲染） */
const probe = () => ev(`(() => {
  const b = window.__vtsTest, T = b.T;
  let p = b.bone, inScene = false;
  while (p) { if (p === window.__viewer.scene) { inScene = true; break; } p = p.parent; }
  const q = new T.Quaternion(); b.bone.getWorldQuaternion(q);
  const up = new T.Vector3(0,1,0).applyQuaternion(q);
  return JSON.stringify({ bone: b.bone.name, inScene,
    upY: +up.y.toFixed(3), upZ: +up.z.toFixed(3),
    sm: { x: +b.smoothed.x.toFixed(3), y: +b.smoothed.y.toFixed(3) } });
})()`);

await new Promise(r => { ws.onopen = r; });
await call('Runtime.enable'); await call('Page.enable'); await call('Page.bringToFront');
await call('Page.navigate', { url: 'http://127.0.0.1:8765/viewer.html?_t=' + Date.now() });
await sleep(3500);
console.log('A =', await pick(A)); await sleep(1200); await waitLoaded();
console.log('B =', await pick(B)); await sleep(1200); await waitLoaded();
console.log('回到 A =', await pick(A)); await sleep(1200); await waitLoaded();

await setFake('yaw=0&pitch=0&roll=0&eyeL=1&eyeR=1&blink=0');
console.log('init:', await ev(`(() => {
  const v = window.__viewer;
  const b = window.VTSBinding.create({ vts: { port: 8011, pollMs: 30 } });
  b.init(v); b.setFace(window.__face);
  window.__vtsTest = b; window.__viewer.setVtsBinding(b);
  b.connectVTS(null, {});
  return 'ok';
})()`));
for (let i = 0; i < 60; i++) { if (await ev(`!!(window.__vtsTest && window.__vtsTest._authed)`)) break; await sleep(300); }
await sleep(500);
console.log('  当前 A:', await probe());

console.log('\n切到 B:', await pick(B));
await sleep(1200);
const l = await waitLoaded();
console.log('  加载:', JSON.stringify(l));
await sleep(600);
console.log('  换模型后:', await probe(), '  ← inScene 必须 true');
await setFake('yaw=20&pitch=0'); await sleep(900);
console.log('  yaw=20  :', await probe(), '  ← 头骨 up 应向 +Z/+X 偏（yaw 生效）');
await shot('head_switch_b_yaw20');
await setFake('yaw=0&pitch=20'); await sleep(900);
console.log('  pitch=20:', await probe(), '  ← upY 应变小（抬头）');
await shot('head_switch_b_pitch20');
await setFake('yaw=0&pitch=0');

console.log('\n--- errors ---');
console.log(logs.slice(-10).join('\n') || '(none)');
process.exit(0);
