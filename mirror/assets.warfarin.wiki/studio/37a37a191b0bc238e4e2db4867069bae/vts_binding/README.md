# VTS 绑定（路线 B：面捕驱动现有 viewer，仅头部）

模型现状：**112 骨骼、0 morph target、无面部骨骼，脸画死在 `face_D` 贴图上（静态脸）**。
因此路线 B 不带表情时，绑定只剩「头部转动/位移」，**工作量极小，纯配置**。

---

## 三个关键坑（都已修，别再踩）

**1. `Head_Local` 不是驱动网格的骨。**
它只是「面部光照基」的参考叶骨（`headFrame` 用它算 `uHeadFwd/uHeadRight/uHeadPos`），
**不在任何 SkinnedMesh 的 skeleton 里**，转它网格纹丝不动。
真正的头颅蒙皮骨是父骨 **`Bip001_Head`**（face/hair/eyebrow/eyeshadow 都绑在它和 `head_*_jnt` 上）。
修复：`init()` 沿父链上溯找第一根**参与蒙皮**的骨（`resolveDeformBone`），转它；`Head_Local` 作为子节点自动继承。
控制台会打印 `已绑定头部骨骼: Bip001_Head（由 Head_Local 上溯 1 级，找到蒙皮骨）`。

**2. VTS 的角度单位是「度」。**
`scale = π/180`（0.01745），`deadzone` 单位同样是「度」（默认 1.0°）。旧版按弧度当值用会被 `maxRad` 钳死。

**3. VTS 根本没有「面捕数据请求」这种消息，且未认证时只放行 3 个请求。**
（核对过官方 README，之前的实现两处都错了 —— 这是「连上但不动」的真凶）

- **消息类型不存在**：没有 `FaceTrackingDataRequest`，也没有 `VTSExpressionAnalysisRequest`。
  实时面捕值只能读**输入参数**：
  - `InputParameterListRequest` → 一次返回全部参数当前值（**首选**，我们默认用它）
  - `ParameterValueRequest` `{name}` → 按名单独取（兜底，列表里没有 `FaceAngle*` 时自动切换）
  - 参数名：`FaceAngleX/Y/Z`（度，默认区间 ±30）、`FacePositionX/Y/Z`

**4. `FaceAngleX/Y/Z` 的语义不是 three.js 的 XYZ 顺序**（官方文档 Supported INPUT parameters 原文）：

| 参数 | 官方释义 | 含义 | 我们的去向 |
|---|---|---|---|
| `FaceAngleX` | face right/left rotation | **左右转头** | `head.yaw` → 绕世界 **Y** 轴 |
| `FaceAngleY` | face up/down rotation | **上下点头** | `head.pitch` → 绕世界 **X** 轴 |
| `FaceAngleZ` | face lean rotation | 歪头 | `head.roll` → 绕世界 **Z** 轴 |

> 踩过的坑：早期按 three.js 习惯写成 `X=pitch / Y=yaw`（`FaceAngleX` 当上下、`FaceAngleY` 当左右），
> 结果是**两轴对称互换** —— 人左右转头，模型抬头；人抬头，模型转脸。改回官方语义即正常。
> 别被「A 轴 = X 参数」这种同名巧合带偏：名字里的 X/Y 是 **Live2D 的屏幕轴**（X 左右、Y 上下），
> 不是三维空间的 X/Y。
- **未认证只允许**：`APIStateRequest`、`AuthenticationTokenRequest`、`AuthenticationRequest`。
  其它一律回 `APIError errorID=8 "Current session is not authenticated"`。
  → 必须严格判断 `AuthenticationResponse.data.authenticated === true`。旧代码只看 `messageType`
  就报「连接成功」，令牌失效时后续请求全被拒 → 表现为「显示已连接但模型不动」。
  现在的行为：`authenticated:false` 或 `APIError 8` → 清本地令牌 → 重新弹窗授权，并在面板上写明失败原因。

---

## 文件

| 文件 | 说明 |
|---|---|
| `vts_binding.js` | 浏览器侧核心。`VTSBinding.create(cfg).init(viewer)`，`.connectVTS(null,{onState,onData})` |
| `vts_mapping.json` | 全部可调旋钮（轴映射 / scale / invert / deadzone / smoothing / debug） |
| `vts_client.node.mjs` | Node 桥接备选（浏览器不便直连时） |
| `verify_binding.mjs` | 无头验证：转头并读 `head_*_jnt` 世界坐标 + 截图（不需要 VTS） |
| `fake_vts.mjs` | **假 VTS 服务器**（严格复刻认证门禁 + `APIError 8`），可无 VTS 环境做端到端测试 |
| `test_e2e.mjs` | 端到端：假 VTS → viewer → 头部骨骼，含坏令牌回归用例 |

## 三种接入方式
1. **浏览器直连（推荐，已内置按钮）**：viewer 左侧「连接 VTS 面捕」→ VTS 弹窗点允许。
   首次批准后令牌存 `localStorage`，之后免审批。
2. **自己喂参数**：`b.update({faceFound, angleX, angleY, angleZ})`（角度用「度」）。
3. **Node 转发**：`node vts_client.node.mjs <TOKEN>` 起中继 `ws://localhost:8766`。

## 调参（vts_mapping.json）
- `head.yaw/pitch/roll.scale`：默认 `π/180`，**一般别改**；要放大/缩小跟随幅度就乘系数（如 `2 * π/180`）。
- `head.yaw/pitch/roll.invert`：方向反了翻 `true`。
  - 面板上有现成的**「左右反转 / 上下反转」**两个勾选框（`localStorage['vtsHeadInvert']` 持久化），
    不用改文件、即时生效。
  - 默认 `yaw.invert=false`、`pitch.invert=true`：绕世界 +Y 正转 = 模型脸转向画面右侧（同向，符合直觉）；
    绕世界 +X 正转是**低头**，而 VTS 的 `FaceAngleY` 正值按 Live2D 惯例是抬头 → 所以要取反。
  - 摄像头是镜像的（手机前置 / 部分虚拟摄像头）时可能连左右也反 → 勾「左右反转」即可。
- `head.deadzone`：单位「度」。坐正时头还在抖 → 调大（1.0 → 2.0）。
- `head.smoothing`：越大越顺滑越「慢半拍」，0.35 起步；0 = 瞬时。
- `head.maxRad`：单轴上限（弧度），默认 0.75 ≈ 43°，防抽搐。
- `debug`：`true` → 控制台每秒打印 `ax/ay/az → smooth`。
- `lean.enabled`：要「探头/缩头」位移再开；`expression.enabled` 别开（模型无面部 rig）。

## 换模型
切换角色时旧头部骨已从场景里移除（`rebindIfStale()` 检测 → 自动重新 `init()` 绑新模型），
否则表现为「换了模型头就不动了」。面部层同理由 `setFace()` 重挂，眨眼不受影响。

## viewer 侧行为
- **默认不自动旋转**（面板「自动旋转」勾选框可手动开）。
- **模型加载完成后默认视角直接对准头部**：`focusOnHead()` 用骨骼世界坐标定 target，
  身高也用骨骼量（SkinnedMesh 的 `Box3` 在 Z-up 绑定空间里，算出来是错的），距离 = 身高 × 0.40。
- 「复位视角」回到这个头部视角。
- 鼠标：左键旋转 / **中键拖拽平移** / 滚轮缩放；右键已禁用。

## 验证
无需真实 VTS（会自动起假服务器，注意 8001 若被真 VTS 占用则改用 8011）：

```bash
# 1) 静态服务
node serve.mjs 8765
# 2) 假 VTS（另开终端）
node vts_binding/fake_vts.mjs 8011
# 3) 无头 Chrome
chrome --headless=new --remote-debugging-port=9341 \
       --user-data-dir=/tmp/cdp --use-gl=swiftshader about:blank
# 4) 跑
node vts_binding/test_e2e.mjs 9341 8011 vts_binding
```

期望输出：`states: [requesting-token, authenticating, connected]`、`mode: list`、
`YAW30 → smoothed.y = 0.524`（= 30°×π/180）、±30° 四元数对称、坏令牌用例出现
`auth-failed:Invalid authentication token → requesting-token → connected`，
并生成 `test_base.png` / `test_yaw30.png` 供肉眼比对。

`verify_binding.mjs` 则不需要假服务器，直接测「绑定数学 + 骨骼是否真的动」。

---

## 面部形变 / 眨眼（face_morph.js）

**这是源站真正用的闭眼方案，已取代早先 `face_rig.js` 里「眼皮遮片」那套补丁。**

- 数据：`../faces/<chr>.face.json`（从资产站 `characters/` 拉取，34 份，与 `optimized/characters/*.glb` 同名对应）
- 实现：`face_morph.js` —— 站点 `BKD6jSn4.js` 里 `mQ.apply()` 的等价复刻
- 原理与踩坑细节见 **[FACE_MORPH.md](./FACE_MORPH.md)**

```js
import { createFaceMorph, loadFaceRig } from './vts_binding/face_morph.js';
const rig = await loadFaceRig('./faces/chr_0026_lastrite.face.json');
const face = createFaceMorph(THREE, rig, modelRoot);   // 立刻回到中性姿态
face.update(dt);          // 每帧：推进眨眼计时（3s ± 1s，0.5s 一次）
face.trigger();           // 手动眨一次
face.setEyeClose(0.7);    // 0..1 指定闭眼量（给 VTS / 滑块用）
face.seekBlink(0.20);     // 调试：锁定到眨眼第 0.20s（全闭），不再自动推进
face.resume();            // 解除锁定
```

viewer 里已经在模型加载后自动挂上，面板「面捕 Tracking」下多了「自动眨眼」开关和「眨眼」按钮，
状态行会显示 `面部：91/91 骨 · normala · data_facialmorph_anim_blink_02`。调试入口 `window.__face`。

> 注意：若之后接入 clip 播放，需要照源站的做法接管——clip 一旦动了面部骨，
> 面部层就要整体让位（`clipOwnsFace`），否则会和 clip 姿态打架。

### VTS 眨眼（EyeOpen* → 面部形变）

连上 VTS 后，`EyeOpenLeft / EyeOpenRight`（1=睁 0=闭）会自动驱动 `face_morph` 的闭眼 ctrl，
**VTS 接管期间自动眨眼让位**，断开或取消勾选「VTS 眨眼」后立刻恢复。

```js
const b = VTSBinding.create(cfg); b.init(viewer);
b.setFace(window.__face);        // 面部形变层（可为 null，之后再 set）
b.connectVTS(null, { onState, onData });
b.eyeSeen;      // VTS 是否真的给了眼部参数
b.eyeClose;     // 平滑后的闭眼量 {l,r}
```

- 换算：`close = 1 - EyeOpen`；逐眼，可做 wink
- 闭合 α=0.85 / 睁开 α=1-`eyes.smoothing`；变化 < `eyes.minDelta` 不重绘
- 参数名按 `EyeOpenLeft → EyeLeftOpen → EyeOpen` 依次探测；wink 闭反了把 `eyes.swap` 设 `true`
- 手动控制：`face.setEyeClose(1) / setEyeCloseLR(l, r) / clearEyeOverride()`
- 本地回归：`node fake_vts.mjs 8011`（`/set?eyeL=0&eyeR=1&blink=1` 可控），脚本 `blink_extract/verify_eyes.mjs`

### 眼部量程（人全睁、模型半睁）

VTS 的 `EyeOpen*` 满量程常常只到 0.5~0.8，直接当 0..1 用就会「永远半睁」。面板「面捕 Tracking」下有两个滑块：

- **睁眼满值**（`eyes.openMax`）：保持完全睁眼，点「标定全睁」自动取当前 raw 峰值；或手拖到肉眼全睁为止
- **闭眼零值**（`eyes.openMin`）：一般留 0；闭眼时值下不去再抬

映射：`open = clamp((raw - openMin) / (openMax - openMin), 0, 1)`，`close = 1 - open`。
值存 `localStorage['vtsEyeRange']`，连接时自动套用。右侧 `raw 0.50 / 0.50 · 量程 0.00~0.50` 是实时回显，
调的时候对着看就知道全睁到底给到多少。接口：`b.setEyeRange(min, max)` / `b.calibrateOpen()` / `b.calibrateClose()`。
