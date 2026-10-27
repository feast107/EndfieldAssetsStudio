// CDP：打开 viewer → 选 lastrite → 完全复刻站点 face morph 公式驱动面部骨骼 → 截图
import fs from 'node:fs';
const PORT = process.env.CDP_PORT || '9333';
const BASE = process.env.VIEWER || 'http://127.0.0.1:8765/viewer.html';
const RIGPATH = process.argv[5] || './blink_lastrite.json';
const RIG = JSON.parse(fs.readFileSync(RIGPATH, 'utf8'));
const OUTDIR = process.argv[2] || 'shots';
const WEIGHTS = (process.argv[3] || '0,0.35,0.7,1.0').split(',').map(Number);
const BLINKNAME = process.argv[4] || 'data_facialmorph_anim_blink_02';

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find(t => t.type === 'page');
if (!page) { console.log('NO_PAGE'); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const call = (m, p = {}) => new Promise(res => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method: m, params: p })); });
const ev = async (expr) => {
  const r = await call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  const d = r.result?.exceptionDetails;
  if (d) throw new Error((d.exception?.description || d.text || '').slice(0, 700));
  return r.result?.result?.value;
};
await new Promise(r => { ws.onopen = r; });
await call('Runtime.enable'); await call('Page.enable');

const cur = await ev(`location.href`);
if (!cur || !cur.includes('viewer.html')) {
  await call('Page.navigate', { url: BASE + '?_t=' + Date.now() });
  await new Promise(r => setTimeout(r, 4000));
}
await ev(`(() => { const s=document.getElementById('modelSelect'); if(!s) return;
  const h=[...s.options].find(o=>(o.textContent||'').toLowerCase().includes('lastrite'));
  if(h){ s.value=h.value; s.dispatchEvent(new Event('change')); } })()`);
let ok = false;
for (let i = 0; i < 90; i++) {
  const st = await ev(`(document.getElementById('status')||{}).textContent||''`).catch(() => '');
  if (st && /已加载/.test(st)) { ok = true; break; }
  await new Promise(r => setTimeout(r, 1000));
}
console.log('loaded:', ok);

// —— 站点原版 face morph（照抄 mQ.apply）——
const install = `(() => {
  const v = window.__viewer, T = v.THREE, root = v.getCurrent();
  if (!root) return 'no-root';
  const rig = ${JSON.stringify(RIG)};
  const map = new Map(); root.traverse(o => { if (o.isBone) map.set(o.name, o); });
  const bones = rig.bones.map(n => map.get(n) || null);
  const missing = rig.bones.filter((n, i) => !bones[i]);
  const base = Float32Array.from(rig.base.flat());
  const pose = new Float32Array(base.length);
  const D = Math.PI / 180;
  const q = new T.Quaternion(), qy = new T.Quaternion(), qx = new T.Quaternion();
  const AX = new T.Vector3(1,0,0), AY = new T.Vector3(0,1,0), AZ = new T.Vector3(0,0,1);
  window.__face = {
    missing, boneCount: bones.filter(Boolean).length,
    apply(weights) {
      pose.set(base);
      for (const [name, w] of Object.entries(weights)) {
        const rows = rig.ctrls[name]; if (!rows || !w) continue;
        for (const r of rows) {
          const bi = rig.bones.indexOf(r[0]); if (bi < 0) continue;
          for (let u = 0; u < 6; u++) pose[bi*9+u] += w * r[1+u];
        }
      }
      for (let n = 0; n < bones.length; n++) {
        const b = bones[n]; if (!b) continue; const o = n*9;
        b.position.set(-pose[o], pose[o+1], pose[o+2]);
        q.setFromAxisAngle(AZ, -pose[o+5]*D);
        qy.setFromAxisAngle(AY, -pose[o+4]*D);
        qx.setFromAxisAngle(AX,  pose[o+3]*D);
        q.multiply(qy).multiply(qx);
        b.quaternion.set(q.x, -q.y, -q.z, q.w);
        b.scale.set(pose[o+6], pose[o+7], pose[o+8]);
      }
      root.updateMatrixWorld(true);
      return true;
    },
    blinkAt(t) { // t 秒，取曲线权重
      const bl = rig.blinks[${JSON.stringify(BLINKNAME)}];
      const w = {};
      for (const [grp, parts] of Object.entries(bl.groups)) {
        for (const [ctrl, samples] of parts) {
          const f = Math.min(Math.max(t*bl.rate, 0), samples.length-1);
          const i0 = Math.floor(f), i1 = Math.min(i0+1, samples.length-1);
          w[ctrl] = samples[i0] + (samples[i1]-samples[i0])*(f-i0);
        }
      }
      return w;
    },
    faceCam(dist) {
      const l = map.get('eyeLfJoint') || map.get('eyeLf03Joint');
      const r = map.get('eyeRtJoint') || map.get('eyeRt03Joint');
      if (!l || !r) return 'no-eye';
      const a = l.getWorldPosition(new T.Vector3()), b2 = r.getWorldPosition(new T.Vector3());
      const c = a.clone().add(b2).multiplyScalar(0.5);
      const d = dist || 0.20;
      v.camera.position.set(c.x, c.y + 0.002, c.z + d);
      v.camera.near = 0.001; v.camera.far = 100; v.camera.updateProjectionMatrix();
      v.camera.lookAt(c); v.camera.updateMatrixWorld(true);
      v.controls.target.copy(c); v.controls.update();
      return [c.x, c.y, c.z];
    }
  };
  return 'ok ' + bones.filter(Boolean).length + '/' + rig.bones.length + ' missing=' + missing.join(',');
})()`;
console.log('install:', await ev(install));
console.log('cam:', JSON.stringify(await ev(`JSON.stringify(window.__face.faceCam(0.19))`)));

fs.mkdirSync(OUTDIR, { recursive: true });
// 1) 只看闭眼 ctrl 权重扫描
for (const w of WEIGHTS) {
  await ev(`window.__face.apply({eye_thinkcloseeyes_a_L_ctrl:${w}, eye_thinkcloseeyes_a_R_ctrl:${w}})`);
  await new Promise(r => setTimeout(r, 300));
  const shot = await call('Page.captureScreenshot', { format: 'png' });
  const f = `${OUTDIR}/blink_w${String(w).replace('.', 'p')}.png`;
  fs.writeFileSync(f, Buffer.from(shot.result.data, 'base64'));
  console.log('wrote', f);
}
// 2) 完整眨眼动画帧（含眉毛）
for (const t of [0, 0.09, 0.13, 0.20, 0.25, 0.30, 0.40]) {
  await ev(`window.__face.apply(window.__face.blinkAt(${t}))`);
  await new Promise(r => setTimeout(r, 220));
  const shot = await call('Page.captureScreenshot', { format: 'png' });
  const f = `${OUTDIR}/blinkanim_t${String(Math.round(t*1000)).padStart(3,'0')}.png`;
  fs.writeFileSync(f, Buffer.from(shot.result.data, 'base64'));
  console.log('wrote', f);
}
// 复位
await ev(`window.__face.apply({})`);
console.log('DONE');
process.exit(0);
