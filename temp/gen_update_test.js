
const fs=require('fs'), acorn=require('acorn'), path=require('path');
const src=fs.readFileSync(process.argv[2],'utf8');
const ast=acorn.parse(src,{ecmaVersion:2020,sourceType:'script',locations:false});
const want=new Set(['bridgeHttp','httpJson','parseJsonBody','versionCodeOf','androidCodeOfVersion','isNewerVersion','fetchUpdateManifest','fmtDateTime','renderUpdateUI','checkUpdate','saveUpdate','loadUpdate','downloadAndInstall','openUpdateUrl','toast']);
const picked={};
for(const n of ast.body){
  if(n.type==='FunctionDeclaration' && want.has(n.id.name)){
    picked[n.id.name]=src.slice(n.start,n.end);
  }
  if(n.type==='VariableDeclaration'){
    for(const d of n.declarations){
      if(d.id && d.id.name && ['CARLX_API','UPDATE_MANIFEST','UPDATE_MANIFEST_SOURCES','UPDATE_FALLBACK','APP_VERSION','APP_ANDROID_CODE','UPDATE_MANIFEST_REMOTE','httpSeq'].includes(d.id.name)){
        picked['CONST_'+d.id.name]=src.slice(n.start,n.end);
      }
    }
  }
}
const header=`
const __diag=[];
function diagLog(t,m){__diag.push(t+': '+m);}
const window={};
const document={querySelector:()=>null,createElement:()=>({click(){},remove(){},setAttribute(){},style:{}}),body:{appendChild(){}}};
const localStorage={_d:{},getItem(k){return this._d[k]||null;},setItem(k,v){this._d[k]=v;},removeItem(k){delete this._d[k];}};
let updateState={lastCheck:0,info:null};
const state={};
function saveJSON(){} function loadJSON(){return null;}
`;
const out=header+'\n'+Object.values(picked).join('\n\n')+`

// ---- 场景测试 ----
async function scenario(name, bridge){
  window.NativeBridge = bridge;
  module.exports.__diag.length=0;
  const t0=Date.now();
  let res;
  try{ res = await fetchUpdateManifest(); }catch(e){ res={error:String(e && e.message || e)}; }
  const ms=Date.now()-t0;
  let vererd=null;
  if(res && res.info) vererd = isNewerVersion(res.info);
  console.log(JSON.stringify({name, ms, gotInfo: res && !!res.info, source: res && res.source, errors: res && res.errors, newer: vererd, diag: __diag.slice(-3)}));
}

module.exports={fetchUpdateManifest,isNewerVersion,bridgeHttp,getDiag:()=>__diag};

(async()=>{
  // A: 桥永不回调 -> 必须超时返回，不能永久挂起
  await scenario('A-bridge-never-callback', { httpRequest(){ /* never */ } });
  // B: 桥回调网络错误
  await scenario('B-bridge-error', { httpRequest(m,u,h,b,t,cb){ setTimeout(()=>{ window.__lxHttpCallbacks[cb]({statusCode:0,error:'getaddrinfo failed'}); },20); } });
  // C: 桥回调 2.0.10 清单
  await scenario('C-bridge-200-2.0.10', { httpRequest(m,u,h,b,t,cb){ setTimeout(()=>{ window.__lxHttpCallbacks[cb]({statusCode:200,body:JSON.stringify({version:'2.0.10',versionCode:210,apkUrl:'x',size:435172,sha256:'abc',changelog:'t'})}); },20); } });
})();
`;
fs.writeFileSync(process.argv[3], out, 'utf8');
console.log('generated', process.argv[3], out.length);
