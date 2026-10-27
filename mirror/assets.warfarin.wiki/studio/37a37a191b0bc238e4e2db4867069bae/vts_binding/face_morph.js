/**
 * face_morph.js — 源站面部形变（Face Morph）还原实现
 *
 * 数据来自 assets.warfarin.wiki 的 characters/<chr>.face.json：
 *   { bones:[名字], base:[[t3,r3,s3]], ctrls:{名字:[[boneIdx, tx,ty,tz, rx,ry,rz]]},
 *     emotions:{名字:{parts:{组:[[ctrl,权重]]}, blink, interval, range, speed}},
 *     blinks:{名字:{rate, duration, parts:{组:[[ctrl,[每帧权重]]]}}} }
 *
 * 站点原版 apply()（chunks/BKD6jSn4.js 里的 mQ 类）核心三步，已对 GLB 绑定姿态校验
 * （91 骨旋转误差 < 0.03°、位移 0）：
 *
 *   1) pose = base + Σ(weight × ctrlDelta)          // 9 分量/骨：位移3 + 欧拉角3(度) + 缩放3
 *   2) bone.position    = (-pose.x,  pose.y,  pose.z)                  // X 镜像
 *      bone.quaternion  = mir(YZ){ Rz(-rz) · Ry(-ry) · Rx(rx) }        // Y/Z 取反
 *      bone.scale       = (pose.sx, pose.sy, pose.sz)
 *   3) 眨眼 = 一张 0.5s / 60fps 的权重曲线表，直接喂给 ctrl：
 *        eye_thinkcloseeyes_a_{L,R}_ctrl  → 上/下眼睑骨 6 根（位移+旋转都动）
 *        brow_offset_d_{L,R}_ctrl         → 眉毛下沉
 *        eye_scale_d_{L,R}_ctrl           → 瞳孔压扁（该角色数据里没有，自动跳过）
 *
 * 关键点：闭眼不是"转一下眼骨"，而是**位移与旋转成套**的标定值；且位置 X 要取反。
 * 这就是之前纯旋转驱动闭不上眼的原因。
 */

const DEG = Math.PI / 180;
const clamp01 = v => Math.min(1, Math.max(0, v));
const clamp11 = v => Math.min(1, Math.max(-1, v));
const BLINK_GROUPS = new Set(['eyeL', 'eyeR', 'browL', 'browR']);
// 表情自带的「嘴」分组：VTS 接管口型时必须让位，否则情绪的嘴形（权重 1）会和
// 驱动权重叠加，嘴被拉成一团。眨眼组同理（见 BLINK_GROUPS）。
const MOUTH_GROUPS = new Set(['mouth']);
const DEFAULT_EMOTION = 'normala';

/** 情绪名 → 元音口型变体（happy/sad/angry/surprised/normal） */
function variantOf(name) {
  const n = String(name || '').toLowerCase();
  if (n.includes('happy') || n.includes('smile') || n.includes('favour')) return 'happy';
  if (n.includes('sad') || n.includes('worried') || n.includes('pain')) return 'sad';
  if (n.includes('angry') || n.includes('anger') || n.includes('threat') || n.includes('fight')) return 'angry';
  if (n.includes('surpris') || n.includes('afraid') || n.includes('vertigo')) return 'surprised';
  return 'normal';
}

/** 线性插值取样（等同站点 Xb） */
function sampleAt(samples, t, rate) {
  const x = Math.min(Math.max(t * rate, 0), samples.length - 1);
  const i = Math.floor(x);
  const j = Math.min(i + 1, samples.length - 1);
  return samples[i] + (samples[j] - samples[i]) * (x - i);
}

export function createFaceMorph(THREE, rig, root, opts = {}) {
  const bones = rig.bones.map(n => root.getObjectByName(n) || null);
  const missing = rig.bones.filter((n, i) => !bones[i]);

  const base = Float32Array.from(rig.base.flat());
  const pose = new Float32Array(base.length);
  const boneIndex = new Map(rig.bones.map((n, i) => [n, i]));

  const q = new THREE.Quaternion();
  const qy = new THREE.Quaternion();
  const qx = new THREE.Quaternion();
  const AX = new THREE.Vector3(1, 0, 0);
  const AY = new THREE.Vector3(0, 1, 0);
  const AZ = new THREE.Vector3(0, 0, 1);

  const emotions = rig.emotions || {};
  const blinkDefs = rig.blinks || {};
  const ctrls = rig.ctrls || {};

  let emotionName = opts.emotion || DEFAULT_EMOTION;
  if (!emotions[emotionName]) emotionName = Object.keys(emotions)[0] || '';

  let blinkEnabled = opts.blink !== false;
  let blinkTime = null;       // null = 不在眨眼；否则为已播秒数
  let wait = 0;               // 距下次眨眼秒数
  let paused = false;         // 调试锁定（seekBlink 后不自动推进）
  const speed = opts.speed || 1;

  // 外部接管（VTS / 滑块）：非 null 时对应组整体让位，只保留其余表情组 + 这份权重。
  // 眼与嘴分开存 —— 之前共用一份 manual，眼一动就把嘴的权重清掉了（反之亦然）。
  let manualEye = null;
  let manualMouth = null;
  const browFollow = (opts.browFollow === undefined) ? 0.16 : opts.browFollow;

  // 元音口型 ctrl 解析：优先「当前情绪变体」，回落 normal，再回落任意同元音
  const ctrlFor = (names) => {
    for (const n of names) if (ctrls[n]) return n;
    return null;
  };
  const visemeCtrl = (vowel, variant) =>
    ctrlFor([`mouth_${vowel}_${variant}_ctrl`, `mouth_${vowel}_normal_ctrl`]) ||
    (Object.keys(ctrls).find(k => k.startsWith(`mouth_${vowel}_`) && k.endsWith('_ctrl')) || null);

  const emotionDef = () => emotions[emotionName];
  const blinkDef = () => {
    const e = emotionDef();
    return e && e.blink ? blinkDefs[e.blink] : null;
  };

  function restartBlinkWait() {
    blinkTime = null;
    const e = emotionDef();
    wait = e ? (e.interval ?? 0) : 0;
  }
  restartBlinkWait();

  /** 由 ctrl 权重表算出最终骨骼变换 */
  function apply(weights) {
    pose.set(base);
    for (const name in weights) {
      const w = weights[name];
      if (!w) continue;
      const rows = ctrls[name];
      if (!rows) continue;
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        const bi = boneIndex.get(row[0]);
        if (bi === undefined) continue;
        const o = bi * 9;
        // row = [boneName, tx,ty,tz, rx,ry,rz] → 只累加前 6 个分量
        for (let u = 0; u < 6; u++) pose[o + u] += w * row[1 + u];
      }
    }
    for (let n = 0; n < bones.length; n++) {
      const b = bones[n];
      if (!b) continue;
      const o = n * 9;
      b.position.set(-pose[o], pose[o + 1], pose[o + 2]);
      q.setFromAxisAngle(AZ, -pose[o + 5] * DEG);
      qy.setFromAxisAngle(AY, -pose[o + 4] * DEG);
      qx.setFromAxisAngle(AX, pose[o + 3] * DEG);
      q.multiply(qy).multiply(qx);
      b.quaternion.set(q.x, -q.y, -q.z, q.w);
      b.scale.set(pose[o + 6], pose[o + 7], pose[o + 8]);
    }
    root.updateMatrixWorld(true);
  }

  /** 当前眨眼时刻的 ctrl 权重表 */
  function blinkWeights(t) {
    const def = blinkDef();
    if (!def) return null;
    const out = {};
    let primary = null;
    for (const grp in def.parts) {
      for (const [ctrl, samples] of def.parts[grp]) {
        if (!ctrls[ctrl]) continue;             // 站点 ctrls 缺失 → 忽略该 ctrl
        out[ctrl] = clamp01(sampleAt(samples, t, def.rate));
        if (!primary) primary = [ctrl, out[ctrl]];
      }
    }
    return { weights: out, primary };
  }

  /** 组装一帧：表情基础权重 + 眨眼叠加（与站点 update() 一致） */
  function composeFrame() {
    const e = emotionDef();

    // —— 外部接管（VTS 面捕 / 滑块）：被接管的组整体让位，其余表情组保留 ——
    if (manualEye || manualMouth) {
      const out = new Map();
      if (e) for (const g in e.parts) {
        if (manualEye && BLINK_GROUPS.has(g)) continue;
        if (manualMouth && MOUTH_GROUPS.has(g)) continue;
        for (const [c, w] of e.parts[g]) out.set(c, clamp01(w));
      }
      for (const m of [manualEye, manualMouth]) {
        if (!m) continue;
        for (const k in m) if (ctrls[k]) out.set(k, clamp01(m[k]));
      }
      return [...out].map(([ctrl, weight]) => ({ ctrl, weight }));
    }

    const groups = {};
    if (e) for (const g in e.parts) groups[g] = e.parts[g].map(([c, w]) => ({ ctrl: c, weight: w }));

    const def = blinkDef();
    if (!def || blinkTime === null) {
      const flat = [];
      for (const g in groups) flat.push(...groups[g]);
      return flat;
    }
    const t = blinkTime;
    const bw = blinkWeights(t) || { weights: {} };
    const merged = [];
    const touched = new Set();
    for (const g in def.parts) {
      touched.add(g);
      const list = (groups[g] || []).map(p => ({ ...p }));
      if (BLINK_GROUPS.has(g)) {
        const first = def.parts[g].find(([c]) => ctrls[c]);
        const fade = first ? 1 - clamp01(sampleAt(first[1], t, def.rate)) : 1;
        for (const p of list) p.weight = clamp01(p.weight) * fade;
      }
      for (const [ctrl, samples] of def.parts[g]) {
        if (!ctrls[ctrl]) continue;
        const w = clamp01(sampleAt(samples, t, def.rate));
        const hit = list.find(p => p.ctrl === ctrl);
        if (hit) hit.weight = w; else list.push({ ctrl, weight: w });
      }
      merged.push(...list);
    }
    for (const g in groups) if (!touched.has(g)) merged.push(...groups[g]);

    // 相同 ctrl 的多条权重按站点方式"后者覆盖"已经自然成立，这里再做一次去重合并
    const map = new Map();
    for (const p of merged) map.set(p.ctrl, p.weight);
    return [...map].map(([ctrl, weight]) => ({ ctrl, weight }));
  }

  function applyFrame() {
    const list = composeFrame();
    const weights = {};
    for (const p of list) {
      const w = clamp01(p.weight);
      if (w) weights[p.ctrl] = w;
    }
    apply(weights);
    return weights;
  }

  /** 每帧调用：推进眨眼计时，返回是否改动了骨骼 */
  function update(dt) {
    // 眼睛被接管（或 seekBlink 锁定）时不自动眨眼；只接管嘴不影响眨眼
    if (paused || manualEye) return false;
    const e = emotionDef();
    if (!e) return false;
    const def = blinkDef();
    let dirty = false;
    if (def && blinkTime !== null) {
      blinkTime += dt * speed;
      dirty = true;
      if (blinkTime >= def.duration) {
        blinkTime = null;
        wait = (e.interval ?? 0) + Math.random() * (e.range ?? 0);
      }
    } else if (blinkEnabled && def) {
      wait -= dt;
      if (wait <= 0) { blinkTime = 0; dirty = true; }
    }
    if (dirty) applyFrame();
    return dirty;
  }

  function trigger() {
    if (!blinkDef()) return false;
    paused = false;
    manualEye = null; manualMouth = null;
    blinkTime = 0;
    applyFrame();
    return true;
  }

  /**
   * 外部驱动闭眼（VTS 的 EyeOpenLeft/Right → 闭眼量）。
   * l/r: 0=睁 1=全闭（逐眼，可做 wink）。brow: 眉毛下沉权重，缺省按闭眼量比例跟随。
   * 一旦调用即接管眨眼组，直到 clearEyeOverride()。
   */
  function setEyeCloseLR(l, r, brow) {
    const m = {};
    if (ctrls.eye_thinkcloseeyes_a_L_ctrl) m.eye_thinkcloseeyes_a_L_ctrl = clamp01(l);
    if (ctrls.eye_thinkcloseeyes_a_R_ctrl) m.eye_thinkcloseeyes_a_R_ctrl = clamp01(r);
    if (!ctrls.eye_thinkcloseeyes_a_L_ctrl && !ctrls.eye_thinkcloseeyes_a_R_ctrl) return false;

    const b = (brow === undefined)
      ? browFollow * Math.max(clamp01(l), clamp01(r))
      : clamp01(brow);
    if (b > 0) {
      if (ctrls.brow_offset_d_L_ctrl) m.brow_offset_d_L_ctrl = b;
      if (ctrls.brow_offset_d_R_ctrl) m.brow_offset_d_R_ctrl = b;
    }

    // 与上一帧完全相同就跳过（30Hz 轮询下省掉大量 updateMatrixWorld）
    if (manualEye) {
      const ka = Object.keys(m);
      if (ka.length === Object.keys(manualEye).length &&
          ka.every(k => Math.abs((manualEye[k] || 0) - m[k]) < 1e-4)) return true;
    }
    manualEye = m;
    applyFrame();
    return true;
  }

  function clearEyeOverride() {
    if (!manualEye) return false;
    manualEye = null;
    applyFrame();
    return true;
  }

  /**
   * 外部驱动口型（VTS 面捕 / 滑块）。
   *
   * shape = { open, wide, pucker, smile, x, y }
   *   open  0..1  张口（下巴下沉 + 唇张开）→ 元音 a
   *   wide  0..1  咧开（横向拉开）        → 元音 i
   *   pucker 0..1 嘟嘴（前突收圆）        → 元音 u
   *   smile 0..1  微笑（嘴角上扬）        → mouth_happy_m_ctrl
   *   x     -1..1 嘴整体左右              → mouth_offset_l/r_ctrl
   *   y     -1..1 嘴整体上下              → mouth_offset_u/d_ctrl
   *
   * opts.mode  'blend'  = 各通道权重叠加（默认，连续平滑）
   *            'viseme' = 只取最大的那个元音，单一 ctrl（动画式口型，避免叠加畸形）
   * opts.gains 各通道增益；opts.maxSum 叠加模式下的元音权重和上限
   * 返回 false 表示该角色的 face.json 没有任何元音口型 ctrl（不支持嘴部驱动）。
   */
  function setMouth(shape, opts) {
    opts = opts || {};
    const s = shape || {};
    const mode = (opts.mode === 'viseme') ? 'viseme' : 'blend';
    const g = Object.assign(
      { open: 1.5, wide: 0.8, pucker: 1.0, smile: 1.0, x: 1.0, y: 0.6 },
      opts.gains || {});
    const v = opts.variant || variantOf(emotionName);

    const ca = visemeCtrl('a', v), ci = visemeCtrl('i', v), cu = visemeCtrl('u', v);
    if (!ca && !ci && !cu) return false;   // 该角色无元音口型数据

    const val = {
      open:   clamp01(s.open)   * (g.open   || 0),
      wide:   clamp01(s.wide)   * (g.wide   || 0),
      pucker: clamp01(s.pucker) * (g.pucker || 0)
    };

    const out = {};
    if (mode === 'viseme') {
      let best = null, bestV = 0;
      for (const [k, c] of [['open', ca], ['wide', ci], ['pucker', cu]]) {
        if (c && val[k] > bestV) { bestV = val[k]; best = c; }
      }
      if (best) out[best] = Math.min(1, bestV);
    } else {
      if (ca && val.open   > 0) out[ca] = val.open;
      if (ci && val.wide   > 0) out[ci] = val.wide;
      if (cu && val.pucker > 0) out[cu] = val.pucker;
      const maxSum = (opts.maxSum == null) ? 1.0 : opts.maxSum;
      let sum = 0;
      for (const k in out) sum += out[k];
      if (sum > maxSum) for (const k in out) out[k] *= maxSum / sum;
    }

    // 微笑：大/中/小三档取中档（部分角色只有 l/s，ctrlFor 会自动回落）
    const smileCtrl = ctrlFor(['mouth_happy_m_ctrl', 'mouth_happy_l_ctrl', 'mouth_happy_s_ctrl']);
    if (smileCtrl) {
      const w = clamp01(s.smile) * (g.smile || 0);
      if (w > 0) out[smileCtrl] = Math.min(1, w);
    }

    // 横向 / 纵向整体位移（很小的量，主要做「说话时嘴往边上跑」的辅助）
    const sx = clamp11(s.x) * (g.x || 0), sy = clamp11(s.y) * (g.y || 0);
    if (sx !== 0) {
      const c = sx > 0 ? ctrlFor(['mouth_offset_r_ctrl']) : ctrlFor(['mouth_offset_l_ctrl']);
      if (c) out[c] = Math.min(1, Math.abs(sx));
    }
    if (sy !== 0) {
      const c = sy > 0 ? ctrlFor(['mouth_offset_u_ctrl']) : ctrlFor(['mouth_offset_d_ctrl']);
      if (c) out[c] = Math.min(1, Math.abs(sy));
    }

    // 与上一帧完全相同就跳过（30Hz 轮询下省掉大量 updateMatrixWorld）
    if (manualMouth) {
      const ka = Object.keys(out);
      if (ka.length === Object.keys(manualMouth).length &&
          ka.every(k => Math.abs((manualMouth[k] || 0) - out[k]) < 1e-4)) return true;
    }
    manualMouth = out;
    applyFrame();
    return true;
  }

  function clearMouthOverride() {
    if (!manualMouth) return false;
    manualMouth = null;
    applyFrame();
    return true;
  }

  return {
    ok: bones.some(Boolean),
    bones,
    missing,
    get emotion() { return emotionName; },
    emotions: Object.keys(emotions),
    get blinking() { return blinkTime !== null; },
    get blinkEnabled() { return blinkEnabled; },
    setBlinkEnabled(v) {
      if (v === blinkEnabled) return;
      blinkEnabled = !!v;
      restartBlinkWait();
    },
    setEmotion(name, instant = false) {
      if (!emotions[name]) return false;
      emotionName = name;
      restartBlinkWait();
      if (instant && blinkEnabled) blinkTime = 0;
      applyFrame();
      return true;
    },
    /** 直接按权重表驱动（给 VTS / 滑块用），会暂停自动眨眼一拍 */
    applyWeights(weights) { apply(weights); },
    /** 0..1 → 闭眼量（1 = 完全闭合），左右同步；会接管眨眼组 */
    setEyeClose(v) { return setEyeCloseLR(v, v); },
    /** 逐眼闭眼 0..1（VTS 用；可做 wink），会接管眨眼组 */
    setEyeCloseLR,
    /** 解除 VTS / 手动接管，回到自动眨眼 */
    clearEyeOverride,
    get eyeOverride() { return !!manualEye; },
    /** VTS 口型驱动：{open,wide,pucker,smile,x,y} + {mode,gains,maxSum}；接管情绪的嘴分组 */
    setMouth,
    /** 解除口型接管，回到表情自带的嘴形 */
    clearMouthOverride,
    get mouthOverride() { return !!manualMouth; },
    /** 该角色是否支持元音口型（a/i/u 至少一个 ctrl 存在） */
    get mouthCapable() { return !!(visemeCtrl('a', 'normal') || visemeCtrl('i', 'normal') || visemeCtrl('u', 'normal')); },
    /** 0..1 → 眉毛下沉（眨眼时站点会给到 0.16） */
    setBrowDown(v) {
      const w = clamp01(v);
      manualEye = null; manualMouth = null;
      apply({ brow_offset_d_L_ctrl: w, brow_offset_d_R_ctrl: w });
    },
    reset() { paused = false; manualEye = null; manualMouth = null; apply({}); },
    trigger,
    update,
    blinkWeights,
    /** 调试：锁定在眨眼的某一秒（不会自动推进） */
    seekBlink(t) { manualEye = null; paused = true; blinkTime = t; return applyFrame(); },
    /** 解除 seekBlink 的锁定，回到实时眨眼 */
    resume() { paused = false; manualEye = null; blinkTime = null; restartBlinkWait(); },
  };
}

/** 读取并规范化 face.json（boneIdx → 骨名） */
export async function loadFaceRig(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`face.json ${r.status}`);
  const j = await r.json();
  if (!Array.isArray(j.bones) || !j.blinks) throw new Error('face.json 结构不符');
  const ctrls = {};
  for (const name in j.ctrls) {
    ctrls[name] = j.ctrls[name].map(row => [j.bones[row[0]], ...row.slice(1, 7)]);
  }
  return { bones: j.bones, base: j.base, ctrls, blinks: j.blinks, emotions: j.emotions || {} };
}
