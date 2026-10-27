// fake_vts.mjs — 假 VTS 服务器，用于端到端验证 vts_binding.js
// 严格复刻真实 VTS 的行为：未认证时除 3 个认证请求外一律回 APIError errorID=8。
// 用法: node fake_vts.mjs [port]
// 控制: GET /set?yaw=30&pitch=5&roll=0&eyeL=0.2&eyeR=1&blink=1   GET /state
import { createServer } from 'node:http';
import { createRequire } from 'node:module';

// ws 装在托管 node 的隔离 workspace 里（ESM 不认 NODE_PATH，这里用 require 兜底）
const require = createRequire(import.meta.url);
let WebSocketServer;
try {
  ({ WebSocketServer } = require('ws'));
} catch (e) {
  ({ WebSocketServer } = require('C:/Users/feast/.workbuddy/binaries/node/workspace/node_modules/ws'));
}

const PORT = Number(process.argv[2] || 8011);
const TOKEN = 'FAKE-VTS-TOKEN';
const state = { yaw: 0, pitch: 0, roll: 0, eyeL: 1, eyeR: 1, blink: 0, connections: 0, authedCount: 0 };

// blink=1 时按 4s 周期生成真人般的眨眼波形（闭合约 0.12s，睁眼约 0.2s）
function eyeValue(side) {
  if (!state.blink) return side === 'L' ? state.eyeL : state.eyeR;
  const t = (Date.now() / 1000) % 4;
  const c = Math.min(1, Math.max(0, 1 - Math.abs(t - 2) / 0.16));   // 三角脉冲，t=2s 处全闭
  return 1 - c;
}

const httpServer = createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/set') {
    for (const k of ['yaw', 'pitch', 'roll', 'eyeL', 'eyeR', 'blink']) {
      const v = u.searchParams.get(k);
      if (v !== null && !isNaN(parseFloat(v))) state[k] = parseFloat(v);
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(state));
    return;
  }
  if (u.pathname === '/state') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(state));
    return;
  }
  res.writeHead(404).end('nope');
});

const wss = new WebSocketServer({ server: httpServer });

const reply = (ws, req, messageType, data) => ws.send(JSON.stringify({
  apiName: 'VTubeStudioPublicAPI', apiVersion: '1.0',
  timestamp: Date.now(), requestID: req.requestID, messageType, data
}));

const P = (name, value) => ({ name, addedBy: 'VTube Studio', value, min: -30, max: 30, defaultValue: 0 });

wss.on('connection', (ws) => {
  ws.authed = false;
  state.connections++;
  ws.on('message', (buf) => {
    let req;
    try { req = JSON.parse(buf.toString()); } catch (e) { return; }
    const t = req.messageType;

    // ---- 认证前：只有 3 个请求被允许 ----
    if (!ws.authed) {
      if (t === 'AuthenticationTokenRequest') {
        reply(ws, req, 'AuthenticationTokenResponse', { authenticationToken: TOKEN });
        return;
      }
      if (t === 'AuthenticationRequest') {
        const ok = req.data && req.data.authenticationToken === TOKEN;
        ws.authed = ok;
        if (ok) state.authedCount++;
        reply(ws, req, 'AuthenticationResponse',
          ok ? { authenticated: true } : { authenticated: false, reason: 'Invalid authentication token' });
        return;
      }
      if (t === 'APIStateRequest') {
        reply(ws, req, 'APIStateResponse', { active: true, vTubeStudioVersion: 'FAKE 1.0' });
        return;
      }
      reply(ws, req, 'APIError', {
        errorID: 8,
        message: 'Current session is not authenticated. The only requests you can send without authenticating are: [APIStateRequest, AuthenticationTokenRequest, AuthenticationRequest]'
      });
      return;
    }

    // ---- 认证后 ----
    // ⚠ VTS 语义：FaceAngleX = 左右转头(yaw)，FaceAngleY = 上下点头(pitch)，FaceAngleZ = 歪头(roll)
    if (t === 'InputParameterListRequest') {
      reply(ws, req, 'InputParameterListResponse', {
        customParameters: [],
        defaultParameters: [
          P('FaceAngleX', state.yaw), P('FaceAngleY', state.pitch), P('FaceAngleZ', state.roll),
          P('FacePositionX', 0), P('FacePositionY', 0), P('FacePositionZ', 0),
          P('EyeOpenLeft', eyeValue('L')), P('EyeOpenRight', eyeValue('R')),
          P('MouthOpen', 0), P('MouthSmile', 0)
        ]
      });
      return;
    }
    if (t === 'ParameterValueRequest') {
      const n = req.data && req.data.name;
      const map = {
        FaceAngleX: state.yaw, FaceAngleY: state.pitch, FaceAngleZ: state.roll,
        FacePositionX: 0, FacePositionY: 0, FacePositionZ: 0,
        EyeOpenLeft: eyeValue('L'), EyeOpenRight: eyeValue('R')
      };
      if (n in map) {
        reply(ws, req, 'ParameterValueResponse',
          { name: n, addedBy: 'VTube Studio', value: map[n], min: -30, max: 30, defaultValue: 0 });
      } else {
        reply(ws, req, 'APIError', { errorID: 1100, message: 'Parameter not found: ' + n });
      }
      return;
    }
    reply(ws, req, 'APIError', { errorID: 900, message: 'Unknown messageType: ' + t });
  });
});

httpServer.listen(PORT, () => console.log('fake VTS listening on ' + PORT));
