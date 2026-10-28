/*
 * vts_binding.js — 路线 B：VTS 面捕 → 现有 three.js viewer（仅头部，无表情）
 *
 * 依赖：window.__viewer（viewer.html 暴露了 { THREE, scene, camera, controls, getHead() }）
 *
 * ── VTS Public API 事实（已核对官方 README，别再踩）───────────────
 * 1) 没有 FaceTrackingDataRequest / VTSExpressionAnalysisRequest 这种东西。
 *    实时面捕值只能通过「输入参数」读：
 *      · InputParameterListRequest → 一次拿到全部参数当前值（首选）
 *      · ParameterValueRequest     → 按名单独取（兜底）
 *    参数名：FaceAngleX/Y/Z（度，默认 ±30）、FacePositionX/Y/Z。
 * 2) 未认证时只允许 3 个请求：[APIStateRequest, AuthenticationTokenRequest, AuthenticationRequest]
 *    其它一律回 APIError errorID=8 "Current session is not authenticated"。
 *    → 必须严格检查 AuthenticationResponse.data.authenticated === true，否则后面全是失败。
 *
 * 用法（浏览器侧）：
 *   const b = VTSBinding.create(); b.init();
 *   b.update({ faceFound:true, angleX:-5, angleY:12, angleZ:0 });   // 自己喂（度）
 *   b.connectVTS(null, { onState, onData });                        // 直连 VTS
 */
(function (global) {
  'use strict';

  const DEG2RAD = Math.PI / 180;
  const clamp01 = v => (v > 1 ? 1 : (v < 0 ? 0 : v));

  // 深合并：vts_mapping.json 只写了 vts.port / vts.pollMs 这类「局部覆盖」，
  // 若用浅合并会清掉 DEFAULTS 里的 vts.host / vts.probeMs。递归合并可保留默认值。
  function isPlainObject(o) {
    return o && typeof o === 'object' && !Array.isArray(o) &&
      (o.constructor === Object || Object.getPrototypeOf(o) === null);
  }
  function mergeDeep(target, src) {
    if (!isPlainObject(target) || !isPlainObject(src)) return src;
    for (const k of Object.keys(src)) {
      if (isPlainObject(src[k]) && isPlainObject(target[k])) target[k] = mergeDeep(target[k], src[k]);
      else target[k] = src[k];
    }
    return target;
  }

  // 需要读取的 VTS 输入参数（名字与官方默认参数一致；角度单位=度）
  const TRACK_PARAMS = [
    'FaceAngleX', 'FaceAngleY', 'FaceAngleZ',
    'FacePositionX', 'FacePositionY', 'FacePositionZ'
  ];

  // 眼部候选参数名（VTS 默认 1=睁 0=闭；不同版本/自定义模型命名有差异，按序探测）
  const EYE_LEFT = ['EyeOpenLeft', 'EyeLeftOpen', 'EyeOpen'];
  const EYE_RIGHT = ['EyeOpenRight', 'EyeRightOpen', 'EyeOpen'];

  // ---- 口型候选参数名（VTS 面捕的嘴部通道；按序探测，取第一个存在的）----
  // 说明：VTS 只有在「追踪到脸 + 模型带这些参数」时才会给值，
  //       一个都给不出来 → 自动交还给表情自带的嘴形（不接管）。
  const MOUTH_OPEN   = ['MouthOpen', 'JawOpen', 'MouthOpenY'];
  const MOUTH_WIDE   = ['MouthWide', 'MouthStretchLeft', 'MouthStretchRight'];
  const MOUTH_PUCKER = ['MouthPucker', 'MouthFunnel'];
  const MOUTH_SMILE  = ['MouthSmile', 'MouthSmileLeft', 'MouthSmileRight'];
  const MOUTH_X      = ['MouthX', 'JawX'];
  const MOUTH_Y      = ['MouthY', 'JawZ'];

  // ---- 默认配置（可被同目录 vts_mapping.json 覆盖）----
  const DEFAULTS = {
    // 头部「参考骨」（面部光照基用它，viewer 内部也是这个）：Head_Local
    // 但它通常是叶子骨、不参与蒙皮 → init() 会沿父链自动上溯到真正驱动网格的 deform 骨
    bone: 'Head_Local',
    fallbackBones: ['Head_Local', 'Head', 'head', 'Neck', 'neck', 'Root'],
    head: {
      enabled: true,
      maxRad: 0.75,       // 单轴最大转角（弧度 ≈ 43°），防抽搐
      deadzone: 1.0,      // 死区（单位：度）
      smoothing: 0.35,    // 0=瞬发；~0.3 顺滑（每次更新朝目标插值 1-smoothing）
      // ⚠⚠ 轴归属：VTS 官方文档「Supported INPUT parameters」原文
      //      FaceAngleX → face right/left rotation （左右转头 = yaw）
      //      FaceAngleY → face up/down    rotation （上下点头 = pitch）
      //      FaceAngleZ → face lean       rotation （歪头     = roll）
      //    早期按 three.js 的习惯写成 X=pitch / Y=yaw，结果人左右转头 → 模型抬头、
      //    人抬头 → 模型转脸（两轴对称互换）。别再改回去。
      //    invert：绕世界 +Y 正转 = 模型脸转向画面右侧；绕世界 +X 正转 = 低头。
      //    VTS 的 FaceAngleY 正值按 Live2D 惯例是「抬头」，故 pitch 需要取反。
      //    若你的摄像头是镜像的、左右也反了 → 面板「左右反转」勾上（写 yaw.invert）。
      yaw:   { param: 'angleX', axis: 'y', scale: DEG2RAD, invert: false },
      pitch: { param: 'angleY', axis: 'x', scale: DEG2RAD, invert: true },
      roll:  { param: 'angleZ', axis: 'z', scale: DEG2RAD, invert: false }
    },
    // 身体微动：头部 yaw（左右转头）→ 整个模型根水平微移，幅度可调（UI 滑块 0~0.2）
    bodySway: {
      enabled: true,
      range: 0.04,       // 最大水平位移（世界单位）；面板滑块 0~0.2
      gain: 1.0,         // yaw 满量程时的位移比例（保留扩展）
      smoothing: 0.3,    // 比头部稍慢 →「跟随/滞后」感（0=瞬发，越大越「慢半拍」）
      invert: false      // true → 反向摆动（默认与转头同向）
    },
    lean: {
      enabled: false,     // 先不开：头不平移（如需「探头」再开）
      x: { param: 'posX', scale: 0.004, invert: false },
      y: { param: 'posY', scale: 0.004, invert: false }
    },
    // ---- 眼部：VTS EyeOpen* → face_morph.setEyeCloseLR(1-v) ----
    // VTS 语义：1 = 完全睁开，0 = 闭合（自带真人眨眼波形）。模型侧要的是「闭眼量」，故取 1-v。
    eyes: {
      enabled: true,
      leftParams: EYE_LEFT,
      rightParams: EYE_RIGHT,
      swap: false,        // true → 左右对调（觉得 wink 闭反了眼睛时改这个）
      smoothing: 0.5,     // 睁开方向每帧插值比例（0=瞬发）；闭合固定走 0.85 以跟上眨眼
      minDelta: 0.004,    // 闭眼量变化小于此值不重绘
      // 量程映射：VTS 的 EyeOpen* 常常到不了 1（个体眼型/追踪距离/戴眼镜都会压低上限），
      // 直接把 raw 当 0..1 用 → 人全睁开模型也停在半睁。这里把 [openMin, openMax] 拉满：
      //   open = clamp((raw - openMin) / (openMax - openMin), 0, 1)
      openMin: 0,         // raw 低于此值 = 完全闭合
      openMax: 1          // raw 高于此值 = 完全睁开（可被 UI 标定/拖拽覆盖）
    },
    // ---- 口型：VTS 嘴部参数 → face_morph 的元音口型 ctrl（a/i/u + happy + offset）----
    // 每个通道独立平滑；open 额外支持量程标定（和眼部一样：raw 常常到不了 1）。
    // mode: 'blend' = 各通道叠加（连续） | 'viseme' = 只取最大的元音（动画式口型）
    mouth: {
      enabled: true,
      mode: 'blend',
      smoothing: 0.4,     // 0=瞬发；0.4 左右跟说话节奏刚好（太大嘴会"拖"）
      minDelta: 0.004,    // 变化小于此值不重绘（省掉每帧 updateMatrixWorld）
      deadzone: 0.02,     // 张口量死区，压住呼吸/噪声引起的抖动
      maxSum: 1.0,        // 叠加模式下元音权重之和的上限（防嘴被拉变形）
      open:   { params: MOUTH_OPEN,   gain: 1.6, min: 0, max: 1, invert: false },
      wide:   { params: MOUTH_WIDE,   gain: 0.8, invert: false },
      pucker: { params: MOUTH_PUCKER, gain: 1.0, invert: false },
      smile:  { params: MOUTH_SMILE,  gain: 0.9, invert: false },
      x:      { params: MOUTH_X,      gain: 0.8, invert: false },
      y:      { params: MOUTH_Y,      gain: 0.5, invert: false }
    },
    expression: {
      enabled: false,     // 模型静态脸：0 morph target、无面部骨骼 → 表情参数暂禁用
      note: '模型无 morph target、无面部骨骼，表情参数不接'
    },
    vts: { host: 'localhost', port: 8001, pollMs: 33, probeMs: 800 },
    debug: false          // true → 控制台打印收到的原始参数
  };

  function findBone(scene, name) {
    let hit = null;
    scene.traverse(o => { if (!hit && o.name === name) hit = o; });
    return hit;
  }

  // 收集所有 SkinnedMesh 的骨骼（对象引用集合）——用来判断某根骨是否真的驱动网格
  function collectSkinBones(scene) {
    const set = new Set();
    scene.traverse(o => {
      if (o.isSkinnedMesh && o.skeleton && o.skeleton.bones) {
        for (const b of o.skeleton.bones) set.add(b);
      }
    });
    return set;
  }

  // 从给定骨沿父链上溯，找到第一根「真正参与蒙皮」的骨（deform bone）。
  // 典型情况：Head_Local 只是面部光照参考叶骨，父骨 Bip001_Head 才是驱动网格的骨。
  function resolveDeformBone(bone, skinBones) {
    let p = bone, hops = 0;
    while (p && hops < 8) {
      if (skinBones.has(p)) return { bone: p, hops };
      p = p.parent; hops++;
    }
    return { bone: bone, hops: -1 };
  }

  function nearestBoneToHead(scene, T, headPos) {
    let best = null, bestD = Infinity;
    scene.traverse(o => {
      if (o === scene) return;
      if (!o.isBone && !o.isObject3D) return;
      const p = o.getWorldPosition(new T.Vector3());
      const d = p.distanceTo(headPos);
      if (d < bestD) { bestD = d; best = o; }
    });
    return best;
  }

  function defaultTokenStore() {
    try {
      if (typeof localStorage !== 'undefined') {
        return {
          get: () => localStorage.getItem('VTS_AUTH_TOKEN') || null,
          set: (t) => { if (t) localStorage.setItem('VTS_AUTH_TOKEN', t); else localStorage.removeItem('VTS_AUTH_TOKEN'); },
          clear: () => localStorage.removeItem('VTS_AUTH_TOKEN')
        };
      }
    } catch (e) {}
    let mem = null;
    return { get: () => mem, set: (t) => { mem = t; }, clear: () => { mem = null; } };
  }

  // 从参数列表（[{name,value},...]）转成归一化对象
  function paramsToObj(list, out) {
    out = out || {};
    for (const p of list || []) {
      if (!p || !p.name) continue;
      const v = (typeof p.value === 'number') ? p.value : parseFloat(p.value);
      if (!isNaN(v)) out[p.name] = v;
    }
    return out;
  }

  class VTSBinding {
    constructor(cfg) {
      this.cfg = JSON.parse(JSON.stringify(DEFAULTS));
      if (cfg) mergeDeep(this.cfg, cfg);
      this.bone = null;
      this.restQuat = null;
      this.smoothed = { x: 0, y: 0, z: 0 };
      this.viewer = null;
      this._q = null; this._e = null;
      this._ws = null;
      this._mode = null;          // 'list' | 'param'
      this._vals = {};            // 参数名 → 当前值
      this._paramIdx = 0;
      this._authed = false;
      this._closed = false;
      this.last = null;           // 最近一次归一化输入（调试/UI 用）

      // 面部形变层（face_morph.js 实例）；设置后眼部参数会自动驱动它
      this.face = null;
      this.eyeClose = { l: 0, r: 0 };   // 平滑后的闭眼量 0..1
      this.eyeSeen = false;             // VTS 是否真的提供了眼部参数
      this.eyeRaw = { l: null, r: null };   // VTS 原始睁眼值（UI 回显/标定用）
      this.eyePeak = { l: null, r: null };  // 近期 raw 峰值（标定「全睁」）
      this.eyeTrough = { l: null, r: null };// 近期 raw 谷值（标定「全闭」）
      this._eyeForce = false;           // true → 下一帧无视 minDelta 强制重绘
      this._eyeOverride = false;        // 当前是否接管了模型眨眼

      // 口型（VTS 嘴部通道 → 元音口型 ctrl）
      this.mouth = { open: 0, wide: 0, pucker: 0, smile: 0, x: 0, y: 0 };  // 平滑后的值
      this.mouthSeen = false;           // VTS 是否真的提供了嘴部参数
      this.mouthRaw = null;             // 原始值（UI 回显 / 标定用）
      this.mouthPeak = null;            // open 近期峰值（标定「张大」）
      this.mouthTrough = null;          // open 近期谷值（标定「闭合」）
      this._mouthForce = false;         // true → 下一帧无视 minDelta 强制重绘
      this._mouthOverride = false;      // 当前是否接管了模型嘴形

      // 身体微动：头部 yaw 带动整个模型根水平微移
      this.modelRoot = null;            // 模型根对象（头部骨骼往上直到 scene 的直接子节点）
      this.modelRestPos = null;         // 模型根静止时的 position（偏移相对它累加）
      this.bodySwayX = 0;               // 当前已平滑的微移量
    }

    init(viewer) {
      const v = viewer || global.window.__viewer;
      if (!v) throw new Error('window.__viewer 未找到');
      const T = v.THREE;
      this.T = T; this.viewer = v;

      // 1) 先找「头部参考骨」（Head_Local，viewer 的面部光照基也用它）
      let refBone = findBone(v.scene, this.cfg.bone);
      if (!refBone) {
        for (const n of this.cfg.fallbackBones) {
          refBone = findBone(v.scene, n);
          if (refBone) { this.cfg.bone = n; break; }
        }
      }
      if (!refBone) {
        const hp = v.getHead ? v.getHead() : null;
        if (hp) refBone = nearestBoneToHead(v.scene, T, new T.Vector3().fromArray(hp));
      }
      if (!refBone) throw new Error('未找到可旋转的头部骨骼');
      this.headRef = refBone;

      // 2) 沿父链找到「真正参与蒙皮」的 deform 骨
      //    （Head_Local 常是叶子参考骨、无蒙皮顶点，转它网格不动）
      const skinBones = collectSkinBones(v.scene);
      const res = resolveDeformBone(refBone, skinBones);
      this.bone = res.bone;
      this.skinBones = skinBones;

      const bone = this.bone;
      v.scene.updateMatrixWorld(true);
      this.restQuat = bone.quaternion.clone();
      this.restWorldQuat = new T.Quaternion();
      bone.getWorldQuaternion(this.restWorldQuat);

      this._qParent = new T.Quaternion();
      this._q = new T.Quaternion();
      this._qWorld = new T.Quaternion();
      this._e = new T.Euler();
      this._logT = 0;

      // 找到模型根对象（头部骨骼往上直到 scene 的直接子节点），身体微动作用在它身上。
      // 移动模型根 = 整个角色（含头骨）一起水平平移，不会出现脖子被拉长的伪影。
      {
        let m = bone;
        while (m.parent && m.parent !== v.scene) m = m.parent;
        this.modelRoot = m;
        this.modelRestPos = this.modelRoot ? this.modelRoot.position.clone() : null;
      }

      console.log('[VTSBinding] 已绑定头部骨骼:', bone.name,
        res.hops > 0 ? `（由 ${refBone.name} 上溯 ${res.hops} 级，找到蒙皮骨）` : '',
        'rest=', this.restQuat.toArray().map(n => +n.toFixed(3)));
      if (res.hops < 0) {
        console.warn('[VTSBinding] 未找到蒙皮骨，已回退到', bone.name);
      }
      return this;
    }

    _dz(v, dz) { return Math.abs(v) < dz ? 0 : v; }

    /** 设置面部形变层（face_morph.js 的实例），之后眼部参数会驱动它 */
    setFace(face) {
      const prev = this.face;
      if (prev && prev !== face && prev.clearEyeOverride) {
        try { prev.clearEyeOverride(); } catch (e) {}
      }
      this.face = face || null;
      this._eyeOverride = false;
      this.eyeClose = { l: 0, r: 0 };
      this.eyeSeen = false;
      this.eyeRaw = { l: null, r: null };
      this._mouthOverride = false;
      this.mouth = { open: 0, wide: 0, pucker: 0, smile: 0, x: 0, y: 0 };
      this.mouthSeen = false;
      this.mouthRaw = null;
      return this;
    }

    _pickParam(p, names) {
      for (const n of names || []) {
        const v = p[n];
        if (typeof v === 'number' && !isNaN(v)) return v;
      }
      return null;
    }

    /** raw 睁眼值 → 0..1 满量程（用 eyes.openMin / openMax 拉伸） */
    _eyeOpenNorm(v, cfg) {
      const lo = cfg.openMin ?? 0;
      const hi = cfg.openMax ?? 1;
      const span = hi - lo;
      if (Math.abs(span) < 1e-4) return v >= hi ? 1 : 0;
      return Math.min(1, Math.max(0, (v - lo) / span));
    }

    /**
     * 运行时调量程（UI 滑块用）。只传一个时只管一个方向。
     * 改完立刻强制重绘一帧，不受 minDelta 抑制。
     */
    setEyeRange(min, max) {
      const e = this.cfg.eyes;
      if (!e) return this;
      if (max !== undefined && max !== null && !isNaN(max)) {
        e.openMax = Math.min(1.5, Math.max(0.05, +max));
      }
      if (min !== undefined && min !== null && !isNaN(min)) {
        e.openMin = Math.min((e.openMax ?? 1) - 0.03, Math.max(-0.2, +min));
      }
      if ((e.openMin ?? 0) > (e.openMax ?? 1) - 0.03) e.openMin = (e.openMax ?? 1) - 0.03;
      this._eyeForce = true;
      return this;
    }

    /**
     * 换模型后旧骨骼已不在场景里 → 重新绑定（否则头完全不动）。
     * 返回 true 表示重绑过。pose 已就位时调用才准，故挂在加载完成回调里。
     */
    rebindIfStale() {
      const b = this.bone;
      if (!b || !this.viewer || !this.viewer.scene) return false;
      let p = b, inScene = false;
      while (p) { if (p === this.viewer.scene) { inScene = true; break; } p = p.parent; }
      if (inScene) return false;
      this.init(this.viewer);
      return true;
    }

    /**
     * 运行时调头部方向（UI 勾选框用）。undefined = 不动该轴。
     * 摄像头镜像 / 设备朝向不同会让左右或上下看起来反了，勾一下即可。
     */
    setHeadInvert(yawInvert, pitchInvert) {
      const h = this.cfg.head;
      if (!h) return this;
      if (yawInvert !== undefined && yawInvert !== null && h.yaw) h.yaw.invert = !!yawInvert;
      if (pitchInvert !== undefined && pitchInvert !== null && h.pitch) h.pitch.invert = !!pitchInvert;
      return this;
    }

    /**
     * 身体微动：头部 yaw（左右转头）带动整个模型根水平微移。
     * target = range × (yaw / maxRad) × gain，方向默认与转头同向（invert 反向），
     * 再经自身平滑 →「跟随 / 滞后」感。头部回正时自动回到静止位（silent recenter）。
     */
    _applyBodySway() {
      const bs = this.cfg.bodySway;
      if (!bs || !this.modelRoot || !this.modelRestPos) return;
      let target = 0;
      if (bs.enabled) {
        const maxRad = this.cfg.head?.maxRad || 0.75;
        const yawFrac = Math.max(-1, Math.min(1, (this.smoothed.y || 0) / maxRad));
        const gain = (bs.gain == null) ? 1 : bs.gain;
        target = (bs.invert ? -1 : 1) * (bs.range || 0) * yawFrac * gain;
      }
      const a = 1 - Math.min(0.95, Math.max(0.02, bs.smoothing ?? 0.3));
      this.bodySwayX += (target - this.bodySwayX) * a;
      this.modelRoot.position.x = this.modelRestPos.x + this.bodySwayX;
    }

    /** 运行时调身体微动（UI 用）。opts 可含 enabled / range / smoothing / invert，缺省不动该字段 */
    setBodySway(opts) {
      const bs = this.cfg.bodySway;
      if (!bs || !opts) return this;
      if (typeof opts.enabled === 'boolean') bs.enabled = opts.enabled;
      if (typeof opts.invert === 'boolean') bs.invert = opts.invert;
      if (typeof opts.smoothing === 'number') bs.smoothing = Math.min(0.95, Math.max(0.02, opts.smoothing));
      if (opts.range !== undefined && opts.range !== null && !isNaN(opts.range)) {
        bs.range = Math.min(0.3, Math.max(0, +opts.range));
      }
      this._applyBodySway();   // 拖动滑块即时看到效果（即便当前头部没动，也会把 target 拉到对应值）
      return this;
    }

    /** 用最近看到的 raw 峰值标定「全睁」（保持睁眼点一下即可） */
    calibrateOpen() {
      const e = this.cfg.eyes || (this.cfg.eyes = {});
      const peak = Math.max(this.eyePeak?.l ?? 0, this.eyePeak?.r ?? 0);
      if (!(peak > 0.02)) return null;
      e.openMax = Math.min(1.5, Math.max(peak, (e.openMin ?? 0) + 0.03));
      this._eyeForce = true;
      return e.openMax;
    }

    /** 用最近看到的 raw 谷值标定「全闭」 */
    calibrateClose() {
      const e = this.cfg.eyes || (this.cfg.eyes = {});
      const trough = Math.min(this.eyeTrough?.l ?? 1, this.eyeTrough?.r ?? 1);
      e.openMin = Math.min(trough, (e.openMax ?? 1) - 0.03);
      this._eyeForce = true;
      return e.openMin;
    }

    /** 追踪 raw 峰值/谷值（60fps 下峰值约 1.6s 衰减完，避免老数据一直黏着） */
    _trackEyeRaw(l, r) {
      const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      const dt = this._eyeT ? Math.min(0.25, (now - this._eyeT) / 1000) : 0.033;
      this._eyeT = now;
      const d = dt * 0.6;
      if (!this.eyePeak) this.eyePeak = { l: null, r: null };
      if (!this.eyeTrough) this.eyeTrough = { l: null, r: null };
      if (l !== null) {
        this.eyePeak.l = this.eyePeak.l === null ? l : Math.max(l, this.eyePeak.l - d);
        this.eyeTrough.l = this.eyeTrough.l === null ? l : Math.min(l, this.eyeTrough.l + d);
      }
      if (r !== null) {
        this.eyePeak.r = this.eyePeak.r === null ? r : Math.max(r, this.eyePeak.r - d);
        this.eyeTrough.r = this.eyeTrough.r === null ? r : Math.min(r, this.eyeTrough.r + d);
      }
    }

    /** 把 VTS 的 EyeOpen*（1=睁）转成模型的闭眼量，送进 face_morph */
    _applyEyes(p) {
      const cfg = this.cfg.eyes;
      const face = this.face;
      if (!cfg || cfg.enabled === false || !face || !face.setEyeCloseLR) return;

      const vl = this._pickParam(p, cfg.leftParams);
      const vr = this._pickParam(p, cfg.rightParams);
      if (vl === null && vr === null) {
        // VTS 没给眼部参数（未开摄像头 / 模型没这些参数）→ 交还给自动眨眼
        this.eyeSeen = false;
        this._releaseEyes();
        return;
      }
      this.eyeSeen = true;
      this.eyeRaw.l = vl; this.eyeRaw.r = vr;
      this._trackEyeRaw(vl, vr);

      const cl = 1 - (vl === null ? 1 - this.eyeClose.r : this._eyeOpenNorm(vl, cfg));
      const cr = 1 - (vr === null ? 1 - this.eyeClose.l : this._eyeOpenNorm(vr, cfg));

      // 闭合方向要跟得上真人眨眼（约 80~120ms），睁开方向可以柔一点
      const openA = 1 - Math.min(0.9, Math.max(0, cfg.smoothing ?? 0.5));
      const closeA = 0.85;
      let nl = this.eyeClose.l + (cl - this.eyeClose.l) * (cl > this.eyeClose.l ? closeA : openA);
      let nr = this.eyeClose.r + (cr - this.eyeClose.r) * (cr > this.eyeClose.r ? closeA : openA);

      const md = cfg.minDelta ?? 0.004;
      const force = this._eyeForce;
      this._eyeForce = false;
      if (!force && this._eyeOverride && Math.abs(nl - this.eyeClose.l) < md && Math.abs(nr - this.eyeClose.r) < md) return;

      this.eyeClose.l = nl; this.eyeClose.r = nr;
      this._eyeOverride = true;
      face.setEyeCloseLR(cfg.swap ? nr : nl, cfg.swap ? nl : nr);
    }

    _releaseEyes() {
      if (!this._eyeOverride) return;
      this._eyeOverride = false;
      if (this.face && this.face.clearEyeOverride) this.face.clearEyeOverride();
    }

    /** 运行时调口型（UI 用）：enabled / mode / smoothing / gains / xInvert / yInvert */
    setMouth(opts) {
      const m = this.cfg.mouth || (this.cfg.mouth = {});
      if (!opts) return this;
      if (typeof opts.enabled === 'boolean') {
        m.enabled = opts.enabled;
        if (!opts.enabled) this._releaseMouth();
      }
      if (opts.mode === 'blend' || opts.mode === 'viseme') m.mode = opts.mode;
      if (typeof opts.smoothing === 'number') m.smoothing = Math.min(0.95, Math.max(0, opts.smoothing));
      if (typeof opts.maxSum === 'number') m.maxSum = Math.min(3, Math.max(0.2, opts.maxSum));
      if (opts.gains) {
        for (const k in opts.gains) {
          const v = +opts.gains[k];
          if (m[k] && !isNaN(v)) m[k].gain = Math.min(4, Math.max(0, v));
        }
      }
      for (const k of ['x', 'y']) {
        const key = k + 'Invert';
        if (typeof opts[key] === 'boolean' && m[k]) m[k].invert = opts[key];
      }
      this._mouthForce = true;
      return this;
    }

    /** 张口量程标定：把当前 raw 峰值当作「张大」，谷值当作「闭合」 */
    calibrateMouthOpen() {
      const m = this.cfg.mouth || (this.cfg.mouth = {});
      if (!m.open) m.open = { params: MOUTH_OPEN, gain: 1.6, min: 0, max: 1, invert: false };
      if (!(this.mouthPeak > 0.02)) return null;
      m.open.max = Math.min(1.5, Math.max(this.mouthPeak, (m.open.min ?? 0) + 0.03));
      this._mouthForce = true;
      return m.open.max;
    }
    calibrateMouthClose() {
      const m = this.cfg.mouth || (this.cfg.mouth = {});
      if (!m.open) m.open = { params: MOUTH_OPEN, gain: 1.6, min: 0, max: 1, invert: false };
      if (this.mouthTrough == null) return null;
      m.open.min = Math.min(this.mouthTrough, (m.open.max ?? 1) - 0.03);
      this._mouthForce = true;
      return m.open.min;
    }
    /** 直接给量程（UI 滑块，和眼部 openMin/openMax 一样拉满） */
    setMouthRange(min, max) {
      const m = this.cfg.mouth || (this.cfg.mouth = {});
      if (!m.open) m.open = { params: MOUTH_OPEN, gain: 1.6, min: 0, max: 1, invert: false };
      if (max !== undefined && max !== null && !isNaN(max)) m.open.max = Math.min(1.5, Math.max(0.05, +max));
      if (min !== undefined && min !== null && !isNaN(min)) m.open.min = Math.min(m.open.max - 0.03, Math.max(-0.2, +min));
      this._mouthForce = true;
      return this;
    }

    /** raw 张口值 → 0..1 满量程 */
    _mouthOpenNorm(v) {
      const m = this.cfg.mouth || {};
      const lo = (m.open && m.open.min) || 0;
      const hi = (m.open && m.open.max == null) ? 1 : m.open.max;
      const span = hi - lo;
      if (Math.abs(span) < 1e-4) return v >= hi ? 1 : 0;
      return Math.min(1, Math.max(0, (v - lo) / span));
    }

    /** 追踪 open 的峰/谷（衰减式，避免老数据一直黏着） */
    _trackMouthRaw(v) {
      if (v == null) return;
      const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      const dt = this._mouthT ? Math.min(0.25, (now - this._mouthT) / 1000) : 0.033;
      this._mouthT = now;
      const d = dt * 0.6;
      this.mouthPeak = this.mouthPeak === null ? v : Math.max(v, this.mouthPeak - d);
      this.mouthTrough = this.mouthTrough === null ? v : Math.min(v, this.mouthTrough + d);
    }

    /**
     * VTS 嘴部参数 → face_morph.setMouth()。
     * 六个通道独立平滑 + 死区；一个参数都读不到时交还给表情自带嘴形。
     */
    _applyMouth(p) {
      const cfg = this.cfg.mouth;
      const face = this.face;
      if (!cfg || cfg.enabled === false || !face || !face.setMouth) return;

      const raw = {
        open:   this._pickParam(p, cfg.open && cfg.open.params),
        wide:   this._pickParam(p, cfg.wide && cfg.wide.params),
        pucker: this._pickParam(p, cfg.pucker && cfg.pucker.params),
        smile:  this._pickParam(p, cfg.smile && cfg.smile.params),
        x:      this._pickParam(p, cfg.x && cfg.x.params),
        y:      this._pickParam(p, cfg.y && cfg.y.params)
      };
      const any = Object.keys(raw).some(k => raw[k] !== null);
      if (!any) {                     // VTS 没给嘴部参数 → 交还给表情自带嘴形
        this.mouthSeen = false;
        this._releaseMouth();
        return;
      }
      this.mouthSeen = true;
      this.mouthRaw = raw;
      this._trackMouthRaw(raw.open);

      const dz = cfg.deadzone ?? 0.02;
      const dzv = v => (Math.abs(v) < dz) ? 0 : v;
      const tgt = {
        open:   raw.open   === null ? 0 : this._mouthOpenNorm(dzv(raw.open)),
        wide:   raw.wide   === null ? 0 : clamp01(dzv(raw.wide)),
        pucker: raw.pucker === null ? 0 : clamp01(dzv(raw.pucker)),
        smile:  raw.smile  === null ? 0 : clamp01(dzv(raw.smile)),
        x:      raw.x      === null ? 0 : Math.max(-1, Math.min(1, dzv(raw.x))),
        y:      raw.y      === null ? 0 : Math.max(-1, Math.min(1, dzv(raw.y)))
      };
      // 反向开关（摄像头镜像时嘴会往反方向跑）
      if (cfg.x && cfg.x.invert) tgt.x = -tgt.x;
      if (cfg.y && cfg.y.invert) tgt.y = -tgt.y;

      const a = 1 - Math.min(0.95, Math.max(0, cfg.smoothing ?? 0.4));
      const md = cfg.minDelta ?? 0.004;
      const prev = this.mouth;
      let changed = false;
      const next = {};
      for (const k in tgt) {
        next[k] = prev[k] + (tgt[k] - prev[k]) * a;
        if (Math.abs(next[k] - prev[k]) > md) changed = true;
      }

      const force = this._mouthForce;
      this._mouthForce = false;
      if (!force && this._mouthOverride && !changed) return;

      this.mouth = next;
      const gains = {
        open:   cfg.open   && cfg.open.gain,
        wide:   cfg.wide   && cfg.wide.gain,
        pucker: cfg.pucker && cfg.pucker.gain,
        smile:  cfg.smile  && cfg.smile.gain,
        x:      cfg.x      && cfg.x.gain,
        y:      cfg.y      && cfg.y.gain
      };
      const ok = face.setMouth(next, { mode: cfg.mode, gains, maxSum: cfg.maxSum });
      this._mouthOverride = !!ok;
      return;
    }

    _releaseMouth() {
      if (!this._mouthOverride) return;
      this._mouthOverride = false;
      this.mouth = { open: 0, wide: 0, pucker: 0, smile: 0, x: 0, y: 0 };
      if (this.face && this.face.clearMouthOverride) this.face.clearMouthOverride();
    }

    // params: 归一化对象（angleX/angleY/angleZ 单位=度；也可直接给 VTS 原始 FaceAngleX 名）
    update(params) {
      // 兼容 { data: {...} } 嵌套 / 原始 FaceAngleX 命名
      const p = (params && params.data && params.angleX === undefined && params.FaceAngleY === undefined)
        ? params.data : (params || {});

      // 眼部 / 口型都作用于 face_morph，与头部骨骼相互独立，先跑
      this._applyEyes(p);
      this._applyMouth(p);

      if (!this.bone) return;
      const T = this.T, h = this.cfg.head;
      const norm = {
        faceFound: p.faceFound,
        angleX: (p.angleX !== undefined) ? p.angleX : p.FaceAngleX,
        angleY: (p.angleY !== undefined) ? p.angleY : p.FaceAngleY,
        angleZ: (p.angleZ !== undefined) ? p.angleZ : p.FaceAngleZ,
        posX: (p.posX !== undefined) ? p.posX : p.FacePositionX,
        posY: (p.posY !== undefined) ? p.posY : p.FacePositionY
      };
      this.last = norm;

      const found = norm.faceFound !== false;
      let tx = 0, ty = 0, tz = 0;

      if (h.enabled && found) {
        const map = [[h.yaw, 'y'], [h.pitch, 'x'], [h.roll, 'z']];
        for (const [m, axis] of map) {
          if (!m) continue;
          const raw0 = norm[m.param];
          if (raw0 === undefined || raw0 === null || isNaN(raw0)) continue;
          let raw = this._dz(+raw0, h.deadzone);
          let ang = raw * m.scale * (m.invert ? -1 : 1);
          ang = Math.max(-h.maxRad, Math.min(h.maxRad, ang));
          if (axis === 'x') tx = ang;
          else if (axis === 'y') ty = ang;
          else tz = ang;
        }
      }

      const s = h.smoothing;
      this.smoothed.x += (tx - this.smoothed.x) * (1 - s);
      this.smoothed.y += (ty - this.smoothed.y) * (1 - s);
      this.smoothed.z += (tz - this.smoothed.z) * (1 - s);

      // 世界空间增量：yaw=绕世界 Y，pitch=绕世界 X，roll=绕世界 Z
      this._e.set(this.smoothed.x, this.smoothed.y, this.smoothed.z, 'YXZ');
      this._q.setFromEuler(this._e);
      this._qWorld.copy(this._q).multiply(this.restWorldQuat);

      const bone = this.bone;
      if (bone.parent) {
        bone.parent.getWorldQuaternion(this._qParent);
        this._qParent.invert();
        bone.quaternion.copy(this._qParent).multiply(this._qWorld);
      } else {
        bone.quaternion.copy(this._qWorld);
      }

      // 身体微动：头部 yaw 带动整个模型根水平微移（与头骨旋转相互独立）
      this._applyBodySway();

      if (this.cfg.debug) {
        const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
        if (now - this._logT > 1000) {
          this._logT = now;
          const mo = this.mouthSeen
            ? ' · 口 open=' + fmt2(this.mouth.open) + ' wide=' + fmt2(this.mouth.wide) +
              ' puck=' + fmt2(this.mouth.pucker) + ' smile=' + fmt2(this.mouth.smile)
            : '';
          console.log('[VTSBinding] in',
            'ax=' + fmt(norm.angleX), 'ay=' + fmt(norm.angleY), 'az=' + fmt(norm.angleZ),
            '→ smooth=' + [this.smoothed.x, this.smoothed.y, this.smoothed.z].map(n => +n.toFixed(3)).join(',') + mo);
        }
      }
      if (this._onData) this._onData(norm);
    }

    // 参数表 → update()
    _applyVals() { this.update(this._vals); }

    // ---- 连接 VTS（localhost:8001）----
    // 首次调用会在 VTS 里弹「允许」，批准后令牌存 localStorage，之后免审批。
    connectVTS(token, opts) {
      opts = opts || {};
      const onState = (typeof opts.onState === 'function') ? opts.onState : () => {};
      this._onData = (typeof opts.onData === 'function') ? opts.onData : null;
      const cfgv = this.cfg.vts;
      const pluginName = opts.pluginName || 'NPR Viewer';
      const pluginDeveloper = opts.pluginDeveloper || 'local';
      const store = opts.tokenStore || defaultTokenStore();
      const getTok = store && store.get ? store.get : () => token || null;
      const setTok = store && store.set ? store.set : () => {};
      const clearTok = store && store.clear ? store.clear : () => setTok(null);

      if (this._ws) { try { this._ws.close(); } catch (e) {} }
      this._closed = false;
      this._authed = false;
      this._mode = null;
      this._vals = {};

      const ws = new WebSocket('ws://' + cfgv.host + ':' + cfgv.port);
      this._ws = ws;

      const rid = () => 'vts' + Math.random().toString(36).slice(2, 9);
      const api = (m) => Object.assign({
        apiName: 'VTubeStudioPublicAPI', apiVersion: '1.0', requestID: rid()
      }, m);
      const send = (o) => {
        if (ws.readyState === 1) ws.send(JSON.stringify(o));
        else if (this.cfg.debug) console.warn('[VTSBinding] WS 未就绪，丢弃', o.messageType);
      };

      // 发认证：有令牌用令牌，没令牌申请新令牌
      const authNow = (useToken) => {
        if (useToken) {
          onState('authenticating');
          send(api({ messageType: 'AuthenticationRequest',
            data: { pluginName, pluginDeveloper, authenticationToken: useToken } }));
        } else {
          onState('requesting-token');
          console.log('[VTSBinding] 正在向 VTS 申请访问令牌，请在 VTS 弹窗点「允许」');
          send(api({ messageType: 'AuthenticationTokenRequest',
            data: { pluginName, pluginDeveloper } }));
        }
      };

      let timer = null;
      const stop = () => { if (timer) { clearTimeout(timer); timer = null; } };

      // 认证通过后开始拉数据。先探测 VTS 支持哪种取参方式，再定轮询策略。
      const startPolling = () => {
        this._authed = true;
        onState('connected');
        console.log('[VTSBinding] VTS 已认证，开始拉取面捕参数');

        const tick = () => {
          if (this._closed || !this._authed) return;
          if (this._mode === 'list') {
            send(api({ messageType: 'InputParameterListRequest', data: {} }));
          } else if (this._mode === 'param') {
            const name = TRACK_PARAMS[this._paramIdx % TRACK_PARAMS.length];
            this._paramIdx++;
            send(api({ messageType: 'ParameterValueRequest',
              data: { name, liveParameterValue: true } }));
          } else {
            // 还在探测：先用列表接口试探
            send(api({ messageType: 'InputParameterListRequest', data: {} }));
          }
          timer = setTimeout(tick, cfgv.pollMs);
        };
        tick();
      };

      ws.onopen = () => {
        const existing = getTok() || token || null;
        authNow(existing);
      };

      ws.onmessage = (ev) => {
        let msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
        const type = msg.messageType;
        const data = msg.data || {};

        if (type === 'AuthenticationTokenResponse') {
          const t = data.authenticationToken;
          if (t) { setTok(t); authNow(t); }
          else { onState('denied', 'VTS 未发放令牌（可能被拒绝）'); }

        } else if (type === 'AuthenticationResponse') {
          // ⚠ 关键：必须看 authenticated 真假。之前只看 messageType 就报「连接成功」，
          //   实际认证失败 → 后续请求全部 APIError 8 → 「连上但不动」。
          if (data.authenticated === true) {
            startPolling();
          } else {
            this._authed = false;
            clearTok();
            onState('auth-failed', data.reason || '认证被拒绝');
            console.warn('[VTSBinding] 认证失败，已清除旧令牌，重新申请：', data.reason);
            authNow(null);   // 旧令牌无效 → 重新走弹窗授权
          }

        } else if (type === 'APIError') {
          const id = data.errorID, m = data.message || '未知错误';
          console.error('[VTSBinding] VTS APIError', id, m);
          if (id === 8) {
            // 未认证：令牌过期/被撤销 → 清掉重来
            this._authed = false;
            stop();
            clearTok();
            onState('auth-failed', '会话未认证（' + m + '）');
            if (ws.readyState === 1) authNow(null);
          } else {
            onState('error', `APIError ${id}: ${m}`);
          }

        } else if (type === 'InputParameterListResponse') {
          const list = (data.defaultParameters || []).concat(data.customParameters || []);
          const obj = paramsToObj(list, {});
          const hasFace = Object.keys(obj).some(k => k.indexOf('FaceAngle') === 0);
          if (hasFace) {
            if (this._mode !== 'list') {
              this._mode = 'list';
              console.log('[VTSBinding] 取参模式 = InputParameterList（一次拉全部）');
            }
            this._vals = obj;
            this._applyVals();
          } else if (this._mode !== 'param') {
            // 列表里没有 FaceAngle*（可能没加载模型）→ 改用按名精确取值
            this._mode = 'param';
            console.log('[VTSBinding] 列表无 FaceAngle*，改用 ParameterValueRequest 按名取值');
          }

        } else if (type === 'ParameterValueResponse') {
          if (this._mode === null) {
            this._mode = 'param';
            console.log('[VTSBinding] 取参模式 = ParameterValueRequest（按名取值）');
          }
          const n = data.name || (data.parameterName);
          if (n) {
            const v = (typeof data.value === 'number') ? data.value : parseFloat(data.value);
            if (!isNaN(v)) { this._vals[n] = v; this._applyVals(); }
          }
        }
      };

      ws.onclose = () => {
        this._closed = true; this._authed = false; stop();
        if (!opts._silentClose) onState('closed');
      };
      ws.onerror = () => {
        onState('error', '无法连接 ws://' + cfgv.host + ':' + cfgv.port +
          '（检查 VTS 是否运行、API 是否开启、地址/端口是否一致）');
      };
      return ws;
    }

    disconnect() {
      this._closed = true;
      this._authed = false;
      if (this._ws) { try { this._ws.close(); } catch (e) {} this._ws = null; }
      this.reset();
    }

    reset() {
      if (this.bone && this.restQuat) {
        this.smoothed = { x: 0, y: 0, z: 0 };
        this.bone.quaternion.copy(this.restQuat);
      }
      this.bodySwayX = 0;
      if (this.modelRoot && this.modelRestPos) this.modelRoot.position.x = this.modelRestPos.x;
      this.eyeClose = { l: 0, r: 0 };
      this.eyeRaw = { l: null, r: null };
      this.eyePeak = { l: null, r: null };
      this.eyeTrough = { l: null, r: null };
      this.mouthRaw = null;
      this.mouthPeak = null;
      this.mouthTrough = null;
      this._releaseEyes();
      this._releaseMouth();
    }
  }

  function fmt(v) { return (v === undefined || v === null || isNaN(v)) ? '-' : (+v).toFixed(1); }
  function fmt2(v) { return (v === undefined || v === null || isNaN(v)) ? '-' : (+v).toFixed(2); }

  // 加载同目录 vts_mapping.json（失败则用 DEFAULTS）
  async function loadConfig() {
    try {
      const base = (document.currentScript && document.currentScript.src) ||
        (global.location && global.location.href) || '';
      const url = new URL('vts_mapping.json', base).href;
      const r = await fetch(url, { cache: 'no-store' });
      if (!r.ok) throw new Error('http ' + r.status);
      return await r.json();
    } catch (e) {
      return null;
    }
  }

  global.VTSBinding = {
    create: (cfg) => new VTSBinding(cfg),
    DEFAULTS,
    TRACK_PARAMS,
    async auto() {
      const cfg = await loadConfig();
      const b = new VTSBinding(cfg || undefined);
      const tryInit = () => {
        if (global.window.__viewer && global.window.__viewer.getHead && global.window.__viewer.getHead()) {
          b.init(); return true;
        }
        return false;
      };
      if (!tryInit()) {
        const t = setInterval(() => { if (tryInit()) clearInterval(t); }, 200);
        setTimeout(() => clearInterval(t), 8000);
      }
      return b;
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);
