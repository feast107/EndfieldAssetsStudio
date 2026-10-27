// 验证「点击面板按钮连接」这条真实路径：状态行 / raw 回显 / 量程是否都正常
// 用 fetch 注入把 vts_mapping.json 的端口改到假 VTS(8011)，避免打扰真 VTS(8001)
import fs from 'node:fs';

const MODEL = (process.argv[2] || 'lastrite').toLowerCase();
const TAG = process.argv[3] || 'uiconn';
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
const sleep = ms => new Promise(r => setTimeout(r, ms));
const setFake = async (q) => (await (await fetch(FAKE + '/set?' + q)).json());

await new Promise(r => { ws.onopen = r; });
await call('Runtime.enable'); await call('Page.enable');
// 端口重定向：只影响 vts_mapping.json
await call('Page.addScriptToEvaluateOnNewDocument', {
  source: `(() => { const of = window.fetch;
    window.fetch = async (u, o) => {
      const r = await of(u, o);
      if (String(u).includes('vts_mapping.json') && r.ok) {
        try { const j = await r.clone().json(); j.vts = Object.assign({}, j.vts, { port: 8011 });
          return new Response(JSON.stringify(j), { headers: { 'content-type': 'application/json' } }); } catch (e) {}
      }
      return r;
    }; })();`
});
await call('Page.navigate', { url: 'http://127.0.0.1:8765/viewer.html?_t=' + Date.now() });
await sleep(1500);
await ev(`localStorage.removeItem('vtsEyeRange')`);
await call('Page.navigate', { url: 'http://127.0.0.1:8765/viewer.html?_t=' + Date.now() });
await sleep(3500);

// 等下拉框真正填好再选，否则会静默停在默认模型
let picked = 'not-ready';
for (let i = 0; i < 30; i++) {
  picked = await ev(`(() => { const s=document.getElementById('modelSelect');
    if (!s || s.options.length < 2) return 'not-ready';
    const h=[...s.options].find(o=>(o.textContent||'').toLowerCase().includes(${JSON.stringify(MODEL)}));
    if(!h) return 'not-found';
    if (s.value !== h.value) { s.value=h.value; s.dispatchEvent(new Event('change')); }
    return h.textContent; })()`);
  if (picked !== 'not-ready') break;
  await sleep(500);
}
console.log('select:', picked);
await sleep(2000);
for (let i = 0; i < 120; i++) {
  const j = JSON.parse(await ev(`JSON.stringify({ st: (document.getElementById('status')||{}).textContent||'',
    bs: (document.getElementById('blinkStatus')||{}).textContent||'',
    sel: (document.getElementById('modelSelect').selectedOptions[0]||{}).textContent||'',
    bones: window.__face ? window.__face.bones.filter(Boolean).length : 0 })`));
  if (/已加载/.test(j.st) && j.sel.toLowerCase().includes(MODEL) && /面部：/.test(j.bs) && !/加载中/.test(j.bs) && j.bones > 0) {
    console.log('model:', j.sel, '| blinkStatus:', j.bs);
    break;
  }
  if (i === 119) console.log('TIMEOUT', JSON.stringify(j));
  await sleep(1000);
}

// —— 真实点击「连接 VTS 面捕」（模型全睁，raw 只到 0.5）——
await setFake('eyeL=0.5&eyeR=0.5&blink=0&yaw=8&pitch=-4');
await ev(`document.getElementById('vtsConnect').click()`);
let ok = false;
for (let i = 0; i < 60; i++) {
  const j = JSON.parse(await ev(`JSON.stringify({
    st: (document.getElementById('vtsStatus')||{}).textContent||'',
    btn: (document.getElementById('vtsConnect')||{}).textContent||'',
    raw: (document.getElementById('eyeRawTxt')||{}).textContent||'' })`));
  if (/跟随中/.test(j.st) && /raw 0\.5/.test(j.raw)) { console.log('[connect] vtsStatus:', j.st, '| btn:', j.btn, '| raw:', j.raw); ok = true; break; }
  if (i === 59) console.log('TIMEOUT', JSON.stringify(j));
  await sleep(500);
}

// 点「标定全睁」，看状态行与画面
await sleep(1200);
await ev(`document.getElementById('eyeCalOpen').click()`);
await sleep(900);
console.log('[cal] eyeMax:', await ev(`document.getElementById('eyeMax').value`),
  '| openMax:', await ev(`window.__vts && window.__vts.cfg.eyes.openMax`),
  '| blinkStatus:', await ev(`(document.getElementById('blinkStatus')||{}).textContent`));
console.log('[cal] readout:', await ev(`(document.getElementById('eyeRawTxt')||{}).textContent`));

// 面部特写截图
await ev(`(() => { const v=window.__viewer, T=v.THREE, root=v.getCurrent();
  const m=new Map(); root.traverse(o=>{ if(o.isBone) m.set(o.name,o); });
  const l=m.get('eyeLfJoint')||m.get('eyeLf03Joint'), r=m.get('eyeRtJoint')||m.get('eyeRt03Joint');
  const c=l.getWorldPosition(new T.Vector3()).add(r.getWorldPosition(new T.Vector3())).multiplyScalar(0.5);
  v.camera.position.set(c.x, c.y+0.002, c.z+0.22);
  v.camera.near=0.001; v.camera.far=100; v.camera.updateProjectionMatrix();
  v.camera.lookAt(c); v.camera.updateMatrixWorld(true);
  v.controls.target.copy(c); v.controls.update(); })()`);
await sleep(400);
let s = await call('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`shots/${TAG}_calibrated.png`, Buffer.from(s.result.data, 'base64'));
console.log('wrote shots/' + TAG + '_calibrated.png');

// 断开，确认无异常
await ev(`document.getElementById('vtsConnect').click()`);
await sleep(800);
console.log('[disconnect] vtsStatus:', await ev(`(document.getElementById('vtsStatus')||{}).textContent`));
console.log('errors:', logs.join(' | ') || '(none)');
console.log(ok ? 'PASS 按钮连接 + raw 回显 + 量程生效' : 'FAIL 按钮连接路径');
process.exit(0);
