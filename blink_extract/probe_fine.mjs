// 高分辨率复核小面积/弱效果控件（128x128 缩略图会把网格线、面部阴影这类细部抹掉）
import fs from 'node:fs';

const CDP = 'http://127.0.0.1:9333';
const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const sleep = ms => new Promise(r => setTimeout(r, ms));

let ws, id = 0;
const pend = new Map();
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
await ev(`(function(){const e=document.getElementById('autorotate');e.checked=false;e.dispatchEvent(new Event('change'));})()`);
await ev(`(function(){const s=document.getElementById('modelSelect');const o=[...s.options].find(x=>x.value.includes('chr_0005_chen'))||s.options[1];if(o){s.value=o.value;s.dispatchEvent(new Event('change'));}})()`);
for (let i = 0; i < 200; i++) { if (await ev(`!!(window.__viewer&&window.__viewer.getHead&&window.__viewer.getHead())`)) break; await sleep(400); }
await sleep(1200);

// 全画幅 + 面部特写双区域取样，页面内直接比对（不回传大数组）
await ev(`
window.__mk = () => { const t=document.createElement('canvas'); t.width=700; t.height=450; return t; };
window.__g = (slot, region) => new Promise(r => requestAnimationFrame(() => {
  const c = document.querySelector('canvas');
  const S = 700, H = 450;
  if (!window.__cv) { window.__cv = window.__mk(); window.__cx = window.__cv.getContext('2d',{willReadFrequently:true}); }
  if (region === 'face') {
    // 面部特写：画面中上部放大 3 倍
    window.__cx.drawImage(c, c.width*0.30, c.height*0.10, c.width*0.40, c.height*0.36, 0, 0, S, H);
  } else if (region === 'lower') {
    window.__cx.drawImage(c, 0, c.height*0.55, c.width, c.height*0.45, 0, 0, S, H);
  } else {
    window.__cx.drawImage(c, 0, 0, c.width, c.height, 0, 0, S, H);
  }
  window['__s'+slot] = window.__cx.getImageData(0,0,S,H).data;
  r(1);
}));
window.__probe = async (src, ms, region) => {
  await window.__g('A', region);
  (new Function(src))();
  await new Promise(r => setTimeout(r, ms || 320));
  await window.__g('B', region);
  const a = window.__sA, b = window.__sB;
  let sum=0,mx=0,n=0,ch=0;
  for (let i=0;i<a.length;i+=4){
    const d = Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2]);
    sum+=d; if(d>mx)mx=d; n++; if(d>12)ch++;
  }
  return { avg:+(sum/n).toFixed(2), max:mx, pct:+(100*ch/n).toFixed(2) };
};
1`);

const TOGGLE = id => `(function(){const e=document.getElementById('${id}');e.checked=!e.checked;e.dispatchEvent(new Event('change'));})()`;
const SLIDER = (id, v) => `(function(){const e=document.getElementById('${id}');e.disabled=false;e.value='${v}';e.dispatchEvent(new Event('input'));})()`;
const EXTRA_ON  = `(function(){const e=document.getElementById('extraLights');e.checked=true;e.dispatchEvent(new Event('change'));})()`;
const EXTRA_OFF = `(function(){const e=document.getElementById('extraLights');e.checked=false;e.dispatchEvent(new Event('change'));})()`;

async function run(cases, title) {
  console.log('\n=== ' + title + ' ===');
  for (const [name, doIt, undo, region] of cases) {
    let r;
    try { r = await ev(`window.__probe(${JSON.stringify(doIt)}, 340, ${JSON.stringify(region || 'full')})`); }
    catch (e) { console.log(`  ${name.padEnd(26)} ERROR`); continue; }
    const live = r.pct > 0.02 && r.max > 12;
    console.log(`  ${live ? '有效' : '无效'}  ${name.padEnd(26)} [${region || 'full'}] avg=${String(r.avg).padStart(6)} max=${String(r.max).padStart(4)} 变化像素=${r.pct}%`);
    await ev(undo); await sleep(180);
  }
}

// 小面积控件 → 用对应区域取样
await run([
  ['showGrid 网格',       TOGGLE('showGrid'),   TOGGLE('showGrid'),   'lower'],
  ['faceShadow 面部投影',  TOGGLE('faceShadow'), TOGGLE('faceShadow'), 'face'],
  ['satLift 饱和度',      TOGGLE('satLift'),    TOGGLE('satLift'),    'face'],
  ['backI 高光',         SLIDER('backI','4'),  SLIDER('backI','0.5'), 'face'],
], '默认状态 · 区域特写');

await ev(EXTRA_ON); await sleep(400);
await run([
  ['showGrid 网格（开额外灯）',      TOGGLE('showGrid'),    TOGGLE('showGrid'),    'lower'],
  ['faceShadow 面部投影（开额外灯）', TOGGLE('faceShadow'),  TOGGLE('faceShadow'),  'face'],
  ['satLift 饱和度（开额外灯）',      TOGGLE('satLift'),     TOGGLE('satLift'),     'face'],
  ['backI 高光（开额外灯）',         SLIDER('backI','4'),   SLIDER('backI','0.5'),  'face'],
  ['keyI 主光（开额外灯）',          SLIDER('keyI','5'),    SLIDER('keyI','1.45'),  'full'],
], '打开额外灯 · 区域特写');
await ev(EXTRA_OFF);

ws.close();
