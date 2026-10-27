// _dump_tex.mjs — 从运行中的 viewer 导出角色贴图为 PNG（GLB 内嵌，无独立文件）
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const WebSocket = globalThis.WebSocket;
const httpGet = (url) => { try { return execSync(`curl -s "${url}" --max-time 5`).toString(); } catch (e) { return ''; } };
const PORT = process.argv[2] || '9399';
const OUT = process.argv[3] || '.';
const MODEL = process.argv[4] || 'lastrite';
const URL_PAGE = 'http://127.0.0.1:8765/viewer.html?_t=' + Date.now();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  const ver = JSON.parse(httpGet(`http://127.0.0.1:${PORT}/json/version`));
  const ws = new WebSocket(ver.webSocketDebuggerUrl);
  let id = 0, sessId = null; const pending = new Map();
  function raw(method, params, useSession = true) {
    return new Promise((res) => { const i = ++id; const msg = { id: i, method, params: params || {} };
      if (useSession && sessId) msg.sessionId = sessId; pending.set(i, res); ws.send(JSON.stringify(msg)); });
  }
  async function ev(expr) {
    const m = await raw('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (m.result && m.result.exceptionDetails) return 'EXC:' + ((m.result.exceptionDetails.exception && m.result.exceptionDetails.exception.description) || m.result.exceptionDetails.text);
    const r = m.result && m.result.result; return r ? r.value : undefined;
  }
  ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch (_) { return; } if (m.id && pending.has(m.id)) { const cb = pending.get(m.id); pending.delete(m.id); cb(m); } };
  const waitLoaded = () => ev(`new Promise(res=>{const t0=Date.now();const tick=()=>{const s=document.getElementById('status');if(s&&/已加载/.test(s.textContent))return res('loaded');if(Date.now()-t0>180000)return res('timeout');setTimeout(tick,500);};tick();})`);

  ws.onopen = async () => {
    const tgt = (await raw('Target.createTarget', { url: 'about:blank' }, false)).result.targetId;
    sessId = (await raw('Target.attachToTarget', { targetId: tgt, flatten: true }, false)).result.sessionId;
    await raw('Page.enable'); await raw('Runtime.enable');
    await raw('Page.navigate', { url: URL_PAGE });
    console.log('READY1: ' + await waitLoaded());
    if (MODEL !== 'endminm') {
      console.log('SWITCH: ' + await ev(`(function(){ const sel=document.getElementById('modelSelect');
        const o=[...sel.options].find(o=>new RegExp('${MODEL}','i').test(o.textContent));
        if(!o) return 'NOT_FOUND'; sel.value=o.value; sel.dispatchEvent(new Event('change')); return o.textContent; })()`));
      await sleep(2500);
      console.log('READY2: ' + await waitLoaded());
    }

    // 列出所有唯一贴图名
    console.log('TEXTURES: ' + await ev(`(function(){
      const v=window.__viewer; const seen=new Set(), out=[];
      v.scene.traverse(o=>{ if(!o.isMesh||!o.material) return; const m=o.material;
        for(const k of ['map','normalMap','alphaMap','emissiveMap']){
          const t=m[k]; if(t&&t.image&&!seen.has(t.name)){ seen.add(t.name);
            out.push({name:t.name, slot:k, w:t.image.width, h:t.image.height, mesh:o.name}); }
        }
      });
      return JSON.stringify(out);
    })()`));

    // 导出所有贴图
    console.log('EXPORT: ' + await ev(`(function(){
      const v=window.__viewer; const seen=new Set(); window.__TEX={};
      v.scene.traverse(o=>{ if(!o.isMesh||!o.material) return; const m=o.material;
        for(const k of ['map','normalMap','alphaMap','emissiveMap']){
          const t=m[k]; if(t&&t.image&&!seen.has(t.name)){
            seen.add(t.name);
            const img=t.image, c=document.createElement('canvas');
            c.width=img.width; c.height=img.height;
            const cx=c.getContext('2d'); cx.drawImage(img,0,0);
            window.__TEX[t.name]=c.toDataURL('image/png');
          }
        }
      });
      return JSON.stringify(Object.keys(window.__TEX));
    })()`));

    const names = await ev(`JSON.stringify(Object.keys(window.__TEX||{}))`);
    let list = [];
    try { list = JSON.parse(names); } catch (e) { list = []; }
    for (const n of list) {
      const dataUrl = await ev(`window.__TEX[${JSON.stringify(n)}]`);
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image')) {
        const b64 = dataUrl.split(',')[1];
        const safe = n.replace(/[^A-Za-z0-9_.-]/g, '_');
        writeFileSync(OUT + '/tex_' + safe + '.png', Buffer.from(b64, 'base64'));
        console.log('saved tex_' + safe + '.png');
      }
    }
    console.log('DONE');
    ws.close(); process.exit(0);
  };
  ws.onerror = (e) => { console.error('WS_ERR', e.message || e); process.exit(1); };
  setTimeout(() => { console.error('TIMEOUT'); process.exit(1); }, 420000);
})();
