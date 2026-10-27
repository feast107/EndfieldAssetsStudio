// 验证 5 个 NPC 模型能在 viewer 中通过下拉框加载（bones>0、无报错、无 404）
// 需先起：静态服务 8765、无头 Chrome 9333
import fs from 'node:fs';

const TARGETS = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ['npc_deathgirl', 'npc_adaxier', 'npc_endminfunmasked', 'npc_endminmunmasked', 'npc_mon3ter'];
const TAG = process.argv.slice(2).length ? 'cmp' : 'npc';

const list = await (await fetch('http://127.0.0.1:9333/json/list')).json();
const page = list.find(t => t.type === 'page');
if (!page) { console.log('NO_PAGE'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map(); const consoleErrs = []; const netErrs = [];
ws.onmessage = e => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.exceptionThrown') consoleErrs.push('EXC: ' + (m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text));
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrs.push('ERR: ' + (m.params.args || []).map(a => a.value ?? a.description).join(' '));
  if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) netErrs.push(m.params.response.status + ' ' + m.params.response.url);
  if (m.method === 'Network.loadingFailed') netErrs.push('FAILED ' + (m.params.errorText || '') + ' ' + (m.params.requestId || ''));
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
await call('Runtime.enable'); await call('Page.enable'); await call('Network.enable');
await call('Page.bringToFront');
await call('Page.navigate', { url: 'http://127.0.0.1:8765/viewer.html?_t=' + Date.now() });
await sleep(3500);

// 确认下拉框里真的出现了这 5 个 NPC
const opts = await ev(`(() => { const s=document.getElementById('modelSelect');
  return [...s.options].map(o=>o.textContent); })()`);
console.log('dropdown total options:', opts.length);
for (const t of TARGETS) {
  const hit = opts.find(o => (o || '').toLowerCase().includes(t));
  console.log(`  option present "${t}":`, !!hit, hit ? '-> ' + hit : '');
}

const results = [];
for (const target of TARGETS) {
  const before = consoleErrs.length; const nb = netErrs.length;
  const sel = await ev(`(() => { const s=document.getElementById('modelSelect');
    const h=[...s.options].find(o=>(o.textContent||'').toLowerCase().includes(${JSON.stringify(target)}));
    if(!h) return 'not-found';
    s.value=h.value; s.dispatchEvent(new Event('change')); return h.textContent; })()`);
  await sleep(600);
  let rec = { target, sel, status: '', bones: 0, tris: 0 };
  for (let i = 0; i < 90; i++) {
    const s = await ev(`JSON.stringify({
      st: (document.getElementById('status')||{}).textContent||'',
      bones: window.__face ? window.__face.bones.filter(Boolean).length : 0,
      meshes: ((window.__viewer&&window.__viewer.current) ? (()=>{let n=0;window.__viewer.current.traverse(o=>{if(o.isMesh)n++});return n;})() : 0)
    })`);
    const j = JSON.parse(s);
    rec.status = j.st; rec.bones = j.bones; rec.meshes = j.meshes;
    if (/已加载/.test(j.st) && j.bones > 0) break;
    if (i === 89) rec.status = 'TIMEOUT: ' + j.st;
    await sleep(500);
  }
  rec.newConsoleErrs = consoleErrs.slice(before);
  rec.newNetErrs = netErrs.slice(nb);
  results.push(rec);
  console.log(`\n[${target}] sel=${sel}`);
  console.log(`  status="${rec.status}" bones=${rec.bones} meshes=${rec.meshes}`);
  if (rec.newConsoleErrs.length) console.log('  consoleErrs:', rec.newConsoleErrs.slice(0, 4));
  if (rec.newNetErrs.length) console.log('  netErrs:', rec.newNetErrs.slice(0, 4));
  await shot(target);
}

console.log('\n=== SUMMARY ===');
for (const r of results) {
  const ok = /已加载/.test(r.status) && r.bones > 0 && r.newConsoleErrs.length === 0;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${r.target}  bones=${r.bones} meshes=${r.meshes}  ${r.status}`);
}
console.log('\n--- all console errors ---');
console.log(consoleErrs.length ? consoleErrs.slice(0, 20).join('\n') : '(none)');
console.log('--- all net errors ---');
console.log(netErrs.length ? [...new Set(netErrs)].slice(0, 20).join('\n') : '(none)');
