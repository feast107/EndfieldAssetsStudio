// CDP 验证：两个新角色走 optimized 单文件加载（无外链纹理请求）
const CDP_HOST = process.env.CDP_HOST || '[::1]';
const CDP = Number(process.env.CDP_PORT || 9333);
const WS = globalThis.WebSocket;
function sleep(ms){return new Promise(r=>setTimeout(r,ms));}
async function waitCDP(){for(let i=0;i<40;i++){try{const r=await fetch(`http://${CDP_HOST}:${CDP}/json/version`);if(r.ok)return;}catch{}await sleep(500);}throw new Error('CDP 未就绪');}
await waitCDP();
const targets = await (await fetch(`http://${CDP_HOST}:${CDP}/json`)).json();
const page = targets.find(t => t.type === 'page' && t.url.includes('8765'));
if (!page) { console.error('找不到 viewer 页面'); process.exit(1); }
const ws = new WS(page.webSocketDebuggerUrl);
await new Promise(res=>{ws.onopen=res;});
let id=0; const pending={}; const errors=[]; const reqs=[];
ws.onmessage=(ev)=>{const m=JSON.parse(ev.data);
  if(m.id&&pending[m.id]){pending[m.id](m);delete pending[m.id];}
  else if(m.method==='Network.requestWillBeSent'){reqs.push(m.params.request.url);}
  else if(m.method==='Runtime.exceptionThrown'){errors.push(m.params.exceptionDetails.text);}
  else if(m.method==='Log.entryAdded'&&m.params.entry.level==='error'){errors.push(m.params.entry.text);}};
function send(method,params){return new Promise(res=>{const my=++id;pending[my]=res;ws.send(JSON.stringify({id:my,method,params:params||{}}));});}
async function evalJS(expr){const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true});
  if(r.result.exceptionDetails)throw new Error(JSON.stringify(r.result.exceptionDetails));return r.result.result.value;}
await send('Runtime.enable'); await send('Log.enable'); await send('Network.enable');
await sleep(2500);

let pass=0,fail=0;const ok=(c,m)=>{if(c){pass++;console.log('PASS',m);}else{fail++;console.log('FAIL',m);}};

const base = await evalJS(`(()=>({
  models: document.querySelectorAll('#modelSelect option').length,
  hasViewer: !!(window.__viewer && window.__viewer.scene),
  minghe: [...document.querySelectorAll('#modelSelect option')].findIndex(o=>o.textContent.includes('chr_0037_minghe')),
  sweetpie: [...document.querySelectorAll('#modelSelect option')].findIndex(o=>o.textContent.includes('chr_0040_sweetpie'))
}))()`);
ok(base.models===139, `下拉列表 139 项 (实际 ${base.models})`);
ok(base.hasViewer, 'viewer 场景已就绪');

const cases=[
  {name:'明河', idx:base.minghe, glb:'chr_0037_minghe.3d551f9d9b594805.glb'},
  {name:'小刻', idx:base.sweetpie, glb:'chr_0040_sweetpie.3ee2ad781d7b7ca0.glb'},
];
for (const c of cases) {
  if (c.idx<0) { fail++; console.log('FAIL',c.name+' 无索引'); continue; }
  reqs.length = 0; // 清空，只记录本次加载期间的请求
  await evalJS(`(async()=>{
    const sel=document.getElementById('modelSelect');
    sel.selectedIndex=${c.idx};
    sel.dispatchEvent(new Event('change',{bubbles:true}));
    await new Promise(r=>setTimeout(r,1800));
  })()`);
  let stat=null;
  for(let i=0;i<30;i++){
    stat = await evalJS(`(()=>{
      const v=window.__viewer; if(!v||!v.scene)return null;
      let meshes=0,skinned=0,bones=0,tex=0;
      v.scene.traverse(o=>{
        if(o.isMesh){meshes++; if(o.isSkinnedMesh){skinned++; if(o.skeleton&&o.skeleton.bones)bones+=o.skeleton.bones.length;}
          const ms=Array.isArray(o.material)?o.material:[o.material];
          for(const m of ms){ if(!m)continue; for(const k of ['map','normalMap','roughnessMap','metalnessMap','emissiveMap']) if(m[k]&&m[k].image) tex++; }
        }
      });
      return {meshes,skinned,bones,tex};
    })()`);
    if(stat && stat.skinned>0 && stat.tex>0) break;
    await sleep(500);
  }
  const glbReqs = reqs.filter(u=>u.includes(c.glb));
  const texReqs = reqs.filter(u=>/\/textures\/[a-f0-9]+\.bin/.test(u));
  console.log(c.name, JSON.stringify(stat), 'glbReq=',glbReqs.length, 'texReq=',texReqs.length, texReqs.slice(0,3));
  ok(stat && stat.skinned>0, `${c.name}: 蒙皮网格 (${stat?.skinned})`);
  ok(stat && stat.bones>50, `${c.name}: 骨架完整 (${stat?.bones})`);
  ok(stat && stat.tex>0, `${c.name}: 纹理已加载 (${stat?.tex})`);
  ok(glbReqs.some(u=>u.includes('/optimized/characters/')), `${c.name}: 请求 optimized 单文件`);
  ok(texReqs.length===0, `${c.name}: 无外链纹理请求 (${texReqs.length})`);
}
console.log('console errors:', JSON.stringify(errors.filter(e=>!/favicon/i.test(e))));
console.log('\n=== '+pass+' passed, '+fail+' failed ===');
process.exit(fail?1:0);
