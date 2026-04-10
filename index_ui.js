// CMD·AI index UI — CSP compliant
'use strict';
function accToggle(id) {
  var body = document.getElementById('acc-'+id);
  if (!body) return;
  // Walk backwards to find the .acc-head sibling
  var head = body.previousElementSibling;
  while (head && !head.classList.contains('acc-head')) {
    head = head.previousElementSibling;
  }
  if (!head) return;
  var arr  = head.querySelector('.acc-arrow');
  var open = body.classList.contains('open');
  body.classList.toggle('open', !open);
  head.classList.toggle('open', !open);
  if (arr) arr.style.transform = open ? '' : 'rotate(90deg)';
  // Persist
  try {
    var state = {};
    ['sent','ohlc','sess','corr','pay'].forEach(function(k) {
      var b = document.getElementById('acc-'+k);
      if (b) state[k] = b.classList.contains('open');
    });
    localStorage.setItem('cmdai_acc', JSON.stringify(state));
  } catch(e) {}
}

// Bind click via addEventListener — no inline onclick (CSP)
document.addEventListener('DOMContentLoaded', function() {
  // Accordion
  document.querySelectorAll('.acc-head[data-acc]').forEach(function(h) {
    h.addEventListener('click', function() {
      accToggle(this.getAttribute('data-acc'));
    });
  });
  // Topbar buttons
  var autoBtn  = document.getElementById('auto-btn-el');
  var resetBtn = document.getElementById('reset-btn');
  var voiceBtn = document.getElementById('voice-btn');
  if (autoBtn)  autoBtn.addEventListener('click',  function() { if(window.toggleAutoMode) window.toggleAutoMode(); });
  if (resetBtn) resetBtn.addEventListener('click',  function() { if(window.resetAll)      window.resetAll(); });
  if (voiceBtn) voiceBtn.addEventListener('click',  function() { if(typeof Voice!=='undefined') Voice.toggle(); });
});
// Restaurar accordion al cargar
window.addEventListener('load', function() {
  try {
    var saved = JSON.parse(localStorage.getItem('cmdai_acc')||'{}');
    // Sentimiento y OHLC abiertos por defecto la primera vez
    if (saved['sent'] === undefined) saved['sent'] = true;
    if (saved['ohlc'] === undefined) saved['ohlc'] = true;
    ['sent','ohlc','sess','corr','pay'].forEach(function(id) {
      if (!saved[id]) return;
      var body = document.getElementById('acc-'+id);
      if (!body) return;
      var head = body.previousElementSibling;
      while (head && !head.classList.contains('acc-head'))
        head = head.previousElementSibling;
      body.classList.add('open');
      if (head) {
        head.classList.add('open');
        var arr = head.querySelector('.acc-arrow');
        if (arr) arr.style.transform = 'rotate(90deg)';
      }
    });
  } catch(e) {}
  if (typeof render === 'function') render();
});
