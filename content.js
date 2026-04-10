// CMD·AI Bridge — Content Script v5.0
// Fuerza continua 0-10 + historial inicial + balance + opciones + item[3][4]
'use strict';
(function() {

var _enabled      = false;
var _candleCount  = 0;
var _lastSent     = 0;
var _lastLiveSent = 0;  // throttle para live ticks
var _liveInterval = 5;  // enviar cada N ticks
var _liveTick     = 0;  // contador de ticks desde último envío
var _candles      = {};
var _activeAsset  = null;
var _tf           = 60;

// Tracking multiactivo
var _allAssets    = {};
var _lastPrices   = {};
var _spreadHist   = {};
var _tickTimes    = {};

// Estado del usuario
var _balance      = null;
var _openOptions  = [];
var _historyInit  = false; // ya se inicializó con historial?
var _payout       = null; // % payout actual del activo (ej: 85 = 85%)
var _payoutAsset  = null; // asset al que corresponde el payout

// Velocidad de referencia: ticks/seg promedio de las últimas velas
var _speedRef     = {};    // {asset: [speed1, speed2...]}

function log(m){ console.log('[CMD Bridge v5]', m); }

// ════════════════════════════════════════════════════════════════
// WS INTERCEPTOR
// ════════════════════════════════════════════════════════════════
document.addEventListener('cmd-ws-message', function(evt) {
  if (!_enabled || !evt.detail || !evt.detail.data) return;
  var raw = evt.detail.data;
  if (!raw || typeof raw !== 'string') return;
  // Guardar último mensaje WS para debug en popup
  if (!window.CMD) _updateCMD();
  window.CMD.lastWsRaw = raw.substring(0, 400);

  // ── Pocket Option usa Socket.IO: mensajes con prefijo numérico ──────────
  // Formato: 42["event_name", {data}]  o  42[[asset,ts,price],...]
  // El número al inicio es el tipo de paquete Socket.IO (42 = evento)
  var payload = raw;

  // Quitar prefijo numérico de Socket.IO si existe (ej: "42", "430")
  var sioMatch = raw.match(/^(\d+)(\[[\s\S]*)/);
  if (sioMatch) {
    payload = sioMatch[2]; // solo la parte JSON
  }

  try {
    var parsed = JSON.parse(payload);

    // ── Socket.IO evento: ["nombre", {datos}] ────────────────
    if (Array.isArray(parsed) && typeof parsed[0] === 'string') {
      var evtName = parsed[0].toLowerCase();
      var evtData = parsed[1] || {};

      // Balance
      if (evtName.indexOf('balance') >= 0) {
        handleObjectMessage({ balance: evtData.balance || evtData.value || evtData });
        return;
      }
      // Payout / asset change
      if (evtName.indexOf('asset') >= 0 || evtName.indexOf('payout') >= 0 ||
          evtName.indexOf('symbol') >= 0 || evtName.indexOf('instrument') >= 0) {
        handleObjectMessage(evtData);
        return;
      }
      // Opciones abiertas
      if (evtName.indexOf('option') >= 0 || evtName.indexOf('trade') >= 0 ||
          evtName.indexOf('deal') >= 0) {
        if (Array.isArray(evtData)) handleObjectMessage({ open_options: evtData });
        else handleObjectMessage(evtData);
        return;
      }
      // Historial de velas
      if (evtName.indexOf('candle') >= 0 || evtName.indexOf('history') >= 0) {
        var hist = Array.isArray(evtData) ? evtData : (evtData.candles || evtData.data || []);
        if (hist.length > 5) { handleCandleHistory(hist); return; }
      }
      // Array de precios dentro del evento
      if (Array.isArray(parsed[1]) && Array.isArray(parsed[1][0])) {
        processPriceArray(parsed[1], raw);
        return;
      }
      return;
    }

    // ── Objeto puro JSON ─────────────────────────────────────
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      handleObjectMessage(parsed);
      return;
    }

    // ── Array de precios directo ──────────────────────────────
    if (Array.isArray(parsed)) {
      if (parsed.length > 10 && Array.isArray(parsed[0]) && parsed[0].length >= 3) {
        handleCandleHistory(parsed);
        return;
      }
      processPriceArray(parsed, raw);
    }
  } catch(e) {}
});

// ════════════════════════════════════════════════════════════════
// MENSAJES DE OBJETO — balance, opciones, etc.
// ════════════════════════════════════════════════════════════════
function handleObjectMessage(msg) {
  // Payout del activo actual
  // PO puede mandarlo como: {payout:85} o {profit:85} o {asset:"EURUSD", yield:0.85}
  if (msg.payout !== undefined || msg.profit_percent !== undefined || msg.yield !== undefined) {
    var rawPay = msg.payout || msg.profit_percent || (msg.yield ? msg.yield * 100 : null);
    if (rawPay !== null) {
      var pay = parseFloat(rawPay);
      // Normalizar: si viene como 0.85 → convertir a 85
      if (pay > 0 && pay <= 1) pay = Math.round(pay * 100);
      if (pay > 1 && pay <= 100) {
        _payout      = pay;
        _payoutAsset = msg.asset || msg.symbol || _activeAsset || '?';
        log('Payout detectado: ' + pay + '% — ' + _payoutAsset);
        sendMeta({ type: 'payout', value: pay, asset: _payoutAsset });
      }
    }
    return;
  }

  // Balance del usuario — múltiples campos posibles en PO
  if (msg.balance !== undefined || msg.user_balance !== undefined ||
      msg.data_balance !== undefined || msg.currentBalance !== undefined) {
    var bal = parseFloat(msg.balance || msg.user_balance || msg.data_balance || msg.currentBalance || 0);
    if (bal > 0 && bal !== _balance) {
      _balance = bal;
      log('Balance: $' + bal);
      sendMeta({ type: 'balance', value: bal });
    }
    return;
  }

  // Opciones abiertas
  if (msg.open_options || msg.openOptions || msg.deals) {
    var opts = msg.open_options || msg.openOptions || msg.deals || [];
    if (Array.isArray(opts)) {
      _openOptions = opts.map(function(o) {
        return {
          dir    : o.direction || o.dir || o.action || '?',
          amount : parseFloat(o.amount || o.bet || 0),
          asset  : o.asset || o.pair || '',
          expiry : o.expiry || o.time || 0,
        };
      });
      log('Opciones abiertas: ' + _openOptions.length);
      sendMeta({ type: 'open_options', value: _openOptions.length,
                 buys: _openOptions.filter(function(o){ return /up|call|buy/i.test(o.dir); }).length,
                 sells: _openOptions.filter(function(o){ return /down|put|sell/i.test(o.dir); }).length });
    }
    return;
  }

  // Historial de velas en formato objeto
  if (msg.candles || msg.history || msg.data) {
    var hist = msg.candles || msg.history || msg.data;
    if (Array.isArray(hist) && hist.length > 5) {
      handleCandleHistory(hist);
    }
    return;
  }

  // updateStream — ignorar
  if (msg.updateStream !== undefined) return;
}

// ════════════════════════════════════════════════════════════════
// HISTORIAL INICIAL — inicializa la IA con velas pasadas
// ════════════════════════════════════════════════════════════════
function handleCandleHistory(hist) {
  if (_historyInit) return; // solo una vez por sesión
  if (hist.length < 5) return;

  log('Historial detectado: ' + hist.length + ' velas — inicializando IA');

  var validCandles = [];
  hist.forEach(function(item) {
    var arr = Array.isArray(item) ? item : [item.asset||'', item.ts||item.time||0, item.close||item.c||0];
    var ts    = parseFloat(arr[1]);
    var close = parseFloat(arr[2]);
    var open  = parseFloat(arr[3] !== undefined ? arr[3] : arr[2]);
    var high  = parseFloat(arr[4] !== undefined ? arr[4] : close * 1.001);
    var low   = parseFloat(arr[5] !== undefined ? arr[5] : close * 0.999);

    if (isNaN(close) || isNaN(ts) || close <= 0) return;

    var color     = close >= open ? 'G' : 'R';
    var body      = Math.abs(close - open);
    var range     = high - low || body || close * 0.0001;
    var bodyRatio = Math.min(1, body / range);
    // Fuerza estimada sin ticks (solo cuerpo)
    var str       = parseFloat((bodyRatio * 6.0 + 2.0).toFixed(2)); // 2.0-8.0

    validCandles.push({ color:color, str:str, ts:ts,
      open:open, high:high, low:low, close:close,
      body:body, range:range, bodyRatio:bodyRatio, wickRatio:1-bodyRatio,
      ticks:null, tickSpeed:null, spread:null, spreadMult:null,
      corr:null, session:null, fromHistory:true });
  });

  if (validCandles.length < 5) return;

  // Ordenar por timestamp
  validCandles.sort(function(a,b){ return a.ts - b.ts; });

  // Enviar al index como historial batch
  chrome.runtime.sendMessage({
    type    : 'history_init',
    candles : validCandles.slice(-100), // máx 100 velas históricas
  });

  _historyInit = true;
  log('Historial enviado: ' + Math.min(validCandles.length, 100) + ' velas');
}

// ════════════════════════════════════════════════════════════════
// ARRAY DE PRECIOS — procesa tick a tick
// ════════════════════════════════════════════════════════════════
function processPriceArray(msg, rawStr) {
  if (!Array.isArray(msg)) return;
  if (rawStr && rawStr.indexOf('updateStream') >= 0) return;

  msg.forEach(function(item) {
    if (!Array.isArray(item) || item.length < 3) return;

    var asset = String(item[0]);
    var ts    = parseFloat(item[1]);
    var price = parseFloat(item[2]);

    // ── item[3] y item[4]: explorar campos extra ─────────────
    var extra3 = item[3] !== undefined ? parseFloat(item[3]) : null;
    var extra4 = item[4] !== undefined ? parseFloat(item[4]) : null;
    // Si extra3 > 0 y extra3 ≈ price → probablemente bid
    // Si extra4 > 0 y extra4 > price → probablemente ask
    var bid = null, ask = null, realVolume = null;
    if (extra3 !== null && !isNaN(extra3)) {
      if (Math.abs(extra3 - price) / price < 0.01) {
        bid = extra3; // diferencia < 1% del precio → es bid/ask
      } else if (extra3 > 100) {
        realVolume = extra3; // número grande → probablemente volumen
      }
    }
    if (extra4 !== null && !isNaN(extra4) && bid !== null) {
      ask = extra4;
    }

    if (!asset || isNaN(price) || isNaN(ts)) return;

    // Tracking multiactivo
    _allAssets[asset] = { close:price, ts:ts, bid:bid, ask:ask };

    // Tracking velocidad
    if (!_tickTimes[asset]) _tickTimes[asset] = [];
    _tickTimes[asset].push(Date.now());
    if (_tickTimes[asset].length > 20) _tickTimes[asset].shift();

    // Spread sintético (o real si tenemos bid/ask)
    var spread = 0;
    if (bid !== null && ask !== null && ask > bid) {
      spread = ask - bid; // spread real bid/ask
    } else {
      if (!_lastPrices[asset]) _lastPrices[asset] = [];
      _lastPrices[asset].push(price);
      if (_lastPrices[asset].length > 5) _lastPrices[asset].shift();
      spread = _calcSpreadSynthetic(asset);
    }
    if (!_spreadHist[asset]) _spreadHist[asset] = [];
    if (spread > 0) {
      _spreadHist[asset].push(spread);
      if (_spreadHist[asset].length > 40) _spreadHist[asset].shift();
    }

    // Filtro asset activo
    if (_activeAsset) {
      var na = normalizeAsset(_activeAsset);
      var nb = normalizeAsset(asset);
      if (nb !== na && !nb.includes(na) && !na.includes(nb)) return;
    }

    // Acumulador OHLC
    var period = Math.floor(ts / _tf);
    if (!_candles[asset]) {
      _candles[asset] = { open:price, high:price, low:price, close:price,
        period:period, ticks:1, firstTs:Date.now(), lastTs:Date.now(),
        realVolume:realVolume||0, realSpreadSum:spread, realSpreadCount:1 };
      return;
    }

    var c = _candles[asset];
    if (period !== c.period) {
      _closeCandle(asset, c, spread, bid, ask, realVolume);
      _candles[asset] = { open:price, high:price, low:price, close:price,
        period:period, ticks:1, firstTs:Date.now(), lastTs:Date.now(),
        realVolume:realVolume||0, realSpreadSum:spread, realSpreadCount:spread>0?1:0 };
    } else {
      c.close      = price;
      c.high       = Math.max(c.high, price);
      c.low        = Math.min(c.low, price);
      c.ticks++;
      c.lastTs     = Date.now();
      if (realVolume) c.realVolume += realVolume;
      if (spread > 0) { c.realSpreadSum += spread; c.realSpreadCount++; }

      // ── LIVE TICK — enviar estado de la vela en formación ──────
      // Solo para el asset activo, cada _liveInterval ticks
      _liveTick++;
      if (_liveTick >= _liveInterval) {
        _liveTick = 0;
        var now2 = Date.now();
        if (now2 - _lastLiveSent >= 800) { // min 800ms entre envíos
          _lastLiveSent = now2;
          _sendLiveTick(asset, c, spread);
        }
      }
    }
  });
}

// ════════════════════════════════════════════════════════════════
// LIVE TICK — estado de la vela en formación
// ════════════════════════════════════════════════════════════════
function _sendLiveTick(asset, c, spread) {
  var elapsed   = Math.max(0.1, (Date.now() - c.firstTs) / 1000);
  var tfSecs    = _tf;
  var progress  = Math.min(1.0, elapsed / tfSecs); // 0-1 cuánto va de la vela

  // Dirección actual: close vs open
  var isGreen   = c.close >= c.open;
  var body      = Math.abs(c.close - c.open);
  var range     = c.high - c.low || body || 0.00001;
  var bodyRatio = body / range;

  // Velocidad actual de ticks
  var tickSpeed = parseFloat((c.ticks / elapsed).toFixed(2));

  // Fuerza parcial (estimada con los datos disponibles)
  var f1partial = bodyRatio * 3.5;
  var tfExp     = tfSecs * 0.8;
  var f2partial = Math.min(1.25, (c.ticks / tfExp) * 1.25);
  var strPartial = parseFloat(Math.min(10, f1partial + f2partial).toFixed(1));

  // Mecha superior e inferior hasta ahora
  var wickTop = isGreen ? c.high - c.close : c.high - c.open;
  var wickBot = isGreen ? c.open - c.low   : c.close - c.low;

  // ¿Está rechazando? Mecha > 40% del rango ya formado
  var rejectingTop = range > 0 && (wickTop / range) > 0.4;
  var rejectingBot = range > 0 && (wickBot / range) > 0.4;

  // Aceleración: ticks/seg actuales vs promedio del asset
  var ref   = _speedRef[asset];
  var avgSp = ref && ref.length ? ref.reduce(function(s,v){return s+v;},0)/ref.length : tickSpeed;
  var accel = avgSp > 0 ? parseFloat((tickSpeed / avgSp).toFixed(2)) : 1.0;

  chrome.runtime.sendMessage({
    type      : 'live_tick',
    asset     : asset,
    progress  : parseFloat(progress.toFixed(2)), // 0.0-1.0
    color     : isGreen ? 'G' : 'R',
    open      : c.open,
    high      : c.high,
    low       : c.low,
    close     : c.close,
    ticks     : c.ticks,
    tickSpeed : tickSpeed,
    accel     : accel,       // velocidad relativa al promedio
    bodyRatio : parseFloat(bodyRatio.toFixed(2)),
    wickTop   : parseFloat((range>0?wickTop/range:0).toFixed(2)),
    wickBot   : parseFloat((range>0?wickBot/range:0).toFixed(2)),
    rejectTop : rejectingTop,
    rejectBot : rejectingBot,
    strPartial: strPartial,
    elapsed   : Math.round(elapsed),
    remaining : Math.max(0, Math.round(tfSecs - elapsed)),
  });
  // Escribir live tick en window.CMD para el popup
  _setCMDLiveTick({
    color:isGreen?'G':'R', open:c.open, high:c.high, low:c.low, close:c.close,
    ticks:c.ticks, tickSpeed:tickSpeed, accel:accel,
    bodyRatio:parseFloat(bodyRatio.toFixed(2)),
    wickTop:parseFloat((range>0?wickTop/range:0).toFixed(2)),
    wickBot:parseFloat((range>0?wickBot/range:0).toFixed(2)),
    rejectTop:rejectingTop, rejectBot:rejectingBot,
    strPartial:strPartial, progress:parseFloat(progress.toFixed(2)),
    elapsed:Math.round(elapsed), remaining:Math.max(0,Math.round(tfSecs-elapsed)),
  });
}

// ════════════════════════════════════════════════════════════════
// CERRAR VELA — calcular fuerza continua real
// ════════════════════════════════════════════════════════════════
function _closeCandle(asset, c, spread, bid, ask, realVolume) {
  var color     = c.close >= c.open ? 'G' : 'R';
  var body      = Math.abs(c.close - c.open);
  var range     = c.high - c.low || body || 0.00001;
  var bodyRatio = Math.min(1, body / range);
  var wickTop   = color==='G' ? c.high - c.close : c.high - c.open;
  var wickBot   = color==='G' ? c.open - c.low   : c.close - c.low;
  var wickRatio = (wickTop + wickBot) / range;

  // ── FUERZA CONTINUA 0.0 → 10.0 ──────────────────────────────
  var elapsed   = Math.max(0.1, (c.lastTs - c.firstTs) / 1000);
  var tickSpeed = parseFloat((c.ticks / elapsed).toFixed(2));

  // F1: Cuerpo (max 3.5pts)
  var f1 = bodyRatio * 3.5;

  // F2: Volumen de ticks (max 2.5pts)
  var tfExpected = _tf * 0.8; // ticks esperados para el timeframe
  var tickRatio  = Math.min(2.0, c.ticks / tfExpected);
  var f2         = tickRatio * 1.25; // 0-2.5pts

  // F3: Velocidad de llegada (max 2.0pts)
  // Normalizar vs velocidad histórica del asset
  if (!_speedRef[asset]) _speedRef[asset] = [];
  _speedRef[asset].push(tickSpeed);
  if (_speedRef[asset].length > 20) _speedRef[asset].shift();
  var avgSpeed = _speedRef[asset].reduce(function(s,v){return s+v;},0) / _speedRef[asset].length;
  var speedRatio = avgSpeed > 0 ? Math.min(2.0, tickSpeed / avgSpeed) : 1.0;
  var f3 = speedRatio * 1.0; // 0-2.0pts

  // F4: Dirección de mechas — confirma o resta (max 1.2pts)
  var wickConfirm;
  if (color === 'G') {
    // Verde: mecha inferior larga = rechazo bajista = confirma subida
    wickConfirm = wickBot > wickTop ? (wickBot / range) : -(wickTop / range) * 0.5;
  } else {
    // Roja: mecha superior larga = rechazo alcista = confirma bajada
    wickConfirm = wickTop > wickBot ? (wickTop / range) : -(wickBot / range) * 0.5;
  }
  var f4 = Math.max(-0.5, Math.min(1.2, wickConfirm * 1.2));

  // F5: Spread — spread bajo = mercado limpio (max 0.8pts)
  var avgSpread  = _avgSpread(asset);
  var spreadMult = avgSpread > 0 ? (c.realSpreadCount>0 ? (c.realSpreadSum/c.realSpreadCount)/avgSpread : 1) : 1;
  var f5 = spreadMult <= 1.0 ? 0.8 : spreadMult <= 1.5 ? 0.4 : 0.0;

  // Fuerza total
  var strSum  = f1 + f2 + f3 + f4 + f5;
  var strength = Math.max(0.1, Math.min(10.0, parseFloat(strSum.toFixed(2))));

  // Spread actual
  var curSpread  = c.realSpreadCount > 0 ? c.realSpreadSum / c.realSpreadCount : spread;
  var avgSpr     = _avgSpread(asset);
  var sMultFinal = avgSpr > 0 ? parseFloat((curSpread / avgSpr).toFixed(2)) : 1;

  // Correlaciones y sesión
  var correlations = _calcCorrelations(asset, color);
  var session      = _getSession(c.lastTs / 1000);

  log(color+' str='+strength+' (body='+f1.toFixed(1)+' ticks='+f2.toFixed(1)+
      ' speed='+f3.toFixed(1)+' wick='+f4.toFixed(1)+' spread='+f5.toFixed(1)+
      ') t='+c.ticks+' sess='+session.name);

  var minTicks = Math.max(2, Math.round(_tf * 0.35));
  if (c.ticks >= minTicks) {
    sendCandle(color, strength, asset, {
      open:c.open, high:c.high, low:c.low, close:c.close,
      body:body, range:range, bodyRatio:bodyRatio,
      wickRatio:wickRatio, wickTop:wickTop, wickBottom:wickBot,
      ticks:c.ticks, tickSpeed:tickSpeed,
      spread:curSpread, spreadAvg:avgSpr, spreadMult:sMultFinal,
      realVolume: c.realVolume || null,
      bid:bid, ask:ask,
      payout: _payout,  // % payout actual del broker
      // Desglose de fuerza
      strBreakdown:{ body:parseFloat(f1.toFixed(2)), ticks:parseFloat(f2.toFixed(2)),
                     speed:parseFloat(f3.toFixed(2)), wick:parseFloat(f4.toFixed(2)),
                     spread:parseFloat(f5.toFixed(2)) },
      correlations:correlations,
      session:session,
      balance:_balance,
      openOptions:_openOptions.length,
    });
  } else {
    log('Descartada — '+c.ticks+'/'+minTicks+' ticks');
  }
}

// ════════════════════════════════════════════════════════════════
// SPREAD
// ════════════════════════════════════════════════════════════════
function _calcSpreadSynthetic(asset) {
  var px = _lastPrices[asset];
  if (!px || px.length < 2) return 0;
  var diffs = [];
  for (var i=1; i<px.length; i++) diffs.push(Math.abs(px[i]-px[i-1]));
  return parseFloat((diffs.reduce(function(s,v){return s+v;},0)/diffs.length).toFixed(6));
}
function _avgSpread(asset) {
  var h = _spreadHist[asset];
  if (!h || h.length < 3) return 0;
  return parseFloat((h.reduce(function(s,v){return s+v;},0)/h.length).toFixed(6));
}

// ════════════════════════════════════════════════════════════════
// CORRELACIONES
// ════════════════════════════════════════════════════════════════
function _calcCorrelations(mainAsset, mainColor) {
  var result=[], now=Date.now(), mainN=normalizeAsset(mainAsset);
  Object.keys(_allAssets).forEach(function(asset) {
    if (normalizeAsset(asset)===mainN) return;
    var data=_allAssets[asset];
    if (now-(data.ts*1000)>15000) return;
    var oc=_candles[asset];
    if (!oc) return;
    var otherColor=oc.close>=oc.open?'G':'R';
    result.push({ asset:normalizeAsset(asset), color:otherColor, aligned:otherColor===mainColor });
  });
  return result.slice(0,6);
}

// ════════════════════════════════════════════════════════════════
// SESIÓN DE MERCADO
// ════════════════════════════════════════════════════════════════
function _getSession(unixTs) {
  var d=new Date((unixTs||Date.now()/1000)*1000);
  var t=d.getUTCHours()*60+d.getUTCMinutes();
  var sessions=[
    {name:'Sydney',  start:21*60,end:6*60,  color:'#7c6fff'},
    {name:'Tokyo',   start:0,    end:9*60,  color:'#f59e0b'},
    {name:'London',  start:8*60, end:17*60, color:'#06b6d4'},
    {name:'New York',start:13*60,end:22*60, color:'#10b981'},
  ];
  var active=[];
  sessions.forEach(function(s){
    var inS=s.start>s.end ? t>=s.start||t<s.end : t>=s.start&&t<s.end;
    if(inS) active.push(s);
  });
  var primary=active[active.length-1]||{name:'Cerrado',color:'#888'};
  return {name:primary.name,color:primary.color,overlap:active.length>1,
          all:active.map(function(s){return s.name;}),utcHour:d.getUTCHours()};
}

// ════════════════════════════════════════════════════════════════
// PAYOUT DESDE DOM — fallback si WS no lo manda
// ════════════════════════════════════════════════════════════════
function _parseBalanceText(txt) {
  var clean = (txt || '').replace(/[^0-9.,]/g, '').trim();
  if (!clean) return 0;
  // formato europeo: 1.234,56 -> 1234.56
  if (/,\d{2}$/.test(clean)) clean = clean.replace(/\./g,'').replace(',','.');
  else clean = clean.replace(/,/g,'');
  return parseFloat(clean) || 0;
}

function _detectBalanceFromDOM() {
  // Estrategia 1: selectores específicos de PO
  var selectors = [
    '.js-balance', '.balance__value', '.balance-value',
    '.header__balance', '.trade-panel__balance',
    '[class*="balance__amount"]', '[class*="balance-amount"]',
    '[class*="account__balance"]', '[class*="user-balance"]',
    '[class*="header-balance"]', '[data-cy="balance"]',
    '.balance', '[class*="balance"]', '[class*="wallet"]',
  ];
  for (var i = 0; i < selectors.length; i++) {
    var els = document.querySelectorAll(selectors[i]);
    for (var j = 0; j < els.length; j++) {
      var txt = (els[j].textContent || '').trim();
      var bal = _parseBalanceText(txt);
      if (bal > 0.01 && bal < 1000000) {
        if (bal !== _balance) {
          _balance = bal;
          sendMeta({ type: 'balance', value: bal });
        }
        return;
      }
    }
  }

  // Estrategia 2: buscar cualquier elemento que tenga $ y un número razonable
  var allEls = document.querySelectorAll('*');
  for (var k = 0; k < allEls.length; k++) {
    var el = allEls[k];
    if (el.children.length > 0) continue; // solo hojas del DOM
    var t = (el.textContent || '').trim();
    if (t.length < 2 || t.length > 15) continue;
    if (!t.includes('$') && !t.includes(',') && !/^\d/.test(t)) continue;
    var v = _parseBalanceText(t);
    if (v >= 1 && v < 100000) {
      var cls = (el.className || '').toLowerCase();
      var id  = (el.id || '').toLowerCase();
      if (cls.includes('price') || cls.includes('profit') || cls.includes('payout')) continue;
      if (v !== _balance) {
        _balance = v;
        sendMeta({ type: 'balance', value: v });
      }
      return;
    }
  }
}

function _detectPayoutFromDOM() {
  // Selectores reales observados en Pocket Option
  var selectors = [
    '.payout-value', '.profit-percent',
    '.profit', '.payout', '.yield',
    '[class*="payout"]', '[class*="profit-percent"]',
    '[class*="profit-value"]', '[class*="return-value"]',
    '[class*="payoff"]', '[class*="yield"]',
    '.asset-info .percent', '.trade-panel .percent',
    '.chart-panel__payout', '.trade__payout',
    '.rate', '.profit-rate', '.option-profit',
    '[data-payout]', '[data-profit]'
  ];

  for (var i = 0; i < selectors.length; i++) {
    var el = document.querySelector(selectors[i]);
    if (!el) continue;
    var txt = (el.textContent || el.getAttribute('data-payout') || '').trim();
    // Buscar número con %: "85%" o "85" o "+85%"
    var m = txt.match(/[\+]?(\d{2,3})[\s]*%?/);
    if (m) {
      var pay = parseInt(m[1]);
      if (pay >= 50 && pay <= 98 && pay !== _payout) {
        _payout      = pay;
        _payoutAsset = _activeAsset || '?';
        log('Payout DOM: ' + pay + '% — ' + selectors[i]);
        sendMeta({ type: 'payout', value: pay, asset: _payoutAsset });
        return;
      }
    }
  }
}

// ════════════════════════════════════════════════════════════════
// DEALS
// ════════════════════════════════════════════════════════════════
var _observer=null;
function startObserver() {
  if (_observer) _observer.disconnect();
  _observer=new MutationObserver(function(mutations){
    if(!_enabled) return;
    mutations.forEach(function(mut){
      (mut.addedNodes||[]).forEach(function(node){
        if(node.nodeType!==1) return;
        if(/deals-noty\b/.test(node.className||'')) processDeal(node);
        if(node.querySelectorAll)
          node.querySelectorAll('[class*="deals-noty"]').forEach(function(n){
            if(/deals-noty\b/.test(n.className||'')) processDeal(n);
          });
      });
    });
  });
  _observer.observe(document.body,{childList:true,subtree:true});
  setTimeout(function(){
    _activeAsset = detectActiveAsset();
    log('Asset: '+(_activeAsset||'–')+' | TF: '+_tf+'s');
    // Intentar leer payout desde el DOM de PO
    _detectPayoutFromDOM();
  }, 1200);
  // Re-detectar payout periódicamente (cambia por activo)
  setInterval(_detectPayoutFromDOM, 10000);
  setInterval(_detectBalanceFromDOM, 5000);
  _detectBalanceFromDOM();
}

function processDeal(el) {
  setTimeout(function(){
    var cls=el.className||'';
    var isWin=/close-success/i.test(cls);
    var isLoss=/close-fail|close-loss/i.test(cls);
    if(!isWin&&!isLoss) return;
    var payout=0,profit=0;
    var vals=el.querySelectorAll('.deals-noty__value');
    if(vals.length>=2){
      payout=parseFloat((vals[0].textContent||'').replace(/[^0-9.]/g,''))||0;
      profit=parseFloat((vals[1].textContent||'').replace(/[^0-9.]/g,''))||0;
    }
    var rr=payout>0&&profit>0?profit/payout:0;
    var str=parseFloat((rr*8+2).toFixed(2)); // fuerza del deal: 2-10
    log('Deal: '+(isWin?'WIN':'LOSS')+' $'+payout+' str='+str);
    sendCandle(isWin?'G':'R', str, 'deal', null, {
      win:isWin,payout:payout,profit:profit,rr:parseFloat(rr.toFixed(3))
    });
  }, 300);
}

// ════════════════════════════════════════════════════════════════
// ENVÍO
// ════════════════════════════════════════════════════════════════
function sendCandle(color, strength, asset, ohlc, deal) {
  var now=Date.now();
  if(now-_lastSent<120) return;
  _lastSent=now; _candleCount++;
  chrome.runtime.sendMessage({
    type:'candle', color:color, strength:strength,
    count:_candleCount, ts:now, asset:asset||'',
    ohlc:ohlc||null, deal:deal||null,
  });
  _setCMDCandle(color, strength, ohlc); // ← escribe en window.CMD para popup
  showFeedback(color, strength, ohlc, deal);
}

function sendMeta(data) {
  chrome.runtime.sendMessage({ type:'meta', data:data });
  // Actualizar window.CMD también para que el popup y pre_analisis.html puedan leerlo
  _updateCMD();
}

// ════════════════════════════════════════════════════════════════
// window.CMD — objeto compartido legible por el popup y pre_analisis
// El popup hace executeScript en MAIN world para leer esto.
// ════════════════════════════════════════════════════════════════
function _updateCMD() {
  window.CMD = {
    version     : '5.0',
    enabled     : _enabled,
    asset       : _activeAsset,
    balance     : _balance,
    payout      : _payout,
    openOptions : _openOptions.length,
    candleCount : _candleCount,
    lastCandle  : window.CMD ? window.CMD.lastCandle : null,
    liveTick    : window.CMD ? window.CMD.liveTick   : null,
    lastWsRaw   : window.CMD ? window.CMD.lastWsRaw  : null,
  };
}

// Actualizar lastCandle en window.CMD cuando se cierra una vela
function _setCMDCandle(color, strength, ohlc) {
  if (!window.CMD) _updateCMD();
  window.CMD.lastCandle = {
    color  : color,
    str    : strength,
    open   : ohlc ? ohlc.open   : null,
    high   : ohlc ? ohlc.high   : null,
    low    : ohlc ? ohlc.low    : null,
    close  : ohlc ? ohlc.close  : null,
    ticks  : ohlc ? ohlc.ticks  : null,
    spread : ohlc ? ohlc.spread : null,
    spreadMult   : ohlc ? ohlc.spreadMult    : null,
    strBreakdown : ohlc ? ohlc.strBreakdown  : null,
    session      : ohlc ? ohlc.session       : null,
    ts     : Date.now(),
  };
  window.CMD.candleCount = _candleCount;
}

// Actualizar liveTick en window.CMD
function _setCMDLiveTick(lt) {
  if (!window.CMD) _updateCMD();
  window.CMD.liveTick = lt;
}

// Overlay: oculto por defecto — botón ◈ para mostrar
var _ovVis = false;
try { _ovVis = localStorage.getItem('cmdai_overlay')==='1'; } catch(e){}

function _ensureBtn() {
  if (document.getElementById('cmd-fb-btn')) return;
  var btn = document.createElement('div');
  btn.id = 'cmd-fb-btn';
  btn.style.cssText = 'position:fixed;bottom:14px;right:14px;z-index:99999;width:28px;height:28px;border-radius:50%;background:rgba(5,5,15,.9);border:1px solid rgba(24,255,255,.28);color:#18ffff;font-size:13px;display:flex;align-items:center;justify-content:center;cursor:pointer;font-family:monospace;';
  btn.textContent = '◈';
  btn.title = 'Mostrar señal CMD·AI';
  btn.addEventListener('click', function(e) {
    e.stopPropagation();
    _ovVis = !_ovVis;
    try { localStorage.setItem('cmdai_overlay', _ovVis?'1':'0'); } catch(e2){}
    var fb = document.getElementById('cmd-fb');
    if (fb) fb.style.display = _ovVis ? 'block' : 'none';
  });
  document.body.appendChild(btn);
}

function showFeedback(color, strength, ohlc, deal) {
  _ensureBtn();
  var el = document.getElementById('cmd-fb');
  if (!el) {
    el = document.createElement('div');
    el.id = 'cmd-fb';
    el.style.cssText = 'position:fixed;bottom:50px;right:14px;z-index:99998;padding:6px 11px;border-radius:8px;font-size:11px;font-weight:700;border:1px solid;font-family:monospace;cursor:move;transition:opacity .3s;';
    document.body.appendChild(el);
    el.addEventListener('mousedown', function(e) {
      var ox=e.clientX-el.getBoundingClientRect().left, oy=e.clientY-el.getBoundingClientRect().top;
      function mm(e){el.style.left=(e.clientX-ox)+'px';el.style.top=(e.clientY-oy)+'px';el.style.right='auto';el.style.bottom='auto';}
      function mu(){document.removeEventListener('mousemove',mm);document.removeEventListener('mouseup',mu);}
      document.addEventListener('mousemove',mm); document.addEventListener('mouseup',mu);
      e.preventDefault();
    });
  }
  el.style.display = _ovVis ? 'block' : 'none';
  var g = color==='G';
  var bd = ohlc&&ohlc.strBreakdown;
  var bPct = bd ? Math.round(bd.body/3.5*100)+'%' : (ohlc?Math.round((ohlc.bodyRatio||0)*100)+'%':'');
  var info = deal ? (deal.win?' WIN $'+deal.payout:' LOSS') : (ohlc?' '+bPct+' '+(ohlc.ticks||'?')+'t':'');
  el.textContent = (g?'▲':'▼')+' F'+strength.toFixed(1)+info+' ['+_tf+'s]';
  el.style.background = g?'rgba(0,40,15,.95)':'rgba(40,0,8,.95)';
  el.style.color = g?'#00e676':'#ff1744';
  el.style.borderColor = g?'rgba(0,230,118,.22)':'rgba(255,23,68,.22)';
  el.style.opacity = '1';
  clearTimeout(el._t);
  el._t = setTimeout(function(){ el.style.opacity='0'; }, 4000);
}

// ════════════════════════════════════════════════════════════════
// HELPERS
// ════════════════════════════════════════════════════════════════
function normalizeAsset(n){return(n||'').toUpperCase().replace(/[^A-Z0-9]/g,'').replace(/OTC$/,'');}
function detectActiveAsset(){
  var sels=[
    // PO specific
    '.instrument-name', '.asset-name__title', '.chart-instrument',
    '[class*="instrument-name"]', '[class*="asset-name"]',
    '.trade-panel__instrument', '.header__instrument',
    '[class*="pair-name"]', '[class*="symbol-title"]',
    // Generic
    '.pair-name', '.asset-name', '.symbol-name', '.chart-title'
  ];
  for(var i=0;i<sels.length;i++){
    var el=document.querySelector(sels[i]);
    if(el&&el.textContent.trim().length>2&&el.textContent.trim().length<20)
      return el.textContent.trim().toUpperCase().replace(/[^A-Z0-9\/\-]/g,'');
  }
  var m=(document.title||'').match(/([A-Z]{3,}[/_-][A-Z]{3,})/);
  return m?m[1]:null;
}

// ════════════════════════════════════════════════════════════════
// MENSAJES POPUP
// ════════════════════════════════════════════════════════════════
// raw se pasa como parámetro a processPriceArray — sin variable global

chrome.runtime.onMessage.addListener(function(msg, sender, sendResponse) {
  if(msg.type==='enable'){
    _enabled=true;_activeAsset=null;_historyInit=false;
    if(msg.tf)_tf=msg.tf;
    _updateCMD(); // inicializar window.CMD al activar
    startObserver();
    log('ACTIVADO ['+_tf+'s]');
    sendResponse({ok:true});
  } else if(msg.type==='disable'){
    _enabled=false;
    if(_observer){_observer.disconnect();_observer=null;}
    _candles={};_tickTimes={};_spreadHist={};_historyInit=false;
    log('DESACTIVADO');
    sendResponse({ok:true});
  } else if(msg.type==='setTf'){
    _tf=msg.tf||60;_candles={};
    log('TF: '+_tf+'s');
    sendResponse({ok:true});
  } else if(msg.type==='status'){
    sendResponse({ok:true,enabled:_enabled,count:_candleCount,asset:_activeAsset,
                  tf:_tf,assets:Object.keys(_allAssets).length,
                  balance:_balance,payout:_payout,
                  openOptions:_openOptions.length,historyInit:_historyInit});
  }
  return true;
});

log('Content v5.0 listo — fuerza continua + historial + balance + opciones + item[3][4]');
})();
