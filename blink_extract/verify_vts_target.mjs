// 验证 VTS 连接目标（host/port）可配置：
//  1) DEFAULTS 默认 host='localhost'
//  2) vts_mapping.json 部分覆盖不会清掉 host
//  3) connectVTS 用 cfg.vts.host/port 构造 ws://host:port
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const SRC = 'vts_binding/vts_binding.js';
const code = fs.readFileSync(new URL('../mirror/assets.warfarin.wiki/studio/37a37a191b0bc238e4e2db4867069bae/' + SRC, import.meta.url), 'utf8');

let capturedUrl = null;
class FakeWS {
  constructor(url) { capturedUrl = url; this.readyState = 0; }
  close() {}
  send() {}
}
const sandbox = { console, WebSocket: FakeWS, window: undefined, document: undefined, fetch: undefined };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(code, sandbox);
const VTSBinding = sandbox.VTSBinding || sandbox.globalThis.VTSBinding;
if (!VTSBinding) { console.error('FAIL: VTSBinding 未挂载'); process.exit(1); }

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log('PASS', msg); } else { fail++; console.log('FAIL', msg); } };

// 1) 默认
const b0 = VTSBinding.create();
ok(b0.cfg.vts.host === 'localhost', 'default vts.host == localhost');
ok(b0.cfg.vts.port === 8001, 'default vts.port == 8001');
ok(b0.cfg.vts.probeMs === 800, 'default vts.probeMs == 800 (未被清空)');

// 2) vts_mapping.json 部分覆盖保留 host
const map = JSON.parse(fs.readFileSync(new URL('../mirror/assets.warfarin.wiki/studio/37a37a191b0bc238e4e2db4867069bae/vts_binding/vts_mapping.json', import.meta.url), 'utf8'));
const b1 = VTSBinding.create(map);
ok(b1.cfg.vts.host === 'localhost', 'vts_mapping.json 覆盖后 host 仍为 localhost');
ok(b1.cfg.vts.port === 8001 && b1.cfg.vts.pollMs === 33, 'vts_mapping.json 的 port/pollMs 生效');
ok(b1.cfg.vts.probeMs === 800, 'vts_mapping.json 未写 probeMs，保留默认值 800');

// 3) connectVTS 用自定义 host/port 构造 URL
const b2 = VTSBinding.create();
b2.cfg.vts.host = '192.168.1.20';
b2.cfg.vts.port = 9000;
let stateErr = null;
b2.connectVTS(null, { onState: (s, info) => { if (s === 'error') stateErr = info; } });
ok(capturedUrl === 'ws://192.168.1.20:9000', 'connectVTS 构造 ws://192.168.1.20:9000 (实际=' + capturedUrl + ')');

// 4) 仍然是 localhost 的兜底
const b3 = VTSBinding.create();
b3.cfg.vts.port = 8011;
b3.connectVTS(null, {});
ok(capturedUrl === 'ws://localhost:8011', 'port=8011 默认 host 走 ws://localhost:8011 (实际=' + capturedUrl + ')');

console.log('\n=== ' + pass + ' passed, ' + fail + ' failed ===');
process.exit(fail ? 1 : 0);
