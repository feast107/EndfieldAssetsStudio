// 诊断：自定义纯色被压暗（疑似画布 alpha != 0）→ 直接读 drawingBuffer 的 RGBA
const list = await (await fetch('http://127.0.0.1:9333/json/list')).json();
const page = list.find(t => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const call = (m, p = {}) => new Promise(res => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method: m, params: p })); });
const ev = async (expr) => {
  const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 500));
  return r.result?.result?.value;
};
await new Promise(r => { ws.onopen = r; });
await call('Runtime.enable');

const probe = `(async () => {
  const v = window.__viewer, gl = v.renderer.getContext();
  return await new Promise(res => requestAnimationFrame(() => {
    v.composer.render();
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const out = {};
    for (const [name, fx, fy] of [['bg', 0.9, 0.5], ['corner', 0.97, 0.97]]) {
      const b = new Uint8Array(4);
      gl.readPixels(Math.floor(w * fx), Math.floor(h * fy), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, b);
      out[name] = [...b];
    }
    out.clearAlpha = v.renderer.getClearAlpha();
    out.passes = v.composer.passes.map(p => p.constructor.name + (p.renderToScreen ? '*' : ''));
    res(JSON.stringify(out));
  }));
})()`;

console.log('current:', await ev(probe));

for (const p of ['black', 'white', 'grey', 'stage']) {
  await ev(`window.__viewer.setBackground(${JSON.stringify(p)})`);
  await new Promise(r => setTimeout(r, 350));
  console.log(p.padEnd(6), await ev(probe));
}

await ev(`(() => { const v = document.getElementById('vignette'); v.checked = false; v.dispatchEvent(new Event('change')); })()`);
await ev(`window.__viewer.setBackground('custom', '#808080')`);
await new Promise(r => setTimeout(r, 350));
console.log('custom', await ev(probe));

// 试着把最后一遍的混合关掉看看 alpha 变化
console.log('alphaTest:', await ev(`(() => {
  const c = window.__viewer.composer;
  const info = c.passes.map(p => ({ n: p.constructor.name, blend: p.material ? p.material.blending : (p.finalPass && p.finalPass.material ? p.finalPass.material.blending : null),
    transparent: p.material ? p.material.transparent : null }));
  return JSON.stringify(info);
})()`));
await ws.close();
process.exit(0);
