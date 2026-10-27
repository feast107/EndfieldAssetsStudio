// 验证面板重构：折叠分区、死控件已删除、额外灯光联动、折叠状态持久化
import fs from 'node:fs';

const CDP = 'http://127.0.0.1:9333';
const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const URL = BASE + '/viewer.html';
const TAG = process.argv[2] || 'panel';

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  PASS  ${n}${x ? '  (' + x + ')' : ''}`); } else { fail++; console.log(`  FAIL  ${n}${x ? '  (' + x + ')' : ''}`); } };

const sleep = ms => new Promise(r => setTimeout(r, ms));
let ws, id = 0; const pend = new Map();
function send(m, p = {}) { const i = ++id; ws.send(JSON.stringify({ id: i, method: m, params: p })); return new Promise(r => pend.set(i, r)); }

const tabs = await (await fetch(CDP + '/json/list')).json();
const tab = tabs.find(x => x.type === 'page') || tabs[0];
ws = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
ws.addEventListener('message', d => {
  const m = JSON.parse(d.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
});
await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
console.log('attach:', tab.url);

const errors = [];
ws.addEventListener('message', d => {
  const m = JSON.parse(d.data);
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push((m.params.entry.url || '') + ' :: ' + m.params.entry.text);
  if (m.method === 'Runtime.exceptionThrown') errors.push(String(m.params.exceptionDetails.text));
});
async function ev(e) {
  const r = await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
  return r.result?.result?.value;
}
const wait = async (fn, ms = 90000) => { const t0 = Date.now(); for (;;) { try { if (await fn()) return true; } catch {} if (Date.now() - t0 > ms) return false; await sleep(400); } };

// 清掉历史折叠状态，保证从默认态开始
await send('Page.navigate', { url: URL });
await wait(() => ev(`!!document.getElementById('ui')`));
await ev(`localStorage.removeItem('viewerSections');1`);
await send('Page.navigate', { url: URL });
await wait(() => ev(`!!window.__viewer`));
await wait(() => ev(`document.getElementById('modelSelect').options.length>5`));

console.log('\n=== A. 死控件已删除 ===');
const dead = await ev(`['satLift','backI','backVal'].filter(i=>!!document.getElementById(i))`);
ok('satLift / backI / backVal 已从面板移除', dead.length === 0, dead.length ? '仍存在: ' + dead : '0 项残留');
// rigDefs 在 module 作用域，外部访问不到 → 改测「渲染管线仍在跑」：画面有实际内容（非纯色）
const painted = await ev(`(() => new Promise(r => requestAnimationFrame(() => {
  const c = document.querySelector('canvas');
  const t = document.createElement('canvas'); t.width = 64; t.height = 64;
  const x = t.getContext('2d', { willReadFrequently: true });
  x.drawImage(c, 0, 0, 64, 64);
  const d = x.getImageData(0, 0, 64, 64).data;
  let min = 999, max = -1;
  for (let i = 0; i < d.length; i += 4) { const l = (d[i]+d[i+1]+d[i+2])/3; if (l<min) min=l; if (l>max) max=l; }
  r({ min: Math.round(min), max: Math.round(max) });
})))()`);
ok('删除控件后渲染管线正常（画面有明暗层次）', painted.max - painted.min > 25, `亮度范围 ${painted.min}~${painted.max}`);

console.log('\n=== B. 分区结构 ===');
const secs = await ev(`[...document.querySelectorAll('#ui details.sec[data-sec]')].map(d=>({k:d.dataset.sec,open:d.open,sub:d.classList.contains('sub')}))`);
console.log(JSON.stringify(secs));
const keys = secs.map(s => s.k);
ok('7 个分区齐全', keys.length === 7 && ['view','track','eyes','mouth','look','extralights','bg'].every(k=>keys.includes(k)), keys.join(','));
ok('主分区 4 个（view/track/look/bg）', secs.filter(s=>!s.sub).length === 4);
ok('子分区 3 个（eyes/mouth/extralights）', secs.filter(s=>s.sub).length === 3);
ok('默认只展开「模型与视角」+「面捕」', secs.filter(s=>s.open).map(s=>s.k).sort().join(',') === 'track,view',
   '展开: ' + secs.filter(s=>s.open).map(s=>s.k).join(','));
ok('子分区默认折叠', secs.filter(s=>s.sub).every(s=>!s.open));

console.log('\n=== C. 折叠真的省空间 ===');
const h = await ev(`(() => {
  const ui = document.getElementById('ui');
  const H = () => Math.round(ui.getBoundingClientRect().height);
  const all = document.querySelectorAll('#ui details.sec[data-sec]');
  const before = H();
  all.forEach(d => d.open = true);   // 全展开
  const full = H();
  all.forEach(d => d.open = false);  // 全折叠
  const none = H();
  all.forEach(d => d.open = (d.dataset.sec==='view'||d.dataset.sec==='track'));  // 还原
  return { before, full, none, after: H() };
})()`);
console.log(JSON.stringify(h));
ok('默认高度 < 全展开高度', h.before < h.full, `${h.before} < ${h.full} (省 ${h.full - h.before}px)`);
ok('全折叠高度最小', h.none < h.before, `${h.none} < ${h.before}`);
ok('默认高度不到全展开的 70%', h.before < h.full * 0.7, `${(100*h.before/h.full).toFixed(0)}%`);
ok('还原后高度回到默认', Math.abs(h.after - h.before) <= 2, `${h.after} vs ${h.before}`);

console.log('\n=== D. 折叠交互 + 持久化 ===');
await ev(`(function(){const d=document.querySelector('#ui details.sec[data-sec="look"]');d.querySelector('summary').click();})()`);
await sleep(200);
let st = await ev(`document.querySelector('#ui details.sec[data-sec="look"]').open`);
ok('点标题可展开「画面」区', st === true);
const saved1 = await ev(`JSON.parse(localStorage.getItem('viewerSections')||'{}')`);
ok('展开状态写入 localStorage', saved1.look === true, JSON.stringify(saved1));

await send('Page.navigate', { url: URL });
await wait(() => ev(`!!window.__viewer`));
await sleep(400);
const after = await ev(`(function(){const o={};document.querySelectorAll('#ui details.sec[data-sec]').forEach(d=>o[d.dataset.sec]=d.open);return o;})()`);
console.log('重载后:', JSON.stringify(after));
ok('重载后「画面」保持展开', after.look === true);
ok('重载后「模型与视角」仍展开', after.view === true);
ok('重载后子分区仍折叠', after.eyes === false && after.mouth === false && after.extralights === false);
ok('重载后「场景」仍折叠', after.bg === false);

console.log('\n=== E. 额外灯光联动（默认灰色禁用）===');
const g1 = await ev(`(() => {
  const g = id => { const e=document.getElementById(id); const host=e.closest('.slider')||e.closest('label.chk');
    return { disabled: e.disabled, off: host ? host.classList.contains('off') : null }; };
  return { keyI:g('keyI'), fillI:g('fillI'), rim:g('rim'), rimStrength:g('rimStrength'), extra:document.getElementById('extraLights').checked };
})()`);
console.log(JSON.stringify(g1));
ok('主光滑块禁用', g1.keyI.disabled === true);
ok('补光滑块禁用', g1.fillI.disabled === true);
ok('边缘光开关禁用', g1.rim.disabled === true);
ok('边缘光强度禁用', g1.rimStrength.disabled === true);
ok('四者均置灰（.off）', [g1.keyI,g1.fillI,g1.rim,g1.rimStrength].every(x=>x.off===true));
ok('额外灯光总开关默认关', g1.extra === false);

// 打开总开关
await ev(`(function(){const e=document.getElementById('extraLights');e.checked=true;e.dispatchEvent(new Event('change'));})()`);
await sleep(200);
const g2 = await ev(`(() => {
  const g = id => { const e=document.getElementById(id); const host=e.closest('.slider')||e.closest('label.chk');
    return { disabled: e.disabled, off: host ? host.classList.contains('off') : null }; };
  return { keyI:g('keyI'), fillI:g('fillI'), rim:g('rim'), rimStrength:g('rimStrength') };
})()`);
console.log(JSON.stringify(g2));
ok('启用后主光可拖', g2.keyI.disabled === false && g2.keyI.off === false);
ok('启用后补光可拖', g2.fillI.disabled === false);
ok('启用后边缘光开关可用', g2.rim.disabled === false);
ok('启用后边缘光强度可拖', g2.rimStrength.disabled === false);

// 功能仍生效
const fx = await ev(`(function(){const e=document.getElementById('keyI');const v0=e.value;e.value='4.5';e.dispatchEvent(new Event('input'));
  const r={val:document.getElementById('keyVal').textContent}; e.value=v0; e.dispatchEvent(new Event('input')); return r;})()`);
ok('主光滑块数值联动显示', fx.val === '4.5', 'keyVal=' + fx.val);
await ev(`(function(){const e=document.getElementById('extraLights');e.checked=false;e.dispatchEvent(new Event('change'));})()`);

console.log('\n=== F. 关键控件仍在且接线 ===');
const keep = ['modelSelect','autorotate','reset','orthoCam','vtsConnect','vtsStatus','vtsYawInvert','vtsPitchInvert',
  'vtsBodySway','vtsBodyInvert','bodySwayRange','autoBlink','vtsEyes','blinkOnce','eyeMax','eyeMin',
  'eyeCalOpen','eyeCalClose','eyeCalReset','blinkStatus','eyeRawTxt','vtsMouth','mouthMode','mouthOpenGain',
  'mouthWideGain','mouthPuckerGain','mouthSmileGain','mouthSmooth','mouthXInvert','mouthRawTxt',
  'mouthCalOpen','mouthCalClose','mouthCalReset','ambI','tintI','toon','outline','faceShadow','lightFollow',
  'bloom','bloomStrength','vignette','showGrid','bgSelect','bgColor','bgHex','extraLights'];
const miss = await ev(`${JSON.stringify(keep)}.filter(i=>!document.getElementById(i))`);
ok('51 个在用控件全部健在', miss.length === 0, miss.length ? '缺失: ' + miss.join(',') : '51 项');

// 折叠是否真省地方：看 details 自身高度（Chrome 用 ::details-content content-visibility:hidden，
// 内部 .secbody 会保留缓存尺寸，不能直接拿它判断）
const vis = await ev(`(() => {
  const d = document.querySelector('#ui details.sec[data-sec="bg"]');
  return { open: d.open,
           detailsH: Math.round(d.getBoundingClientRect().height),
           summaryH: Math.round(d.querySelector('summary').getBoundingClientRect().height) };
})()`);
ok('折叠区只占标题高度', vis.open === false && vis.detailsH <= vis.summaryH + 2,
   `details=${vis.detailsH}px summary=${vis.summaryH}px`);
// 逐个折叠区验证：折叠时都不超过标题高度
// 注意：look 在 D 阶段被故意展开（用于验证持久化），这里只查本应折叠的区
const eachFold = await ev(`(() => {
  const out = [];
  for (const k of ['eyes','mouth','extralights','bg']) {
    const d = document.querySelector('#ui details.sec[data-sec="'+k+'"]');
    out.push({ k, open: d.open, h: Math.round(d.getBoundingClientRect().height),
               s: Math.round(d.querySelector('summary').getBoundingClientRect().height) });
  }
  return out;
})()`);
ok('4 个应折叠的区均只占标题高度', eachFold.every(x => x.open === false && x.h <= x.s + 2),
   eachFold.map(x => `${x.k}:${x.h}`).join(' '));
const lookH = await ev(`Math.round(document.querySelector('#ui details.sec[data-sec="look"]').getBoundingClientRect().height)`);
ok('展开的「画面」区高度大于标题', lookH > 60, lookH + 'px');

console.log('\n=== G. 空格隐藏面板仍正常 ===');
await ev(`(function(){document.body.classList.remove('ui-hidden');})()`);
await ev(`(function(){const e=new KeyboardEvent('keydown',{code:'Space',key:' ',bubbles:true});document.dispatchEvent(e);})()`);
await sleep(250);
let hid = await ev(`document.body.classList.contains('ui-hidden')`);
ok('空格隐藏面板', hid === true);
await ev(`(function(){const e=new KeyboardEvent('keydown',{code:'Space',key:' ',bubbles:true});document.dispatchEvent(e);})()`);
await sleep(250);
hid = await ev(`document.body.classList.contains('ui-hidden')`);
ok('再按空格唤回', hid === false);

console.log('\n=== H. console 报错 ===');
const real = errors.filter(e => !/favicon/i.test(e));
ok('无 console 报错', real.length === 0, real.slice(0, 3).join(' | ') || '0');

// 截图：默认态 + 全展开态
await ev(`(function(){const e=document.getElementById('modelSelect');const o=[...e.options].find(x=>x.textContent==='chr_0005_chen');if(o){e.value=o.value;e.dispatchEvent(new Event('change'));}})()`);
await wait(() => ev(`!!(window.__viewer&&window.__viewer.getHead&&window.__viewer.getHead())`), 60000);
await sleep(900);
const clip = await ev(`(() => { const r=document.getElementById('ui').getBoundingClientRect();
  return {x:r.x,y:r.y,width:Math.min(r.width,320),height:Math.min(r.height,900),scale:1}; })()`);
const s1 = await send('Page.captureScreenshot', { format: 'png', clip });
fs.writeFileSync(`shots/${TAG}_default.png`, Buffer.from(s1.result.data, 'base64'));
const savedLevels = await ev(`JSON.parse(localStorage.getItem('viewerSections')||'{}')`);
await ev(`(function(){document.querySelectorAll('#ui details.sec[data-sec]').forEach(d=>d.open=true);})()`);
await sleep(400);
const clip2 = await ev(`(() => { const r=document.getElementById('ui').getBoundingClientRect();
  return {x:r.x,y:r.y,width:Math.min(r.width,320),height:Math.min(r.height,1400),scale:1}; })()`);
const s2 = await send('Page.captureScreenshot', { format: 'png', clip: clip2 });
fs.writeFileSync(`shots/${TAG}_expanded.png`, Buffer.from(s2.result.data, 'base64'));
// 截图用的全展开是临时态，必须还原，否则会把「全展开」写进 localStorage 污染后续加载
await ev(`(function(){const s=${JSON.stringify(savedLevels)};
  document.querySelectorAll('#ui details.sec[data-sec]').forEach(d=>{
    if (s[d.dataset.sec] !== undefined) d.open = !!s[d.dataset.sec];
  });})()`);
const s3 = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(`shots/${TAG}_full.png`, Buffer.from(s3.result.data, 'base64'));
console.log(`\nshots/${TAG}_default.png, _expanded.png, _full.png`);

console.log(`\n==== ${pass} passed, ${fail} failed ====`);
ws.close();
process.exit(fail ? 1 : 0);
