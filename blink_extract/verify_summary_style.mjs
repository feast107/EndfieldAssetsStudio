// 冒烟验证：折叠标题（summary）与普通正文条目的视觉层级是否拉开 + 徽标/展开功能正常
// 用 Node 22 内置 WebSocket（无需第三方包）
const WebSocketImpl = globalThis.WebSocket;

const CDP = 'http://127.0.0.1:9333';
let pass = 0, fail = 0;
const ok = (c, m, extra = '') => { c ? pass++ : fail++; console.log(`${c ? 'PASS' : 'FAIL'}  ${m}${extra ? '  → ' + extra : ''}`); };

async function targets() {
  const r = await fetch(`${CDP}/json/list`);
  return (await r.json()).filter(t => t.type === 'page');
}
function connect(wsUrl) {
  const raw = new WebSocketImpl(wsUrl);
  if (typeof raw.on === 'function') {                       // ws 包风格
    return new Promise((res, rej) => { raw.on('open', () => res(raw)); raw.on('error', rej); });
  }
  return new Promise((res, rej) => {                        // Node 内置 WebSocket（addEventListener）
    const wrap = {
      send: d => raw.send(d), close: () => raw.close(),
      on: (evt, fn) => {
        if (evt === 'message') raw.addEventListener('message', e => fn(e.data));
        else raw.addEventListener(evt, fn);
      }
    };
    raw.addEventListener('open', () => res(wrap));
    raw.addEventListener('error', rej);
  });
}
class Page {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.errors = [];
    ws.on('message', d => {
      const m = JSON.parse(d.toString());
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id);
        m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
      } else if (m.method === 'Runtime.exceptionThrown') {
        this.errors.push((m.params.exceptionDetails.exception?.description || '').split('\n')[0]);
      } else if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) {
        this.errors.push(`HTTP ${m.params.response.status} ${m.params.response.url.split('/').pop()}`);
      } else if (m.method === 'Network.loadingFailed') {
        this.errors.push(`LOADFAIL ${m.params.errorText} ${(m.params.type || '')}`);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((res, rej) => { this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error');
    return r.result.value;
  }
}

const ts = await targets();
if (!ts.length) { console.log('FAIL  没有可用的 Chrome 页面（9333 未就绪）'); process.exit(1); }
const page = new Page(await connect(ts[0].webSocketDebuggerUrl));
await page.send('Runtime.enable'); await page.send('Log.enable'); await page.send('Network.enable');
// 让页面先跑一会（模型/绑定初始化）
await new Promise(r => setTimeout(r, 4000));

// ---------- 1. summary 的胶囊外观 ----------
const styles = await page.eval(`(() => {
  const out = [];
  for (const d of document.querySelectorAll('#ui details.sec')) {
    const s = d.querySelector(':scope > summary');
    const cs = getComputedStyle(s);
    const before = getComputedStyle(s, '::before');
    out.push({
      sec: d.dataset.sec,
      sub: d.classList.contains('sub'),
      bg: cs.backgroundColor,
      borderTop: cs.borderTopWidth,
      radius: cs.borderTopLeftRadius,
      weight: cs.fontWeight,
      size: cs.fontSize,
      color: cs.color,
      cursor: cs.cursor,
      barW: before.width,
      barBg: before.backgroundColor,
      cnt: (s.querySelector(':scope > .cnt') || {}).textContent || '',
      title: s.title || '',
      items: d.dataset.items || ''
    });
  }
  return out;
})()`);
console.log('\n--- 折叠标题样式 ---');
for (const s of styles) {
  const label = (s.sub ? '  sub/' : '  sec/') + s.sec;
  console.log(`${label.padEnd(16)} bg=${s.bg} border=${s.borderTop} r=${s.radius} w=${s.weight} ${s.size} color=${s.color} bar=${s.barW}/${s.barBg} cnt="${s.cnt}" items=${s.items}`);
}
ok(styles.length === 7, `折叠区数量 = 7`, `实际 ${styles.length}`);
ok(styles.every(s => s.bg !== 'rgba(0, 0, 0, 0)' && s.bg !== 'transparent'), '标题都有底色（胶囊感）');
ok(styles.every(s => parseFloat(s.borderTop) >= 1), '标题都有 1px 描边');
ok(styles.every(s => parseFloat(s.radius) >= 6), '标题有圆角');
ok(styles.every(s => Number(s.weight) >= 600), '标题字重 >= 600（正文条目为 400）');
ok(styles.every(s => s.cursor === 'pointer'), '标题 cursor=pointer');
ok(styles.every(s => parseFloat(s.barW) >= 2), '标题左侧强调竖条存在');

// ---------- 2. 与普通正文条目对比 ----------
const plain = await page.eval(`(() => {
  const el = document.querySelector('#ui .secbody label.chk');
  const sl = document.querySelector('#ui .secbody .slider');
  const c1 = el ? getComputedStyle(el) : null;
  const c2 = sl ? getComputedStyle(sl) : null;
  return {
    rowBg: c1 ? c1.backgroundColor : 'none', rowWeight: c1 ? c1.fontWeight : 'none',
    rowBorder: c1 ? c1.borderTopWidth : 'none', rowColor: c1 ? c1.color : 'none',
    slBg: c2 ? c2.backgroundColor : 'none', slWeight: c2 ? c2.fontWeight : 'none'
  };
})()`);
console.log('\n--- 正文条目基准 ---');
console.log('  label.chk:', `bg=${plain.rowBg} border=${plain.rowBorder} weight=${plain.rowWeight} color=${plain.rowColor}`);
console.log('  .slider  :', `bg=${plain.slBg} weight=${plain.slWeight}`);
ok(plain.rowBg === 'rgba(0, 0, 0, 0)' && plain.slBg === 'rgba(0, 0, 0, 0)', '正文条目无底色（与标题形成对比）');
ok(Number(plain.rowWeight) < 600, '正文条字重低于标题');

// ---------- 3. 徽标内容 ----------
console.log('\n--- 条目数徽标 ---');
ok(styles.every(s => /^[1-9][0-9]*$/.test(s.cnt)), '每个标题都显示了非空数字徽标', styles.map(s => `${s.sec}:${s.cnt}`).join(' '));
ok(styles.every(s => s.cnt === s.items), '徽标数 = 实际统计数');

// ---------- 4. 折叠/展开行为 ----------
const behavior = await page.eval(`(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const ui = document.getElementById('ui');
  const secs = [...document.querySelectorAll('#ui details.sec')];
  // 全部展开
  secs.forEach(d => d.open = true);
  const hAll = ui.scrollHeight;
  // 全部折叠
  secs.forEach(d => d.open = false);
  const hNone = ui.scrollHeight;
  const cnts = secs.map(d => {
    const c = d.querySelector(':scope > summary > .cnt');
    return c && c.textContent;
  });
  const titles = secs.map(d => d.querySelector(':scope > summary').title);
  // 展开其中一个（等过渡结束再采样 transform）
  const t = secs[0]; t.open = true;
  await sleep(400);
  const hOne = ui.scrollHeight;
  const tw = getComputedStyle(t.querySelector(':scope > summary > .tw')).transform;
  const twClosed = getComputedStyle(secs[1].querySelector(':scope > summary > .tw')).transform;
  return { hAll, hNone, hOne, tags: secs.map(d => d.dataset.sec), cnts, titles, tw, twClosed };
})()`);
console.log('\n--- 折叠行为 ---');
console.log(`  全展开=${behavior.hAll}px  全折叠=${behavior.hNone}px  只开首个=${behavior.hOne}px`);
ok(behavior.hNone < behavior.hAll, '折叠能显著缩短面板', `${behavior.hNone} < ${behavior.hAll}`);
ok(behavior.hOne > behavior.hNone && behavior.hOne < behavior.hAll, '单个展开高度介于两者之间');
ok(behavior.titles.every(t => /点击展开|点击收起/.test(t)), '每条都有 title 提示（展开/收起）');
console.log('  title 示例:', behavior.titles[0]);
ok(behavior.tw !== behavior.twClosed, '展开/折叠两态箭头 transform 不同', `${behavior.tw} vs ${behavior.twClosed}`);

// ---------- 5. 无 console/page 错误 ----------
await new Promise(r => setTimeout(r, 1500));
console.log('\n--- 运行时错误 ---');
console.log(' ', page.errors.length ? page.errors.slice(0, 6) : '（无）');
ok(page.errors.length === 0, '页面无 exception / error log');

console.log(`\n=== ${pass} passed / ${fail} failed ===`);
process.exit(fail ? 1 : 0);
