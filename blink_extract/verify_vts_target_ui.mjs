// CDP 冒烟测试：验证 VTS 目标（IP/端口）UI 接线正确
//  - 控件存在、默认值正确
//  - 点「应用」写入 localStorage['vtsTarget'] 并更新提示/hint
//  - 端口非法（如 0 / 空）被钳回 8001
//  (Chrome 由调用方以 headless + --remote-debugging-port=9333 启动)
const CDP = 9333;

// 用全局 WebSocket（Node22 自带）
const WS = globalThis.WebSocket;
function sleep(ms){return new Promise(r=>setTimeout(r,ms));}
async function waitCDP(){for(let i=0;i<30;i++){try{const r=await fetch(`http://127.0.0.1:${CDP}/json/version`);if(r.ok)return;}catch{}await sleep(500);}throw new Error('CDP 未就绪');}
await waitCDP();
const ver = await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json();
console.log('CDP ok', ver.Browser);
const targets = await (await fetch(`http://127.0.0.1:${CDP}/json`)).json();
const page = targets.find(t => t.type === 'page');
const wsUrl = page.webSocketDebuggerUrl;

let pass=0, fail=0; const ok=(c,m)=>{if(c){pass++;console.log('PASS',m);}else{fail++;console.log('FAIL',m);}};
let buf=''; const ws=new WS(wsUrl); ws.binaryType='arraybuffer';
let id=0; const pending={};
ws.onmessage=(ev)=>{const m=JSON.parse(ev.data);if(m.id&&pending[m.id]){pending[m.id](m);delete pending[m.id];}};
let wsReady=new Promise(res=>{ws.onopen=()=>res();});
await wsReady;
function send(method,params){return new Promise(res=>{const my=++id;pending[my]=res;ws.send(JSON.stringify({id:my,method,params:params||{}}));});}
async function evalJS(expr){const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true});if(r.result&&r.result.exceptionDetails)throw new Error(JSON.stringify(r.result.exceptionDetails));return r.result.result.value;}
async function callFn(fn,args){const r=await send('Runtime.callFunctionOn',{functionDeclaration:fn,arguments:args||[],returnByValue:true});if(r.result&&r.result.exceptionDetails)throw new Error(JSON.stringify(r.result.exceptionDetails));return r.result.result.value;}

await send('Runtime.enable');
await sleep(1500); // 等面板与模块脚本执行

// 1) 控件存在 + 默认值
const ui = await evalJS(`(()=>{const h=document.getElementById('vtsHost'),p=document.getElementById('vtsPort'),a=document.getElementById('vtsApplyTarget'),hint=document.getElementById('vtsTargetHint');return {host:h&&h.value,port:p&&p.value,apply:!!a,hint:!!hint};})()`);
ok(ui.host==='localhost','默认 host 输入框=localhost (实际='+ui.host+')');
ok(ui.port==='8001','默认 port 输入框=8001 (实际='+ui.port+')');
ok(ui.apply,'存在「应用」按钮');
ok(ui.hint,'存在 target hint');

// 2) 修改并点击应用 → localStorage 持久化 + hint 更新
await evalJS(`(()=>{const h=document.getElementById('vtsHost'),p=document.getElementById('vtsPort');h.value='192.168.1.20';p.value='9000';document.getElementById('vtsApplyTarget').click();})()`);
await sleep(200);
const after = await evalJS(`(()=>{const raw=localStorage.getItem('vtsTarget');const h=document.getElementById('vtsHost').value,p=document.getElementById('vtsPort').value;const hint=document.getElementById('vtsTargetHint').textContent;const st=document.getElementById('vtsStatus').textContent;return {raw,h,p,hint,st};})()`);
console.log('DEBUG after-apply:', JSON.stringify(after));
ok(after.raw && JSON.parse(after.raw).host==='192.168.1.20' && JSON.parse(after.raw).port===9000, 'localStorage vtsTarget 持久化 (实际='+after.raw+')');
ok(after.h==='192.168.1.20' && after.p==='9000','应用后输入框值保持');
ok(/192\.168\.1\.20:9000/.test(after.hint),'hint 显示已设目标 (实际='+after.hint+')');

// 3) 非法端口被钳回 8001
await evalJS(`(()=>{const p=document.getElementById('vtsPort');p.value='0';document.getElementById('vtsApplyTarget').click();})()`);
await sleep(200);
const bad = await evalJS(`(()=>{const p=document.getElementById('vtsPort').value;return {raw:localStorage.getItem('vtsTarget'),p};})()`);
ok(bad.p==='8001','非法端口 0 被钳回 8001 (实际='+bad.p+')');
ok(JSON.parse(bad.raw).port===8001,'localStorage 同步钳回值');

// 4) 空 host 视为 localhost
await evalJS(`(()=>{const h=document.getElementById('vtsHost');h.value='   ';document.getElementById('vtsApplyTarget').click();})()`);
await sleep(200);
const empty = await evalJS(`(()=>{return {raw:localStorage.getItem('vtsTarget'),h:document.getElementById('vtsHost').value};})()`);
ok(empty.h==='localhost','空 host 视为 localhost (实际='+empty.h+')');

// 5) reload 后从 localStorage 恢复
await send('Page.reload'); await sleep(1800);
const reload = await evalJS(`(()=>{const h=document.getElementById('vtsHost').value,p=document.getElementById('vtsPort').value;return {h,p,raw:localStorage.getItem('vtsTarget')};})()`);
ok(reload.h==='localhost' && reload.p==='8001','reload 后恢复为上次合法值 (host='+reload.h+',port='+reload.p+')');

console.log('\n=== '+pass+' passed, '+fail+' failed ===');
process.exit(fail?1:0);
