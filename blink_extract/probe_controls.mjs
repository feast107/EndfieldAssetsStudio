// 逐一切换面板控件，实测画面像素是否真的变化 → 判定哪些是无效配置
// 依赖：无头 Chrome 已在 9333 开调试端口；静态服务在 8765（可用 BASE 覆盖）
import fs from 'node:fs';

const CDP = 'http://127.0.0.1:9333';
const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const URL = BASE + '/viewer.html';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const getJSON = async (u) => JSON.parse(await (await fetch(u)).text());

let ws, id = 0;
const pend = new Map();
function send(method, params = {}) {
  const m = ++id;
  ws.send(JSON.stringify({ id: m, method, params }));
  return new Promise(res => pend.set(m, res));
}

const tabs = await getJSON(CDP + '/json/list');
const tab = tabs.find(x => x.type === 'page') || tabs[0];
ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
ws.addEventListener('message', d => {
  const m = JSON.parse(d.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
});
await send('Page.enable');
await send('Runtime.enable');
console.log('attach:', tab.url);

async function ev(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
  return r.result?.result?.value;
}

await send('Page.navigate', { url: URL });
for (let i = 0; i < 100; i++) { if (await ev('!!window.__viewer')) break; await sleep(400); }
await ev(`document.getElementById('autorotate').checked=false; document.getElementById('autorotate').dispatchEvent(new Event('change'));1`);
await ev(`(async()=>{const s=document.getElementById('modelSelect');
  const o=[...s.options].find(x=>x.value.includes('chr_0005_chen'))||s.options[1];
  if(o){s.value=o.value;s.dispatchEvent(new Event('change'));}return 1})()`);
for (let i = 0; i < 200; i++) {
  if (await ev(`!!(window.__viewer && window.__viewer.getHead && window.__viewer.getHead())`)) break;
  await sleep(400);
}
await sleep(1200);
console.log('model ready\n');

// 页面内探针：rAF 内抓取 WebGL canvas 缩略图（后注册的 rAF 回调在 viewer 渲染之后执行，能读到当帧内容）
await ev(`
window.__grab = () => new Promise(r => requestAnimationFrame(() => {
  const c = document.querySelector('canvas');
  const S = 128;
  const t = document.createElement('canvas'); t.width = S; t.height = S;
  const x = t.getContext('2d', { willReadFrequently: true });
  x.drawImage(c, 0, 0, S, S);
  r(Array.from(x.getImageData(0, 0, S, S).data));
}));
window.__probe = async (src, ms) => {
  const a = await window.__grab();
  (new Function(src))();
  await new Promise(r => setTimeout(r, ms || 260));
  const b = await window.__grab();
  let sum = 0, mx = 0, n = 0, changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.abs(a[i] - b[i]) + Math.abs(a[i+1] - b[i+1]) + Math.abs(a[i+2] - b[i+2]);
    sum += d; if (d > mx) mx = d; n++; if (d > 12) changed++;
  }
  return { avg: +(sum / n).toFixed(2), max: mx, pctChanged: +(100 * changed / n).toFixed(1) };
};
1`);

// 全部包 IIFE：undo 会被直接 eval 到全局作用域，不包会污染出重复声明
const TOGGLE = id => `(function(){const e=document.getElementById('${id}');e.checked=!e.checked;e.dispatchEvent(new Event('change'));})()`;
const SLIDER = (id, v) => `(function(){const e=document.getElementById('${id}');e.disabled=false;e.value='${v}';e.dispatchEvent(new Event('input'));})()`;

// [名称, 操作, 恢复]
const CASES = [
  ['toon（卡通着色）',        TOGGLE('toon'),            TOGGLE('toon')],
  ['outline（描边）',         TOGGLE('outline'),         TOGGLE('outline')],
  ['rim（边缘光开关）',        TOGGLE('rim'),             TOGGLE('rim')],
  ['rimStrength 边缘光强度',   SLIDER('rimStrength','3'), SLIDER('rimStrength','1.15')],
  ['keyI 主光',              SLIDER('keyI','5'),        SLIDER('keyI','1.45')],
  ['fillI 补光',             SLIDER('fillI','3'),       SLIDER('fillI','0.55')],
  ['ambI 亮度',              SLIDER('ambI','3'),        SLIDER('ambI','2')],
  ['backI 高光',             SLIDER('backI','4'),       SLIDER('backI','0.5')],
  ['tintI 阴影浓度',          SLIDER('tintI','1'),       SLIDER('tintI','0.5')],
  ['satLift 饱和度',          TOGGLE('satLift'),         TOGGLE('satLift')],
  ['faceShadow 面部投影',     TOGGLE('faceShadow'),      TOGGLE('faceShadow')],
  ['lightFollow 光随相机',    TOGGLE('lightFollow'),     TOGGLE('lightFollow')],
  ['bloom（辉光开关）',       TOGGLE('bloom'),           TOGGLE('bloom')],
  ['bloomStrength 辉光强度',  SLIDER('bloomStrength','1'), SLIDER('bloomStrength','0.15')],
  ['vignette 暗角',          TOGGLE('vignette'),        TOGGLE('vignette')],
  ['showGrid 网格',          TOGGLE('showGrid'),        TOGGLE('showGrid')],
];

// 打开 extraLights 后再测一遍灯光组
const EXTRA_ON  = `(function(){const e=document.getElementById('extraLights');e.checked=true;e.dispatchEvent(new Event('change'));})()`;
const EXTRA_OFF = `(function(){const e=document.getElementById('extraLights');e.checked=false;e.dispatchEvent(new Event('change'));})()`;

async function run(cases, title) {
  console.log('=== ' + title + ' ===');
  const res = [];
  for (const [name, doIt, undo] of cases) {
    let r;
    try { r = await ev(`window.__probe(${JSON.stringify(doIt)}, 300)`); }
    catch (e) { console.log(`  ${name.padEnd(22)} ERROR ${e.message}`); continue; }
    // 判据：同时要求有一定比例的像素变化（排除 swiftshader 单像素抖动造成假阳性）
    const live = r.pctChanged > 0.15 && r.max > 12;
    res.push({ name, ...r, live });
    console.log(`  ${live ? '有效' : '无效'}  ${name.padEnd(22)} avg=${String(r.avg).padStart(6)} max=${String(r.max).padStart(4)} 变化像素=${r.pctChanged}%`);
    await ev(undo);
    await sleep(160);
  }
  return res;
}

const phase1 = await run(CASES, '默认状态（extraLights 关闭，源站默认）');

console.log('');
await ev(EXTRA_ON);
await sleep(400);
const phase2 = await run(CASES, '打开「额外灯光 extraLights」之后');
await ev(EXTRA_OFF);
await sleep(300);

// ---- Phase 3：正面视角下 lightFollow 推导出的方向恰好 == FIXED_FORWARD，测不出差异 → 转到侧面再测 ----
console.log('\n=== 相机转到侧面后再测（正面视角会把 lightFollow 测成假阴性）===');
await ev(`(function(){const c=window.__viewer.camera;c.position.set(3.2,1.5,2.2);c.lookAt(0,1.0,0);})()`);
await sleep(700);
const sideCases = [
  ['lightFollow 光随相机（侧视角）', TOGGLE('lightFollow'), TOGGLE('lightFollow')],
  ['extraLights 额外灯光（总开关）', TOGGLE('extraLights'), TOGGLE('extraLights')],
  ['keyI 主光（侧视角·默认）',      SLIDER('keyI','5'),    SLIDER('keyI','1.45')],
];
for (const [name, doIt, undo] of sideCases) {
  let r;
  try { r = await ev(`window.__probe(${JSON.stringify(doIt)}, 400)`); }
  catch (e) { console.log(`  ${name.padEnd(28)} ERROR`); continue; }
  const live = r.pctChanged > 0.15 && r.max > 12;
  console.log(`  ${live ? '有效' : '无效'}  ${name.padEnd(28)} avg=${String(r.avg).padStart(6)} max=${String(r.max).padStart(4)} 变化像素=${r.pctChanged}%`);
  await ev(undo); await sleep(200);
}
// 恢复正面机位
await ev(`(function(){const c=window.__viewer.camera;c.position.set(0,1.4,4);c.lookAt(0,0,0);})()`);

// 汇总
const p1 = Object.fromEntries(phase1.map(r => [r.name, r]));
console.log('\n==== 汇总（max>12 视为画面有变化）====');
for (const [name] of CASES) {
  const a = phase1.find(x => x.name === name), b = phase2.find(x => x.name === name);
  const l1 = a ? (a.live ? '有效' : '无效') : '?';
  const l2 = b ? (b.live ? '有效' : '无效') : '?';
  console.log(`  ${name.padEnd(22)} 默认:${l1}  开额外灯:${l2}`);
}

const dead = phase1.filter(r => !r.live).map(r => r.name);
const dead2 = phase2.filter(r => !r.live).map(r => r.name);
console.log('\n默认状态下无效：', JSON.stringify(dead));
console.log('开额外灯后仍无效：', JSON.stringify(dead2));
fs.writeFileSync('shots/probe_controls.json', JSON.stringify({ phase1, phase2 }, null, 1));
ws.close();
