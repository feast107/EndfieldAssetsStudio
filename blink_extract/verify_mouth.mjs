/**
 * verify_mouth.mjs — 验证 VTS 口型链路
 *
 * 覆盖三层：
 *   A. face_morph.setMouth() 是否真的动到嘴部骨骼（世界坐标实测开合量）
 *   B. VTSBinding.update({MouthOpen:...}) 端到端：参数探测 → 平滑 → ctrl 权重
 *   C. 情绪的 mouth 分组是否让位（VTS 接管时不能被叠加）
 *   D. UI 面板控件（勾选框/模式/增益）是否接线
 *
 * 用法：node verify_mouth.mjs [tag]
 * 依赖：无头 Chrome 已在 9333 开调试端口；静态服务在 8765（可用 BASE 覆盖）
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';

const BASE = process.env.BASE || 'http://127.0.0.1:8765';
const TAG = process.argv[2] || 'mouth';
const SHOTS = path.join(process.cwd(), 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
const ok = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

// ---------- CDP ----------
async function cdp(pathname) {
  const r = await fetch(`http://127.0.0.1:9333${pathname}`);
  return r.json();
}
async function waitReady() {
  for (let i = 0; i < 40; i++) {
    try { const v = await cdp('/json/version'); if (v.webSocketDebuggerUrl) return; } catch (e) {}
    await new Promise(r => setTimeout(r, 300));
  }
  throw new Error('Chrome 调试端口未就绪');
}
async function evalIn(ws, expr, awaitPromise = false) {
  const id = ++evalIn._id;
  const msg = {
    id, method: 'Runtime.evaluate',
    params: { expression: expr, awaitPromise, returnByValue: true }
  };
  return new Promise((resolve, reject) => {
    const onMsg = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== id) return;
      ws.removeEventListener('message', onMsg);
      if (m.result && m.result.exceptionDetails) {
        reject(new Error(JSON.stringify(m.result.exceptionDetails.exception?.description || m.result.exceptionDetails)));
        return;
      }
      resolve(m.result?.result?.value);
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify(msg));
  });
}
evalIn._id = 0;

async function openTab(url) {
  const list = await cdp('/json/list');
  // 复用或新建
  const t = list.find(x => x.type === 'page');
  const target = t || await cdp('/json/new?' + encodeURIComponent(url));
  if (!t) await new Promise(r => setTimeout(r, 800));
  return target;
}

async function main() {
  await waitReady();
  const list = await cdp('/json/list');
  const page = list.find(x => x.type === 'page');
  if (!page) throw new Error('没有可用的 page target');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r, { once: true }));

  const send = (method, params) => new Promise(res => {
    const id = Math.floor(Math.random() * 1e6);
    const onMsg = ev => {
      const m = JSON.parse(ev.data);
      if (m.id === id) { ws.removeEventListener('message', onMsg); res(m.result); }
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send('Page.enable', {});
  await send('Runtime.enable', {});
  await send('Page.navigate', { url: `${BASE}/viewer.html` });
  await new Promise(r => setTimeout(r, 1500));

  // 等模型 + face 就绪
  let ready = null;
  for (let i = 0; i < 60; i++) {
    ready = await evalIn(ws, `!!(window.__viewer && window.__viewer.getHead && window.__viewer.getHead() && window.__face)`);
    if (ready) break;
    await new Promise(r => setTimeout(r, 500));
  }
  ok('viewer + face 就绪', !!ready);
  if (!ready) { finish(); return; }

  // ---------- A. face_morph.setMouth 直接驱动 ----------
  const setupA = `
    (() => {
      const f = window.__face;
      const T = window.__viewer.THREE;
      const scene = window.__viewer.scene;
      const byName = n => { let h=null; scene.traverse(o=>{ if(!h && o.name===n) h=o; }); return h; };
      window.__mouthProbe = () => {
        const a = byName('faceMdToothUpJoint'), b = byName('faceMdToothDnJoint');
        const jaw = byName('jawJoint');
        const mup = byName('lipMupJoint'), mdn = byName('lipMdnJoint');
        const w = o => o ? o.getWorldPosition(new T.Vector3()) : null;
        const d = (p,q) => (p&&q)? p.distanceTo(q) : null;
        const pa=w(a), pb=w(b), pmup=w(mup), pmdn=w(mdn);
        return {
          teethGap: d(pa,pb),
          lipGap: d(pmup,pmdn),
          jawQuat: jaw ? jaw.quaternion.toArray().map(n=>+n.toFixed(5)) : null
        };
      };
      window.__mouthCapable = f.mouthCapable;
      return { capable: f.mouthCapable, emotions: f.emotions.length };
    })()
  `;
  const info = await evalIn(ws, setupA);
  console.log('   face:', JSON.stringify(info));
  ok('该角色支持元音口型 (mouthCapable)', info.capable === true);

  await evalIn(ws, `window.__face.setMouth({open:0, wide:0, pucker:0, smile:0, x:0, y:0})`);
  await new Promise(r => setTimeout(r, 250));
  const base = await evalIn(ws, `window.__mouthProbe()`);

  await evalIn(ws, `window.__face.setMouth({open:1, wide:0, pucker:0, smile:0, x:0, y:0})`);
  await new Promise(r => setTimeout(r, 250));
  const opened = await evalIn(ws, `window.__mouthProbe()`);
  console.log('   base  :', JSON.stringify(base));
  console.log('   open=1:', JSON.stringify(opened));
  const dTeeth = (opened.teethGap ?? 0) - (base.teethGap ?? 0);
  const dLip = (opened.lipGap ?? 0) - (base.lipGap ?? 0);
  ok('open=1 牙齿间距变大（嘴张开）', dTeeth > 1e-5, `Δteeth=${dTeeth.toExponential(2)} Δlip=${dLip.toExponential(2)}`);
  ok('open=1 唇间距变大', dLip > 1e-6, `Δlip=${dLip.toExponential(2)}`);

  // 嘟嘴 / 咧嘴 / 微笑 各自是否有可测量的变化
  const variants = { pucker: 'pucker', wide: 'wide', smile: 'smile' };
  for (const k of Object.keys(variants)) {
    await evalIn(ws, `window.__face.setMouth({open:0, wide:0, pucker:0, smile:0, x:0, y:0})`);
    await new Promise(r => setTimeout(r, 200));
    const b0 = await evalIn(ws, `window.__mouthProbe()`);
    await evalIn(ws, `window.__face.setMouth({${k}:1})`);
    await new Promise(r => setTimeout(r, 200));
    const b1 = await evalIn(ws, `window.__mouthProbe()`);
    const dd = Math.abs((b1.teethGap ?? 0) - (b0.teethGap ?? 0)) + Math.abs((b1.lipGap ?? 0) - (b0.lipGap ?? 0));
    ok(`${k}=1 有形变`, dd > 1e-6, `Δ=${dd.toExponential(2)}`);
  }

  // viseme 模式：只取最大元音 → open=1 时应只有 1 个 ctrl
  const vis = await evalIn(ws, `
    (() => {
      const f = window.__face;
      f.setMouth({open:1, wide:0.3, pucker:0.2}, {mode:'viseme'});
      return 1;
    })()
  `);
  ok('viseme 模式不报错', vis === 1);

  // ---------- B. 端到端：VTSBinding.update({MouthOpen}) ----------
  const setupB = `
    (() => {
      const b = window.VTSBinding.create();
      b.init(window.__viewer);
      b.setFace(window.__face);
      b.setMouth({ smoothing: 0, enabled: true, mode: 'blend' });
      window.__b = b;
      return !!b.bone;
    })()
  `;
  const bOk = await evalIn(ws, setupB);
  ok('VTSBinding 初始化（含头部骨）', bOk === true);

  // 闭合 → 记录基准
  for (let i = 0; i < 6; i++) await evalIn(ws, `window.__b.update({MouthOpen:0, MouthSmile:0})`);
  const s0 = await evalIn(ws, `({ probe: window.__mouthProbe(), seen: window.__b.mouthSeen, m: {...window.__b.mouth} })`);
  ok('收到 MouthOpen → mouthSeen=true', s0.seen === true, JSON.stringify(s0.m));

  for (let i = 0; i < 6; i++) await evalIn(ws, `window.__b.update({MouthOpen:0.9, MouthSmile:0.6})`);
  const s1 = await evalIn(ws, `({ probe: window.__mouthProbe(), m: {...window.__b.mouth} })`);
  console.log('   VTS open=0.9:', JSON.stringify(s1));
  const d2 = (s1.probe.teethGap ?? 0) - (s0.probe.teethGap ?? 0);
  ok('VTS MouthOpen=0.9 → 嘴张开', d2 > 1e-5, `Δteeth=${d2.toExponential(2)} open=${s1.m.open?.toFixed(2)} smile=${s1.m.smile?.toFixed(2)}`);

  // 平滑：smoothing 大时不会一帧到位
  const smooth = await evalIn(ws, `
    (() => {
      const b = window.__b;
      b.setMouth({ smoothing: 0.9 });
      b.mouth = { open:0, wide:0, pucker:0, smile:0, x:0, y:0 };
      b.update({ MouthOpen: 1 });
      return b.mouth.open;
    })()
  `);
  ok('平滑生效（单帧只走一小步）', smooth > 0 && smooth < 0.35, 'one-step open=' + (smooth ?? 0).toFixed(3));

  // VTS 不再给嘴部参数 → 交还（mouthSeen=false 且 mouthOverride 解除）
  const rel = await evalIn(ws, `
    (() => {
      const b = window.__b;
      b.setMouth({ smoothing: 0 });
      b.update({ MouthOpen: 0.8 });
      const before = b.mouthSeen;
      b.update({ FaceAngleX: 5 });   // 完全没有嘴部参数
      return { before, after: b.mouthSeen, override: b._mouthOverride, faceOverride: window.__face.mouthOverride };
    })()
  `);
  ok('VTS 无嘴部参数时解除接管', rel.after === false && rel.override === false && rel.faceOverride === false, JSON.stringify(rel));

  // ---------- C. 情绪 mouth 分组让位 ----------
  const emoTest = await evalIn(ws, `
    (() => {
      const f = window.__face;
      // 找一个带 mouth 分组的情绪
      const probe = (name) => {
        f.setEmotion(name);
        return name;
      };
      // 用默认情绪测试：接管嘴后，情绪里 mouth 组的 ctrl 不应出现
      const before = f.mouthOverride;
      f.setMouth({ open: 0.8 });
      const after = f.mouthOverride;
      return { before, after };
    })()
  `);
  ok('setMouth 后 mouthOverride=true', emoTest.after === true, JSON.stringify(emoTest));

  // ---------- D. UI 控件 ----------
  // 换一个露嘴的角色（chr_0002 戴面罩，看不出嘴形变化）
  const switched = await evalIn(ws, `
    (() => {
      const sel = document.getElementById('modelSelect');
      const opt = [...sel.options].find(o => (o.textContent || '').includes('chen') || (o.value || '').includes('chen'));
      if (!opt) return null;
      sel.value = opt.value;
      sel.dispatchEvent(new Event('change'));
      return opt.value;
    })()
  `, true);
  ok('切换到露嘴角色 chr_0005_chen', !!switched, String(switched));
  let ready2 = null;
  for (let i = 0; i < 60; i++) {
    ready2 = await evalIn(ws, `!!(window.__viewer && window.__viewer.getHead && window.__viewer.getHead() && window.__face && window.__face.mouthCapable !== undefined && window.__viewer.getCurrent && window.__viewer.getCurrent())`);
    if (ready2) break;
    await new Promise(r => setTimeout(r, 500));
  }
  ok('新模型 face 就绪', !!ready2);

  const ui = await evalIn(ws, `
    (() => {
      const ids = ['vtsMouth','mouthMode','mouthOpenGain','mouthWideGain','mouthPuckerGain','mouthSmileGain','mouthSmooth','mouthXInvert','mouthRawTxt','mouthCalOpen','mouthCalClose','mouthCalReset'];
      const miss = ids.filter(i => !document.getElementById(i));
      // 拖动增益滑块：验证回显 + localStorage 持久化
      const el = document.getElementById('mouthOpenGain');
      el.value = '2.4'; el.dispatchEvent(new Event('input'));
      const val = document.getElementById('mouthOpenGainVal').textContent;
      const saved = JSON.parse(localStorage.getItem('vtsMouth') || 'null');
      return { miss, val, savedGain: saved && saved.gains ? saved.gains.open : null };
    })()
  `);
  ok('口型 UI 控件齐全', ui.miss.length === 0, ui.miss.length ? '缺: ' + ui.miss.join(',') : '12 项');
  ok('增益滑块 → 回显 + localStorage', ui.val === '2.40' && Math.abs((ui.savedGain ?? 0) - 2.4) < 1e-6,
    `val=${ui.val} saved=${ui.savedGain}`);

  // 截图：闭合 vs 张开 vs 嘟嘴（换模型后旧骨失效，先重绑）
  await evalIn(ws, `
    (() => {
      const b = window.__b;
      b.init(window.__viewer);
      b.setFace(window.__face);
      b.setMouth({ smoothing: 0 });
      return 1;
    })()
  `);
  await evalIn(ws, `window.__b.setMouth({smoothing:0}); for(let i=0;i<4;i++) window.__b.update({MouthOpen:0});`);
  await shot(ws, send, `${TAG}_closed.png`);
  await evalIn(ws, `for(let i=0;i<6;i++) window.__b.update({MouthOpen:0.95});`);
  await shot(ws, send, `${TAG}_open.png`);
  await evalIn(ws, `for(let i=0;i<6;i++) window.__b.update({MouthOpen:0.2, MouthPucker:0.9});`);
  await shot(ws, send, `${TAG}_pucker.png`);

  finish();

  async function shot(ws, send, name) {
    await new Promise(r => setTimeout(r, 400));
    const r = await send('Page.captureScreenshot', { format: 'png' });
    const buf = Buffer.from(r.data, 'base64');
    fs.writeFileSync(path.join(SHOTS, name), buf);
    console.log('   shot ->', name, (buf.length / 1024).toFixed(0) + 'KB');
  }

  function finish() {
    const pass = results.filter(r => r.pass).length;
    console.log(`\n==== ${pass}/${results.length} 通过 ====`);
    ws.close();
    process.exit(pass === results.length ? 0 : 1);
  }
}

main().catch(e => { console.error('ERR', e); process.exit(2); });
