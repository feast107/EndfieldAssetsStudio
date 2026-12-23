// 验证新角色 extras 归一化后 NPR uniforms 拿到真实数据（非默认）
const CDP_HOST = process.env.CDP_HOST || '[::1]';
const CDP = Number(process.env.CDP_PORT || 9333);
const WS = globalThis.WebSocket;
function sleep(ms){return new Promise(r=>setTimeout(r,ms));}
async function waitCDP(){for(let i=0;i<40;i++){try{const r=await fetch(`http://${CDP_HOST}:${CDP}/json/version`);if(r.ok)return;}catch{}await sleep(500);}throw new Error('CDP 未就绪');}
await waitCDP();
const targets = await (await fetch(`http://${CDP_HOST}:${CDP}/json`)).json();
const page = targets.find(t => t.type === 'page' && t.url.includes('8765'));
if(!page){console.error('no page');process.exit(1);}
const ws = new WS(page.webSocketDebuggerUrl);
await new Promise(res=>{ws.onopen=res;});
let id=0;const pending={};const errors=[];
ws.onmessage=(ev)=>{const m=JSON.parse(ev.data);if(m.id&&pending[m.id]){pending[m.id](m);delete pending[m.id];}
  else if(m.method==='Log.entryAdded'&&m.params.entry.level==='error')errors.push(m.params.entry.text);};
function send(method,params){return new Promise(res=>{const my=++id;pending[my]=res;ws.send(JSON.stringify({id:my,method,params:params||{}}));});}
async function evalJS(expr){const r=await send('Runtime.evaluate',{expression:expr,returnByValue:true,awaitPromise:true});
  if(r.result.exceptionDetails)throw new Error(JSON.stringify(r.result.exceptionDetails));return r.result.result.value;}
await send('Runtime.enable');await send('Log.enable');
await sleep(2000);

let pass=0,fail=0;const ok=(c,m)=>{if(c){pass++;console.log('PASS',m);}else{fail++;console.log('FAIL',m);}};

async function check(name, label){
  const idx = await evalJS(`[...document.querySelectorAll('#modelSelect option')].findIndex(o=>o.textContent.includes('${label}'))`);
  await evalJS(`(async()=>{const s=document.getElementById('modelSelect');s.selectedIndex=${idx};s.dispatchEvent(new Event('change',{bubbles:true}));await new Promise(r=>setTimeout(r,2200));})()`);
  const data = await evalJS(`(()=>{
    const v=window.__viewer;if(!v)return null;
    const assets=v.getAssets?Array.from(v.getAssets().values()):[];
    const kinds={};let ramp=0,lut=0,sdf=0,specRamp=0,metalMap=0,matcap=0,lineMap=0,aniso=0;
    let uProbe=[];
    for(const d of assets){
      kinds[d.kind]=(kinds[d.kind]||0)+1;
      const u=d.uniforms||{};
      if(u.uRamp&&u.uRamp.value&&u.uRamp.value.image)ramp++;
      if(u.uHasLut&&u.uHasLut.value===1)lut++;
      if(u.uHasSDF&&u.uHasSDF.value===1)sdf++;
      if(u.uHasSpecRamp&&u.uHasSpecRamp.value===1)specRamp++;
      if(u.uMetalMap&&u.uMetalMap.value)metalMap++;
      if(u.uMatcap&&u.uMatcap.value)matcap++;
      if(u.uLineMap&&u.uLineMap.value)lineMap++;
      if(u.uAniso&&u.uAniso.value)uProbe.push([d.kind,Array.from(u.uAniso.value.toArray?.()||[u.uAniso.value.x,u.uAniso.value.y,u.uAniso.value.z,u.uAniso.value.w])]);
    }
    return {total:assets.length,kinds,ramp,lut,sdf,specRamp,metalMap,matcap,lineMap,anisoCount:uProbe.length,uProbe:uProbe.slice(0,4)};
  })()`);
  console.log(name,JSON.stringify(data));
  ok(data && data.total>0, `${name}: 有 NPR 材质描述 (${data?.total})`);
  ok(data && ['skin','hair','eye'].some(k=>data.kinds[k]>0), `${name}: shader 分类正确 (${JSON.stringify(data?.kinds)})`);
  ok(data && data.ramp>0, `${name}: DiffRamp 贴图就绪 (${data?.ramp})`);
  ok(data && (data.lut>0||data.sdf>0), `${name}: LUT/SDF 生效 (lut=${data?.lut},sdf=${data?.sdf})`);
  return data;
}

const chen = await check('陈(旧角色基线)','chr_0005_chen');
const minghe = await check('明河(新角色)','chr_0037_minghe');
const sweetpie = await check('小刻(新角色)','chr_0040_sweetpie');

// 对比：新角色应和旧角色一样有 ramp + LUT/SDF，而不是全部 0
ok(minghe.ramp>0 && sweetpie.ramp>0, '新角色 ramp 与旧角色一致');
console.log('console errors:',JSON.stringify(errors.filter(e=>!/favicon/i.test(e))));
console.log('\n=== '+pass+' passed, '+fail+' failed ===');
process.exit(fail?1:0);
