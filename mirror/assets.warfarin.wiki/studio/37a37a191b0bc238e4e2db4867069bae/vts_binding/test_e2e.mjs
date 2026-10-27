// test_e2e.mjs — 端到端验证：假 VTS(8011) → viewer → 头部骨骼
// 用法: node test_e2e.mjs <cdpPort> <fakeVtsPort> <outDir>
// 前置：serve.mjs 8765、fake_vts.mjs 8011、无头 Chrome --remote-debugging-port=9341
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const CDP_PORT = process.argv[2] || '9341';
const VTS_PORT = process.argv[3] || '8011';
const OUT = process.argv[4] || '.';

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(...a);

const ver = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/version`)).json();
const ws = new WebSocket(ver.webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);

let id = 0;
const pend = new Map();
ws.onmessage = (e) => {
  const d = JSON.parse(e.data);
  if (d.id && pend.has(d.id)) { pend.get(d.id)(d); pend.delete(d.id); }
};
const send = (method, params = {}, sessionId) => new Promise(r => {
  const i = ++id;
  pend.set(i, r);
  const msg = { id: i, method, params };
  if (sessionId) msg.sessionId = sessionId;
  ws.send(JSON.stringify(msg));
});

const tgt = await send('Target.createTarget', { url: 'about:blank' });
const targetId = tgt.result.targetId;
const att = await send('Target.attachToTarget', { targetId, flatten: true });
const sid = att.result.sessionId;

const ev = async (expr) => {
  const r = await send('Runtime.evaluate', {
    expression: expr, awaitPromise: true, returnByValue: true
  }, sid);
  if (r.result && r.result.exceptionDetails) return { err: r.result.exceptionDetails.text };
  return r.result.result.value;
};

await send('Page.enable', {}, sid);
await send('Runtime.enable', {}, sid);
await send('Page.navigate', { url: 'http://127.0.0.1:8765/viewer.html' }, sid);

// 1) 等模型就绪
let ready = 'timeout';
for (let i = 0; i < 100; i++) {
  await sleep(1500);
  const ok = await ev('!!(window.__viewer && window.__viewer.getHead && window.__viewer.getHead())');
  if (ok === true) { ready = 'ok'; break; }
}
log('READY:', ready, '| status =', await ev('(document.getElementById("status")||{}).textContent'));

// 相机默认是否已对头部（focusOnHead）
log('CAM:', await ev(`(function(){const v=window.__viewer;const h=v.getHead();
  return JSON.stringify({target:v.controls.target.toArray().map(n=>+n.toFixed(3)),
    head:h&&h.toArray().map(n=>+n.toFixed(3)),
    camPos:v.camera.position.toArray().map(n=>+n.toFixed(3)),
    autoRotate:v.controls.autoRotate});})()`));

// 2) 建绑定（端口改到假 VTS）+ 连接
log('INIT:', await ev(`(async function(){
  const cfg = await (await fetch('./vts_binding/vts_mapping.json',{cache:'no-store'})).json();
  cfg.vts = Object.assign({}, cfg.vts, { port: ${VTS_PORT} });
  cfg.debug = false;
  const b = window.VTSBinding.create(cfg); b.init(window.__viewer);
  window.__tb = b; window.__states = []; window.__data = null;
  b.connectVTS(null, {
    onState: (s, i) => window.__states.push(s + (i ? ':' + i : '')),
    onData: d => { window.__data = d; }
  });
  return 'bone=' + b.bone.name + ' headRef=' + b.headRef.name;
})()`));

await sleep(3000);
const q0 = await ev(`(function(){const b=window.__tb;return JSON.stringify({
  states: window.__states, mode: b._mode, authed: b._authed,
  q: b.bone.quaternion.toArray().map(n=>+n.toFixed(4)),
  data: window.__data });})()`);
log('AFTER_AUTH:', q0);

const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' }, sid);
  if (r.result && r.result.data) writeFileSync(join(OUT, name), Buffer.from(r.result.data, 'base64'));
};
await shot('test_base.png');

// 3) 假 VTS 下发 yaw=30，看骨骼是否跟着转
await fetch(`http://127.0.0.1:${VTS_PORT}/set?yaw=30&pitch=10`);
await sleep(2000);
log('YAW30:', await ev(`(function(){const b=window.__tb;return JSON.stringify({
  q: b.bone.quaternion.toArray().map(n=>+n.toFixed(4)),
  smoothed: {x:+b.smoothed.x.toFixed(3), y:+b.smoothed.y.toFixed(3), z:+b.smoothed.z.toFixed(3)},
  data: window.__data });})()`));
await shot('test_yaw30.png');

// 4) 反向对称验证
await fetch(`http://127.0.0.1:${VTS_PORT}/set?yaw=-30&pitch=10`);
await sleep(2000);
log('YAW-30:', await ev(`(function(){const b=window.__tb;return JSON.stringify({
  q: b.bone.quaternion.toArray().map(n=>+n.toFixed(4)),
  smoothed: {x:+b.smoothed.x.toFixed(3), y:+b.smoothed.y.toFixed(3), z:+b.smoothed.z.toFixed(3)}});})()`));

log('STATES:', await ev('JSON.stringify(window.__states)'));

// 5) 回归验证：故意存一个错令牌 → 必须报 auth-failed 并自动重新授权，不能假报「已连接」
log('BAD_TOKEN:', await ev(`(async function(){
  const b = window.__tb;
  b.disconnect();
  await new Promise(r=>setTimeout(r,300));
  localStorage.setItem('VTS_AUTH_TOKEN','BAD-TOKEN');
  b._states2 = [];
  b.connectVTS(null, { onState: (s,i)=>b._states2.push(s + (i?':'+i:'')) });
  await new Promise(r=>setTimeout(r,3000));
  return JSON.stringify({ states: b._states2, authed: b._authed,
    tokenNow: (localStorage.getItem('VTS_AUTH_TOKEN')||'').slice(0,6) });
})()`));

await ev('window.__tb.disconnect()');
await sleep(300);
log('AFTER_DISCONNECT_STATES:', await ev('JSON.stringify(window.__states)'));
process.exit(0);
