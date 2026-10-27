// 验证「眼部量程」：VTS raw 到不了 1 时（人全睁模型半睁）用滑块/标定拉满
// 用法: node verify_eye_range.mjs [模型关键字] [标签]
// 需先起：静态服务 8765、假 VTS 8011、无头 Chrome 9333
import fs from 'node:fs';

const MODEL = (process.argv[2] || 'lastrite').toLowerCase();
const TAG = process.argv[3] || 'range';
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
const form = (v) => Number(v).toFixed(3);

await new Promise(r => { ws.onopen = r; });
await call('Runtime.enable'); await call('Page.enable');
// 清掉可能残留的量程设置
await call('Page.navigate', { url: 'http://127.0.0.1:8765/viewer.html?_t=' + Date.now() });
await sleep(1200);
await ev(`localStorage.removeItem('vtsEyeRange')`);
await call('Page.navigate', { url: 'http://127.0.0.1:8765/viewer.html?_t=' + Date.now() });
await sleep(3500);

const selText = await ev(`(() => { const s=document.getElementById('modelSelect');
  const h=[...s.options].find(o=>(o.textContent||'').toLowerCase().includes(${JSON.stringify(MODEL)}));
  if(h){ s.value=h.value; s.dispatchEvent(new Event('change')); } return h ? h.textContent : 'not-found'; })()`);
console.log('select:', selText);
await sleep(1500);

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

// UI 元素是否存在
console.log('ui:', await ev(`JSON.stringify({
  eyeMax: !!document.getElementById('eyeMax'),
  eyeMin: !!document.getElementById('eyeMin'),
  calOpen: !!document.getElementById('eyeCalOpen'),
  calClose: !!document.getElementById('eyeCalClose'),
  calReset: !!document.getElementById('eyeCalReset'),
  raw: (document.getElementById('eyeRawTxt')||{}).textContent
})`));

await setFake('yaw=0&pitch=0&roll=0&eyeL=1&eyeR=1&blink=0');

// 起 binding（端口 8011）+ 面部特写
console.log('init:', await ev(`(() => {
  const v = window.__viewer;
  const b = window.VTSBinding.create({ vts: { port: 8011, pollMs: 33 }, debug: false });
  b.init(v); b.setFace(window.__face);
  window.__vtsTest = b; window.__viewer.setVtsBinding(b);
  b.connectVTS(null, { onState: s => {} });
  document.getElementById('autoBlink').checked = false;
  document.getElementById('autoBlink').dispatchEvent(new Event('change'));
  return 'ok';
})()`));
for (let i = 0; i < 60; i++) {
  const s = await ev(`JSON.stringify({authed: window.__vtsTest._authed, seen: window.__vtsTest.eyeSeen})`);
  if (JSON.parse(s).authed && JSON.parse(s).seen) { console.log('connected+eyes:', s); break; }
  await sleep(300);
}
await ev(`(() => { const v=window.__viewer, T=v.THREE, root=v.getCurrent();
  const m=new Map(); root.traverse(o=>{ if(o.isBone) m.set(o.name,o); });
  const l=m.get('eyeLfJoint')||m.get('eyeLf03Joint'), r=m.get('eyeRtJoint')||m.get('eyeRt03Joint');
  const c=l.getWorldPosition(new T.Vector3()).add(r.getWorldPosition(new T.Vector3())).multiplyScalar(0.5);
  v.camera.position.set(c.x, c.y+0.002, c.z+0.20);
  v.camera.near=0.001; v.camera.far=100; v.camera.updateProjectionMatrix();
  v.camera.lookAt(c); v.camera.updateMatrixWorld(true);
  v.controls.target.copy(c); v.controls.update(); })()`);
await sleep(400);

const state = async () => JSON.parse(await ev(`JSON.stringify({
  raw: window.__vtsTest.eyeRaw, close: window.__vtsTest.eyeClose,
  openMin: window.__vtsTest.cfg.eyes.openMin, openMax: window.__vtsTest.cfg.eyes.openMax,
  uiMax: document.getElementById('eyeMax').value, uiMin: document.getElementById('eyeMin').value,
  uiMaxTxt: document.getElementById('eyeMaxVal').textContent,
  rawTxt: (document.getElementById('eyeRawTxt')||{}).textContent
})`));

// ---- 1. 复现问题：VTS raw 上限只有 0.5（人全睁），量程仍是 0..1 → close≈0.5 半睁
await setFake('eyeL=0.5&eyeR=0.5&blink=0'); await sleep(1000);
const A = await state();
console.log('[1] raw=0.5 全睁 · 量程 0..1  →', JSON.stringify(A));
await shot('half_default');

// ---- 2. 拖滑块把「睁眼满值」压到 0.50 → close≈0 全睁
await ev(`(() => { const e=document.getElementById('eyeMax'); e.value='0.50'; e.dispatchEvent(new Event('input')); })()`);
await sleep(700);
const B = await state();
console.log('[2] 滑块 eyeMax=0.50        →', JSON.stringify(B));
await shot('open_after_slider');

// ---- 3. 重置量程 → 回到半睁（确认滑块双向生效）
await ev(`document.getElementById('eyeCalReset').click()`);
await sleep(700);
const C = await state();
console.log('[3] 重置量程 1.00/0.00      →', JSON.stringify(C));

// ---- 4. 标定全睁：保持 raw=0.5 约 2s 后点按钮
await sleep(1600);
await ev(`document.getElementById('eyeCalOpen').click()`);
await sleep(700);
const D = await state();
console.log('[4] 标定全睁                →', JSON.stringify(D),
  '| blinkStatus:', await ev(`(document.getElementById('blinkStatus')||{}).textContent`));
await shot('open_after_cal');

// ---- 5. 闭眼仍要能全闭（raw=0）
await setFake('eyeL=0&eyeR=0'); await sleep(800);
const E = await state();
console.log('[5] 标定后闭眼 raw=0        →', JSON.stringify(E));
await shot('closed_after_cal');

// ---- 6. 半闭（raw=0.25，标定后应≈半闭）
await setFake('eyeL=0.25&eyeR=0.25'); await sleep(800);
const F = await state();
console.log('[6] raw=0.25（标定后）      →', JSON.stringify(F));

// ---- 7. 标定全闭（raw=0 持续后点）
await sleep(1600);
await ev(`document.getElementById('eyeCalClose').click()`);
await sleep(600);
const G = await state();
console.log('[7] 标定全闭                →', JSON.stringify(G),
  '| blinkStatus:', await ev(`(document.getElementById('blinkStatus')||{}).textContent`));

// ---- 8. localStorage 持久化
await ev(`document.getElementById('eyeMax').value='0.62'; document.getElementById('eyeMax').dispatchEvent(new Event('input'));`);
await sleep(300);
console.log('[8] localStorage:', await ev(`localStorage.getItem('vtsEyeRange')`));

console.log('errors:', logs.join(' | ') || '(none)');

// 汇总判定
const ok = (c, msg) => console.log((c ? 'PASS ' : 'FAIL ') + msg);
ok(A.close.l > 0.35 && A.close.l < 0.65, '复现半睁：默认量程下 raw=0.5 → close≈0.5');
ok(B.close.l < 0.05 && B.close.r < 0.05, '拖满值后全睁：close≈0');
ok(C.close.l > 0.35, '重置量程后回到半睁');
ok(D.openMax > 0.4 && D.openMax < 0.65, '标定全睁：openMax≈raw 峰值');
ok(E.close.l > 0.9, '标定后闭眼仍能全闭');
ok(F.close.l > 0.15 && F.close.l < 0.85, '标定后中间值仍有半闭过渡');
ok(D.uiMax === form(D.openMax) || Math.abs(+D.uiMax - D.openMax) < 0.011, '滑块与 openMax 同步');
process.exit(0);
