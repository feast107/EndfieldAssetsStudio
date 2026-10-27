// 验证「空格键隐藏面板」+「自定义纯色背景」
// 需先起：静态服务 8765、无头 Chrome 9333
import fs from 'node:fs';
import zlib from 'node:zlib';

const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const URL = BASE + '/viewer.html';
const TAG = process.argv[2] || 'panelbg';

// ---- 极简 PNG 解码（8bit，colorType 2/6）----
function decodePNG(buf) {
  let p = 8, w = 0, h = 0, bitDepth = 0, colorType = 0;
  const idat = [];
  while (p < buf.length) {
    const len = buf.readUInt32BE(p); const type = buf.toString('ascii', p + 4, p + 8);
    const data = buf.subarray(p + 8, p + 8 + len);
    if (type === 'IHDR') {
      w = data.readUInt32BE(0); h = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (bitDepth !== 8) throw new Error('bitDepth ' + bitDepth);
  const ch = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!ch) throw new Error('colorType ' + colorType);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = w * ch;
  const out = Buffer.alloc(h * stride);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const cur = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? cur[x - ch] : 0, b = prev[x], c = x >= ch ? prev[x - ch] : 0;
      let v = line[x];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c); }
      cur[x] = v & 255;
    }
    cur.copy(out, y * stride); prev = cur;
  }
  return { w, h, ch, data: out, px(x, y) { const i = (y * w + x) * ch; return [out[i], out[i + 1], out[i + 2], ch === 4 ? out[i + 3] : 255]; } };
}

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
const call = (m, p = {}) => new Promise(res => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method: m, params: p })); });
const ev = async (expr) => {
  const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  const d = r.result?.exceptionDetails;
  if (d) throw new Error((d.exception?.description || d.text || '').slice(0, 700));
  return r.result?.result?.value;
};
const shotData = async (name) => {
  const s = await call('Page.captureScreenshot', { format: 'png' });
  const b = Buffer.from(s.result.data, 'base64');
  fs.writeFileSync(`shots/${TAG}_${name}.png`, b);
  console.log('  wrote shots/' + TAG + '_' + name + '.png');
  return decodePNG(b);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function key(code, keyStr, vk) {
  await call('Input.dispatchKeyEvent', { type: 'rawKeyDown', code, key: keyStr, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', code, key: keyStr, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
}
const space = () => key('Space', ' ', 32);

await new Promise(r => { ws.onopen = r; });
await call('Runtime.enable'); await call('Page.enable');
await call('Page.bringToFront');
await call('Page.navigate', { url: URL + '?_t=' + Date.now() });
await sleep(3500);
await ev(`localStorage.removeItem('viewerBg')`);   // 从干净状态开始

for (let i = 0; i < 120; i++) {
  const st = await ev(`(document.getElementById('status')||{}).textContent||''`);
  if (/已加载/.test(st)) { console.log('model loaded:', st); break; }
  if (i === 119) console.log('TIMEOUT status:', st);
  await sleep(1000);
}

const state = () => ev(`JSON.stringify({
  hidden: document.body.classList.contains('ui-hidden'),
  uiOpacity: getComputedStyle(document.getElementById('ui')).opacity,
  uiPointer: getComputedStyle(document.getElementById('ui')).pointerEvents,
  toast: document.getElementById('toast').textContent,
  toastOn: document.getElementById('toast').classList.contains('on'),
  bgPreset: document.getElementById('bgSelect').value,
  bgColor: document.getElementById('bgColor').value,
  bgHex: document.getElementById('bgHex').value,
  bgLayer: document.getElementById('bg').style.background,
  bgDisplay: document.getElementById('bg').style.display,
  sceneBg: window.__viewer.scene.background ? (window.__viewer.scene.background.isTexture ? 'texture' : 'color') : null,
  clearAlpha: window.__viewer.renderer.getClearAlpha()
})`);

console.log('\n=== A. 初始（面板可见）===');
console.log('  ', await state());

console.log('\n=== B. 按空格 → 面板隐藏 ===');
await space(); await sleep(400);
const b = JSON.parse(await state());
console.log('  ', b);
const shotB = await shotData('hidden');
if (!b.hidden || b.uiOpacity !== '0' || b.uiPointer !== 'none') console.log('  !! 隐藏失败');
// 面板左上角应已无面板底色（取样 6,6 位置应接近背景色）
console.log('  面板角落像素:', shotB.px(6, 6), '画布中心右:', shotB.px(Math.round(shotB.w * 0.8), Math.round(shotB.h * 0.5)));

console.log('\n=== C. 再按空格 → 面板回来 ===');
await space(); await sleep(400);
const c = JSON.parse(await state());
console.log('  ', { hidden: c.hidden, uiOpacity: c.uiOpacity, toast: c.toast });

console.log('\n=== D. 关暗角 + 自定义纯色 #808080（应像素级等于 128,128,128）===');
await ev(`(() => { const v = document.getElementById('vignette'); v.checked = false; v.dispatchEvent(new Event('change'));
  window.__viewer.setBackground('custom', '#808080'); return 'ok'; })()`);
await sleep(600);
console.log('  ', await state());
const shotD = await shotData('grey');
const pD = shotD.px(Math.round(shotD.w * 0.9), Math.round(shotD.h * 0.5));
console.log('  右上取样 RGB:', pD, pD[0] === 128 && pD[1] === 128 && pD[2] === 128 ? '✔ 与取色完全一致' : '✘ 有偏差');

console.log('\n=== E. 换 #2E86AB（深青）===');
await ev(`window.__viewer.setBackground('custom', '#2E86AB')`);
await sleep(500);
const shotE = await shotData('teal');
const pE = shotE.px(Math.round(shotE.w * 0.9), Math.round(shotE.h * 0.5));
console.log('  取样 RGB:', pE, '目标 46,134,171');

console.log('\n=== F. 十六进制输入框：非法值应标红，合法值即时生效 ===');
const fBad = await ev(`(() => { const h = document.getElementById('bgHex'); h.value = '12';
  h.dispatchEvent(new Event('input')); return h.className; })()`);
const fGood = await ev(`(() => { const h = document.getElementById('bgHex'); h.value = '#C81E5A';
  h.dispatchEvent(new Event('input'));
  return JSON.stringify({ cls: h.className, preset: document.getElementById('bgSelect').value,
    color: document.getElementById('bgColor').value }); })()`);
console.log('  非法 "12" →', JSON.stringify(fBad), '| 合法 "#C81E5A" →', fGood);
await sleep(400);
const shotF = await shotData('crimson');
console.log('  取样 RGB:', shotF.px(Math.round(shotF.w * 0.9), Math.round(shotF.h * 0.5)), '目标 200,30,90');

console.log('\n=== G. 焦点在十六进制输入框时按空格：面板不应隐藏（输入框要能吃空格）===');
await ev(`document.getElementById('bgHex').focus()`);
await space(); await sleep(250);
const g = JSON.parse(await state());
console.log('  ', { hidden: g.hidden, uiOpacity: g.uiOpacity });
await ev(`document.getElementById('bgHex').blur()`);

console.log('\n=== H. 切回舞台预设（渐变应恢复，自定义层隐藏）===');
await ev(`window.__viewer.setBackground('stage')`);
await sleep(400);
const h = JSON.parse(await state());
console.log('  ', { preset: h.bgPreset, sceneBg: h.sceneBg, bgDisplay: h.bgDisplay });
await shotData('stage');

console.log('\n=== I. 持久化：选自定义 + 深青 → 重载后应保持 ===');
await ev(`window.__viewer.setBackground('custom', '#2E86AB')`);
await sleep(300);
await call('Page.navigate', { url: URL + '?_t=' + Date.now() });
await sleep(4000);
for (let i = 0; i < 60; i++) {
  const st = await ev(`(document.getElementById('status')||{}).textContent||''`);
  if (/已加载/.test(st)) break;
  await sleep(1000);
}
const i2 = JSON.parse(await state());
console.log('  ', { preset: i2.bgPreset, color: i2.bgColor, hex: i2.bgHex, hidden: i2.hidden, bgDisplay: i2.bgDisplay });
const shotI = await shotData('reload');
console.log('  取样 RGB:', shotI.px(Math.round(shotI.w * 0.9), Math.round(shotI.h * 0.5)), '目标 46,134,171');

console.log('\n--- console errors / exceptions ---');
console.log(logs.length ? logs.join('\n') : '(none)');
await ws.close();
process.exit(logs.some(l => l.startsWith('EXC') || l.startsWith('ERR')) ? 2 : 0);
