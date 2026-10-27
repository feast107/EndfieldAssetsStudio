// 验证「正交相机切换」开关：默认透视、勾选后变正交、渲染管线跟随、无 JS 报错
// 需先起：静态服务 8765、假 VTS 8011、无头 Chrome 9333
import fs from 'node:fs';

const MODEL = (process.argv[2] || 'lastrite').toLowerCase();
const TAG = process.argv[3] || 'ortho';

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

// 取当前激活相机的类型 + 一些投影参数
const camInfo = () => ev(`(() => {
  const c = window.__viewer.camera;
  return JSON.stringify({
    type: c.isOrthographicCamera ? 'ortho' : (c.isPerspectiveCamera ? 'persp' : 'unknown'),
    orthoChecked: document.getElementById('orthoCam').checked,
    fov: c.isPerspectiveCamera ? c.fov : null,
    left: c.isOrthographicCamera ? +c.left.toFixed(4) : null,
    right: c.isOrthographicCamera ? +c.right.toFixed(4) : null,
    top: c.isOrthographicCamera ? +c.top.toFixed(4) : null,
    bottom: c.isOrthographicCamera ? +c.bottom.toFixed(4) : null,
    zoom: +c.zoom.toFixed(3),
    controlsObjIsOrtho: window.__viewer.controls.object.isOrthographicCamera || false
  });
})()`);

const toggleOrtho = (on) => ev(`(() => {
  const el = document.getElementById('orthoCam');
  el.checked = ${on ? 'true' : 'false'};
  el.dispatchEvent(new Event('change'));
  return 'ok';
})()`);

console.log('\n=== A. 默认（应透视）===');
console.log('  ', await camInfo());
await shot('persp');

console.log('\n=== B. 切正交 ===');
await toggleOrtho(true);
await sleep(500);
const b = JSON.parse(await camInfo());
console.log('  ', b);
await shot('ortho');

console.log('\n=== C. 旋转一点后正交框应稳定（尺寸不随距离大幅变化）===');
await ev(`(() => { window.__viewer.controls.autoRotate = false; window.__viewer.controls.target.set(0,1,0);
  const c = window.__viewer.camera; c.position.set(2.4, 1.4, 3.0); c.lookAt(0,1,0); return 'ok'; })()`);
await sleep(400);
console.log('  after move:', await camInfo());

console.log('\n=== D. 切回透视 ===');
await toggleOrtho(false);
await sleep(500);
console.log('  ', await camInfo());
await shot('back_persp');

console.log('\n=== E. 持久化检查（重载后应保持正交）===');
await toggleOrtho(true);
await sleep(200);
await call('Page.navigate', { url: 'http://127.0.0.1:8765/viewer.html?_t=' + Date.now() });
await sleep(3500);
const sel2 = await ev(`(() => { const s=document.getElementById('modelSelect');
  const h=[...s.options].find(o=>(o.textContent||'').toLowerCase().includes(${JSON.stringify(MODEL)}));
  if(h){ s.value=h.value; s.dispatchEvent(new Event('change')); } return h ? h.textContent : 'not-found'; })()`);
console.log('reload select:', sel2);
await sleep(1500);
for (let i = 0; i < 120; i++) {
  const s = await ev(`JSON.stringify({ st: (document.getElementById('status')||{}).textContent||'',
    bones: window.__face ? window.__face.bones.filter(Boolean).length : 0 })`);
  const j = JSON.parse(s);
  if (/已加载/.test(j.st) && j.bones > 0) break;
  await sleep(1000);
}
console.log('  after reload:', await camInfo());

console.log('\n--- console errors / exceptions ---');
console.log(logs.length ? logs.join('\n') : '(none)');
await ws.close();
process.exit(logs.some(l => l.startsWith('EXC') || l.startsWith('ERR')) ? 2 : 0);
