# Endfield 本地模型预览器（EndfieldViewer）

《明日方舟：终末地》角色 / 武器 / NPC 模型的本地离线预览器：Electron 壳 + 单文件 `viewer.html`（three.js r160），1:1 移植源站 `warfarin.wiki studio` 的 3 渲 2 Toon（NPR）渲染管线，并支持 VTS 面捕、自动眨眼与表情形变。

> 本项目为非官方、非商业的同人技术项目，与鹰角网络及素材来源站无任何关联。使用前请先阅读 [DISCLAIMER.md](./DISCLAIMER.md)。

---

## 功能概览

- **模型库 139 项**（`models_opt.json`）：36 位干员、5 个剧情 NPC、98 把武器；支持分组下拉切换。
- **NPR（3 渲 2 Toon）渲染**
  - three.js r160 前向渲染 + 后处理链：`RenderPass → UnrealBloomPass(0.15 / 0.4 / 0.92) → OutputPass(ACES Filmic + sRGB)`。
  - 克隆 GLB 的 PBR 材质并用 `onBeforeCompile` 注入 HGRP / CharacterNPR 着色器：分层漫反射 toon 阶梯、SDF 面部阴影、受光描边（屏幕空间等宽 + 背面壳）、虹膜 stencil 遮罩；金属与高光仍走 PBR / IBL。
  - 面板可实时调：环境光、色调、Toon、描边、面部阴影、主光跟随相机、泛光、主光 / 补光 / 轮廓光强度、额外灯光组。
  - 新站导出的 GLB extras 键被混淆，`viewer.html` 内联了 `obf_map.json` 的映射表，在加载时自动归一化，新旧角色表现一致。
- **表情与眨眼**：`faces/*.face.json` 面部骨形变（`face_morph.js`）驱动自动眨眼（约 3s ± 1s 一次）、试眨、手动闭眼量覆盖。
- **VTS 面捕**（VTube Studio WebSocket，默认 `localhost:8001`，面板可改 host / port）
  - 头部 yaw / pitch / roll（含左右、上下反转）、身体晃动；
  - `EyeOpenLeft/Right` 驱动眨眼，睁眼满值 / 闭眼零值可标定（支持 wink）；
  - 口型 `MouthOpen` 等驱动元音切换，增益 / 平滑 / 标定可调；
  - 未认证（`APIError 8`）时清令牌并重新弹窗授权，状态行给出失败原因。
- **交互与界面**
  - 左键旋转 / 中键平移 / 滚轮缩放；复位视角对准头部；自动旋转（默认关）；正交相机切换。
  - 面板分组可折叠并记忆（`localStorage`）；**空格键**隐藏 / 唤回面板做纯净预览（Esc 也可唤回）。
  - 背景支持源站渐变舞台与自定义纯色（`#RRGGBB`）。
- **纯本地运行**：Electron 内置静态服务器只绑 `127.0.0.1` 随机端口，viewer 内没有任何外链请求（three.js 等依赖全部随包分发）。

---

## 快速开始

### 1. 环境要求

- Windows 10/11 x64（打包目标为 `win dir`）；Linux / macOS 可 `npm start` 开发运行，打包需自行补 target。
- Node.js 20 LTS 或更新 + npm。
- 解压 7z 的工具（7-Zip / NanaZip / WinRAR 等）。

### 2. 获取代码与资源

仓库**只包含代码和小体积配置**（约 180 个文件），模型、贴图等大资源（约 2.7 GB）被 `.gitignore` 排除，需另外获取资源包 `studio.7z`（约 1.07 GB）。

```bash
git clone <本仓库地址> EndfieldAssetsCloned
cd EndfieldAssetsCloned
```

把 `studio.7z` 放到 `build/` 下，并解压到 `build/studio/`，**保证 `build/studio/viewer.html` 直接存在**（压缩包内顶层就是 `viewer.html`、`models_opt.json`、`optimized/` 等，不要再套一层 `studio/`）：

```bash
# 7-Zip 示例（在仓库根执行）
7z x build/studio.7z -obuild/studio
# 校验：应存在 build/studio/viewer.html、build/studio/models_opt.json、build/studio/optimized/
```

> 资源包 `studio.7z` 就是「可运行的精简版 studio 目录」：`viewer.html`、`models*.json`、`vendor/`、`utils/`、`faces/`、`optimized/`（134 个自包含 GLB：36 干员 + 98 武器）、`characters/`（5 个 NPC + 2 个新角色原始 GLB）、`textures/`（203 个 NPC 外链贴图）、`vts_binding/` 运行时三件套。

### 3. 安装依赖

```bash
npm install            # 安装 electron ^45 与 electron-builder ^26（需联网，首次会下载 Electron）
```

### 4. 运行 / 打包

```bash
npm start              # 开发运行：直接起 Electron 窗口（优先加载 build/studio）
npm run dist           # 校验资源并打包 → dist/win-unpacked/EndfieldViewer.exe（约 1.6 GB）
npm run dist:zip       # 同上，产物为 zip 压缩包
npm run assets         # 只做资源准备 / 校验，不打包
```

构建后的资源位置：`dist/win-unpacked/resources/studio/`（`electron-builder` 的 `extraResources` 从 `build/studio` 拷入），exe 可直接分发整个 `win-unpacked` 目录。

---

## 构建与资源加载逻辑

### 三个 studio 目录

| 目录 | 角色 | 来源 |
|---|---|---|
| `mirror/assets.warfarin.wiki/studio/37a37a191b0bc238e4e2db4867069bae/` | **源正本**（改 `viewer.html` 等代码只改这里） | 抓取脚本 / 仓库自带小文件 |
| `build/studio/` | 运行时目录 | 资源包解压，或 `prepare-assets.mjs` 从源正本生成 |
| `dist/win-unpacked/resources/studio/` | 打包产物 | `electron-builder` 从 `build/studio` 复制 |

### 运行时资源根（`electron/main.js` → `resolveRoot()`）

1. 打包后：`<resources>/studio`（即 `dist/win-unpacked/resources/studio/`）。
2. 开发态：优先 `build/studio/`（只要里面有 `viewer.html`）。
3. 开发态回退：`mirror/.../37a37a…/`。

viewer 内全部是相对站点根的路径：`./models_opt.json` → `optimized/characters/*.glb` / `optimized/weapons/*.glb`、`./faces/<label>.face.json`、`./vendor/`、`./utils/`、`./vts_binding/`；只有 NPC 的 `characters/npc_*.glb` 仍以 `../textures/*.bin` 外链贴图。

### `build/prepare-assets.mjs` 的两种模式

| 条件 | 行为 |
|---|---|
| `mirror/…/37a37a…/` 完整（有 `optimized/`、`characters/`、`textures/` 等） | **重建**：清空 `build/studio` 后从源正本拷贝精简运行时集（以源为准） |
| mirror 不完整，但 `build/studio/viewer.html` 已存在 | **跳过重建**：只校验 `build/studio` 完整性（关键文件、139 个模型路径、5 个 NPC 的外链贴图），通过后退出 0，可继续 `npm run dist` |
| mirror 不完整且没有 `build/studio` | 退出 1，提示解压资源包到 `build/studio/` |
| 资源包不完整 | 退出 2，逐项打印缺失文件 / 模型 / 贴图 |

也就是说：**分发给别人时只需提供代码仓库 + `studio.7z`，对方解压到 `build/studio/` 即可 `npm install && npm run dist`**，不必有完整 `mirror/`。

---

## 目录结构

```
EndfieldAssetsCloned/
├─ package.json / package-lock.json   启动与打包脚本、electron-builder 配置
├─ electron/
│  ├─ main.js                         解析资源根、创建窗口、F11/F12/F5 快捷键
│  └─ server.js                       127.0.0.1 随机端口静态服务（避免 file:// CORS）
├─ build/
│  ├─ prepare-assets.mjs              资源准备 / 校验（唯一资源流水线入口）
│  ├─ studio/                         运行时目录（gitignore；解压资源包得到）
│  └─ studio.7z                       资源包（gitignore，另发）
├─ mirror/                            源站资源镜像（大目录在 gitignore 中）
│  ├─ assets.warfarin.wiki/studio/37a37a191b0bc238e4e2db4867069bae/
│  │  ├─ viewer.html                  渲染器单文件：three.js r160 + NPR 着色器 + UI
│  │  ├─ models.json / models_opt.json 模型清单（viewer 实际读 models_opt.json）
│  │  ├─ serve.mjs                    浏览器调试用本地静态服务（no-store）
│  │  ├─ faces/                       41 份 *.face.json 面部形变数据（入库）
│  │  ├─ vendor/ utils/               three.js r160、GLTFLoader、OrbitControls 等（入库）
│  │  ├─ vts_binding/                 VTS 绑定、face_morph.js、映射与详细文档（入库）
│  │  ├─ optimized/                   自包含 GLB（干员 / 武器，gitignore）
│  │  ├─ characters/                  原始 GLB（NPC、新角色，gitignore）
│  │  ├─ textures/                    外链贴图 .bin（gitignore）
│  │  └─ weapons/                     武器原始 GLB（gitignore）
│  ├─ static.warfarin.wiki/           角色图标 webp（入库）
│  └─ studio.warfarin.wiki/           源站站壳页面（入库）
├─ blink_extract/                     无头 Chrome（CDP）验证脚本、探测脚本与截图（入库）
├─ *.py                               资源抓取 / 转换 / 优化 / 分析脚本（见下表）
├─ catalog-v8.json                    源站新版 catalog 快照（新站资源索引）
├─ obf_map.json                       新站 GLB extras 混淆名 → 可读名映射
└─ index.html                         源站前端页面镜像（参考用，不参与构建）
```

---

## 辅助脚本（Python）

| 脚本 | 用途 |
|---|---|
| `clone_warfarin.py` | 按源站前端逆向出的布局克隆 `studio.warfarin.wiki` 资源到 `mirror/`（模型 / 贴图 / 索引 / clips） |
| `clone_aux2.py` | 二次抓取角色 `index.json` 里引用的 clip / 音频（404 视为跳过） |
| `inspect_glb.py` | 解析 GLB 头、JSON chunk、节点 / 材质 / accessor 等，用于排障 |
| `consolidate_glb.py` | 把外链 `../textures/<hash>.bin` 内联进 GLB 的 BIN chunk，产出自包含单文件 GLB（单一合并 BIN + 重算 bufferView 偏移），输出到 `optimized/` |
| `convert_new_characters.py` | 源站 2026-12 改版（`catalog-v8.json` + `models/<hash>.bin`）的下载与转换，新增明河、小刻，修补纹理 URI 后缀 |
| `optimize_new_chars.py` | 复用 `consolidate_glb.consolidate()` 只优化这两个新角色，避免全量重跑 34 个旧角色 |
| `gen_models_opt.py` | 重新生成 `models_opt.json`（新角色自动指向 `optimized/characters/…`，共 139 项） |
| `build_obf_map.py` | 逆向新站 GLB extras 混淆键 → 旧可读名（按 floats 值序列对齐 + uniform 构造式）生成 `obf_map.json` |

`blink_extract/` 下另有 `verify_*.mjs` / `probe_*.mjs` / `shot_npr.mjs` 等无头验证脚本，需要本机 Chrome（CDP）与可用的 `build/studio`，不属于运行依赖。

`vts_binding/` 的细节（VTS 协议坑、面部形变原理、验证步骤）见 `mirror/.../37a37a…/vts_binding/README.md` 与 `FACE_MORPH.md`。

---

## 开发与调试

- **改代码**：直接改 `mirror/.../37a37a…/` 下的源文件。
  - 开发态 `npm start` 若发现 `build/studio/` 会优先用它，所以改完要同步或重跑一次 `npm run assets`（mirror 完整时会重建 `build/studio`）。
  - 浏览器调试：进入该目录执行 `node serve.mjs 8765`，打开 `http://127.0.0.1:8765/viewer.html`（`no-store`，不吃缓存）。
- **三处同步惯例**：只改代码文件时，确保 `mirror/…/37a37a…/`、`build/studio/`、`dist/win-unpacked/resources/studio/` 下对应文件 md5 一致；后两处可由 `npm run assets` / `npm run dist` 自动生成，通常不用手拷。
- **VTS 调试**：不装 VTube Studio 也能用自带的假服务器：`node mirror/.../vts_binding/fake_vts.mjs 8011`，viewer 里把目标端口改成 `8011` 连接。VTS 默认目标在 `vts_mapping.json`（`host: localhost, port: 8001, pollMs: 33`），面板「连接 VTS 面捕 → IP / 端口 → 应用」可覆盖并存 `localStorage`。
- **Windows 长路径**：若 `git status` 报路径过长，执行 `git config core.longpaths true`。
- **不要提交大文件**：`build/studio.7z`（约 1 GB）、`build/studio/`、`dist/`、`mirror/` 大目录均已在 `.gitignore` 中，误用 `git add -f` 会让仓库膨胀。

## 常见问题

| 现象 | 原因 / 处理 |
|---|---|
| `npm run dist` 报「没有可用资源。请把资源包解压到 build/studio/」 | 只 clone 了代码、还没放资源包。按上文解压 `studio.7z` 到 `build/studio/` 后重试 |
| `npm run dist` 报「资源包不完整（N 项缺失）」 | 解压层级不对（多套了一层 `studio/`）或资源包版本过旧，按 `MISSING ...` 提示补齐 / 重新解压 |
| 改了 `viewer.html` 但 `npm start` 没变化 | 开发态优先加载 `build/studio/`，跑一次 `npm run assets`（或把源文件同步过去） |
| Electron 启动白屏 / 模型加载失败 | 看控制台（F12）；确认 `build/studio/models_opt.json` 指向的 GLB 都在，且 `models_opt.json` 与 `optimized/` 版本配套 |
| 打包时卡在下载 Electron / 解压失败 | 首次打包需要网络下载 Electron 45；被安全软件拦截删除时把仓库目录加入白名单后重试 |
| VTS 显示已连接但模型不动 | 确认令牌未失效（应自动弹出授权）、`FaceAngleX/Y/Z` 语义已按 VTS 官方定义映射；先试 `vts_binding/fake_vts.mjs` 排查 |

---

## 第三方组件与许可

| 组件 | 版本 | 许可 |
|---|---|---|
| three.js（`vendor/three.module.js`、`GLTFLoader.js`、`OrbitControls.js` 等） | r160 | MIT |
| Electron | ^45.0.0 | MIT |
| electron-builder | ^26.18.0 | MIT |

本仓库的**代码**以 MIT 发布（见 `package.json` 的 `license` 字段）。游戏角色、模型、贴图、音频、图标及名称等素材的知识产权归其权利人所有，**不在**本项目代码许可范围内，详见下节。

---

## 声明

- 本项目是**非官方、非商业**的个人技术研究 / 学习项目，与上海鹰角网络科技有限公司（Hypergryph）及素材来源站 warfarin.wiki 没有任何隶属、合作或授权关系。
- 《明日方舟：终末地》（Arknights: Endfield）的游戏素材、角色形象、模型、贴图、音频、图标、商标及名称等，其著作权及其他权利均归鹰角网络及相关权利人所有。
- 仓库内不含游戏模型、贴图等大体积资源；资源包（`studio.7z`）与抓取 / 转换脚本仅供个人学习、研究与技术交流使用，**不得用于任何商业用途**，也不得冒充官方或以官方名义发布。
- 本项目按「现状」提供，不作任何明示或默示担保；因使用本项目产生的任何直接或间接后果由使用者自行承担。
- 若权利人认为本项目或相关资源存在侵权，请通过仓库 Issue 联系，我们会在确认后立即删除相关内容。

完整条款见 [DISCLAIMER.md](./DISCLAIMER.md)。
