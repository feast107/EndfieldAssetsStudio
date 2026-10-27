/* ============================================================================
 * face_rig.js — 3D 角色面部绑定（眨眼 / 张嘴 / 眼球转动）
 *
 * 适配 Endfield 系列角色 rig（lastrite / endminm 等已实测）：
 *   眼睑：eye{Lf,Rt}0[1-8]Joint        —— 环形分布，绕眼缝收拢
 *   唇  ：lip{Mup,Mdn,Lup1-4,Ldn1-4,Rup1-4,Rdn1-4}Joint
 *   颌  ：jawJoint / faceMdJawDnJoint
 *   虹膜：face{Lf,Rt}IrisJoint
 *
 * 用法：
 *   const rig = FaceRig.create();
 *   rig.init(viewer);            // 模型加载完成后调用
 *   rig.setEyeOpen('L', 1);      // 0=闭 1=开
 *   rig.setEyeOpen('R', 1);
 *   rig.setMouthOpen(0);         // 0=闭 1=全张
 *   rig.setEyeLook(0, 0);        // x/y ∈ [-1,1]
 *   rig.tick();                  // 建议每帧调用（内含平滑）
 *
 * 说明：嘴在贴图上是闭着的唇线、几何上只是一条缝，纯靠拉骨会露出被拉伸的
 *       浅色皮肤。这里额外生成一张"口腔贴片"（牙齿+舌头+咽部），随张口高度
 *       伸缩，盖住唇间空白，从而得到可信的张嘴效果。
 * ==========================================================================*/
(function (global) {
  'use strict';

  const clamp01 = v => (v < 0 ? 0 : v > 1 ? 1 : v);
  const lerp = (a, b, t) => a + (b - a) * t;

  // ---------- 口腔贴片贴图（程序生成，无需外部资源） ----------
  function makeMouthTexture(THREE) {
    const W = 256, H = 256;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.clearRect(0, 0, W, H);

    // 口腔底色（咽部深、前部亮）
    const grad = g.createRadialGradient(W * 0.5, H * 0.46, 6, W * 0.5, H * 0.52, H * 0.52);
    grad.addColorStop(0.00, '#8e3a3e');
    grad.addColorStop(0.45, '#6a2228');
    grad.addColorStop(1.00, '#3a1014');
    g.fillStyle = grad;
    g.beginPath(); g.ellipse(W * 0.5, H * 0.5, W * 0.50, H * 0.50, 0, 0, Math.PI * 2); g.fill();

    // 上排牙
    g.fillStyle = '#f4efe9';
    g.beginPath(); g.ellipse(W * 0.5, H * 0.085, W * 0.36, H * 0.155, 0, 0, Math.PI * 2); g.fill();
    g.strokeStyle = 'rgba(176,164,152,0.55)';
    g.lineWidth = 2;
    for (let i = -3; i <= 3; i++) {
      g.beginPath();
      g.moveTo(W * 0.5 + i * W * 0.088, H * 0.0);
      g.lineTo(W * 0.5 + i * W * 0.088, H * 0.20);
      g.stroke();
    }

    // 舌头
    const tg = g.createRadialGradient(W * 0.5, H * 0.74, 4, W * 0.5, H * 0.78, W * 0.30);
    tg.addColorStop(0.0, '#dc8890');
    tg.addColorStop(0.7, '#c06070');
    tg.addColorStop(1.0, '#93333f');
    g.fillStyle = tg;
    g.beginPath(); g.ellipse(W * 0.5, H * 0.775, W * 0.29, H * 0.17, 0, 0, Math.PI * 2); g.fill();

    // 边缘柔化，避免硬边穿帮
    g.globalCompositeOperation = 'destination-in';
    const mask = g.createRadialGradient(W * 0.5, H * 0.5, W * 0.26, W * 0.5, H * 0.5, W * 0.50);
    mask.addColorStop(0.0, 'rgba(0,0,0,1)');
    mask.addColorStop(0.75, 'rgba(0,0,0,1)');
    mask.addColorStop(1.0, 'rgba(0,0,0,0)');
    g.fillStyle = mask; g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = 'source-over';

    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  }

  // ---------- 眼皮遮片贴图（肤色 + 下缘睫毛，程序生成） ----------
  function makeEyelidTexture(THREE) {
    const W = 256, H = 256;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.clearRect(0, 0, W, H);

    // 肤色主体（顶部略暗，模拟眼窝阴影）
    const skin = g.createLinearGradient(0, 0, 0, H * 0.80);
    skin.addColorStop(0.00, '#efd8d1');
    skin.addColorStop(0.45, '#f7e4de');
    skin.addColorStop(0.78, '#f9e9e3');
    skin.addColorStop(1.00, '#f7e4de');
    g.fillStyle = skin;
    g.fillRect(0, 0, W, H * 0.80);

    // 睫毛线
    const lashH = H * 0.075;
    const ly = H * 0.795;
    const lg = g.createLinearGradient(0, ly - lashH * 0.6, 0, ly + lashH);
    lg.addColorStop(0.00, 'rgba(74,42,30,0)');
    lg.addColorStop(0.35, 'rgba(60,32,22,0.92)');
    lg.addColorStop(0.80, 'rgba(48,26,18,1)');
    lg.addColorStop(1.00, 'rgba(48,26,18,0)');
    g.fillStyle = lg;
    g.fillRect(0, ly - lashH * 0.6, W, lashH * 1.6);

    // 两端（内/外眼角）收窄，避免遮片方角露边
    g.globalCompositeOperation = 'destination-in';
    const m = g.createLinearGradient(0, 0, W, 0);
    m.addColorStop(0.00, 'rgba(0,0,0,0)');
    m.addColorStop(0.10, 'rgba(0,0,0,1)');
    m.addColorStop(0.90, 'rgba(0,0,0,1)');
    m.addColorStop(1.00, 'rgba(0,0,0,0)');
    g.fillStyle = m; g.fillRect(0, 0, W, H);
    // 底部淡出
    const mb = g.createLinearGradient(0, H * 0.72, 0, H * 0.92);
    mb.addColorStop(0.0, 'rgba(0,0,0,1)');
    mb.addColorStop(1.0, 'rgba(0,0,0,0)');
    g.fillStyle = mb; g.fillRect(0, H * 0.72, W, H * 0.28);
    g.globalCompositeOperation = 'source-over';

    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  }

  class FaceRig {
    constructor() {
      this.cfg = {
        // 眼睑：这套 rig 的眼白/虹膜是贴在脸上的，眼睑骨只能拉动眼眶外围皮肤，
        // 拉不出"闭眼"。所以眨眼靠一层"眼皮遮片"（肤色+睫毛边）从上方盖下来，
        // 骨驱动默认关闭，仅保留微量（<0.2）以带出皮肤形变。
        eyeBoneClose: 0.0,    // 骨驱动残量（0 = 纯遮片）
        eyelidW: 1.45,        // 遮片宽度 = 眼宽 × 此值
        eyelidH: 1.90,        // 遮片全闭高度 = 眼高 × 此值
        eyelidTop: 0.85,      // 遮片顶边位置 = 眼中心 + 眼高 × 此值
        eyelidLift: 0.0090,   // 遮片沿法线前移（必须超过眼周皮肤/虹膜，否则被挡住）
        mouthDown: 0.0046,    // 下唇下移量（模型单位，约 4.6mm）
        mouthUp: 0.0011,      // 上唇上移量
        mouthCornerDown: 0.55,// 嘴角参与度
        mouthH: 0.0088,       // 全张口的口腔高度
        mouthW: 0.0335,       // 口腔宽度
        mouthLift: 0.0016,    // 口腔贴片沿法线前移，避免被唇面遮住
        eyeLookMax: 12,       // 眼球最大转角（度）
        smooth: 0.30          // 0 = 瞬发；0.3 ≈ 顺滑
      };
      this.ready = false;
      this.s = { eyeL: 1, eyeR: 1, mouth: 0, lookX: 0, lookY: 0 };
      this.t = { eyeL: 1, eyeR: 1, mouth: 0, lookX: 0, lookY: 0 };
    }

    /** 模型加载完成后调用 */
    init(viewer) {
      const v = viewer || global.window && global.window.__viewer;
      if (!v) throw new Error('FaceRig: viewer 未就绪');
      const THREE = v.THREE;
      this.THREE = THREE; this.viewer = v;
      v.scene.updateMatrixWorld(true);

      // --- 找 face 网格（顶点最多的 face 网格）---
      let face = null;
      v.scene.traverse(o => {
        if (!o.isMesh || !o.geometry || !o.geometry.attributes) return;
        if (!/face/i.test(o.name) || /shadow|_ovl/i.test(o.name)) return;
        if (!face || o.geometry.attributes.position.count > face.geometry.attributes.position.count) face = o;
      });
      if (!face) throw new Error('FaceRig: 未找到 face 网格');
      this.face = face;

      // --- 收集骨骼 ---
      const bones = {};
      v.scene.traverse(o => { if (o.isBone) bones[o.name] = o; });
      this.bones = bones;

      const pick = (re) => Object.keys(bones).filter(n => re.test(n)).map(n => bones[n]);
      const eyeBoneList = pick(/^eye(Lf|Rt)0[1-8](Eyelash)?Joint$/);
      if (!eyeBoneList.length) throw new Error('FaceRig: 未找到眼睑骨');

      // --- 记录 rest + 预计算世界位移→父空间偏移 ---
      const _wp = new THREE.Vector3(), _pq = new THREE.Quaternion(), _v3 = new THREE.Vector3();
      const snap = (bone) => {
        const wp = bone.getWorldPosition(new THREE.Vector3());
        const pq = bone.parent.getWorldQuaternion(new THREE.Quaternion());
        return {
          bone,
          restPos: bone.position.clone(),
          restQuat: bone.quaternion.clone(),
          worldY: wp.y, worldPos: wp.clone(),
          parentQuatInv: pq.clone().invert()
        };
      };

      // 眼睑：按 L/R 分组，算眼缝高度（取 8 根主骨世界 y 的中位）
      const groups = { L: [], R: [] };
      for (const b of eyeBoneList) {
        if (/Eyelash/.test(b.name)) continue;          // 睫毛骨单独，稍后同规则处理
        const side = /^eyeLf/.test(b.name) ? 'L' : 'R';
        groups[side].push(snap(b));
      }
      const eye = {};
      for (const side of ['L', 'R']) {
        const arr = groups[side].slice().sort((a, b) => a.worldY - b.worldY);
        const seamY = (arr[3].worldY + arr[4].worldY) / 2;
        let cx = 0, cy = 0, cz = 0, minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
        for (const r of arr) {
          cx += r.worldPos.x; cy += r.worldPos.y; cz += r.worldPos.z;
          if (r.worldPos.x < minX) minX = r.worldPos.x;
          if (r.worldPos.x > maxX) maxX = r.worldPos.x;
          if (r.worldPos.y < minY) minY = r.worldPos.y;
          if (r.worldPos.y > maxY) maxY = r.worldPos.y;
        }
        const n = arr.length;
        cx /= n; cy /= n; cz /= n;
        const center = new THREE.Vector3(cx, cy, cz);
        const mkDir = (r) => new THREE.Vector3(r.worldPos.x - cx, r.worldPos.y - cy, 0).applyQuaternion(r.parentQuatInv);
        const list = arr.map(r => ({ ...r, isUpper: r.worldY > seamY, dir: mkDir(r) }));
        const lash = eyeBoneList.filter(b => /Eyelash/.test(b.name) && new RegExp('^eye' + (side === 'L' ? 'Lf' : 'Rt')).test(b.name))
          .map(b => {
            const r = snap(b);
            return { ...r, isUpper: r.worldY > seamY, dir: mkDir(r) };
          });
        eye[side] = {
          seamY, center, bones: list.concat(lash),
          w: Math.max(maxX - minX, 0.012),
          h: Math.max(maxY - minY, 0.008),
          ref: arr.find(r => /0[34]Joint$/.test(r.bone.name)) || arr[0]
        };
      }
      this.eye = eye;

      // --- 眼皮遮片：挂在眼睑骨下，随头部自动跟随 ---
      this.eyelids = {};
      try {
        const lidTex = makeEyelidTexture(THREE);
        const cL = eye.L.center, cR = eye.R.center;
        const xAx = new THREE.Vector3().subVectors(cL, cR).setZ(0).normalize();
        if (xAx.x < 0) xAx.negate();
        const yTmp = new THREE.Vector3(0, 1, 0);
        const yAx = yTmp.clone().sub(xAx.clone().multiplyScalar(yTmp.dot(xAx))).normalize();
        const zAx = new THREE.Vector3().crossVectors(xAx, yAx).normalize();
        yAx.crossVectors(zAx, xAx).normalize();

        for (const side of ['L', 'R']) {
          const g = eye[side];
          const ref = g.ref.bone;
          const refWP = ref.getWorldPosition(new THREE.Vector3());
          const invRot = new THREE.Matrix4().extractRotation(ref.matrixWorld).invert();
          const invQ = ref.getWorldQuaternion(new THREE.Quaternion()).invert();

          const w = g.w * this.cfg.eyelidW;
          const h = g.h * this.cfg.eyelidH;

          const geo = new THREE.PlaneGeometry(1, 1);
          geo.translate(0, -0.5, 0);           // 轴心移到顶边中点 → 从上往下"拉帘"
          const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
            map: lidTex, transparent: true, depthWrite: false,
            side: THREE.DoubleSide, toneMapped: false
          }));
          mesh.name = '__eyelid_' + side;
          mesh.renderOrder = 4;
          mesh.frustumCulled = false;
          mesh.visible = false;

          const topWorld = g.center.clone()
            .addScaledVector(yAx, g.h * this.cfg.eyelidTop)
            .addScaledVector(zAx, this.cfg.eyelidLift);
          // 不挂在骨骼下（骨骼可能带缩放，会把贴片压扁）；挂场景根，
          // 每帧用骨骼世界变换同步位置/朝向。
          const offsetLocal = topWorld.sub(refWP).applyQuaternion(invQ);
          const lx = xAx.clone().applyQuaternion(invQ);
          const ly = yAx.clone().applyQuaternion(invQ);
          const lz = zAx.clone().applyQuaternion(invQ);
          const localQuat = new THREE.Quaternion()
            .setFromRotationMatrix(new THREE.Matrix4().makeBasis(lx, ly, lz));

          mesh.scale.set(w, h, 1);
          v.scene.add(mesh);
          this.eyelids[side] = { mesh, w, h, refBone: ref, offsetLocal, localQuat };
        }
      } catch (e) {
        console.warn('[FaceRig] 眼皮遮片创建失败:', e);
        this.eyelids = {};
      }

      // 唇：上下唇分组
      const lipNames = ['lipMupJoint', 'lipLup1Joint', 'lipLup2Joint', 'lipLup3Joint', 'lipLup4Joint',
        'lipRup1Joint', 'lipRup2Joint', 'lipRup3Joint', 'lipRup4Joint'];
      const lipNamesDn = ['lipMdnJoint', 'lipLdn1Joint', 'lipLdn2Joint', 'lipLdn3Joint', 'lipLdn4Joint',
        'lipRdn1Joint', 'lipRdn2Joint', 'lipRdn3Joint', 'lipRdn4Joint'];
      const mkLip = (n, sign, isCorner) => {
        const b = bones[n]; if (!b) return null;
        const r = snap(b);
        const weight = isCorner ? this.cfg.mouthCornerDown : (/M(up|dn)/.test(n) ? 1.0 : 0.92);
        const off = new THREE.Vector3(0, 1, 0).applyQuaternion(r.parentQuatInv).multiplyScalar(sign * weight);
        return { ...r, dir: off };
      };
      this.lipUp = lipNames.map(n => mkLip(n, +1, /[LR]up1Joint/.test(n))).filter(Boolean);
      this.lipDn = lipNamesDn.map(n => mkLip(n, -1, /[LR]dn1Joint/.test(n))).filter(Boolean);

      // 颌（部分角色有）
      this.jaw = null;
      if (bones['jawJoint']) {
        const r = snap(bones['jawJoint']);
        this.jaw = r;
      }

      // 虹膜
      const irisL = bones['faceLfIrisJoint'], irisR = bones['faceRtIrisJoint'];
      this.iris = [];
      if (irisL) this.iris.push(snap(irisL));
      if (irisR) this.iris.push(snap(irisR));

      // --- 口腔贴片 ---
      this.mouthQuad = null;
      try {
        const tex = makeMouthTexture(THREE);
        const quad = new THREE.Mesh(
          new THREE.PlaneGeometry(1, 1),
          new THREE.MeshBasicMaterial({
            map: tex, transparent: true, depthWrite: false,
            side: THREE.DoubleSide, toneMapped: false
          })
        );
        quad.name = '__mouthQuad';
        quad.renderOrder = 5;
        quad.frustumCulled = false;
        quad.scale.set(0.0001, 0.0001, 0.0001);   // 初始隐藏
        v.scene.add(quad);
        this.mouthQuad = quad;
      } catch (e) {
        console.warn('[FaceRig] 口腔贴片创建失败（不影响眨眼）:', e);
      }

      // 嘴部三个参考点（用于贴片朝向/定位）：上唇、下唇、左右嘴角
      const refPt = (n) => {
        const b = bones[n]; return b ? b : null;
      };
      this.mRefU = refPt('lipMupJoint');
      this.mRefD = refPt('lipMdnJoint');
      this.mRefL = refPt('lipLup1Joint');
      this.mRefR = refPt('lipRup1Joint');

      this.ready = true;
      console.log('[FaceRig] 就绪 · face=' + face.name +
        ' · 眼睑骨=' + eyeBoneList.length +
        ' · 眼皮遮片=' + Object.keys(this.eyelids).length +
        ' · 上唇骨=' + this.lipUp.length + ' · 下唇骨=' + this.lipDn.length +
        ' · 颌=' + (this.jaw ? '有' : '无') +
        ' · 虹膜=' + this.iris.length +
        ' · 口腔贴片=' + (this.mouthQuad ? '有' : '无'));
      this._apply();
      return this;
    }

    // ---------- 对外接口 ----------
    setEyeOpen(side, v) {
      v = clamp01(v);
      if (side === 'L' || side === 'both' || side === 'left') this.t.eyeL = v;
      if (side === 'R' || side === 'both' || side === 'right') this.t.eyeR = v;
      return this;
    }
    setMouthOpen(v) { this.t.mouth = clamp01(v); return this; }
    setEyeLook(x, y) {
      this.t.lookX = Math.max(-1, Math.min(1, x || 0));
      this.t.lookY = Math.max(-1, Math.min(1, y || 0));
      return this;
    }
    /** 每帧调用；dt 单位秒，缺省按 60fps */
    tick(dt) {
      if (!this.ready) return;
      const s = this.cfg.smooth;
      // 帧率无关的平滑系数
      const a = s <= 0 ? 1 : 1 - Math.pow(s, dt ? dt * 60 : 1);
      for (const k of ['eyeL', 'eyeR', 'mouth', 'lookX', 'lookY']) {
        this.s[k] = lerp(this.s[k], this.t[k], a);
      }
      this._apply();
    }
    /** 直接跳到目标值（调试用） */
    snap() {
      for (const k of ['eyeL', 'eyeR', 'mouth', 'lookX', 'lookY']) this.s[k] = this.t[k];
      this._apply();
      return this;
    }
    reset() {
      this.t.eyeL = this.t.eyeR = 1; this.t.mouth = 0; this.t.lookX = this.t.lookY = 0;
      return this.snap();
    }
    /** 按 VTS 参数批量更新 */
    applyVTS(p) {
      if (!p) return this;
      const has = k => p[k] !== undefined && p[k] !== null;
      if (has('EyeOpenLeft')) this.setEyeOpen('L', p.EyeOpenLeft);
      if (has('EyeOpenRight')) this.setEyeOpen('R', p.EyeOpenRight);
      else if (has('EyeOpen') && !has('EyeOpenLeft')) this.setEyeOpen('both', p.EyeOpen);
      if (has('MouthOpen')) this.setMouthOpen(p.MouthOpen);
      const bx = has('EyeBallX') ? p.EyeBallX : (has('EyeLeftX') ? p.EyeLeftX : 0);
      const by = has('EyeBallY') ? p.EyeBallY : (has('EyeLeftY') ? p.EyeLeftY : 0);
      if (bx || by) this.setEyeLook(bx, by);
      return this;
    }

    // ---------- 内部：应用 ----------
    _applyEye(side, open) {
      const g = this.eye[side]; if (!g) return;
      const close = 1 - clamp01(open);

      // 骨驱动（默认 0；留微量可让眼周皮肤轻微形变）
      const bk = this.cfg.eyeBoneClose;
      if (bk > 0) {
        for (const r of g.bones) {
          r.bone.position.copy(r.restPos).addScaledVector(r.dir, close * bk);
          r.bone.quaternion.copy(r.restQuat);
        }
      }

      // 眼皮遮片：从上往下拉帘
      const lid = this.eyelids && this.eyelids[side];
      if (lid) {
        if (close < 0.015) {
          lid.mesh.visible = false;
        } else {
          const Three = this.THREE;
          const refQ = lid.refBone.getWorldQuaternion(new Three.Quaternion());
          const refP = lid.refBone.getWorldPosition(new Three.Vector3());
          lid.mesh.position.copy(refP).add(
            lid.offsetLocal.clone().applyQuaternion(refQ)
          );
          lid.mesh.quaternion.copy(refQ).multiply(lid.localQuat);
          lid.mesh.scale.set(lid.w, lid.h * close, 1);
          lid.mesh.visible = true;
        }
      }
    }

    _applyMouth(open) {
      const c = this.cfg;
      for (const r of this.lipDn) r.bone.position.copy(r.restPos).addScaledVector(r.dir, open * c.mouthDown);
      for (const r of this.lipUp) r.bone.position.copy(r.restPos).addScaledVector(r.dir, open * c.mouthUp);
      if (this.jaw) {
        // 有颌骨时给一点下旋，更自然
        const ang = -open * 0.13;
        const Three = this.THREE;
        const qp = this.jaw.bone.parent.getWorldQuaternion(new Three.Quaternion());
        const dqW = new Three.Quaternion().setFromAxisAngle(new Three.Vector3(1, 0, 0), ang);
        this.jaw.bone.quaternion.copy(this.jaw.restQuat)
          .premultiply(qp.clone().invert().multiply(dqW).multiply(qp));
      }
    }

    _applyIris(lx, ly) {
      if (!this.iris.length) return;
      const Three = this.THREE;
      const max = this.cfg.eyeLookMax * Math.PI / 180;
      for (const r of this.iris) {
        const qp = r.bone.parent.getWorldQuaternion(new Three.Quaternion()).invert();
        // 水平看：绕世界 Y；垂直看：绕世界 X
        const dqW = new Three.Quaternion()
          .setFromAxisAngle(new Three.Vector3(0, 1, 0), lx * max)
          .multiply(new Three.Quaternion().setFromAxisAngle(new Three.Vector3(1, 0, 0), -ly * max));
        const dqL = qp.clone().multiply(dqW).multiply(qp.clone().invert());
        r.bone.quaternion.copy(r.restQuat).premultiply(dqL);
      }
    }

    _applyMouthQuad(open) {
      const quad = this.mouthQuad;
      if (!quad) return;
      if (open < 0.02 || !this.mRefU || !this.mRefD) { quad.visible = false; return; }
      const Three = this.THREE;
      const U = this.mRefU.getWorldPosition(new Three.Vector3());
      const D = this.mRefD.getWorldPosition(new Three.Vector3());
      const L = this.mRefL.getWorldPosition(new Three.Vector3());
      const R = this.mRefR.getWorldPosition(new Three.Vector3());
      const mid = U.clone().add(D).multiplyScalar(0.5);

      // 基向量：y=上，x=左→右，z=x×y（朝脸外）
      const xAx = R.clone().sub(L).normalize();
      const yAx = U.clone().sub(D).normalize();
      const zAx = new Three.Vector3().crossVectors(xAx, yAx).normalize();
      if (zAx.lengthSq() < 0.01) { quad.visible = false; return; }
      const yAx2 = new Three.Vector3().crossVectors(zAx, xAx).normalize();
      const m = new Three.Matrix4().makeBasis(xAx, yAx2, zAx);
      quad.quaternion.setFromRotationMatrix(m);

      const c = this.cfg;
      quad.position.copy(mid).addScaledVector(zAx, c.mouthLift);
      const w = Math.max(L.distanceTo(R) * 1.02, c.mouthW * 0.5);
      const h = Math.max(c.mouthH * open, 0.0008);
      quad.scale.set(w, h, 1);
      quad.visible = true;
    }

    _apply() {
      if (!this.ready) return;
      const s = this.s;
      this._applyEye('L', s.eyeL);
      this._applyEye('R', s.eyeR);
      this._applyMouth(s.mouth);
      this._applyIris(s.lookX, s.lookY);
      this._applyMouthQuad(s.mouth);
    }
  }

  global.FaceRig = {
    create: () => new FaceRig(),
    version: '1.0'
  };
})(typeof window !== 'undefined' ? window : globalThis);
