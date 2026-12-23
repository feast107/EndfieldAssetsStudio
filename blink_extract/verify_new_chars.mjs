// CDP 验证：两个新角色（明河/小刻）能在 viewer 里真正加载（骨骼网格 + 纹理就绪）
const CDP = 9333;
const WS = globalThis.WebSocket;
function sleep(ms){return new Promise(r=>setTimeout(r,ms));}
async function waitCDP(){for(let i=0;i<30;i++){try{const r=await fetch(`http://127.0.0.1:${CDP}/json/version`);if(r.ok)return;}catch{}await sleep(500);}throw new Error('CDP 未就绪');}
await waitCDP();
const targets = await (await fetch(`http://127.0.0.1:${CDP}/json`)).json();
const page = targets.find(t => t.type === 'page' && t.url.includes('8765'));
if (!page) { console.error('找不到 viewer 页面'); process.exit(1); }
const ws = new WS(page.webSocketDebuggerUrl);
await new Promise(res=>{ws.onopen=res;});
let id=0; const pending={}; const errors=[];
ws.onmessage=(ev)=>{const m=JSON.parse(ev.data);if(m.id&&pending[m.id]){pending[m.id](m);delete pending[m.id];}
  else if(m.method==='Runtime.exceptionThrown'){errors.push(m.params.exceptionDetails.text);}
  else if(m.method==='Log.entryAdded'&&m.params.entry.level==='error'){errors.push(m.params.entry.text);}};
function send(method,params){return new Promise(res=>{const my=++id;pending[my]=res;ws.send(JSON.stringify({id:my,method,params:params||{}}));});}
async function evalJS(expr){const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true});
  if(r.result.exceptionDetails)throw new Error(JSON.stringify(r.result.exceptionDetails));return r.result.result.value;}
await send('Runtime.enable'); await send('Log.enable');
await sleep(2500);

let pass=0,fail=0;const ok=(c,m)=>{if(c){pass++;console.log('PASS',m);}else{fail++;console.log('FAIL',m);}};

// 页面基础
const base = await evalJS(`(()=>({
  models: document.querySelectorAll('#modelSelect option').length,
  hasViewer: !!(window.__viewer && window.__viewer.scene),
  minghe: [...document.querySelectorAll('#modelSelect option')].findIndex(o=>o.textContent.includes('chr_0037_minghe')),
  sweetpie: [...document.querySelectorAll('#modelSelect option')].findIndex(o=>o.textContent.includes('chr_0040_sweetpie'))
}))()`);
console.log('base', JSON.stringify(base));
ok(base.models===139, `下拉列表 139 项 (实际 ${base.models})`);
ok(base.hasViewer, 'viewer 场景已就绪');
ok(base.minghe>=0, '明河在下拉列表中');
ok(base.sweetpie>=0, '小刻在下拉列表中');

// 逐个选择并加载
for (const [name, idx] of [['明河',base.minghe],['小刻',base.sweetpie]]) {
  if (idx<0) { fail++; console.log('FAIL',name+' 无索引'); continue; }
  await evalJS(`(async()=>{
    const sel=document.getElementById('modelSelect');
    sel.selectedIndex=${idx};
    sel.dispatchEvent(new Event('change',{bubbles:true}));
    await new Promise(r=>setTimeout(r,1500));
  })()`);
  // 轮询最多 15s 等模型出现
  let stat=null;
  for(let i=0;i<30;i++){
    stat = await evalJS(`(()=>{
      const v=window.__viewer; if(!v||!v.scene)return null;
      let meshes=0,skinned=0,bones=0,tex=0,mats=0;
      v.scene.traverse(o=>{
        if(o.isMesh){meshes++; if(o.isSkinnedMesh){skinned++; if(o.skeleton&&o.skeleton.bones)bones+=o.skeleton.bones.length;}
          const ms=Array.isArray(o.material)?o.material:[o.material];
          for(const m of ms){ if(!m)continue; mats++; for(const k of ['map','normalMap','roughnessMap','metalnessMap','emissiveMap']) if(m[k]&&m[k].image) tex++; }
        }
      });
      return {meshes,skinned,bones,tex,mats};
    })()`);
    if(stat && stat.skinned>0 && stat.tex>0) break;
    await sleep(500);
  }
  console.log(name, JSON.stringify(stat));
  ok(stat && stat.skinned>0, `${name}: 有蒙皮网格 (skinned=${stat?.skinned})`);
  ok(stat && stat.bones>50, `${name}: 骨架完整 (bones=${stat?.bones})`);
  ok(stat && stat.tex>0, `${name}: 纹理已加载 (tex=${stat?.tex})`);
}

console.log('console errors:', JSON.stringify(errors.filter(e=>!/favicon/i.test(e))));
console.log('\n=== '+pass+' passed, '+fail+' failed ===');
process.exit(fail?1:0);
