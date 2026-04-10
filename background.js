// CMD·AI Bridge — Background v4.0
// Bridge INDEPENDIENTE del index.html
// El bridge recolecta y almacena datos propios.
// El index recibe candles solo como receptor, NO es la fuente de datos.
// Solo se contacta el index para apagarlo si está abierto.
'use strict';

var _cmdTabId  = null; // tab del index (solo para apagado)
var _poTabId   = null; // tab de Pocket Option (fuente de datos)

chrome.runtime.onInstalled.addListener(function() {
  console.log('[CMD Bridge] v4.0 — Bridge independiente');
});

// ── Buscar tab del index (solo para enviarle candles / apagarlo) ──
function _findIndexTab(cb) {
  if (_cmdTabId !== null) { cb(_cmdTabId); return; }
  chrome.tabs.query({}, function(tabs) {
    for (var i = 0; i < tabs.length; i++) {
      var url = (tabs[i].url || '').toLowerCase();
      if ((url.indexOf('file:') >= 0 && url.indexOf('index') >= 0) ||
           url.indexOf('localhost') >= 0 || url.indexOf('127.0.0.1') >= 0) {
        _cmdTabId = tabs[i].id;
        cb(_cmdTabId);
        return;
      }
    }
    cb(null);
  });
}

// ── Buscar tab de Pocket Option ───────────────────────────────
function _findPOTab(cb) {
  if (_poTabId !== null) { cb(_poTabId); return; }
  chrome.tabs.query({}, function(tabs) {
    for (var i = 0; i < tabs.length; i++) {
      var url = (tabs[i].url || '').toLowerCase();
      if (url.indexOf('po.market') >= 0 || url.indexOf('pocketoption') >= 0) {
        _poTabId = tabs[i].id;
        cb(_poTabId);
        return;
      }
    }
    cb(null);
  });
}

// ── Limpiar cache cuando una tab se cierra o recarga ─────────
chrome.tabs.onRemoved.addListener(function(tabId) {
  if (tabId === _cmdTabId) _cmdTabId = null;
  if (tabId === _poTabId)  _poTabId  = null;
});
chrome.tabs.onUpdated.addListener(function(tabId, info) {
  if (tabId === _cmdTabId && info.status === 'loading') _cmdTabId = null;
  if (tabId === _poTabId  && info.status === 'loading') _poTabId  = null;
});

// ── Inyectar en el index (receptor de candles) ────────────────
function _injectIndex(tabId, type, color, strength, ohlc, deal, candles, meta, lt) {
  chrome.scripting.executeScript({
    target: { tabId: tabId },
    func: function(t, c, s, o, d, hist, m, lt) {
      if (t === 'history_init') {
        if (typeof window.initHistory === 'function') window.initHistory(hist);
        return;
      }
      if (t === 'meta') {
        if (typeof window.receiveMeta === 'function') window.receiveMeta(m);
        return;
      }
      if (t === 'live_tick') {
        if (typeof window.receiveLiveTick === 'function') window.receiveLiveTick(lt);
        return;
      }
      if (t === 'disable_bridge') {
        // Solo apagar el AUTO mode del index si está corriendo
        if (typeof window.toggleAutoMode === 'function' && window._autoMode) {
          window.toggleAutoMode();
        }
        window._bridgeEnabled = false;
        return;
      }
      // candle normal
      if (window._bridgeEnabled === false) {
        // Guardar en localStorage como fallback
        var buf = { color:c, strength:s, ohlc:o, deal:d, timestamp:Date.now() };
        localStorage.setItem('cmd-candle', JSON.stringify(buf));
        localStorage.setItem('cmd-candle-ts', String(Date.now()));
        return;
      }
      if (typeof window.quickAddCandle === 'function') {
        window.quickAddCandle(c, s, o, d);
      }
    },
    args: [type, color, strength, ohlc, deal, candles, meta, lt],
    world: 'MAIN'
  }).catch(function() {
    _cmdTabId = null;
  });
}

// ── Guardar datos del bridge en storage propio ────────────────
// Los datos del bridge son independientes — se guardan en chrome.storage.session
// para que el popup pueda leerlos sin depender del index.
function _persistBridgeData(type, data) {
  var key = 'bridge_' + type;
  var payload = {};
  payload[key] = { data: data, ts: Date.now() };
  chrome.storage.session.set(payload).catch(function() {
    // session storage no disponible en todos los contextos, fallback silencioso
  });
}

// ── Listener principal de mensajes del content script ─────────
chrome.runtime.onMessage.addListener(function(msg, sender, sendResponse) {
  var allowed = { candle:1, history_init:1, meta:1, live_tick:1 };
  if (!allowed[msg.type]) { sendResponse({ ok:false }); return true; }

  var type     = msg.type;
  var color    = msg.color;
  var strength = msg.strength || 5.0;
  var ohlc     = msg.ohlc    || null;
  var deal     = msg.deal    || null;
  var candles  = msg.candles || null;
  var meta     = msg.data    || null;
  var lt       = (type === 'live_tick') ? msg : null;

  // 1. Persistir datos propios del bridge
  if (type === 'candle') {
    _persistBridgeData('lastCandle', { color:color, strength:strength, ohlc:ohlc, deal:deal, ts:Date.now() });
  }
  if (type === 'live_tick') {
    _persistBridgeData('liveTick', lt);
  }
  if (type === 'meta') {
    _persistBridgeData('meta_'+( meta&&meta.type||'unknown'), meta);
  }

  // 2. Reenviar al index si está abierto (no es requisito, es bonus)
  _findIndexTab(function(tabId) {
    if (!tabId) return; // index no abierto — no pasa nada
    _injectIndex(tabId, type, color, strength, ohlc, deal, candles, meta, lt);
  });

  sendResponse({ ok: true });
  return true;
});

// ── Comando especial: apagar bridge desde el popup ────────────
// El popup puede pedir apagar el AUTO del index sin necesitar que
// el index esté activo para que el bridge funcione.
chrome.runtime.onMessage.addListener(function(msg, sender, sendResponse) {
  if (msg.type !== 'disable_index') return true;
  _findIndexTab(function(tabId) {
    if (!tabId) { sendResponse({ ok:false, reason:'index_not_found' }); return; }
    _injectIndex(tabId, 'disable_bridge', null, null, null, null, null, null, null);
    sendResponse({ ok:true });
  });
  return true;
});
