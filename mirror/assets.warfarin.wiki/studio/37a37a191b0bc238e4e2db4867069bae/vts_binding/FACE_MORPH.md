# 源站面部形变 / 闭眼骨骼逆向报告

> 目标：源站（studio.warfarin.wiki）动画「装备」里的闭眼是怎么做出来的。
> 方法：REA 静态提取站点 JS 的形变实现 + 直接解析资产站点 `*.face.json`，再用 headless Chrome 实拍验证。
> 日期：2026-10-27

## 一句话结论

**闭眼不是"把眼骨转一下"，而是一组标定好的「骨骼位移 + 旋转」增量（9 根/只眼）；源站的「装备」动画把这组增量烘进了 clip 的静态姿态里**，所以看起来像"装备动画自带闭眼"。
真正的动态眨眼是另一套运行时系统：`face.json → ctrls/blinks → 0.5s 权重曲线`，与 clip 互斥（clip 动了脸就由 clip 接管）。

---

## 1. 证据链：这套东西在哪

| 环节 | 位置 | 说明 |
|---|---|---|
| 实现代码 | `_app/immutable/chunks/BKD6jSn4.js`（类 `mQ`） | 面部形变类：`ctrls` / `emotions` / `blinks` / `apply()` |
| 数据 | `https://assets.warfarin.wiki/studio/b277…/characters/<chr>.face.json` | 每角色一份，含 `bones / base / ctrls / emotions / blinks` |
| 动画 clip | `.../clips/<chr>/<name>.glb` | 纯骨骼轨道（无 mesh、无 morph target），60fps 每帧采样 |
| 「装备」相关 clip | `a_actor_lastrite_ui_overview_equip_loop` 等 | `source: /animations/ui/` |

`face.json` 结构（lastrite）：

```
bones    : 91 根面部骨
base     : 91 × [tx,ty,tz, rx,ry,rz(度), sx,sy,sz]     ← 绑定姿态
ctrls    : 84 个控制器，值 = [[boneIdx, tx,ty,tz, rx,ry,rz], …]
emotions : 83 个表情（normala / angercloseeye01 / thinkcloseeyes01 …）
blinks   : 2 条眨眼动画（data_facialmorph_anim_blink_02 等）
```

## 2. 「装备」动画里的闭眼 = 烘进 clip 的静态姿态

把 `ui_overview_loop_01`（总览）与 `ui_overview_equip_loop`（装备）两段 clip 的骨骼首帧做差：

| 骨 | 角度差 | 轴向 |
|---|---|---|
| eyeLf02 / eyeRt02 | 17.18° / 16.78° | ≈ +X |
| eyeLf03 / eyeRt03 | **20.11° / 19.81°** | ≈ +X |
| eyeLf04 / eyeRt04 | 14.64° / 14.68° | ≈ +X |
| eyeLf06 / eyeRt06 | 4.65° / 3.91° | ≈ −X |
| eyeLf07 / eyeRt07 | 6.26° / 5.14° | ≈ −X |
| eyeLf08 / eyeRt08 | 5.59° / 4.46° | ≈ −X |

与 `eye_thinkcloseeyes_a_{L,R}_ctrl` 的标定值（上睑 +13.5~17.9°、下睑 −5.0~−6.7°）方向、量级一致 —— **装备姿态 = 中性姿态 + 闭眼 ctrl × ≈1.0**。

而且 `ui_overview_equip_loop` 里所有眼骨通道**只有一个关键帧**（常量），说明这不是播放的眨眼，而是该状态的 baked 姿态：角色在装备界面就是闭着眼的。

## 3. 动态眨眼：0.5 秒 / 60fps 权重曲线

`blinks.data_facialmorph_anim_blink_02`：`rate 60`、`duration 0.5`、31 帧，按组给权重（0→1→0）：

| 组 | ctrl | 曲线特征 |
|---|---|---|
| eyeL / eyeR | `eye_thinkcloseeyes_a_{L,R}_ctrl` | 第 7 帧起陡升，第 12 帧 = 1.0（0.20s 全闭），第 19 帧落地，第 30 帧归零 |
| eyeL / eyeR | `eye_scale_d_{L,R}_ctrl` | 瞳孔压扁（0→0.318→0）；**lastrite 的 ctrls 里没有这个键，站点自己会跳过** |
| browL / browR | `brow_offset_d_{L,R}_ctrl` | 眉毛下沉 0→0.16→0 |
| 表情基准 | `emotions.normala` | `blink: data_facialmorph_anim_blink_02`、`interval: 3.0`、`range: 1.0`、`speed: 1.0` |

时间曲线原值（eye close，31 帧）：

```
0.000 0.000 0.003 0.009 0.022 0.043 0.074 0.227 0.521 0.815
0.972 0.997 1.000 0.998 0.983 0.942 0.863 0.687 0.431 0.195
0.079 0.058 0.042 0.030 0.021 0.015 0.010 0.006 0.003 0.001 0.000
```

节奏 = 每 `3.0 + random(0, 1.0)` 秒眨一次。

## 4. 闭眼 ctrl 的完整标定（可直接照抄）

`row = [bone, Δtx, Δty, Δtz (米), Δrx, Δry, Δrz (度)]`，权重 1.0 时：

**左眼 `eye_thinkcloseeyes_a_L_ctrl`**

| 骨 | Δtx | Δty | Δtz | Δrx | Δry |
|---|---|---|---|---|---|
| browLineLf03Joint | +0.00062 | +0.00113 | +0.00108 | 0 | 0 |
| browLineLf02Joint | +0.00049 | +0.00142 | +0.00077 | 0 | 0 |
| browLineLf01Joint | +0.00056 | +0.00156 | +0.00032 | 0 | 0 |
| eyeLf08Joint | −0.00416 | +0.00170 | +0.00119 | **−5.44** | −1.60 |
| eyeLf07Joint | −0.00483 | +0.00205 | +0.00124 | **−6.65** | +0.95 |
| eyeLf06Joint | −0.00385 | +0.00119 | +0.00049 | **−5.01** | −0.25 |
| eyeLf04Joint | +0.01083 | −0.00152 | −0.00027 | **+13.50** | +0.67 |
| eyeLf03Joint | +0.01449 | −0.00211 | −0.00274 | **+17.91** | −2.55 |
| eyeLf02Joint | +0.01212 | −0.00202 | −0.00359 | **+14.65** | −4.30 |

**右眼** 同表镜像：`eyeRt0x` 的 Δtz 取反，其余相同；眉用 `browLineRt0x`。
注意 **Δtx 左右同号**（因为下面第 5 节的 X 镜像）。

## 5. 三个必须照做的坑（之前闭不上的真正原因）

站点 `apply()` 的原样逻辑：

```js
pose = base + Σ(weight × ctrlDelta)          // 9 分量/骨：位移3 + 欧拉角3(度) + 缩放3
bone.position.set(-pose.x,  pose.y,  pose.z);          // ① X 取反
q.setFromAxisAngle(AZ, -rz·DEG);
qy.setFromAxisAngle(AY, -ry·DEG);
qx.setFromAxisAngle(AX,  rx·DEG);            // ② 欧拉 → 四元数：Rz(−rz)·Ry(−ry)·Rx(rx)
q.multiply(qy).multiply(qx);
bone.quaternion.set(q.x, -q.y, -q.z, q.w);   // ③ Y/Z 再取反
bone.scale.set(pose.sx, pose.sy, pose.sz);   // ④ scale 也要写回
```

1. **只转不位移** → 眼睑皮肉不会跟着走，骨转多少都合不上（这是之前多次失败的直接原因）。
2. **X 轴镜像** → `face.json` 的 base/Δtx 是镜像坐标系，`position.x` 必须取反；否则眼睑往眼眶外跑。
3. **四元数 Y/Z 取反** → 欧拉积顺序是 `Rz(−rz)·Ry(−ry)·Rx(rx)`，最后再翻 Y/Z。用"在 GLB rest 上乘一个局部增量"的做法等价性不成立。

校验：用上面公式把 `base` 还原到 GLB 绑定姿态，91 根骨**最大旋转误差 0.025°、位移误差 0**，公式与资产完全自洽。

## 6. clip 与面部的接管关系（决定什么时候能眨眼）

```
模型加载 clip → face.setClipBones(动画里出现的骨名集合)
             → clipOwnsFace = 该集合与面部骨有交集
apply() 开头： if (clipOwnsFace && clipOwnership) return;   // clipOwnership 默认 true，站点从不改
```

- 播「装备 / 总览」这类动了脸的 clip → **面部层整体让位**，闭眼看得见但不会眨（用的是 baked 姿态）。
- 播不动脸的 clip（纯 T-Pose、某些武器动作）→ 面部层生效，`update(dt)` 里按 3s 间隔自动眨眼。

所以在我们的 viewer 里（目前不播 clip）面部层恒生效，自动眨眼可以一直跑。

## 7. 已落地的实现

| 文件 | 作用 |
|---|---|
| `vts_binding/face_morph.js` | 站点 `mQ.apply()` 的等价实现：`apply / trigger / update / seekBlink / setEyeClose`，外加 `loadFaceRig()` |
| `faces/*.face.json`（34 份） | 从资产站拉下来的面部定义，与 `optimized/characters/*.glb` 同名对应 |
| `viewer.html` | 加载模型后自动挂面部层；面板新增「自动眨眼」开关 + 「眨眼」按钮 + 状态行（`面部：91/91 骨 · normala · data_facialmorph_anim_blink_02`）；`window.__face` 供调试 |

验证结果：

- lastrite：`91/91` 骨全部命中，无 JS 报错；模拟 60fps 跑 12s → 在 3.00 / 6.97 / 11.27s 各眨一次（与 3s+random 一致）。
- 逐帧截图见 `blink_extract/shots/`（`v2_open` 睁眼 → `v2_t130` 半闭 → `v2_t200` 全闭）。
- 覆盖度：`optimized/characters` 的 34 个角色里 **33 个** 的闭眼 ctrl 骨骼能全部对应上；`chr_0027_tangtang` 没有面部数据（`face.json` 为空 `emotions`），`chr_0023_antal` 只有 20 根面部骨（可用但表现有限）。

## 8. 局限与未知

- 我验证的是 **静态姿态与状态机时间轴**，没有逐帧比对像素级与原站的差异（原站还叠了 NPR 描边/阴影，脸部明暗会有细微出入）。
- `eye_scale_d_*` 在 lastrite 缺失，无法确认它在有数据角色上是否真的会压扁瞳孔；目前按"缺失即跳过"处理。
- `emotions` 里 83 条表情的 `parts` 权重普遍极小（如 0.00011），看起来导出的权重量纲与原站不完全一致，只有 `blinks` 这条链路被我完整验证过；表情切换功能未做验证。
- clip 播放链路（`faceFromClip`、montage cue）尚未接入 viewer，属下一步。

## 9. VTS 眨眼接入（`EyeOpenLeft/Right` → `setEyeCloseLR`）

VTS 的眼部参数语义与模型相反：**VTS `EyeOpen*`：1=全睁、0=闭合**；模型要的是「闭眼量」。
所以换算为 `close = 1 - EyeOpen`，再逐眼送进 `face.setEyeCloseLR(l, r)`。

链路：

```
VTS ws → InputParameterListResponse（含 EyeOpenLeft / EyeOpenRight）
      → vts_binding._applyEyes()   平滑 + minDelta 去抖
      → face_morph.setEyeCloseLR() 写 eye_thinkcloseeyes_a_{L,R}_ctrl（+ brow_offset_d_* 按 0.16×close 跟随）
      → apply() 逐骨写 pos/quat/scale
```

关键设计：

- **接管而非叠加**：`setEyeCloseLR()` 打开 `manual` 通道，`composeFrame()` 遇到 manual 时**跳过眨眼组**
  （自动眨眼不会和 VTS 抢骨头），但保留表情组（`normala` 的 parts）。`clearEyeOverride()` 交还控制权。
- **平滑不对称**：闭合方向 α=0.85（真人眨眼只有 80~120ms，慢了就看不到闭合），睁开方向 α=1-smoothing（默认 0.5）。
- **`minDelta` 去抖**：闭眼量变化 < 0.004 不重绘，33ms 轮询下省掉大量 `updateMatrixWorld`。
- **失败回落**：VTS 没给眼部参数（没开摄像头 / 模型没这些参数 / 用户关掉「VTS 眨眼」）→ `_releaseEyes()`，
  自动眨眼立刻恢复。
- **参数名探测**：`EyeOpenLeft` 优先，其次 `EyeLeftOpen`、`EyeOpen`（某些版本/自定义模型命名不同）。
- **`swap`**：觉得 wink 闭反了眼睛就把它设成 `true`（左右对调）。

配置（`vts_mapping.json`）：

```json
"eyes": {
  "enabled": true,
  "leftParams": ["EyeOpenLeft", "EyeLeftOpen", "EyeOpen"],
  "rightParams": ["EyeOpenRight", "EyeRightOpen", "EyeOpen"],
  "swap": false,
  "smoothing": 0.5,
  "minDelta": 0.004
}
```

面板里「VTS 眨眼」勾选框可随时关掉（关掉立即把眨眼控制权还给自动眨眼），状态行会多显示
`眼 82/79%`（VTS 的睁眼百分比，1=睁）。

**验证**（假 VTS `fake_vts.mjs`，端口 8011；脚本 `blink_extract/verify_eyes.mjs`）：

| VTS `EyeOpen L/R` | 模型 `eyeClose.l/r` | 画面 |
|---|---|---|
| 1, 1 | 0.000 / 0.000 | 双眼睁 |
| 0, 1 | 0.997 / 0.000 | 只闭一只（wink） |
| 0, 0 | 1.000 / 0.997 | 双眼闭合 |
| 0.5, 0.5 | 0.508 / 0.508 | 半闭 |

- `blink=1` 时假 VTS 按 4s 周期生成峰状波形，9s 内采到 2 次闭合（闭眼量 0 → 0.85），跟随正常。
- 关掉「VTS 眨眼」→ `override=false`，模拟 12s 自动眨眼 3 次，回落正常。
- 头部无回归：`FaceAngleX=20` → `smoothed.y = 0.34907 rad`（= 20°，左右转头），`smoothed.x ≈ 0`。

## 10. 眼部量程（raw 到不了 1 → 人全睁模型还半睁）

**现象**：VTS 里眼睛全睁开，模型却停在半睁。

**原因**：VTS 的 `EyeOpenLeft/Right` 是它自己归一化的眼睑开合度，受眼型、镜头距离、戴不戴眼镜、
模型绑定的 A/B 参数影响，**满量程经常只有 0.5~0.8**。早期代码直接把 raw 当 0..1 用：

```js
close = 1 - clamp(raw, 0, 1)      // raw 峰 0.5 → close 常驻 0.5 → 永远半睁
```

**修法**：加一层线性量程映射，把 `[openMin, openMax]` 拉满到 0..1：

```js
open  = clamp((raw - openMin) / (openMax - openMin), 0, 1)
close = 1 - open
```

- `openMax`（面板「睁眼满值」）：raw 到这个值就算完全睁开。用户全睁只到 0.5，就拖到 0.50。
- `openMin`（面板「闭眼零值」）：raw 低于此值就算完全闭合。默认 0，通常不用动；
  个别情况（如睁眼时值也不低、闭眼时手抖留 0.2）才需要抬。
- 两值保证 `openMin ≤ openMax - 0.03`，避免除零。
- 改量程会置 `_eyeForce`，下一帧无视 `minDelta` 强制重绘 → 拖动滑块肉眼即时生效。

**标定按钮**：`calibrateOpen()` / `calibrateClose()` 取「最近约 1.6s 内的 raw 峰值/谷值」直接当边界
（峰值按 0.6/s 衰减，避免很久以前的数据一直黏着）。所以「保持完全睁眼 → 点标定全睁」一步到位，
比手拖滑块准。

**持久化**：面板值存 `localStorage['vtsEyeRange'] = {min, max}`，连接时（`connectVTS` 创建 binding 之后）
通过 `binding.setEyeRange(min, max)` 套回去，刷新页面不丢。

**API**：

```js
b.setEyeRange(0, 0.5);   // 直接设量程
b.calibrateOpen();       // 返回新的 openMax（拿不到 raw 时返回 null）
b.calibrateClose();
b.eyeRaw;                // { l, r } VTS 原始睁眼值，UI 回显用
b.eyePeak / b.eyeTrough; // 标定用的近期峰谷
```

**面板布局**（面捕 Tracking 下）：

```
[连接 VTS 面捕] 状态
[✓自动眨眼] [✓VTS 眨眼] [眨眼]  面部：xx/xx 骨 · normala
睁眼满值  ├──────●──────┤  0.50
闭眼零值  ├──●───────────┤  0.00
[标定全睁] [标定全闭] [重置量程]   raw 0.50 / 0.50 · 量程 0.00~0.50
```

**验证**（`blink_extract/verify_eye_range.mjs`，假 VTS 里把 raw 上限压到 0.5 复现问题）：

| 场景 | 量程 | raw L/R | 模型 close | 画面 |
|---|---|---|---|---|
| 默认（复现 bug） | 0~1 | 0.5 / 0.5 | 0.498 | 半睁 |
| 拖满值 | 0~0.5 | 0.5 / 0.5 | 0.008 | 全睁 |
| 标定全睁 | 0~0.5 | 0.5 / 0.5 | 0.008 | 全睁 |
| 标定后闭眼 | 0~0.5 | 0 / 0 | 0.997 | 全闭 |
| 标定后中间值 | 0~0.5 | 0.25 / 0.25 | 0.508 | 半闭 |
| 标定全闭 | 0.25~0.5 | 0.25 / 0.25 | 0.998 | 全闭 |

真实按钮路径（`verify_ui_connect.mjs`，fetch 注入把端口指到 8011）：
`眼 50/50%`（raw 0.5、量程 0~1）→ 点「标定全睁」→ `量程 0.00~0.50`、`眼 99/99%`。

**如果 raw 已经到 1 还觉得半睁**：那就不是量程问题。按顺序排查 ①是不是眉毛被压下去了
（`browFollow` 只在 close>0 时生效，close=0 时不动）；②该角色闭眼 ctrl 的骨是否齐全
（`blink_extract/check_faces.py` 可批量核对）；③换个角色（lastrite 91 骨，endminm 面具挡眼看不出来）对比。

## 11. 头部坐标系（轴归属）—— 转头时模型抬头 / 抬头时模型转脸

**现象**：人向左侧转头 → 模型**抬头**；人抬头 → 模型向她的**左侧转脸**。

**原因**：`FaceAngleX/Y` 的语义按 three.js 的习惯套错了。VTS 官方文档（Supported INPUT parameters）原文：

| 参数 | 官方释义 | 含义 |
|---|---|---|
| `FaceAngleX` | face **right/left** rotation | 左右转头 |
| `FaceAngleY` | face **up/down** rotation | 上下点头 |
| `FaceAngleZ` | face lean rotation | 歪头 |

名字里的 X/Y 是 **Live2D 的屏幕轴**（X=左右、Y=上下），不是三维空间的 X/Y。
早期代码写成 `pitch ← angleX` / `yaw ← angleY`，两轴对称互换，于是出现「转头变抬头、抬头变转脸」。

**修法**（`head` 段）：

```js
yaw:   { param: 'angleX', axis: 'y' }   // FaceAngleX → 绕世界 Y
pitch: { param: 'angleY', axis: 'x' }   // FaceAngleY → 绕世界 X
roll:  { param: 'angleZ', axis: 'z' }   // 不变
```

**符号**：头部用世界空间增量 `q_world = Euler(x, y, z, 'YXZ') × restWorldQuat`，再换算回局部：

```js
q_local = inverse(parentWorldQuat) × q_world
```

- 绕世界 **+Y** 正转 → 模型脸转向**画面右侧**（和真人向右转头同向，符合直觉）→ `yaw.invert=false`
- 绕世界 **+X** 正转 → **低头**；VTS 的 `FaceAngleY` 正值按 Live2D 惯例是**抬头** → `pitch.invert=true`

**面板开关**：「左右反转 / 上下反转」两个勾选框，写 `head.yaw.invert` / `head.pitch.invert`，
`localStorage['vtsHeadInvert']` 持久化，连接时 `binding.setHeadInvert(yaw, pitch)` 套回。
摄像头镜像（手机前置 / 部分虚拟摄像头）会导致左右也反，勾一下就行，不用改文件。

**换模型**：`rebindIfStale()` 检测旧骨骼是否还在场景里，不在就重新 `init()` 绑新模型 ——
否则换角色后头完全不动（旧骨已随上一个模型被 `scene.remove` 掉）。

**验证**（`blink_extract/verify_head_axes.mjs` / `verify_head_switch.mjs`）：

| 输入 | `smoothed` | 画面 |
|---|---|---|
| `FaceAngleX=+25` | `y=+0.436`，`x=0` | 脸转向画面右 |
| `FaceAngleX=-25` | `y=-0.436`，`x=0` | 脸转向画面左 |
| `FaceAngleY=+25` | `x=-0.436`（取反后），`y=0` | 抬头 |
| `FaceAngleY=-25` | `x=+0.436`，`y=0` | 低头 |
| 勾「左右反转」+`FaceAngleX=20` | `y=-0.349` | 转向画面左 |
| 取消「上下反转」+`FaceAngleY=20` | `x=+0.349` | 低头 |

换模型回归（lastrite → chen）：重绑后 `bone.inScene=true`，`FaceAngleY=20` 时模型前向量的
`y` 分量从 0 升到 `sin20° = 0.342`（确认是抬头而非转头）。

## 11. 身体微动（头部转动 → 身体水平跟随）

头部 yaw（左右转头）带动**整个模型根**（`gltf.scene`，由头骨沿父链上溯到 scene 的直接子节点找到）
水平微移。移动模型根而不是某根身体骨：整角色一起平移，不会出现脖子拉长的伪影，也不受骨骼
局部轴朝向影响（模型根本身就是世界对齐的）。

```
target = range × clamp(smoothed.yaw / head.maxRad, -1, 1) × gain   （invert 取反）
bodySwayX += (target - bodySwayX) × (1 - bodySway.smoothing)       再叠加在 restX 上
```

- `bodySway.range`：最大水平位移（世界单位），默认 0.04；面板「微动幅度」滑块 0~0.2
- `bodySway.smoothing`：自身平滑（默认 0.3），比头部略慢 → 「跟随 / 滞后」感
- `bodySway.invert`：反向摆动；默认与转头同向（看向右身体也往右）
- 头部回正 / 断开 / `reset()` 时自动回到静止位；`rebindIfStale()` 换模型后重新找模型根并重取 rest
- 面板：「身体微动」勾选 + 「反向」+ 「微动幅度」滑块，`localStorage['vtsBodySway']` 持久化，
  连接时 `pushBodySway(false)` 套回；运行时 `binding.setBodySway({enabled,range,invert})`

**验证**（`blink_extract/verify_body_sway.mjs`，9 项断言全过）：yaw=±25° → swayX=±0.0233
（= 0.04 × 25°/43°）且方向相反；幅度 0.12 时 |swayX|=0.0698；invert 翻转；关闭后回中
`rootX = restX` 恒等式成立；零 JS 报错。
