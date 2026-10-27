// 验证 VTS 头部轴归属（FaceAngleX=左右转头 / FaceAngleY=上下点头）
// 用法: node verify_head_axes.mjs [模型关键字] [标签]
// 需先起：静态服务 8765、假 VTS 8011、无头 Chrome 9333
import fs from 'node:fs';

const MODEL = (process.argv[2] || 'lastrite').toLowerCase();
const TAG = process.argv[3] || 'head';
const FAKE = 'http://127.0.0.1:8011';

const list = await (await fetch('http://127.0.0.1:9333/json/list')).json();
const page = list.find(t => t.type === 'page');
if (!page) { console.log('NO_PAGE'); process.exit(1); }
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
  fs.writeFileSync(`shots/${TAG}_${name}.png`, Buffer.from(s.result.data, 'base64'));
  console.log('  wrote shots/' + TAG + '_' + name + '.png');
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const setFake = async (q) => (await (await fetch(FAKE + '/set?' + q)).json());

await new Promise(r => { ws.onopen = r; });
await call('Runtime.enable'); await call('Page.enable');
await call('Page.bringToFront');
await call('Page.navigate', { url: 'http://127.0.0.1:8765/viewer.html?_t=' + Date.now() });
await sleep(3500);

const selText = await ev(`(() => { const s=document.getElementById('modelSelect');
  const h=[...s.options].find(o=>(o.textContent||'').toLowerCase().includes(${JSON.stringify(MODEL)}));
  if(h){ s.value=h.value; s.dispatchEvent(new Event('change')); } return h ? h.textContent : 'not-found'; })()`);
console.log('select:', selText);
await sleep(1500);

for (let i = 0; i < 120; i++) {
  const s = await ev(`JSON.stringify({ st: (document.getElementById('status')||{}).textContent||'',
    bones: window.__face ? window.__face.bones.filter(Boolean).length : 0 })`);
  const j = JSON.parse(s);
  if (/已加载/.test(j.st) && j.bones > 0) { console.log('loaded, face bones:', j.bones); break; }
  if (i === 119) console.log('TIMEOUT', s);
  await sleep(1000);
}

await setFake('yaw=0&pitch=0&roll=0&eyeL=1&eyeR=1&blink=0');

// 起 binding
console.log('init:', await ev(`(() => {
  const v = window.__viewer;
  const b = window.VTSBinding.create({ vts: { port: 8011, pollMs: 30 }, debug: false });
  b.init(v); b.setFace(window.__face);
  window.__vtsTest = b; window.__viewer.setVtsBinding(b);
  window.__vtsStates = [];
  b.connectVTS(null, { onState: s => window.__vtsStates.push(s) });
  return 'ok';
})()`));
for (let i = 0; i < 60; i++) {
  if (await ev(`!!(window.__vtsTest && window.__vtsTest._authed)`)) { console.log('authed'); break; }
  await sleep(300);
}

// 记录 rest 的世界轴，供后面比较（u=up 是否被抬起、r=right 是否被偏转）
await ev(`(() => {
  const b = window.__vtsTest, T = b.T;
  b.__restU = new T.Vector3(0,1,0).applyQuaternion(b.restWorldQuat);
  b.__restR = new T.Vector3(1,0,0).applyQuaternion(b.restWorldQuat);
  return 'axes ok';
})()`);

/** 量：当前 head 骨世界旋转下，模型 up / right 相对 rest 偏了多少度 */
const probeAxes = () => ev(`(() => {
  const b = window.__vtsTest, T = b.T, q = new T.Quaternion();
  b.bone.getWorldQuaternion(q);
  const u = new T.Vector3(0,1,0).applyQuaternion(q);
  const r = new T.Vector3(1,0,0).applyQuaternion(q);
  const deg = (a, c) => +(a.angleTo(c) * 180 / Math.PI).toFixed(2);
  return JSON.stringify({
    upTilt: deg(u, b.__restU),      // >0 = up 向量被抬起/压下（pitch 生效）
    rightSwing: deg(r, b.__restR),  // >0 = right 向量被左右扫（yaw 生效）
    sm: b.smoothed, last: b.last
  });
})()`);

console.log('\n=== A. 只给 FaceAngleX（左右转头）=== 期望：yaw 动 / pitch 不动');
for (const v of [25, -25]) {
  await setFake(`yaw=${v}&pitch=0`);
  await sleep(900);
  console.log(`  yaw=${v}:`, await probeAxes());
  await shot(`yaw_${v > 0 ? 'pos' : 'neg'}`);
}

console.log('\n=== B. 只给 FaceAngleY（上下点头）=== 期望：pitch 动 / yaw 不动');
for (const v of [25, -25]) {
  await setFake(`yaw=0&pitch=${v}`);
  await sleep(900);
  console.log(`  pitch=${v}:`, await probeAxes());
  await shot(`pitch_${v > 0 ? 'pos' : 'neg'}`);
}

console.log('\n=== C. 回到中立 ===');
await setFake('yaw=0&pitch=0');
await sleep(900);
console.log('  zero:', await probeAxes());
await shot('neutral');

console.log('\n=== D. 面板「左右反转 / 上下反转」开关 ===');
const knob = (id, on) => ev(`(() => { const c = document.getElementById(${JSON.stringify(id)});
  if (c.checked !== ${on}) { c.checked = ${on}; c.dispatchEvent(new Event('change')); }
  return JSON.stringify({ id: c.id, checked: c.checked, cfg: window.__vtsTest.cfg.head });
})()`);

await setFake('yaw=20&pitch=0'); await sleep(800);
console.log('  yaw=20 默认(不反转):', await ev(`JSON.stringify(window.__vtsTest.smoothed)`));
await knob('vtsYawInvert', true); await sleep(800);
console.log('  yaw=20 +左右反转  :', await ev(`JSON.stringify(window.__vtsTest.smoothed)`));
await shot('yaw_pos_inverted');
await knob('vtsYawInvert', false);

await setFake('yaw=0&pitch=20'); await sleep(800);
console.log('  pitch=20 默认(上下反转):', await ev(`JSON.stringify(window.__vtsTest.smoothed)`));
console.log('  → 期望 sm.x < 0（抬头，因为绕 +X 正转是低头）');
await shot('pitch_pos_after_fix');
await knob('vtsPitchInvert', false); await sleep(800);
console.log('  pitch=20 取消反转     :', await ev(`JSON.stringify(window.__vtsTest.smoothed)`));
await knob('vtsPitchInvert', true);

console.log('\n=== E. 静态断言 ===');
const assert = (name, ok, extra) => console.log((ok ? '  OK   ' : '  FAIL ') + name + (extra ? '  ' + extra : ''));
const sm = JSON.parse(await ev(`JSON.stringify(window.__vtsTest.smoothed)`));
const cfg = JSON.parse(await ev(`JSON.stringify(window.__vtsTest.cfg.head)`));
console.log('  cfg:', JSON.stringify(cfg));
assert('yaw 读 FaceAngleX', cfg.yaw.param === 'angleX', 'param=' + cfg.yaw.param);
assert('pitch 读 FaceAngleY', cfg.pitch.param === 'angleY', 'param=' + cfg.pitch.param);
assert('yaw → 世界 Y 轴', cfg.yaw.axis === 'y');
assert('pitch → 世界 X 轴', cfg.pitch.axis === 'x');
assert('roll 读 FaceAngleZ', cfg.roll.param === 'angleZ');

console.log('\n--- errors ---');
console.log(logs.slice(-15).join('\n') || '(none)');
process.exit(0);
