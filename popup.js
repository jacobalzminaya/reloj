// CMD·AI DATA VIEWER — popup.js v5.0
// Fuente única: window.CMD en la tab de Pocket Option (MAIN world via interceptor.js)
// COMPLETAMENTE independiente del index.html
// La única relación con el index es el botón de apagado remoto.
'use strict';

var _enabled = false;
var _tf      = 60;
var _poll    = null;

function $(id) { return document.getElementById(id); }

function set(id, val, cls) {
  var el = $(id);
  if (!el) return;
  el.textContent = (val === null || val === undefined || val === '') ? '–' : String(val);
  if (cls !== undefined) el.className = 'val ' + cls;
}

function fmt(p, dec) {
  if (p === null || p === undefined) return null;
  var n = parseFloat(p);
  if (isNaN(n) || n === 0) return null;
  return n.toFixed(dec || 5);
}

// ── Buscar tab de Pocket Option ───────────────────────────────
function findPOTab(cb) {
  chrome.tabs.query({}, function(tabs) {
    var t = tabs.find(function(t) {
      var u = (t.url || '').toLowerCase();
      return u.includes('po.market') || u.includes('pocketoption') ||
             u.includes('pocket-option') || u.includes('pocketopt');
    });
    cb(t || null);
  });
}

// ── Leer window.CMD de la tab de PO (MAIN world, vía interceptor) ──
// window.CMD lo escribe interceptor.js + content.js via CustomEvents
// NO depende del index para nada.
function readCMD(tab, cb) {
  chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: function() {
      return window.CMD || null;
    },
    world: 'MAIN'
  }, function(results) {
    if (chrome.runtime.lastError || !results || !results[0]) { cb(null); return; }
    cb(results[0].result);
  });
}

// ── Renderizar datos del bridge ───────────────────────────────
function render(cmd) {
  if (!cmd) return;

  // Nota de estado
  var note = $('indie-note');
  if (note) {
    note.textContent = 'Bridge v' + (cmd.version || '4.1') + ' — datos propios del socket · Independiente del index';
    note.className   = 'indie-note on';
  }

  // Estado del bridge
  if (cmd.enabled !== _enabled) {
    _enabled = cmd.enabled;
    updateBtn();
  }

  // ── CUENTA ──
  if (cmd.balance) {
    var b = parseFloat(cmd.balance);
    if (!isNaN(b) && b > 0) set('v-balance', '$' + b.toFixed(2), 'green');
  }
  if (cmd.payout) {
    var p = parseFloat(cmd.payout);
    if (!isNaN(p) && p > 0)
      set('v-payout', p + '%', p >= 85 ? 'green' : p >= 75 ? 'yellow' : 'red');
  }
  set('v-options', cmd.openOptions !== undefined ? cmd.openOptions : null, 'cyan');
  if (cmd.asset) set('v-asset', cmd.asset, 'white');
  set('v-count', cmd.candleCount !== undefined ? cmd.candleCount : null);

  // ── LIVE TICK ──
  var lt = cmd.liveTick;
  if (lt && lt.close) {
    var isG = lt.color === 'G';
    set('v-live-dir',   isG ? '▲ VERDE' : '▼ ROJA',            isG ? 'green' : 'red');
    set('v-live-open',  fmt(lt.open));
    set('v-live-high',  fmt(lt.high));
    set('v-live-low',   fmt(lt.low));
    set('v-live-close', fmt(lt.close), 'white');
    set('v-live-ticks', lt.ticks !== undefined ? lt.ticks : null);
    set('v-live-speed', lt.tickSpeed !== undefined ? lt.tickSpeed + '/s' : null);
    set('v-live-accel', lt.accel     !== undefined ? 'x' + lt.accel     : null);
    set('v-live-body',  lt.bodyRatio !== undefined ? Math.round(lt.bodyRatio * 100) + '%' : null);
    set('v-live-wtop',  lt.wickTop   !== undefined ? Math.round(lt.wickTop  * 100) + '%' : null);
    set('v-live-wbot',  lt.wickBot   !== undefined ? Math.round(lt.wickBot  * 100) + '%' : null);
    var sp = lt.strPartial;
    set('v-live-str', sp !== undefined ? parseFloat(sp).toFixed(1) : null,
        sp >= 7 ? 'green' : sp >= 5 ? 'yellow' : 'red');
    set('v-live-prog', lt.progress  !== undefined ? Math.round(lt.progress * 100) + '%' : null);
    set('v-live-rem',  lt.remaining !== undefined ? lt.remaining + 's' : null);
    set('v-live-rtop', lt.rejectTop !== undefined ? (lt.rejectTop ? 'SÍ' : 'no') : null,
        lt.rejectTop ? 'red' : '');
    set('v-live-rbot', lt.rejectBot !== undefined ? (lt.rejectBot ? 'SÍ' : 'no') : null,
        lt.rejectBot ? 'green' : '');
  }

  // ── ÚLTIMA VELA CERRADA ──
  var lc = cmd.lastCandle;
  if (lc) {
    var lcG = lc.color === 'G';
    set('v-c-color', lcG ? '▲ VERDE' : '▼ ROJA',                   lcG ? 'green' : 'red');
    set('v-c-str',   lc.str !== undefined ? parseFloat(lc.str).toFixed(2) : null, 'white');
    set('v-c-open',  fmt(lc.open));
    set('v-c-high',  fmt(lc.high));
    set('v-c-low',   fmt(lc.low));
    set('v-c-close', fmt(lc.close));
    set('v-c-ticks', lc.ticks !== undefined ? lc.ticks : null);
    set('v-c-spread',  lc.spread     !== undefined ? parseFloat(lc.spread).toFixed(6) : null);
    set('v-c-smult',   lc.spreadMult !== undefined ? 'x' + lc.spreadMult              : null);

    var bd = lc.strBreakdown;
    if (bd) {
      set('v-bd-body',   bd.body   !== undefined ? parseFloat(bd.body).toFixed(2)   : null);
      set('v-bd-ticks',  bd.ticks  !== undefined ? parseFloat(bd.ticks).toFixed(2)  : null);
      set('v-bd-speed',  bd.speed  !== undefined ? parseFloat(bd.speed).toFixed(2)  : null);
      set('v-bd-wick',   bd.wick   !== undefined ? parseFloat(bd.wick).toFixed(2)   : null);
      set('v-bd-spread', bd.spread !== undefined ? parseFloat(bd.spread).toFixed(2) : null);
    }
    if (lc.session) {
      set('v-c-sess', lc.session.name + (lc.session.overlap ? ' + overlap' : ''));
    }
  }

  // ── WS RAW ──
  if (cmd.lastWsRaw) {
    var rawEl = $('v-raw');
    if (rawEl) {
      rawEl.textContent = cmd.lastWsRaw.substring(0, 400);
      rawEl.className   = 'raw-box active';
    }
  }
}

// ── Polling — fuente: window.CMD en la tab de PO ──────────────
function startPoll() {
  if (_poll) clearInterval(_poll);
  _poll = setInterval(function() {
    if (document.hidden) return;
    findPOTab(function(tab) {
      if (!tab) return;
      readCMD(tab, render);
    });
  }, 1000);
}
function stopPoll() {
  if (_poll) { clearInterval(_poll); _poll = null; }
}

// ── Botón activar/desactivar bridge ───────────────────────────
$('btn-toggle').addEventListener('click', function() {
  _enabled = !_enabled;
  updateBtn();
  findPOTab(function(tab) {
    if (!tab) return;
    chrome.tabs.sendMessage(
      tab.id,
      { type: _enabled ? 'enable' : 'disable', tf: _tf },
      function(resp) {
        if (chrome.runtime.lastError) return;
        if (resp && resp.asset) set('v-asset', resp.asset, 'white');
      }
    );
  });
  if (_enabled) startPoll(); else stopPoll();
});

// ── Botón apagar AUTO en el index (única relación con index) ──
$('btn-disable-index').addEventListener('click', function() {
  var btn = $('btn-disable-index');
  btn.textContent = '⏳ Buscando index…';
  chrome.runtime.sendMessage({ type: 'disable_index' }, function(resp) {
    if (chrome.runtime.lastError || !resp || !resp.ok) {
      btn.textContent = '⚠ Index no encontrado';
      setTimeout(function() { btn.textContent = '⊘ Apagar AUTO en index'; }, 2500);
    } else {
      btn.textContent = '✓ AUTO desactivado en index';
      btn.style.color = '#4caf50';
      btn.style.borderColor = 'rgba(76,175,80,.4)';
      setTimeout(function() {
        btn.textContent = '⊘ Apagar AUTO en index';
        btn.style.color = '';
        btn.style.borderColor = '';
      }, 3000);
    }
  });
});

function updateBtn() {
  var btn = $('btn-toggle');
  var st  = $('h-status');
  if (_enabled) {
    btn.className   = 'btn stop';
    btn.textContent = '⏹ DETENER BRIDGE';
    if (st) { st.className = 'header-status on'; st.textContent = '● ACTIVO'; }
  } else {
    btn.className   = 'btn';
    btn.textContent = '▶ ACTIVAR BRIDGE';
    if (st) { st.className = 'header-status'; st.textContent = '● INACTIVO'; }
  }
}

// ── Temporalidad ──────────────────────────────────────────────
document.querySelectorAll('.tf-btn').forEach(function(b) {
  b.addEventListener('click', function() {
    _tf = parseInt(this.dataset.tf);
    document.querySelectorAll('.tf-btn').forEach(function(x) { x.classList.remove('active'); });
    this.classList.add('active');
    findPOTab(function(tab) {
      if (tab) chrome.tabs.sendMessage(tab.id, { type: 'setTf', tf: _tf });
    });
    chrome.storage.local.set({ tf: _tf });
  });
});

// ── Init ──────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', function() {
  chrome.storage.local.get(['tf'], function(res) {
    if (res.tf) {
      _tf = res.tf;
      document.querySelectorAll('.tf-btn').forEach(function(b) { b.classList.remove('active'); });
      var el = document.querySelector('[data-tf="' + _tf + '"]');
      if (el) el.classList.add('active');
    }
  });

  updateBtn();

  findPOTab(function(tab) {
    if (!tab) { startPoll(); return; }

    // Leer estado inicial del content script
    chrome.tabs.sendMessage(tab.id, { type: 'status' }, function(resp) {
      if (!chrome.runtime.lastError && resp) {
        _enabled = resp.enabled || false;
        updateBtn();
        if (resp.asset)   set('v-asset',   resp.asset,   'white');
        if (resp.balance) set('v-balance', '$' + parseFloat(resp.balance).toFixed(2), 'green');
        if (resp.payout)  set('v-payout',  resp.payout + '%');
        if (resp.openOptions !== undefined) set('v-options', resp.openOptions, 'cyan');
      }
    });

    // Leer window.CMD inmediatamente
    readCMD(tab, render);
    startPoll();
  });
});
