// CMD·AI — Voice v2.2 — prioriza el live tick
'use strict';

const Voice = (() => {
  const synth = window.speechSynthesis;
  let enabled = false, lastKey = '', bestVoice = null, ready = false;

  function loadVoice() {
    const all = synth.getVoices();
    const src = all.filter(v=>v.lang.startsWith('es'));
    const pool = src.length ? src : all;
    if (!pool.length) return;
    const sc = pool.map(v => {
      let s=0; const n=v.name.toLowerCase();
      if(n.includes('neural'))s+=100; if(n.includes('wavenet'))s+=85;
      if(n.includes('natural'))s+=90; if(n.includes('premium'))s+=80;
      if(n.includes('google'))s+=30;
      ['paulina','mónica','laura','valentina','sofia','lucía','elena','maria','andrea']
        .forEach(nm=>{ if(n.includes(nm)) s+=50; });
      ['jorge','carlos','miguel','juan','pedro']
        .forEach(nm=>{ if(n.includes(nm)) s-=80; });
      if(v.lang==='es-US')s+=12; if(v.lang==='es-MX')s+=11;
      return {v,s};
    });
    sc.sort((a,b)=>b.s-a.s);
    bestVoice=sc[0]?.v||null; ready=true;
  }
  loadVoice();
  if(synth.onvoiceschanged!==undefined) synth.onvoiceschanged=loadVoice;
  setTimeout(loadVoice,400);

  function say(text, interrupt=false) {
    if(!enabled||!text) return;
    if(interrupt) synth.cancel();
    if(!ready){setTimeout(()=>say(text,interrupt),400);return;}
    const u=new SpeechSynthesisUtterance(text);
    u.voice=bestVoice||null; u.lang=bestVoice?.lang||'es-MX';
    u.rate=1.15; u.pitch=1.05; u.volume=1.0;
    synth.speak(u);
  }

  // Prioridad 1: mensaje del live tick (lo más relevante ahora mismo)
  // Prioridad 2: señal general solo si no hay live tick activo
  function getMsg() {
    // Leer live confirm primero
    const liveEl = document.getElementById('live-confirm');
    const liveTxt = liveEl ? liveEl.textContent.trim() : '';
    const livePanel = document.getElementById('live-panel');
    const liveClass = livePanel ? livePanel.className : '';

    // Si hay un estado fuerte de live tick — hablar de eso
    if (liveTxt && liveTxt !== 'Formando…' && liveTxt !== 'Observando…' && liveTxt !== '–') {
      if (liveClass.includes('lc-cancel')) {
        return liveTxt.replace('✗','').trim() + '.'; // urgente
      }
      if (liveClass.includes('lc-confirm') && !liveClass.includes('weak')) {
        return liveTxt.replace('✓','').trim() + '.';
      }
      if (liveClass.includes('lc-warning')) {
        return liveTxt.replace('⚠','').trim() + '.';
      }
      if (liveClass.includes('lc-contradict')) {
        return liveTxt.replace('✗','').trim() + '.';
      }
      if (liveClass.includes('lc-weak')) {
        return liveTxt.replace('✓','').trim() + '.';
      }
    }

    // Fallback: señal general
    const card = document.getElementById('signal-card');
    if (!card) return null;
    const isBuy  = card.className.includes('buy');
    const isSell = card.className.includes('sell');
    const conf   = (document.getElementById('sig-conf')?.textContent||'').replace('%','').trim();
    const str    = document.getElementById('live-str')?.textContent||'';

    if (isBuy)  return 'Comprar. '+(conf?conf+' porciento.':'')+(str&&str!=='–'?' Fuerza '+str+'.':'');
    if (isSell) return 'Vender. '+(conf?conf+' porciento.':'')+(str&&str!=='–'?' Fuerza '+str+'.':'');
    return null;
  }

  function key() {
    const live  = document.getElementById('live-confirm')?.textContent||'';
    const card  = document.getElementById('signal-card');
    const conf  = document.getElementById('sig-conf')?.textContent||'';
    return (card?.className||'')+'||'+conf+'||'+live;
  }

  function onUpdate() {
    if(!enabled) return;
    const k=key();
    if(k===lastKey) return;
    lastKey=k;
    const livePanel = document.getElementById('live-panel');
    const isUrgent  = livePanel&&livePanel.className.includes('lc-cancel');
    const msg=getMsg();
    if(msg) say(msg, isUrgent); // interrumpir si es cancelar urgente
  }

  function toggle() {
    enabled=!enabled; synth.cancel(); lastKey='';
    const btn=document.getElementById('voice-btn');
    if(btn){btn.classList.toggle('on',enabled);btn.textContent=enabled?'🔊':'🔇';}
    if(enabled){lastKey=key();setTimeout(()=>{const m=getMsg();if(m)say(m);},300);}
  }

  return {toggle,onUpdate};
})();

window.addEventListener('load',()=>{
  const _orig=window.render;
  if(typeof _orig==='function'){
    window.render=function(){_orig.apply(this,arguments);Voice.onUpdate();};
  }
  // También escuchar cambios del live tick
  const _origLive=window.receiveLiveTick;
  if(typeof _origLive==='function'){
    window.receiveLiveTick=function(lt){
      _origLive(lt);
      Voice.onUpdate();
    };
  }
});
