// 查清 faceShadow 到底有没有可控制的对象（isOverlay 阴影板 / preDepthMesh）
const CDP = 'http://127.0.0.1:9333';
const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws, id = 0; const pend = new Map();
function send(m, p = {}) { const i = ++id; ws.send(JSON.stringify({ id: i, method: m, params: p })); return new Promise(r => pend.set(i, r)); }
const tabs = await (await fetch(CDP + '/json/list')).json();
ws = new WebSocket((tabs.find(x => x.type === 'page') || tabs[0]).webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
ws.addEventListener('message', d => { const m = JSON.parse(d.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
await send('Page.enable'); await send('Runtime.enable');
async function ev(e) {
  const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
  return r.result?.result?.value;
}

await send('Page.navigate', { url: BASE + '/viewer.html' });
for (let i = 0; i < 100; i++) { if (await ev('!!window.__viewer')) break; await sleep(400); }
// 等模型清单真正填充（下拉从「加载中…」变成 N 项）
for (let i = 0; i < 100; i++) {
  if (await ev(`document.getElementById('modelSelect').options.length > 5`)) break;
  await sleep(400);
}

// 遍历若干模型，统计 faceShadow 能控制的对象数量
// 注意：option.value 是索引 "0".."136"，模型名在 textContent 里
const sel = await ev(`[...document.getElementById('modelSelect').options].map(o=>o.textContent).filter(v=>/^chr_/.test(v)).slice(0,40)`);
console.log('候选模型数:', sel.length);

const targets = [];
for (const id of ['chr_0005_chen', 'chr_0002_endminm', 'chr_0006_pog', 'chr_0001_amiya', 'chr_0008_surtr', 'chr_0026_lastrite']) {
  const hit = sel.find(v => v.includes(id));
  if (hit) targets.push([id, hit]);
}
console.log('将测试:', targets.map(t => t[0]).join(', '));

for (const [id, val] of targets) {
  // 用 textContent 找到同名 option，再取它的 index value
  await ev(`(function(){const s=document.getElementById('modelSelect');
    const o=[...s.options].find(x=>x.textContent===${JSON.stringify(id)});
    if(o){s.value=o.value;s.dispatchEvent(new Event('change'));}})()`);
  let ready = false;
  for (let i = 0; i < 60; i++) { if (await ev(`!!(window.__viewer&&window.__viewer.getHead&&window.__viewer.getHead())`)) { ready = true; break; } await sleep(300); }
  if (!ready) { console.log(`  ${id}: 未就绪`); continue; }
  await sleep(500);
  const r = await ev(`(() => {
    const cur = window.__viewer.getCurrent();
    if (!cur) return null;
    let overlay = 0, pre = 0, meshes = 0;
    cur.traverse(o => {
      if (!o.isMesh) return;
      meshes++;
      if (o.userData.isOverlay) overlay++;
      if (o.userData.preDepthMesh) pre++;
    });
    return { meshes, overlay, pre };
  })()`);
  console.log(`  ${id.padEnd(20)} meshes=${String(r.meshes).padStart(3)}  isOverlay=${r.overlay}  preDepthMesh=${r.pre}`);
}

ws.close();
