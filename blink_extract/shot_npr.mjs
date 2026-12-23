// 用 CDP 截取指定角色的画面（用于 NPR 视觉对比）
import { writeFileSync } from 'node:fs';
const CDP_HOST = process.env.CDP_HOST || '[::1]';
const CDP = Number(process.env.CDP_PORT || 9333);
const label = process.argv[2] || 'chr_0037_minghe';
const out = process.argv[3] || 'shot.png';
const WS = globalThis.WebSocket;
function sleep(ms){return new Promise(r=>setTimeout(r,ms));}
const targets=await(await fetch(`http://${CDP_HOST}:${CDP}/json`)).json();
const page=targets.find(t=>t.type==='page'&&t.url.includes('8765'));
const ws=new WS(page.webSocketDebuggerUrl);await new Promise(r=>{ws.onopen=r;});
let id=0;const pending={};
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending[m.id]){pending[m.id](m);delete pending[m.id];}};
function send(method,params){return new Promise(res=>{const my=++id;pending[my]=res;ws.send(JSON.stringify({id:my,method,params:params||{}}));});}
async function ev(expr){const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true});return r.result.result.value;}
await send('Page.enable');
const idx=await ev(`[...document.querySelectorAll('#modelSelect option')].findIndex(o=>o.textContent.includes('${label}'))`);
await ev(`(async()=>{const s=document.getElementById('modelSelect');s.selectedIndex=${idx};s.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(r=>setTimeout(r,2500));})()`);
await sleep(500);
const shot=await send('Page.captureScreenshot',{format:'png'});
writeFileSync(out,Buffer.from(shot.result.data,'base64'));
console.log('saved',out,'idx',idx);
process.exit(0);
