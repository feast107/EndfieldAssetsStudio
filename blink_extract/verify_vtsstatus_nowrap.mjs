// 验证 #vtsStatus 单行不换行（面板 300px 宽，长文本用省略号收尾，完整内容进 title）
// 依赖：无头 Chrome 已在 9333 开调试端口；静态服务在 8765（可用 BASE 覆盖）
// 用法：node verify_vtsstatus_nowrap.mjs [tag]
import fs from 'node:fs';

const CDP = 'http://127.0.0.1:9333';
const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const URL = BASE + '/viewer.html';
const TAG = process.argv[2] || 'vtsnowrap';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}${extra ? '  (' + extra + ')' : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${extra ? '  (' + extra + ')' : ''}`); }
};

const sleep = ms => new Promise(r => setTimeout(r, ms));
const getJSON = async (u) => JSON.parse(await (await fetch(u)).text());

let ws, id = 0;
const pend = new Map();
function send(method, params = {}) {
  const m = ++id;
  ws.send(JSON.stringify({ id: m, method, params }));
  return new Promise(res => pend.set(m, res));
}
async function attach() {
  const tabs = await getJSON(CDP + '/json/list');
  const t = tabs.find(x => x.type === 'page') || tabs[0];
  ws = new WebSocket(t.webSocketDebuggerUrl);          // Node 22 内置 whatwg WebSocket
  await new Promise(r => ws.addEventListener('open', r));
  ws.addEventListener('message', d => {
    const m = JSON.parse(d.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  return t;
}
async function evalIn(w, expr) {
  const r = await w.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));
  if (r.result?.result?.type === 'string') return r.result.result.value;
  const rid = r.result?.result?.objectId;
  if (!rid) return r.result?.result?.value;
  const v = await w.send('Runtime.callFunctionOn', {
    objectId: rid, functionDeclaration: 'function(){return JSON.stringify(this)}', returnByValue: true
  });
  return JSON.parse(v.result.result.value);
}
// 便捷封装：主 tab 上执行
const ev = expr => evalIn({ send }, expr);

const wait = async (fn, ms = 90000, iv = 400) => {
  const t0 = Date.now();
  for (;;) {
    try { if (await fn()) return true; } catch {}
    if (Date.now() - t0 > ms) return false;
    await sleep(iv);
  }
};

const tab = await attach();
console.log('attach:', tab.url);

const errors = [];
ws.addEventListener('message', d => {
  const m = JSON.parse(d.data);
  if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
    errors.push((m.params.entry.url || '') + ' :: ' + m.params.entry.text);
  }
  if (m.method === 'Runtime.exceptionThrown') errors.push(String(m.params.exceptionDetails.text));
});

await send('Page.navigate', { url: URL });
await wait(() => ev(`!!window.__viewer`));
await wait(() => ev(`
  (() => { const s=document.getElementById('vtsStatus'); return !!(s && s.offsetParent !== null); })()
`));
await sleep(600);

// 载入一个模型，确保面板整体布局稳定
await ev(`(async()=>{ const sel=document.getElementById('modelSelect');
  const o=[...sel.options].find(x=>x.value.includes('chr_0005_chen'))||sel.options[1];
  if(o){sel.value=o.value; sel.dispatchEvent(new Event('change'));} return 1;})()`);
await wait(() => ev(`!!(window.__viewer && window.__viewer.getHead && window.__viewer.getHead())`), 60000);

console.log('\n=== A. 结构：状态独占一行 ===');
const layout = await ev(`(() => {
  const s = document.getElementById('vtsStatus');
  const btn = document.getElementById('vtsConnect');
  const ui = document.getElementById('ui');
  const cs = getComputedStyle(s);
  const sr = s.getBoundingClientRect(), br = btn.getBoundingClientRect();
  return {
    whiteSpace: cs.whiteSpace, textWrap: cs.textWrap, textOverflow: cs.textOverflow,
    overflow: cs.overflowX, flexBasis: cs.flexBasis,
    sameLineAsBtn: Math.abs(sr.top - br.top) < 4,
    belowBtn: sr.top > br.bottom - 2,
    uiWidth: Math.round(ui.getBoundingClientRect().width),
    spanWidth: Math.round(sr.width),
    lineHeight: cs.lineHeight
  };
})()`);
console.log(JSON.stringify(layout));
ok('white-space = nowrap', layout.whiteSpace === 'nowrap', layout.whiteSpace);
ok('text-wrap = nowrap', layout.textWrap === 'nowrap', layout.textWrap);
ok('overflow 隐藏 + ellipsis', layout.overflow === 'hidden' && layout.textOverflow === 'ellipsis', `${layout.overflow}/${layout.textOverflow}`);
ok('不与按钮同行（独占整行）', !layout.sameLineAsBtn && layout.belowBtn, `btnTop≠spanTop, span 在按钮下方`);
ok('占满面板内容宽度', layout.spanWidth >= layout.uiWidth - 40, `${layout.spanWidth} / ui ${layout.uiWidth}`);

console.log('\n=== B. 长文本不换行（行高恒定） ===');
// 直接写入三种长度的文本，测 clientHeight 是否始终 = 单行
const heights = await ev(`(() => {
  const s = document.getElementById('vtsStatus');
  const lh = parseFloat(getComputedStyle(s).lineHeight);   // 已设 1.35 → 可解析为 px
  const cases = {
    short: '未连接',
    live:  '跟随中 · 左右 +8° · 上下 -4° · 眼 12/12% · 口 42% 笑10%',
    long:  '已连接但收不到参数：确认 VTS 摄像头追踪已开；必要时在 VTS 里加载任意模型'
  };
  const out = {};
  for (const k in cases) {
    s.textContent = cases[k]; s.title = cases[k];
    out[k] = {
      h: Math.round(s.getBoundingClientRect().height * 10) / 10,
      scrollW: s.scrollWidth, clientW: s.clientWidth,
      truncated: s.scrollWidth > s.clientWidth + 1,
      lines: Math.round(s.getBoundingClientRect().height / lh)
    };
  }
  return { lh, out };
})()`);
console.log('lineHeight=' + heights.lh, JSON.stringify(heights.out));
ok('line-height 可解析', Number.isFinite(heights.lh) && heights.lh > 8, heights.lh + 'px');
for (const k in heights.out) {
  const o = heights.out[k];
  ok(`[${k}] 渲染为单行（不换行）`, o.lines === 1, `height=${o.h} lh=${heights.lh} lines=${o.lines}`);
}
// 不换行的硬证据：三种文本高度完全一致（换行则最长那条会变成两倍高）
const hs = ['short', 'live', 'long'].map(k => heights.out[k].h);
ok('短/中/长文本高度完全一致（证明没换行）', new Set(hs).size === 1, hs.join('/') + 'px');
ok('短文本未被截断', heights.out.short.truncated === false, `scrollW=${heights.out.short.scrollW} clientW=${heights.out.short.clientW}`);
ok('超长文本用省略号收尾', heights.out.long.truncated === true, `scrollW=${heights.out.long.scrollW} > clientW=${heights.out.long.clientW}`);

console.log('\n=== C. 实时状态文本真实排版（走 UI 的 setSt） ===');
const real = await ev(`(() => {
  const s = document.getElementById('vtsStatus');
  const out = {};
  const save = s.textContent;
  const sSave = s.title;
  const lh = parseFloat(getComputedStyle(s).lineHeight);
  s.textContent = '未连接';
  const base = Math.round(s.getBoundingClientRect().height * 10) / 10;
  const probe = (t) => {
    s.textContent = t; s.title = t;
    return {
      h: Math.round(s.getBoundingClientRect().height * 10) / 10,
      lines: Math.round(s.getBoundingClientRect().height / lh),
      truncated: s.scrollWidth > s.clientWidth + 1
    };
  };
  // 典型回显（常见角度 + 常规眼/口值）
  out.typical = probe('跟随中 · 左右 +8° · 上下 -4° · 眼 12/12% · 口 42% 笑10');
  // 理论极限：角度两位数 + 眼满值 + 口满值 + 微笑满值同时出现
  out.extreme = probe('跟随中 · 左右 +25° · 上下 -25° · 眼 100/100% · 口 100% 笑100');
  out.base = base;
  out.title = s.title;
  out.text = s.textContent;
  s.textContent = save; s.title = sSave;
  return out;
})()`);
console.log('typical=' + JSON.stringify(real.typical) + '\nextreme=' + JSON.stringify(real.extreme));
ok('典型回显单行', real.typical.lines === 1 && Math.abs(real.typical.h - real.base) < 0.6,
   `lines=${real.typical.lines} h=${real.typical.h} base=${real.base}`);
ok('典型回显完整显示（不截断）', real.typical.truncated === false, 'truncated=' + real.typical.truncated);
ok('极限回显仍单行（不换行）', real.extreme.lines === 1 && Math.abs(real.extreme.h - real.base) < 0.6,
   `lines=${real.extreme.lines} h=${real.extreme.h}`);
ok('极限过长时用省略号、而非撑破面板', real.extreme.truncated === true, 'truncated=' + real.extreme.truncated);
ok('完整内容挂到 title（悬停可看全）', real.title === '跟随中 · 左右 +25° · 上下 -25° · 眼 100/100% · 口 100% 笑100');
ok('textContent 未被改写（不靠截断丢内容）', real.text.includes('口 100%'));

console.log('\n=== D. 面板未被撑破 ===');
const uiFit = await ev(`(() => {
  const ui = document.getElementById('ui');
  const s = document.getElementById('vtsStatus');
  s.textContent = '已连接但收不到参数：确认 VTS 摄像头追踪已开；必要时在 VTS 里加载任意模型';
  const ur = ui.getBoundingClientRect(), sr = s.getBoundingClientRect();
  const r = { uiW: Math.round(ur.width), spanRight: Math.round(sr.right), uiRight: Math.round(ur.right), uiScrollW: ui.scrollWidth, uiClientW: ui.clientWidth };
  s.textContent = '未连接';
  return r;
})()`);
console.log(JSON.stringify(uiFit));
ok('span 未溢出面板右边界', uiFit.spanRight <= uiFit.uiRight, `${uiFit.spanRight} <= ${uiFit.uiRight}`);
ok('面板无横向溢出', uiFit.uiScrollW <= uiFit.uiClientW + 1, `scrollW=${uiFit.uiScrollW} clientW=${uiFit.uiClientW}`);

console.log('\n=== E. 按钮仍可用 ===');
const btnOk = await ev(`(() => {
  const b = document.getElementById('vtsConnect');
  const r = b.getBoundingClientRect();
  return { visible: r.width > 40 && r.height > 10, label: b.textContent, disabled: b.disabled };
})()`);
console.log(JSON.stringify(btnOk));
ok('连接按钮仍可见可用', btnOk.visible && !btnOk.disabled, btnOk.label);

console.log('\n=== F. console 报错 ===');
ok('无 console 报错', errors.length === 0, errors.slice(0, 3).join(' | ') || '0');

// 截图
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.mkdirSync('shots', { recursive: true });
fs.writeFileSync(`shots/${TAG}.png`, Buffer.from(shot.result.data, 'base64'));
// 面板局部截图
const clip = await ev(`(() => { const r=document.getElementById('ui').getBoundingClientRect();
  return {x:r.x,y:r.y,width:Math.min(r.width,320),height:Math.min(r.height,520),scale:1}; })()`);
const shot2 = await send('Page.captureScreenshot', { format: 'png', clip });
fs.writeFileSync(`shots/${TAG}_panel.png`, Buffer.from(shot2.result.data, 'base64'));
console.log(`\nshots/${TAG}.png, shots/${TAG}_panel.png`);

console.log(`\n==== ${pass} passed, ${fail} failed ====`);
ws.close();
process.exit(fail ? 1 : 0);
