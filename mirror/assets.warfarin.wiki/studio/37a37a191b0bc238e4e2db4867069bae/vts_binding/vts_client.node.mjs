/*
 * vts_client.node.mjs — Node 侧 VTS 桥接（备选方案）
 *
 * 何时用：浏览器直接连 ws://localhost:8001 不方便时（如页面跑在 https、或想多个页面共享一条连接），
 * 用本进程连 VTS，把归一化后的面捕参数通过本地 WebSocket 转发出去。
 *
 * 运行：node vts_client.node.mjs [VTS_TOKEN] [vtsPort=8001] [relayPort=8766]
 *   不给 token 也行 → 会向 VTS 申请令牌（VTS 弹窗点「允许」）
 *
 * 页面里：
 *   const ws = new WebSocket('ws://localhost:8766');
 *   ws.onmessage = e => VTSBinding.create().init().__proto__.update.call(b, JSON.parse(e.data));
 *   // 或更简单：b.update(JSON.parse(e.data))，字段已是归一化的 angleX/Y/Z（度）
 *
 * 注意：VTS Public API 没有 FaceTrackingDataRequest / VTSExpressionAnalysisRequest。
 * 实时值只能读输入参数（InputParameterListRequest 一次拉全部，或 ParameterValueRequest 按名取）。
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let WebSocket, WebSocketServer;
try {
  ({ WebSocket, WebSocketServer } = require('ws'));
} catch (e) {
  ({ WebSocket, WebSocketServer } = require('C:/Users/feast/.workbuddy/binaries/node/workspace/node_modules/ws'));
}

const token = process.argv[2] || null;
const vtsPort = Number(process.argv[3] || 8001);
const relayPort = Number(process.argv[4] || 8766);

// ---- 转发给浏览器的中继 ----
const wss = new WebSocketServer({ port: relayPort, host: '127.0.0.1' });
const browsers = new Set();
wss.on('connection', (c) => {
  browsers.add(c);
  c.on('close', () => browsers.delete(c));
});
console.log(`[relay] ws://127.0.0.1:${relayPort} 等待 viewer 连接`);

const relay = (obj) => {
  const s = JSON.stringify(obj);
  for (const c of browsers) if (c.readyState === 1) c.send(s);
};

// ---- 连接 VTS ----
const vts = new WebSocket(`ws://localhost:${vtsPort}`);
let authed = false;
let polling = false;
const rid = () => 'n' + Math.random().toString(36).slice(2, 9);
const api = (m) => Object.assign(
  { apiName: 'VTubeStudioPublicAPI', apiVersion: '1.0', requestID: rid() }, m);
const send = (o) => { if (vts.readyState === 1) vts.send(JSON.stringify(o)); };

const NUM = (v) => (typeof v === 'number' ? v : parseFloat(v));

vts.on('open', () => {
  if (token) {
    console.log('[vts] 用已有令牌认证');
    send(api({ messageType: 'AuthenticationRequest',
      data: { pluginName: 'NPR Relay', pluginDeveloper: 'local', authenticationToken: token } }));
  } else {
    console.log('[vts] 申请令牌，请在 VTS 弹窗点「允许」');
    send(api({ messageType: 'AuthenticationTokenRequest',
      data: { pluginName: 'NPR Relay', pluginDeveloper: 'local' } }));
  }
});

vts.on('message', (buf) => {
  let msg;
  try { msg = JSON.parse(buf.toString()); } catch (e) { return; }
  const t = msg.messageType;
  const d = msg.data || {};

  if (t === 'AuthenticationTokenResponse') {
    if (d.authenticationToken) {
      send(api({ messageType: 'AuthenticationRequest',
        data: { pluginName: 'NPR Relay', pluginDeveloper: 'local', authenticationToken: d.authenticationToken } }));
    } else {
      console.error('[vts] 未拿到令牌（被拒绝？）');
    }
    return;
  }

  if (t === 'AuthenticationResponse') {
    if (d.authenticated === true) {
      authed = true;
      console.log('[vts] 已认证，开始拉取面捕参数（InputParameterListRequest）');
      const loop = () => {
        if (!authed) return;
        send(api({ messageType: 'InputParameterListRequest', data: {} }));
        setTimeout(loop, 33);
      };
      if (!polling) { polling = true; loop(); }
    } else {
      authed = false;
      console.error('[vts] 认证失败：', d.reason || 'unknown');
    }
    return;
  }

  if (t === 'APIError') {
    console.error('[vts] APIError', d.errorID, d.message);
    if (d.errorID === 8) authed = false;
    return;
  }

  if (t === 'InputParameterListResponse') {
    const list = (d.defaultParameters || []).concat(d.customParameters || []);
    const v = {};
    for (const p of list) if (p && p.name) v[p.name] = NUM(p.value);
    relay({
      faceFound: true,
      angleX: v.FaceAngleX, angleY: v.FaceAngleY, angleZ: v.FaceAngleZ,
      posX: v.FacePositionX, posY: v.FacePositionY, posZ: v.FacePositionZ
    });
  }
});

vts.on('error', (e) => console.error('[vts] error', e.message));
vts.on('close', () => { authed = false; polling = false; console.log('[vts] 断开'); });
