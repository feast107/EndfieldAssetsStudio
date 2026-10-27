// 验证 VTS 眼部参数 → face_morph 眨眼
// 用法: node verify_eyes.mjs [模型关键字] [标签]
// 需先起：静态服务 8765、假 VTS 8011、无头 Chrome 9333
import fs from 'node:fs';

const MODEL = (process.argv[2] || 'lastrite').toLowerCase();
const TAG = process.argv[3] || MODEL;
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
  console.log('wrote shots/' + TAG + '_' + name + '.png');
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const setFake = async (q) => (await (await fetch(FAKE + '/set?' + q)).json());

await new Promise(r => { ws.onopen = r; });
await call('Runtime.enable'); await call('Page.enable');
await call('Page.navigate', { url: 'http://127.0.0.1:8765/viewer.html?_t=' + Date.now() });
await sleep(1200);
// 清掉上一次测试可能残留的眼部量程，保证基准是 0..1
await ev(`try { localStorage.removeItem('vtsEyeRange') } catch (e) {}`);
await call('Page.reload');
await sleep(3500);

const selText = await ev(`(() => { const s=document.getElementById('modelSelect');
  const h=[...s.options].find(o=>(o.textContent||'').toLowerCase().includes(${JSON.stringify(MODEL)}));
  if(h){ s.value=h.value; s.dispatchEvent(new Event('change')); } return h ? h.textContent : 'not-found'; })()`);
console.log('select:', selText);
await sleep(1500);   // 让状态先变成「加载中」，否则会读到上一个模型残留的面部状态

// 等到「已加载」且面部层就绪
for (let i = 0; i < 120; i++) {
  const s = await ev(`JSON.stringify({ st: (document.getElementById('status')||{}).textContent||'',
    bs: (document.getElementById('blinkStatus')||{}).textContent||'',
    bones: window.__face ? window.__face.bones.filter(Boolean).length : 0 })`);
  const j = JSON.parse(s);
  if (/已加载/.test(j.st) && /面部：/.test(j.bs) && !/加载中/.test(j.bs) && j.bones > 0) {
    console.log('blinkStatus:', j.bs, '| bones:', j.bones);
    break;
  }
  if (i === 119) console.log('TIMEOUT', s);
  await sleep(1000);
}

// 复位假 VTS 状态
await setFake('yaw=0&pitch=0&roll=0&eyeL=1&eyeR=1&blink=0');

// 起 binding（端口指到 8011）
const initRet = await ev(`(() => {
  const v = window.__viewer;
  const b = window.VTSBinding.create({ vts: { port: 8011, pollMs: 33 }, debug: false });
  b.init(v);
  b.setFace(window.__face);
  window.__vtsTest = b;
  window.__viewer.setVtsBinding(b);
  window.__vtsStates = [];
  b.connectVTS(null, { onState: s => window.__vtsStates.push(s) });
  return 'ok ' + (b.face ? 'face' : 'noface');
})()`);
console.log('init:', initRet);

for (let i = 0; i < 60; i++) {
  const s = await ev(`JSON.stringify({authed: window.__vtsTest._authed, seen: window.__vtsTest.eyeSeen, mode: window.__vtsTest._mode})`);
  const j = JSON.parse(s);
  if (j.authed && j.seen) { console.log('connected+eyes:', s); break; }
  if (i === 59) console.log('TIMEOUT state:', s);
  await sleep(300);
}
console.log('states:', await ev(`JSON.stringify(window.__vtsStates)`));

// 头部无回归：转 20° 后 yaw 应为 20*π/180 ≈ 0.349
await setFake('yaw=20&pitch=0');
await sleep(1200);
console.log('head yaw(rad):', await ev(`JSON.stringify(window.__vtsTest.smoothed)`));
await setFake('yaw=0&pitch=0');

// 面部特写
await ev(`(() => { const v=window.__viewer, T=v.THREE, root=v.getCurrent();
  document.getElementById('autoBlink').checked=false; document.getElementById('autoBlink').dispatchEvent(new Event('change'));
  const m=new Map(); root.traverse(o=>{ if(o.isBone) m.set(o.name,o); });
  const l=m.get('eyeLfJoint')||m.get('eyeLf03Joint'), r=m.get('eyeRtJoint')||m.get('eyeRt03Joint');
  const c=l.getWorldPosition(new T.Vector3()).add(r.getWorldPosition(new T.Vector3())).multiplyScalar(0.5);
  v.camera.position.set(c.x, c.y+0.002, c.z+0.20);
  v.camera.near=0.001; v.camera.far=100; v.camera.updateProjectionMatrix();
  v.camera.lookAt(c); v.camera.updateMatrixWorld(true);
  v.controls.target.copy(c); v.controls.update(); })()`);
await sleep(400);

// 1) 睁眼
await setFake('eyeL=1&eyeR=1&blink=0'); await sleep(700);
console.log('open:', await ev(`JSON.stringify(window.__vtsTest.eyeClose)`));
await shot('eyes_open');

// 2) 左眼闭（wink）
await setFake('eyeL=0&eyeR=1'); await sleep(700);
console.log('winkL:', await ev(`JSON.stringify(window.__vtsTest.eyeClose)`));
await shot('eyes_winkL');

// 3) 双眼闭
await setFake('eyeL=0&eyeR=0'); await sleep(700);
console.log('closed:', await ev(`JSON.stringify(window.__vtsTest.eyeClose)`));
await shot('eyes_closed');

// 4) 半闭
await setFake('eyeL=0.5&eyeR=0.5'); await sleep(700);
console.log('half:', await ev(`JSON.stringify(window.__vtsTest.eyeClose)`));
await shot('eyes_half');

// 5) 自动眨波（4s 周期）采样 9s，看闭眼量是否跟着起落
await setFake('eyeL=1&eyeR=1&blink=1');
const series = await ev(`(async () => {
  const out = []; const t0 = performance.now();
  while (performance.now() - t0 < 9000) {
    out.push(+window.__vtsTest.eyeClose.l.toFixed(3));
    await new Promise(r => setTimeout(r, 50));
  }
  return out;
})()`);
const peaks = [];
let wasDown = false;
for (let i = 0; i < series.length; i++) {
  const v = series[i];
  if (v > 0.6 && !wasDown) { peaks.push((i * 0.05).toFixed(2)); wasDown = true; }
  if (v < 0.1) wasDown = false;
}
console.log('blink series: n=' + series.length + ' max=' + Math.max(...series).toFixed(2) +
  ' min=' + Math.min(...series).toFixed(2) + ' peaks@' + JSON.stringify(peaks));

// 6) 关掉「VTS 眨眼」→ 控制权交还自动眨眼
await setFake('eyeL=1&eyeR=1&blink=0'); await sleep(500);
const back = await ev(`(() => {
  const c = document.getElementById('vtsEyes'); c.checked = false; c.dispatchEvent(new Event('change'));
  const f = window.__face;
  return JSON.stringify({ override: f.eyeOverride, enabled: window.__vtsTest.cfg.eyes.enabled });
})()`);
console.log('after disable vtsEyes:', back);
await ev(`(() => { const c=document.getElementById('autoBlink'); c.checked=true; c.dispatchEvent(new Event('change')); })()`);
const autoAgain = await ev(`(() => {
  const f = window.__face; let blinks = 0, was = false;
  for (let i = 0; i < 720; i++) { f.update(1/60); if (f.blinking && !was) blinks++; was = f.blinking; }
  return JSON.stringify({ override: f.eyeOverride, blinksIn12s: blinks });
})()`);
console.log('auto blink restored:', autoAgain);

console.log('--- errors ---');
console.log(logs.slice(-15).join('\n') || '(none)');
process.exit(0);
