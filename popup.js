'use strict';
const el=id=>document.getElementById(id);
const text=(id,v)=>{el(id).textContent=v};
const defaults={...cqSettings.video};

const manifest=chrome.runtime.getManifest();
text('version',manifest.version_name || 'v'+manifest.version);
function controls(){
  el('interpolate').disabled=el('eco').disabled=!el('upscale').checked;
}
async function init(){
  const values=await chrome.storage.local.get(defaults);
  
  for(const toggle of document.querySelectorAll('input')){
    toggle.checked=values[toggle.id];
    toggle.disabled=false;
    toggle.onchange=async()=>{
      toggle.disabled=true;
      const line=document.querySelector('footer');
      line.textContent='';
      try{await chrome.storage.local.set({[toggle.id]:toggle.checked})}
      catch{toggle.checked=!toggle.checked;line.textContent='설정을 저장하지 못했습니다.'}
      finally{toggle.disabled=false;controls()}
    };
  }
  controls();
}
const ms=x=>Number.isFinite(x)?x.toFixed(2)+' ms':'–';
async function refresh(){
  let info;
  try{
    const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
    info=await chrome.tabs.sendMessage(tab.id,'ff-monitor');
  }catch{}
  const s=info?.stats;
  const active=s && !s.limited && !s.cooldown && s.draw>0;
  text('state',!info?'방송 대기 중':!s?'재생 상태':s.limited?'화면 갱신 제한':s.cooldown?'원본 재생':s.generated?'화면 동기화':'영상 보정');
  text('backend',s?.backend||'');
  text('output',active?s.draw:'–');
  text('rate',s?'fps  /  '+s.hz+' Hz':'fps');
  text('source',s?'원본 1080p · '+s.input+' fps  ·  '+(active?['정밀','균형','경량'][s.level]:'보정 대기'):info?.status||'1080p 라이브를 열어 주세요.');
  text('size',active?info.width+' × '+info.height:'–');
  text('drops',s?s.dropped+' / '+s.total:'–');
  text('delay',ms(active&&s.generated?s.ageMs:null));
  text('time',ms(active?s.gpuMs:null));
}
init().catch(()=>{document.querySelector('footer').textContent='확장을 다시 로드해 주세요.'});
refresh();setInterval(refresh,1200);
