// 验证 VTS 身体微动：头部 yaw（左右转头）→ 整个模型根水平微移，幅度/方向可调
// 用法: node verify_body_sway.mjs [模型关键字]
// 需先起：静态服务 8765、假 VTS 8011、无头 Chrome 9333
import fs from 'node:fs';

const MODEL = (process.argv[2] || 'lastrite').toLowerCase();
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
  fs.writeFileSync(`shots/body_${name}.png`, Buffer.from(s.result.data, 'base64'));
  console.log('  wrote shots/body_' + name + '.png');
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

console.log('init:', await ev(`(() => {
  const v = window.__viewer;
  const b = window.VTSBinding.create({ vts: { port: 8011, pollMs: 30 } });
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

// 读数：模型根 x、静止位 x、当前微移量、yaw 平滑值
const probe = () => ev(`(() => {
  const b = window.__vtsTest;
  return JSON.stringify({
    yawSm: +(b.smoothed.y).toFixed(4),
    swayX: +(b.bodySwayX).toFixed(4),
    restX: +(b.modelRestPos ? b.modelRestPos.x : NaN).toFixed(4),
    rootX: +(b.modelRoot.position.x).toFixed(4)
  });
})()`);

const setSway = (o) => ev(`(() => { window.__vtsTest.setBodySway(${JSON.stringify(o)}); return 'ok'; })()`);

await setFake('yaw=0'); await sleep(1000);
console.log('\n=== A. 中立（yaw=0）=== 期望 swayX≈0, rootX≈restX');
console.log('  ', await probe());
await shot('neutral');

console.log('\n=== B. yaw=+25（向右转头）=== 期望 swayX>0, rootX=restX+swayX');
await setFake('yaw=25'); await sleep(1000);
const bp = JSON.parse(await probe());
console.log('  ', JSON.stringify(bp));
await shot('yaw_pos');

console.log('\n=== C. yaw=-25（向左转头）=== 期望 swayX<0（与 B 反号）');
await setFake('yaw=-25'); await sleep(1000);
const bn = JSON.parse(await probe());
console.log('  ', JSON.stringify(bn));
await shot('yaw_neg');

console.log('\n=== D. 幅度拉到 0.12（yaw=+25）=== 期望 |swayX| 明显变大');
await setFake('yaw=25'); await setSway({ range: 0.12 }); await sleep(1000);
const br = JSON.parse(await probe());
console.log('  ', JSON.stringify(br));

console.log('\n=== E. 反向（yaw=+25, invert=true）=== 期望 swayX<0');
await setFake('yaw=25'); await setSway({ range: 0.04, invert: true }); await sleep(1000);
const bi = JSON.parse(await probe());
console.log('  ', JSON.stringify(bi));
await setSway({ range: 0.04, invert: false });

console.log('\n=== F. 关闭身体微动 === 期望 swayX→0, rootX→restX');
await setFake('yaw=25'); await setSway({ enabled: false }); await sleep(1000);
const bf = JSON.parse(await probe());
console.log('  ', JSON.stringify(bf));
await setSway({ enabled: true });

console.log('\n=== G. 回到中立，确认回中 ===');
await setFake('yaw=0'); await sleep(1000);
const bz = JSON.parse(await probe());
console.log('  ', JSON.stringify(bz));
await shot('recentered');

console.log('\n=== 静态断言 ===');
const assert = (name, ok, extra) => console.log((ok ? '  OK   ' : '  FAIL ') + name + (extra ? '  ' + extra : ''));
assert('B 向右转头 → 身体右移 (swayX>0)', bp.swayX > 0.005, 'swayX=' + bp.swayX);
assert('C 向左转头 → 身体左移 (swayX<0)', bn.swayX < -0.005, 'swayX=' + bn.swayX);
assert('B/C 方向相反', Math.sign(bp.swayX) === -Math.sign(bn.swayX));
assert('D 幅度变大 → |swayX| 比 B 大', Math.abs(br.swayX) > Math.abs(bp.swayX) + 0.02, '|D|=' + Math.abs(br.swayX).toFixed(4) + ' |B|=' + Math.abs(bp.swayX).toFixed(4));
assert('E 反向 → swayX<0（与 B 反）', bi.swayX < -0.005, 'swayX=' + bi.swayX);
assert('F 关闭 → 回中 (|swayX|<0.002)', Math.abs(bf.swayX) < 0.002, 'swayX=' + bf.swayX);
assert('F 关闭 → rootX≈restX', Math.abs(bf.rootX - bf.restX) < 0.002, 'Δ=' + (bf.rootX - bf.restX).toFixed(4));
assert('G 中立回中 |swayX|<0.002', Math.abs(bz.swayX) < 0.002, 'swayX=' + bz.swayX);
// 模型根 x 始终等于 rest + sway（逻辑一致性）
assert('rootX 始终 = restX + swayX', Math.abs((bp.rootX - bp.restX) - bp.swayX) < 1e-3, 'Δ=' + ((bp.rootX-bp.restX)-bp.swayX).toFixed(5));

console.log('\n--- errors ---');
console.log(logs.slice(-15).join('\n') || '(none)');
process.exit(0);
