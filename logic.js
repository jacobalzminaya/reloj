// CMD·AI Engine v2.0
// Aprende de: OHLC + Ticks + Velocidad + Spread + Multiactivo + Deals + Sesión
'use strict';

// ── Estado ─────────────────────────────────────────────────────
var candles      = [];
var priceHistory = [];
var aiMemory     = {};
var sessionLog   = [];
var dealLog      = [];
var _lastPred    = null;
var _payoutPct   = null;
var _breakEven   = null;

// ════════════════════════════════════════════════════════════
// MEMORIA PERMANENTE — nunca se borra, peso temporal
// Estructura en localStorage:
//   cmdai_patterns  → secuencias aprendidas con timestamps
//   cmdai_hourly    → accuracy por hora UTC (0-23)
//   cmdai_assets    → accuracy por activo
//   cmdai_stats     → estadísticas globales acumuladas
// ════════════════════════════════════════════════════════════

// Memoria extendida con timestamps por entrada
var memoryFull   = {};  // {seq: {G:{n,lastTs}, R:{n,lastTs}, total:n, firstTs, lastTs}}
var hourlyAcc    = {};  // {0..23: {hits:n, total:n}}
var assetAcc     = {};  // {"EURUSD": {hits:n, total:n, payout:[]}}
var globalStats  = { totalPred:0, totalHits:0, startedAt: Date.now() };

// ── Guardar (throttle 8s) ─────────────────────────────────────
var _saveTimer = null;
function _scheduleSave() {
  if (_saveTimer) return;
  _saveTimer = setTimeout(function(){ _saveAll(); _saveTimer=null; }, 8000);
}

function _saveAll() {
  try {
    // Patrones con timestamps
    localStorage.setItem('cmdai_patterns', JSON.stringify(memoryFull));
    // Accuracy por hora
    localStorage.setItem('cmdai_hourly', JSON.stringify(hourlyAcc));
    // Accuracy por activo
    localStorage.setItem('cmdai_assets', JSON.stringify(assetAcc));
    // Stats globales
    globalStats.savedAt = Date.now();
    globalStats.patternCount = Object.keys(memoryFull).length;
    localStorage.setItem('cmdai_stats', JSON.stringify(globalStats));
  } catch(e) {
  }
}

// ── Cargar — siempre, sin expiración ─────────────────────────
function _loadMemory() {
  try {
    // Patrones
    var rawP = localStorage.getItem('cmdai_patterns');
    if (rawP) {
      memoryFull = JSON.parse(rawP);
      // Reconstruir aiMemory con peso temporal
      _rebuildAiMemory();
      }
    // Hourly
    var rawH = localStorage.getItem('cmdai_hourly');
    if (rawH) hourlyAcc = JSON.parse(rawH);

    // Assets
    var rawA = localStorage.getItem('cmdai_assets');
    if (rawA) assetAcc = JSON.parse(rawA);

    // Stats
    var rawS = localStorage.getItem('cmdai_stats');
    if (rawS) {
      var s = JSON.parse(rawS);
      globalStats.totalPred = s.totalPred || 0;
      globalStats.totalHits = s.totalHits || 0;
      globalStats.startedAt = s.startedAt || Date.now();
    }

    var total = Object.keys(memoryFull).length;
    if (total > 0) {
      }
  } catch(e) {
  }
}

// ── Reconstruir aiMemory con peso temporal ────────────────────
// Entradas recientes pesan más. Decay: 50% cada 30 días.
function _rebuildAiMemory() {
  var now  = Date.now();
  var DAY  = 86400000;
  var HALF = 30 * DAY; // 30 días = half-life

  aiMemory = {};
  Object.keys(memoryFull).forEach(function(seq) {
    var m   = memoryFull[seq];
    var age = now - (m.lastTs || now); // ms desde última vez que se vio
    // Factor de peso: e^(-age * ln2 / halfLife) — entre 0 y 1
    var decay = Math.exp(-age * 0.693 / HALF);
    // Mínimo 10% de peso aunque sea muy viejo — nunca cero
    var weight = Math.max(0.10, decay);

    aiMemory[seq] = {
      G    : Math.round((m.G || 0) * weight),
      R    : Math.round((m.R || 0) * weight),
      total: Math.round((m.total || 0) * weight),
      _raw : m,     // referencia a datos reales
      _w   : parseFloat(weight.toFixed(2)),
    };
    // Asegurar que total sea coherente
    if (aiMemory[seq].total === 0 && (aiMemory[seq].G > 0 || aiMemory[seq].R > 0)) {
      aiMemory[seq].total = aiMemory[seq].G + aiMemory[seq].R;
    }
  });
}

// ── Registrar patrón con timestamp ───────────────────────────
function _learnPatternFull(seq, outcome) {
  var now = Date.now();
  if (!memoryFull[seq]) {
    memoryFull[seq] = { G:0, R:0, total:0, firstTs: now, lastTs: now };
  }
  memoryFull[seq][outcome]++;
  memoryFull[seq].total++;
  memoryFull[seq].lastTs = now;
}

// ── Registrar accuracy por hora y activo ─────────────────────
function _recordAccuracy(hit, conf) {
  var hour  = new Date().getUTCHours();
  var asset = window._activeAsset || 'unknown';

  // Por hora
  if (!hourlyAcc[hour]) hourlyAcc[hour] = { hits:0, total:0 };
  if (hit) hourlyAcc[hour].hits++;
  hourlyAcc[hour].total++;

  // Por activo
  if (!assetAcc[asset]) assetAcc[asset] = { hits:0, total:0, payouts:[] };
  if (hit) assetAcc[asset].hits++;
  assetAcc[asset].total++;
  // Guardar payout si disponible
  if (window._payoutPct) {
    assetAcc[asset].payouts.push(window._payoutPct);
    if (assetAcc[asset].payouts.length > 50) assetAcc[asset].payouts.shift();
  }

  // Global
  globalStats.totalPred++;
  if (hit) globalStats.totalHits++;

  _scheduleSave();
}

// ── Mejor hora según datos históricos ────────────────────────
function _getBestHour() {
  var best = null, bestPct = 0;
  Object.keys(hourlyAcc).forEach(function(h) {
    var acc = hourlyAcc[h];
    if (acc.total < 5) return; // necesita mínimo 5 predicciones
    var pct = acc.hits / acc.total;
    if (pct > bestPct) { bestPct = pct; best = parseInt(h); }
  });
  return best !== null ? { hour: best, pct: Math.round(bestPct*100) } : null;
}

// ── Mejor activo ──────────────────────────────────────────────
function _getBestAsset() {
  var best = null, bestPct = 0;
  Object.keys(assetAcc).forEach(function(a) {
    var acc = assetAcc[a];
    if (acc.total < 5) return;
    var pct = acc.hits / acc.total;
    if (pct > bestPct) { bestPct = pct; best = a; }
  });
  return best ? { asset: best, pct: Math.round(bestPct*100) } : null;
}

// ── Payout promedio del activo actual ─────────────────────────
function _getAvgPayout(asset) {
  var a = assetAcc[asset||'unknown'];
  if (!a || !a.payouts || !a.payouts.length) return null;
  var avg = a.payouts.reduce(function(s,v){ return s+v; },0) / a.payouts.length;
  return Math.round(avg);
}

window._getBestHour  = _getBestHour;
window._getBestAsset = _getBestAsset;
window._getAvgPayout = _getAvgPayout;

var CFG = {
  patternLen : 4,
  minConf    : 52,
  tpMult     : 1.8,
  slMult     : 1.0,
  memMax     : 2000,
  priceBase  : 1000,
};

// ════════════════════════════════════════════════════════════════
// ENTRADA — desde Bridge o manual
// ════════════════════════════════════════════════════════════════
function quickAddCandle(color, strength, ohlc, deal) {
  color    = (color||'G').toUpperCase();
  // Fuerza continua 0.0-10.0 desde Bridge, o 5.0 como neutro para entrada manual
  strength = parseFloat(strength) || 5.0;
  ohlc     = ohlc || null;
  deal     = deal || null;

  // Registrar deal si viene
  if (deal) {
    dealLog.push({ win:deal.win, payout:deal.payout, profit:deal.profit,
                   rr:deal.rr, ts:Date.now() });
    if (dealLog.length > 200) dealLog.shift();
  }

  _resolveLastPrediction(color);

  var tick = {
    color     : color,
    str       : strength,
    ts        : Date.now(),
    // OHLC real
    open      : ohlc ? ohlc.open       : null,
    high      : ohlc ? ohlc.high       : null,
    low       : ohlc ? ohlc.low        : null,
    close     : ohlc ? ohlc.close      : null,
    // Cuerpo y mechas
    bodyRatio : ohlc ? ohlc.bodyRatio  : null,
    wickRatio : ohlc ? ohlc.wickRatio  : null,
    wickTop   : ohlc ? ohlc.wickTop    : null,
    wickBot   : ohlc ? ohlc.wickBottom : null,
    // Volumen
    ticks     : ohlc ? ohlc.ticks      : null,
    tickSpeed : ohlc ? ohlc.tickSpeed  : null,
    // Spread
    spread    : ohlc ? ohlc.spread     : null,
    spreadMult: ohlc ? ohlc.spreadMult : null,
    // Correlaciones
    corr      : ohlc ? ohlc.correlations : null,
    // Sesión
    session   : ohlc ? ohlc.session    : null,
  };
  candles.push(tick);

  // Precio real o sintético
  if (ohlc && ohlc.close) {
    priceHistory.push(ohlc.close);
  } else {
    var last = priceHistory.length ? priceHistory[priceHistory.length-1] : CFG.priceBase;
    var move = (strength/10)*0.8 + Math.random()*0.2; // str 0-10 → movimiento 0-0.8%
    priceHistory.push(parseFloat((color==='G'
      ? last*(1+move/100)
      : last*(1-move/100)).toFixed(5)));
  }

  _learnPattern();
  _predict();
  render();
}
window.quickAddCandle = quickAddCandle;

// Cargar memoria guardada al iniciar
_loadMemory();

// ════════════════════════════════════════════════════════════════
// APRENDIZAJE
// ════════════════════════════════════════════════════════════════
function _learnPattern() {
  var n = candles.length;
  if (n < CFG.patternLen + 1) return;
  var seq     = candles.slice(n-CFG.patternLen-1, n-1).map(function(c){ return c.color; }).join('');
  var outcome = candles[n-1].color;

  // Actualizar aiMemory (con decay temporal)
  if (!aiMemory[seq]) aiMemory[seq] = {G:0,R:0,total:0};
  aiMemory[seq][outcome]++;
  aiMemory[seq].total++;

  // Guardar en memoryFull permanente con timestamp
  _learnPatternFull(seq, outcome);

  // Sub-patrones también
  for (var pl = CFG.patternLen-1; pl >= 2; pl--) {
    var subSeq = candles.slice(n-pl-1, n-1).map(function(c){ return c.color; }).join('');
    _learnPatternFull(subSeq, outcome);
  }

  // Cap aiMemory en RAM
  var keys = Object.keys(aiMemory);
  if (keys.length > CFG.memMax) {
    var mk = keys.reduce(function(a,b){ return aiMemory[a].total<aiMemory[b].total?a:b; });
    delete aiMemory[mk];
  }
  _scheduleSave();
}

// ════════════════════════════════════════════════════════════════
// PREDICCIÓN — 6 factores
// ════════════════════════════════════════════════════════════════
function _predict() {
  var n = candles.length;
  if (n < CFG.patternLen) { window._pred = null; return; }

  var scores = {G:0, R:0};
  var weight  = 0;

  // ── F1: Memoria de patrones (40%) ────────────────────────────
  var seq = candles.slice(-CFG.patternLen).map(function(c){ return c.color; }).join('');
  var mem = aiMemory[seq];
  if (mem && mem.total >= 3) {
    var w = Math.min(1, mem.total/20);
    scores.G += (mem.G/mem.total) * 40 * w;
    scores.R += (mem.R/mem.total) * 40 * w;
    weight   += 40 * w;
  }
  // Sub-patrones 3 y 2
  for (var pl=CFG.patternLen-1; pl>=2; pl--) {
    var sub = candles.slice(-pl).map(function(c){ return c.color; }).join('');
    var sm  = aiMemory[sub];
    if (sm && sm.total>=2) {
      var sw = (pl/CFG.patternLen)*12;
      scores.G += (sm.G/sm.total)*sw; scores.R += (sm.R/sm.total)*sw; weight+=sw;
    }
  }

  // ── F2: Sentimiento momentum (25%) ───────────────────────────
  var sent = _calcSentiment();
  window._sentiment = sent;
  if (sent.dir==='G'){ scores.G+=sent.strength*25; scores.R+=(1-sent.strength)*25; }
  else               { scores.R+=sent.strength*25; scores.G+=(1-sent.strength)*25; }
  weight += 25;

  // ── F2b: Divergencia volumen ──────────────────────────────────
  if (sent.divergence==='bearish'){ scores.G=Math.max(0,scores.G-15); scores.R+=10; }
  if (sent.divergence==='bullish'){ scores.R=Math.max(0,scores.R-15); scores.G+=10; }

  // ── F2c: Micro-tendencia — racha reciente EN CONTRA ───────────
  if (sent.micro && sent.micro.conflict) {
    var conflictDir = sent.micro.dir; // dirección real de las últimas 3 velas
    if (conflictDir === 'G') {
      // Últimas 3 verdes pero macro bajista → reducir señal bajista
      scores.R = Math.max(0, scores.R - 12);
      scores.G += 8;
    } else {
      // Últimas 3 rojas pero macro alcista → ESTO ES LO QUE FALLA
      // La IA decía COMPRAR pero las últimas velas son rojas
      scores.G = Math.max(0, scores.G - 18);
      scores.R += 12;
    }
  }
  // Racha de 4+ velas iguales = momentum fuerte → confirmar esa dirección
  if (sent.micro && sent.micro.streak >= 4) {
    var sDir = sent.micro.lastColor;
    if (sDir === 'G') { scores.G += 10; }
    else              { scores.R += 10; }
  }

  // ── F3: TP/SL estructura (15%) ───────────────────────────────
  var tpsl = _calcTPSL();
  window._tpsl = tpsl;
  if (tpsl && tpsl.bias) {
    var tw = Math.min(15, tpsl.rrRatio*8);
    tpsl.bias==='G' ? scores.G+=tw : scores.R+=tw;
    weight += tw;
  }

  // ── F4: Spread (penaliza si spread alto = mercado inestable) ─
  var spreadFactor = _calcSpreadFactor();
  window._spreadFactor = spreadFactor;
  if (spreadFactor.high) {
    // Spread expandido → reducir confianza general
    scores.G *= 0.85; scores.R *= 0.85;
  }

  // ── F5: Correlaciones multiactivo (bonus confirmación) ───────
  var corrBonus = _calcCorrBonus();
  scores.G += corrBonus.G; scores.R += corrBonus.R;

  // ── F6: Sesión de mercado (multiplica fiabilidad) ─────────────
  var sessFactor = _calcSessionFactor();
  window._session = sessFactor;
  if (sessFactor.multiplier < 1) {
    scores.G *= sessFactor.multiplier;
    scores.R *= sessFactor.multiplier;
  }

  // ── Decisión final ────────────────────────────────────────────
  var total = scores.G + scores.R || 1;
  var probG = scores.G / total;
  var probR = scores.R / total;
  var dir   = probG >= probR ? 'G' : 'R';
  var conf  = Math.round(Math.max(probG, probR) * 100);
  if (weight < 20) conf = Math.min(conf, 58);

  // Ajuste dinámico de confianza según performance reciente
  if (sessionLog.length >= 30) {
    var recent30 = sessionLog.slice(-30);
    var hits30   = recent30.filter(function(e){ return e.hit; }).length;
    var acc30    = hits30 / 30;
    if (acc30 < 0.50) {
      // Mal rendimiento reciente → escalar confianza hacia abajo
      conf = Math.round(conf * (0.7 + acc30 * 0.6));
    }
  }
  // Con micro-conflicto activo → reducir confianza máxima
  if (sent.micro && sent.micro.conflict) {
    conf = Math.min(conf, 61); // no más de 61% cuando hay conflicto
  }

  _lastPred = {
    dir:dir, conf:conf,
    probG:Math.round(probG*100), probR:Math.round(probR*100),
    divergence  : sent.divergence||null,
    microConflict: sent.micro ? sent.micro.conflict : false,
    spreadHigh  : spreadFactor.high||false,
    session     : sessFactor,
    ts          : Date.now()
  };
  window._pred = _lastPred;
}

function _resolveLastPrediction(actualColor) {
  if (!_lastPred) return;
  var hit  = _lastPred.dir === actualColor;
  var entry = {
    pred   : _lastPred.dir,
    actual : actualColor,
    conf   : _lastPred.conf,
    hit    : hit,
    ts     : _lastPred.ts,
    resolvedTs: Date.now(),
  };
  sessionLog.push(entry);
  if (sessionLog.length > 500) sessionLog.shift();

  // Penalizar patrón que falló en memoria permanente
  if (!hit) {
    var seq = candles.slice(-CFG.patternLen).map(function(c){return c.color;}).join('');
    if (memoryFull[seq]) {
      // Añadir peso extra al resultado opuesto para bajar la confianza
      _learnPatternFull(seq, actualColor);
      _learnPatternFull(seq, actualColor); // doble peso en fallo
    }
  }

  _recordAccuracy(hit, _lastPred.conf);
  _checkStopLoss(hit); // verificar límite de pérdida
  _checkAmbivalentMarket(); // verificar si el mercado es impredecible
  _lastPred = null;
}

// ════════════════════════════════════════════════════════════════
// SENTIMIENTO — ponderado por ticks + velocidad + cuerpo
// ════════════════════════════════════════════════════════════════
function _calcSentiment() {
  var n   = candles.length;
  var win = Math.min(n, 10);
  if (win===0) return {dir:'G',strength:0.5,score:0,bull:50,bear:50};

  var recent = candles.slice(-win);
  var bp=0, rp=0;
  var tf = window._tf || 60;

  recent.forEach(function(ck, i) {
    var age      = (win-i)/win;
    var bodyW    = ck.bodyRatio!==null ? 0.5+ck.bodyRatio*0.5 : 1;
    var tickW    = 1;
    if (ck.ticks!==null) {
      var exp = tf*0.8;
      tickW = Math.min(1.4, 0.6+(ck.ticks/exp)*0.8);
    }
    var speedW = 1;
    if (ck.tickSpeed!==null) {
      speedW = Math.min(1.3, 0.7+ck.tickSpeed*0.1);
    }
    // str es 0-10 continuo — normalizar a 0-1 para ponderación coherente
    var strNorm = Math.min(1.0, ck.str / 10.0);
    var pts = strNorm * age * bodyW * tickW * speedW;
    ck.color==='G' ? bp+=pts : rp+=pts;
  });

  var total = bp+rp||1;
  var bf=bp/total, rf=rp/total;
  var divergence = _detectVolumeDivergence();

  // Micro-tendencia: últimas 3 velas vs las anteriores
  var micro = _calcMicroTrend();

  // Si micro-tendencia contradice el sentimiento general → reducir confianza
  var finalBull = bf, finalBear = rf;
  if (micro.conflict) {
    // Últimas 3 velas van en contra del sentimiento de 10 — penalizar
    finalBull = bf * 0.7 + (micro.dir==='G' ? 0.3 : 0);
    finalBear = rf * 0.7 + (micro.dir==='R' ? 0.3 : 0);
  }
  var fTotal = finalBull + finalBear || 1;
  finalBull /= fTotal; finalBear /= fTotal;

  return {
    dir       : finalBull>=finalBear?'G':'R',
    strength  : Math.max(finalBull,finalBear),
    score     : Math.round((finalBull-finalBear)*100),
    bull      : Math.round(finalBull*100),
    bear      : Math.round(finalBear*100),
    divergence: divergence,
    micro     : micro,
  };
}

// Detecta la micro-tendencia de las últimas 3 velas
// y si contradice al sentimiento de 10 velas
function _calcMicroTrend() {
  var n = candles.length;
  if (n < 5) return { dir:null, strength:0, conflict:false };

  var last3  = candles.slice(-3);
  var prev7  = candles.slice(-10, -3);

  // Dirección micro (últimas 3)
  var micro3G = last3.filter(function(c){ return c.color==='G'; }).length;
  var micro3R = 3 - micro3G;
  var microDir = micro3G >= 2 ? 'G' : 'R';
  var microStrength = Math.max(micro3G, micro3R) / 3; // 0.67 o 1.0

  // Dirección macro (anteriores 7)
  if (!prev7.length) return { dir:microDir, strength:microStrength, conflict:false };
  var macroG = prev7.filter(function(c){ return c.color==='G'; }).length;
  var macroDir = macroG >= prev7.length/2 ? 'G' : 'R';

  // Conflicto = micro y macro van en direcciones opuestas
  var conflict = microDir !== macroDir && microStrength >= 0.67;

  // Racha: cuántas velas consecutivas en la misma dirección
  var streak = 0;
  var lastCol = candles[n-1].color;
  for (var i = n-1; i >= 0; i--) {
    if (candles[i].color === lastCol) streak++;
    else break;
  }

  return {
    dir      : microDir,
    strength : microStrength,
    conflict : conflict,
    streak   : streak,
    lastColor: lastCol,
  };
}

function _detectVolumeDivergence() {
  var n = candles.length;
  if (n<4) return null;
  var last3 = candles.slice(-3);
  if (last3.some(function(c){ return c.ticks===null; })) return null;
  var greens    = last3.filter(function(c){ return c.color==='G'; }).length;
  var avgTicks  = last3.reduce(function(s,c){ return s+c.ticks; },0)/3;
  var prevTicks = n>=4 && candles[n-4].ticks!==null ? candles[n-4].ticks : avgTicks;
  var tickTrend = avgTicks>prevTicks?'up':'down';
  var priceTrend= greens>=2?'up':'down';
  if (priceTrend==='up'   && tickTrend==='down') return 'bearish';
  if (priceTrend==='down' && tickTrend==='up')   return 'bullish';
  return null;
}

// ════════════════════════════════════════════════════════════════
// TP/SL con ATR real
// ════════════════════════════════════════════════════════════════
function _calcTPSL() {
  var n = candles.length;
  if (n < 3) return null;
  var win = Math.min(5, n), atrSum = 0, cnt = 0;
  for (var i = n - win; i < n; i++) {
    var ck = candles[i];
    if (ck.high !== null && ck.low !== null) { atrSum += ck.high - ck.low; cnt++; }
  }
  if (!cnt) return null;
  var rr = parseFloat(CFG.tpMult.toFixed(2));
  return { rrRatio: rr, atr: atrSum/cnt };
}
// ════════════════════════════════════════════════════════════════
// SPREAD FACTOR
// ════════════════════════════════════════════════════════════════
function _calcSpreadFactor() {
  var n = candles.length;
  if (n<3) return {high:false,mult:1};
  var recent = candles.slice(-5).filter(function(c){ return c.spreadMult!==null; });
  if (!recent.length) return {high:false,mult:1};
  var avg = recent.reduce(function(s,c){ return s+c.spreadMult; },0)/recent.length;
  return {
    high : avg > 1.8,   // spread >80% encima del promedio = evitar
    mult : parseFloat(avg.toFixed(2)),
    warn : avg > 1.4,
  };
}

// ════════════════════════════════════════════════════════════════
// CORRELACIONES MULTIACTIVO
// Bonus si otros assets confirman la misma dirección
// ════════════════════════════════════════════════════════════════
function _calcCorrBonus() {
  var n = candles.length;
  if (!n) return {G:0,R:0};
  var last = candles[n-1];
  if (!last.corr || !last.corr.length) return {G:0,R:0};
  var aligned = last.corr.filter(function(c){ return c.aligned; }).length;
  var total   = last.corr.length;
  var ratio   = total>0 ? aligned/total : 0;
  // Max 8 puntos de bonus si todos los assets apuntan igual
  var bonus = Math.round(ratio * 8);
  if (last.color==='G') return {G:bonus, R:0};
  return {G:0, R:bonus};
}

// ════════════════════════════════════════════════════════════════
// SESIÓN DE MERCADO — factor de fiabilidad
// ════════════════════════════════════════════════════════════════
function _calcSessionFactor() {
  var n = candles.length;
  var sess = n>0 && candles[n-1].session ? candles[n-1].session : null;
  if (!sess) {
    var h = new Date().getUTCHours();
    var t = h*60 + new Date().getUTCMinutes();
    if      (t>=480 && t<1020) sess = {name:'London',  overlap:t>=780&&t<1020, color:'#06b6d4'};
    else if (t>=780 && t<1320) sess = {name:'New York', overlap:t>=780&&t<1020, color:'#10b981'};
    else if (t>=0   && t<540)  sess = {name:'Tokyo',    overlap:false,           color:'#f59e0b'};
    else                        sess = {name:'Sydney',   overlap:false,           color:'#7c6fff'};
  }

  var mult = 1;
  if (sess.overlap) mult = 1.1;        // overlap = mejor liquidez
  if (sess.name==='Cerrado') mult=0.7; // fuera de sesión = menos fiable

  return {
    name       : sess.name,
    color      : sess.color,
    overlap    : sess.overlap,
    multiplier : mult,
    all        : sess.all || [sess.name],
  };
}

// ════════════════════════════════════════════════════════════════
// ACCURACY
// ════════════════════════════════════════════════════════════════
function _calcAccuracy() {
  if (!sessionLog.length) return null;
  var hits  = sessionLog.filter(function(e){ return e.hit; }).length;
  var total = sessionLog.length;
  var pct   = Math.round(hits/total*100);
  var hi    = sessionLog.filter(function(e){ return e.conf>=65; });
  var hiPct = hi.length ? Math.round(hi.filter(function(e){ return e.hit;}).length/hi.length*100) : null;
  var streak=0, lh=sessionLog[sessionLog.length-1]?sessionLog[sessionLog.length-1].hit:false;
  for (var i=sessionLog.length-1;i>=0;i--){
    if (sessionLog[i].hit===lh) streak++; else break;
  }
  // Deal accuracy
  var dealWins = dealLog.filter(function(d){ return d.win; }).length;
  var dealPct  = dealLog.length ? Math.round(dealWins/dealLog.length*100) : null;
  return { hits:hits, total:total, pct:pct, hiPct:hiPct,
           streak:streak, lastHit:lh, dealPct:dealPct, dealTotal:dealLog.length };
}

// ════════════════════════════════════════════════════════════════
// RESET
// ════════════════════════════════════════════════════════════════
function resetAll() {
  if (!confirm('¿Borrar historial y aprendizaje?')) return;
  candles=[]; priceHistory=[]; sessionLog=[]; dealLog=[];
  // Reconstruir aiMemory desde memoria permanente (no se borra)
  _rebuildAiMemory();
  _lastPred=null; window._pred=null; window._sentiment=null;
  window._tpsl=null; window._spreadFactor=null; window._session=null;
  render();
}
window.resetAll = resetAll;

function resetCandlesOnly() {
  candles=[]; priceHistory=[]; _lastPred=null;
  window._pred=null; window._sentiment=null;
  window._tpsl=null; window._spreadFactor=null;
  render();
}
window.resetCandlesOnly = resetCandlesOnly;

// ════════════════════════════════════════════════════════════════
// RENDER
// ════════════════════════════════════════════════════════════════
// Cache de último render para skip innecesarios
var _lastRenderHash = '';

function render() {
  // Hash rápido para detectar si algo cambió
  var n    = candles.length;
  var pred = window._pred;
  var hash = n + '|' + (pred?pred.dir+pred.conf:'') + '|' + (window._payoutPct||'');
  if (hash === _lastRenderHash) return; // nada cambió
  _lastRenderHash = hash;

  // Usar requestAnimationFrame — no bloquear el hilo principal
  requestAnimationFrame(function() {
    _renderSignal();
    _renderSentiment();
    _renderTPSL();
    _renderOHLC();
    _renderSpread();
    _renderSession();
    _renderCorrelations();
    _renderHistory();
    _renderAccuracy();
    _renderMemory();
    _renderPayout();
  });
}
window.render = render;

// renderLive() — solo actualiza el panel de live tick
// NO recalcula predicción, sentimiento ni historial
function renderLive() {
  if (_liveTick) {
    requestAnimationFrame(_renderLiveTick);
  }
}
window.renderLive = renderLive;

function $(id){ return document.getElementById(id); }
function _st(id,v){ var e=$(id); if(e) e.textContent=v; }
function _sw(id,p){ var e=$(id); if(e) e.style.width=Math.max(0,Math.min(100,p))+'%'; }

function _renderSignal() {
  var pred=window._pred, n=candles.length, card=$('signal-card');
  if (!card) return;
  if (n < CFG.patternLen) {
    card.className='signal-card wait';
    _st('sig-action','⏸ ESPERAR');
    _st('sig-reason',(CFG.patternLen-n)+' velas más');
    _st('sig-conf','–'); _sw('sig-fill-g',50); _sw('sig-fill-r',50);
    _st('sig-bar-g','50%'); _st('sig-bar-r','50%');
    return;
  }
  if (!pred) return;
  var isSig = pred.conf >= CFG.minConf;
  if (!isSig) {
    card.className='signal-card wait';
    _st('sig-action','⏸ ESPERAR');
    _st('sig-reason','Sin ventaja — conf '+pred.conf+'%');
  } else if (pred.dir==='G') {
    card.className='signal-card buy';
    _st('sig-action','▲ COMPRAR');
    _st('sig-reason',_buildReason(pred));
  } else {
    card.className='signal-card sell';
    _st('sig-action','▼ VENDER');
    _st('sig-reason',_buildReason(pred));
  }
  _st('sig-conf', pred.conf+'%');
  _sw('sig-fill-g', pred.probG); _sw('sig-fill-r', pred.probR);
  _st('sig-bar-g', pred.probG+'%'); _st('sig-bar-r', pred.probR+'%');
  // Badges
  var divTag=$('div-tag');
  if (divTag) divTag.style.display = pred.divergence?'inline-block':'none';
  var sprTag=$('spread-warn-tag');
  if (sprTag) sprTag.style.display = pred.spreadHigh?'inline-block':'none';
}

function _buildReason(pred) {
  var parts = [];
  var sent  = window._sentiment;
  if (sent) {
    // Conflicto micro vs macro = advertencia principal
    if (sent.micro && sent.micro.conflict) {
      var streak = sent.micro.streak;
      var col    = sent.micro.lastColor==='G' ? 'verde' : 'roja';
      parts.push('⚠ '+streak+'x'+col+' seguidas');
    } else if (sent.micro && sent.micro.streak >= 4) {
      parts.push('Racha '+sent.micro.streak+' '+(sent.micro.lastColor==='G'?'▲':'▼'));
    } else {
      parts.push((sent.dir==='G'?'Alcista':'Bajista')+' '+sent.bull+'/'+sent.bear);
    }
  }
  var seq = candles.slice(-CFG.patternLen).map(function(c){ return c.color; }).join('');
  var mem = aiMemory[seq];
  if (mem && mem.total>=3) parts.push('Patrón x'+mem.total);
  var lastC = candles.length ? candles[candles.length-1] : null;
  if (lastC && lastC.str >= 7.0) parts.push('F'+lastC.str.toFixed(1));
  var sess = window._session;
  if (sess && sess.overlap) parts.push('Overlap');
  if (_payoutPct && _payoutPct < 75) parts.push('Payout '+_payoutPct+'%');
  return parts.join(' · ') || 'Calculando…';
}

function _renderSentiment() {
  var s=window._sentiment; if(!s) return;
  var fill=$('sent-fill');
  if(fill){ fill.style.width=s.bull+'%'; fill.style.background=s.dir==='G'?'var(--green2)':'var(--red2)'; }
  _st('sent-score', (s.score>0?'+':'')+s.score);
  _st('sent-lbl', (s.dir==='G'?'▲ '+s.bull+'% alcista':'▼ '+s.bear+'% bajista'));
  var dot=$('sent-dot'); if(dot) dot.style.background=s.dir==='G'?'var(--green)':'var(--red)';
  _st('meta-sent', (s.dir==='G'?'▲':'▼')+' '+s.bull+'%'+(s.micro&&s.micro.conflict?' ⚠':''));
}

function _renderTPSL() {
  // Solo RR y breakeven — sin barras TP/SL
  var tpsl = _calcTPSL();
  window._tpsl = tpsl;
  var rr = $('tpsl-rr');
  if (!rr) return;
  if (!tpsl) { rr.textContent = '–'; return; }
  var txt = 'RR 1:' + tpsl.rrRatio;
  if (_breakEven) txt += ' · Min ' + _breakEven + '%';
  rr.textContent = txt;
  rr.style.color = tpsl.rrRatio >= 1.5 ? 'var(--green)' :
                   tpsl.rrRatio >= 1   ? 'var(--gold)'  : 'var(--red)';
}

function _renderOHLC() {
  var n=candles.length, box=$('ohlc-panel');
  if(!box||!n) return;
  var ck=candles[n-1];
  // Mostrar siempre si hay al menos color y str
  // Update accordion meta header
  var metaOhlc = $('meta-ohlc');
  if (metaOhlc && ck.str) metaOhlc.textContent = 'F'+ck.str.toFixed(1) + (ck.ticks?' · '+ck.ticks+'t':'');
  if(ck.high===null) {
    // Vela sin datos OHLC reales (manual o historial) — mostrar solo fuerza
    _st('ohlc-h-val','–'); _st('ohlc-l-val','–');
    _st('ohlc-ticks','–'); _st('ohlc-speed','–');
    _st('ohlc-body', ck.bodyRatio!==null ? Math.round(ck.bodyRatio*100)+'%' : '–');
    _st('str-val', ck.str ? ck.str.toFixed(1) : '–');
    return;
  }
  var range=ck.range||1;
  var isG=ck.color==='G';
  var body=$('cv-body');
  if(body){
    var bh=Math.round((ck.bodyRatio||.5)*34);
    var bt=Math.round(((1-(ck.bodyRatio||.5))/2)*34);
    body.style.cssText='position:absolute;left:0;width:10px;border-radius:2px;top:'+bt+'px;height:'+bh+'px;background:'+(isG?'var(--green2)':'var(--red2)')+';';
  }
  var allPx=priceHistory.slice(-20).filter(Boolean);
  var maxPx=allPx.length?Math.max.apply(null,allPx):ck.high;
  var minPx=allPx.length?Math.min.apply(null,allPx):ck.low;
  var span=maxPx-minPx||1;
  _sw('ohlc-h-bar',Math.round((ck.high-minPx)/span*100));
  _sw('ohlc-l-bar',Math.round((ck.low-minPx)/span*100));
  _st('ohlc-h-val',ck.high.toFixed(5));
  _st('ohlc-l-val',ck.low.toFixed(5));
  _st('ohlc-ticks', ck.ticks!==null?ck.ticks+'t':'–');
  _st('ohlc-speed', ck.tickSpeed!==null?ck.tickSpeed.toFixed(1)+'/s':'–');
  _st('ohlc-body',  Math.round((ck.bodyRatio||0)*100)+'%');
  var wt=$('ohlc-wick-tag');
  if(wt) wt.style.display=(ck.wickRatio||0)>0.6?'block':'none';

  // Desglose de fuerza continua
  var bd=ck.strBreakdown;
  if(bd) {
    var setBar=function(id,val,max){ var e=$(id); if(e) e.style.width=Math.round(Math.min(100,val/max*100))+'%'; };
    setBar('sf-body',  bd.body,  3.5);
    setBar('sf-ticks', bd.ticks, 2.5);
    setBar('sf-speed', bd.speed, 2.0);
    setBar('sf-wick',  Math.max(0,bd.wick), 1.2);
    setBar('sf-spread',bd.spread,0.8);
    _st('str-val', ck.str.toFixed(1));
  } else if (ck.str) {
    // Manual o historial — mostrar solo total
    _st('str-val', ck.str.toFixed(1));
  }
}

function _renderSpread() {
  var sf=window._spreadFactor;
  if(!sf||sf.mult<=1) return;
  var row=$('spread-row'); if(row) row.style.display='flex';
  var bar=$('spread-bar'); if(bar) bar.style.width=Math.min(100,Math.round((sf.mult-1)*50))+'%';
  var el=$('spread-mult');
  if(el){ el.textContent=sf.mult+'×'; el.style.color=sf.high?'var(--red)':sf.warn?'var(--gold)':'var(--muted)'; }
  var tag=$('spread-tag');
  if(tag){ tag.textContent=sf.high?'Alto':sf.warn?'Elev.':'Normal'; tag.style.color=sf.high?'var(--red)':sf.warn?'var(--gold)':'var(--dim)'; }
  var sess=$('sess-name'); var sn=sess?sess.textContent:'–';
  _st('meta-sess', sn+(sf.mult>1?' · '+sf.mult+'×':''));
}

function _renderSession() {
  var s = window._session;
  if (!s && typeof _calcSessionFactor === 'function') { s=_calcSessionFactor(); window._session=s; }
  if (!s) return;
  var dot=$('sess-dot'); if(dot) dot.style.background=s.color;
  _st('sess-name', s.name+(s.overlap?' · Overlap':''));
  var badge=$('sess-overlap'); if(badge) badge.style.display=s.overlap?'inline-block':'none';
  _st('meta-sess', s.name+(s.overlap?' · Overlap':''));
}

function _renderCorrelations() {
  var n=candles.length, box=$('corr-panel');
  if(!box||!n) return;
  var ck=candles[n-1];
  if(!ck.corr||!ck.corr.length){ box.innerHTML='<span style="font-family:var(--mono);font-size:.42em;color:var(--dim)">Sin datos</span>'; return; }
  var aligned=ck.corr.filter(function(x){return x.aligned;}).length;
  box.innerHTML=ck.corr.slice(0,5).map(function(x){
    return '<div class="corr-chip '+(x.aligned?'ag':'ar')+'">'+x.asset+(x.color==='G'?' ▲':' ▼')+'</div>';
  }).join('');
  _st('meta-corr', ck.corr.length+' activos · '+aligned+' alin.');
}

var _lastHistLen = -1;
function _renderHistory() {
  var strip=$('candle-strip'), cnt=$('candle-count');
  if(!strip) return;
  var n = candles.length;
  if(cnt) cnt.textContent = n;
  if (n === _lastHistLen) return; // no cambió
  _lastHistLen = n;
  var show = candles.slice(-80);
  strip.innerHTML = show.map(function(ck, i) {
    var last = i === show.length-1;
    return '<div class="cv '+ck.color.toLowerCase()+(last?' last':'')+'"></div>';
  }).join('');
}

var _lastAccHash = '';
function _renderAccuracy() {
  var box=$('acc-box');
  if(!box) return;
  var acc = _calcAccuracy();
  // Cache — solo actualizar si cambió
  var accHash = acc ? acc.hits+'|'+acc.total+'|'+acc.streak : 'null';
  if (accHash === _lastAccHash) return;
  _lastAccHash = accHash;
  if(!acc) {
    var hBadge = candles.some(function(c){return c.fromHistory;}) ?
      ' <span style="font-size:.42em;padding:1px 5px;border-radius:6px;background:rgba(24,255,255,.08);border:1px solid rgba(24,255,255,.2);color:var(--cyan);">+hist</span>' : '';
    box.innerHTML='<span class="acc-empty">Sin datos</span>'+hBadge; return;
  }
  var col=acc.pct>=65?'var(--green)':acc.pct>=55?'var(--gold)':'var(--red)';
  box.innerHTML=
    '<div class="acc-main" style="color:'+col+'">'+acc.pct+'%</div>'+
    '<div class="acc-sub">'+acc.hits+'/'+acc.total+' · '+(acc.lastHit?'🔥':'❄')+acc.streak+'</div>'+
    (acc.hiPct!==null?'<div class="acc-hi">+65%: '+acc.hiPct+'%</div>':'')+
    (acc.dealTotal?'<div class="acc-hi">Deals: '+acc.dealPct+'% ('+acc.dealTotal+')</div>':'');
}

var _memRenderCount = 0;
function _renderMemory() {
  _memRenderCount++;
  if (_memRenderCount % 10 !== 1) return; // solo cada 10 renders
  var nMem  = Object.keys(memoryFull).length;
  var nRAM  = Object.keys(aiMemory).length;
  var bestH = _getBestHour();
  var bestA = _getBestAsset();

  // Panel principal
  _st('mem-count', nMem + ' patrones 💾');

  // Panel extendido si existe
  var ext = document.getElementById('mem-detail');
  if (!ext) return;
  var lines = [];
  if (globalStats.totalPred > 0) {
    var gPct = Math.round(globalStats.totalHits/globalStats.totalPred*100);
    lines.push('Global: '+gPct+'% ('+globalStats.totalPred+' pred)');
  }
  if (bestH) lines.push('Mejor hora: '+bestH.hour+':00 UTC '+bestH.pct+'%');
  if (bestA) lines.push('Mejor activo: '+bestA.asset+' '+bestA.pct+'%');
  if (Object.keys(hourlyAcc).length > 0) {
    var curH = new Date().getUTCHours();
    var thisH = hourlyAcc[curH];
    if (thisH && thisH.total >= 3) {
      var hPct = Math.round(thisH.hits/thisH.total*100);
      lines.push('Esta hora: '+hPct+'% ('+thisH.total+')');
    }
  }
  ext.textContent = lines.join(' · ');
}

// ════════════════════════════════════════════════════════════════
// BRIDGE — recepción directa via background.js → executeScript
// ════════════════════════════════════════════════════════════════
// INIT HISTORY — inicializar IA con velas históricas de PO
// ════════════════════════════════════════════════════════════════
function initHistory(historicCandles) {
  if (!Array.isArray(historicCandles) || historicCandles.length < 5) return;
  if (candles.length > 10) { console.log('[CMD·AI] Ya hay velas — historial ignorado'); return; }
  historicCandles.forEach(function(hc) {
    candles.push({
      color:hc.color, str:hc.str||5.0, ts:hc.ts?hc.ts*1000:Date.now(),
      open:hc.open||null, high:hc.high||null, low:hc.low||null, close:hc.close||null,
      bodyRatio:hc.bodyRatio||null, wickRatio:hc.wickRatio||null,
      wickTop:null, wickBot:null, ticks:null, tickSpeed:null,
      spread:null, spreadMult:null, corr:null, session:null, fromHistory:true,
    });
    if (hc.close) priceHistory.push(hc.close);
    _learnPattern();
  });
  _predict();
  _lastRenderHash = ''; // forzar render completo
  render();
}
window.initHistory = initHistory;

// ════════════════════════════════════════════════════════════════
// META — balance, opciones abiertas
// ════════════════════════════════════════════════════════════════
var _userBalance=null, _openOptionsCount=0, _openBuys=0, _openSells=0;

function receiveMeta(data) {
  if (!data) return;
  if (data.type==='balance') {
    _userBalance = data.value;
    // Verificar stop loss por balance inmediatamente al recibir nuevo balance
    if (_slConfig.mode === 'balance' && !_slState.triggered) {
      _checkBalanceLimit();
    }
  }
  if (data.type==='open_options') {
    _openOptionsCount=data.value||0; _openBuys=data.buys||0; _openSells=data.sells||0;
    var box=$('open-options-panel'); if(!box) return;
    box.style.display=_openOptionsCount?'flex':'none';
    var lbl=$('open-options-lbl'); if(lbl) lbl.textContent=_openOptionsCount+' abiertas';
    var b=$('open-buys'); if(b) b.textContent='▲ '+_openBuys;
    var s=$('open-sells'); if(s) s.textContent='▼ '+_openSells;
  }
  if (data.type==='payout') {
    _payoutPct = data.value;
    // Breakeven: % mínimo de aciertos para ser rentable
    // Con payout P%: necesitas ganar > 100/(100+P) de las veces
    _breakEven = parseFloat((100 / (100 + data.value)).toFixed(1));
    // Ajustar minConf: exigir conf mayor cuando el payout es bajo
    CFG.minConf = Math.max(50, Math.round(_breakEven * 100) + 3);
    _renderPayout();
  }
}
window.receiveMeta = receiveMeta;

// ════════════════════════════════════════════════════════════════
// LIVE TICK — vela en formación
// ════════════════════════════════════════════════════════════════
var _liveTick = null; // estado actual de la vela en formación

function receiveLiveTick(lt) {
  if (!lt) return;
  _liveTick = lt;
  requestAnimationFrame(_renderLiveTick); // no bloquear
}
window.receiveLiveTick = receiveLiveTick;

function _renderLiveTick() {
  var lt  = _liveTick;
  var box = $('live-panel');
  if (!box || !lt) return;
  box.style.display = 'block';

  var pred = window._pred;
  var isG  = lt.color === 'G';

  // Barra de progreso de la vela
  var progBar = $('live-progress-fill');
  if (progBar) {
    progBar.style.width = Math.round(lt.progress * 100) + '%';
    progBar.style.background = isG ? 'var(--green2)' : 'var(--red2)';
  }

  // Tiempo restante
  var timeEl = $('live-remaining');
  if (timeEl) timeEl.textContent = lt.remaining + 's';

  // Cuerpo de la vela en vivo
  var body = $('live-cv-body');
  if (body) {
    var bH  = Math.max(4, Math.round(lt.bodyRatio * 30));
    var bT  = Math.round(((1 - lt.bodyRatio) / 2) * 30);
    body.style.cssText = 'position:absolute;left:0;width:9px;border-radius:2px;' +
      'top:' + bT + 'px;height:' + bH + 'px;' +
      'background:' + (isG ? 'var(--green2)' : 'var(--red2)') + ';' +
      'transition:all .3s;';
  }

  // Fuerza parcial
  _st('live-str', lt.strPartial.toFixed(1));
  var strFill = $('live-str-fill');
  if (strFill) {
    strFill.style.width = Math.round(lt.strPartial / 10 * 100) + '%';
    strFill.style.background = lt.strPartial >= 7 ? 'var(--green)' :
                               lt.strPartial >= 5 ? 'var(--gold)' : 'var(--red)';
  }

  // Velocidad / aceleración
  var accelEl = $('live-accel');
  if (accelEl) {
    var accelTxt = lt.accel.toFixed(1) + 'x';
    accelEl.textContent = accelTxt;
    accelEl.style.color = lt.accel >= 1.5 ? 'var(--gold)' :
                          lt.accel >= 0.8 ? 'var(--muted)' : 'var(--dim)';
  }

  // Señal de confirmación o alerta
  var confirmEl = $('live-confirm');
  if (!confirmEl || !pred) return;

  var predBuy  = pred.dir === 'G';
  var liveConf = _calcLiveConfirmation(lt, pred);

  confirmEl.textContent   = liveConf.text;
  confirmEl.style.color   = liveConf.color;
  confirmEl.style.background  = liveConf.bg;
  confirmEl.style.borderColor = liveConf.border;

  // Borde dinámico del panel según estado
  var pan = box; // box = live-panel
  pan.className = 'lc-' + liveConf.state;  // lc-confirm, lc-weak, lc-warning, lc-cancel, lc-contradict

  // Actualizar body-pct
  _st('live-body-pct', lt.bodyRatio !== undefined ? Math.round(lt.bodyRatio*100)+'%' : '–');
}

// Lógica de confirmación: ¿la vela en formación confirma la predicción?
function _calcLiveConfirmation(lt, pred) {
  var predBuy = pred.dir === 'G';
  var liveG   = lt.color === 'G';

  // Solo tiene sentido después del 15% de la vela
  if (lt.progress < 0.15) {
    return { text:'Formando…', color:'var(--dim)', bg:'rgba(255,255,255,.04)', border:'var(--line2)', state:'' };
  }

  // ── CONFIRMA: vela va en la misma dirección que la predicción
  if (predBuy && liveG) {
    if (lt.accel >= 1.3 && lt.bodyRatio >= 0.5)
      return { text:'✓ CONFIRMA — Entrar', color:'var(--green)', bg:'rgba(0,230,118,.08)', border:'rgba(0,230,118,.25)', state:'confirm' };
    return { text:'✓ Confirma (débil)', color:'var(--green2)', bg:'rgba(0,200,83,.06)', border:'rgba(0,200,83,.18)', state:'weak' };
  }
  if (!predBuy && !liveG) {
    if (lt.accel >= 1.3 && lt.bodyRatio >= 0.5)
      return { text:'✓ CONFIRMA — Entrar', color:'var(--red)', bg:'rgba(255,23,68,.08)', border:'rgba(255,23,68,.25)' };
    return { text:'✓ Confirma (débil)', color:'var(--red2)', bg:'rgba(213,0,0,.06)', border:'rgba(213,0,0,.18)' };
  }

  // ── RECHAZO TEMPRANO: mecha larga en contra antes del 40%
  if (lt.progress < 0.40) {
    if (predBuy && lt.rejectTop)
      return { text:'⚠ Rechazo arriba — esperar', color:'var(--gold)', bg:'rgba(255,196,0,.07)', border:'rgba(255,196,0,.2)', state:'warning' };
    if (!predBuy && lt.rejectBot)
      return { text:'⚠ Rechazo abajo — esperar', color:'var(--gold)', bg:'rgba(255,196,0,.07)', border:'rgba(255,196,0,.2)', state:'warning' };
  }

  // ── CONTRADICE: vela va en dirección opuesta a la predicción
  if (predBuy && !liveG) {
    if (lt.bodyRatio >= 0.6 || lt.accel >= 1.5)
      return { text:'✗ CANCELAR — baja fuerte', color:'var(--red)', bg:'rgba(255,23,68,.1)', border:'rgba(255,23,68,.3)', state:'cancel' };
    return { text:'✗ Contradice — precaución', color:'var(--red2)', bg:'rgba(213,0,0,.07)', border:'rgba(213,0,0,.2)', state:'contradict' };
  }
  if (!predBuy && liveG) {
    if (lt.bodyRatio >= 0.6 || lt.accel >= 1.5)
      return { text:'✗ CANCELAR — sube fuerte', color:'var(--red)', bg:'rgba(255,23,68,.1)', border:'rgba(255,23,68,.3)', state:'cancel' };
    return { text:'✗ Contradice — precaución', color:'var(--red2)', bg:'rgba(213,0,0,.07)', border:'rgba(213,0,0,.2)' };
  }

  return { text:'Observando…', color:'var(--dim)', bg:'rgba(255,255,255,.04)', border:'var(--line2)', state:'' };
}

function _renderPayout() {
  var box = $('payout-panel');
  if (!box) return;
  if (!_payoutPct) { box.style.display='flex'; _st('payout-val','–'); return; }
  box.style.display='flex';
  var col = _payoutPct>=85?'var(--green)':_payoutPct>=75?'var(--gold)':'var(--red)';
  var valEl=$('payout-val');
  if(valEl){ valEl.textContent=_payoutPct+'%'; valEl.style.color=col; }
  var beEl=$('breakeven-val');
  if(beEl) beEl.textContent='Min '+_breakEven+'%';
  var barEl=$('payout-bar');
  if(barEl){
    var pct=Math.max(5,Math.min(100,Math.round((_payoutPct-50)/48*100)));
    barEl.style.width=pct+'%';
    barEl.style.background=_payoutPct>=85?'var(--green2)':_payoutPct>=75?'var(--gold)':'var(--red2)';
  }
  var tagEl=$('payout-tag');
  if(tagEl){
    tagEl.textContent=_payoutPct>=85?'Bueno':_payoutPct>=75?'Normal':'Bajo';
    tagEl.style.color=col;
  }
  // Meta en cabecera
  var metaPay = 'Payout ' + _payoutPct + '%';
  if (_userBalance) metaPay += ' · $' + parseFloat(_userBalance).toFixed(0);
  _st('meta-pay', metaPay);
}

// background.js llama quickAddCandle() directamente en este contexto
// No se usa localStorage — flujo limpio y sin dependencias
// ════════════════════════════════════════════════════════════════
// ════════════════════════════════════════════════════════════════
// STOP LOSS AUTOMÁTICO
// ════════════════════════════════════════════════════════════════
var _slConfig = {
  mode       : 'none',    // 'none' | 'losses' | 'balance'
  maxLosses  : 3,         // pérdidas consecutivas máx
  minBalance : 0,         // balance mínimo en $
};
var _slState = {
  triggered   : false,
  consecutive : 0,        // pérdidas seguidas en esta sesión
  sessionStart: null,     // balance al inicio de sesión
};
// Cargar config guardada
try {
  var _slSaved = JSON.parse(localStorage.getItem('cmdai_sl')||'{}');
  if (_slSaved.mode)       _slConfig.mode       = _slSaved.mode;
  if (_slSaved.maxLosses)  _slConfig.maxLosses  = _slSaved.maxLosses;
  if (_slSaved.minBalance) _slConfig.minBalance = _slSaved.minBalance;
} catch(e) {}

function _saveSlConfig() {
  try { localStorage.setItem('cmdai_sl', JSON.stringify(_slConfig)); } catch(e) {}
}

// Verificación de balance — corre independientemente cada vez que llega balance
function _checkBalanceLimit() {
  if (_slConfig.mode !== 'balance') return;
  if (_slState.triggered) return;
  if (_userBalance === null || _slConfig.minBalance <= 0) return;

  if (_userBalance <= _slConfig.minBalance) {
    _slState.triggered = true;
    _triggerStopLoss('Balance $' + _userBalance.toFixed(2) + ' ≤ límite $' + _slConfig.minBalance);
  }
}

function _checkStopLoss(hit) {
  if (_slConfig.mode === 'none' || _slState.triggered) return;

  if (!hit) {
    _slState.consecutive++;
  } else {
    _slState.consecutive = 0;
  }

  // Verificar pérdidas consecutivas
  if (_slConfig.mode === 'losses' && _slState.consecutive >= _slConfig.maxLosses) {
    _slState.triggered = true;
    _triggerStopLoss(_slState.consecutive + ' pérdidas seguidas');
    return;
  }

  // Verificar balance (también aquí por si no llegó evento de balance)
  _checkBalanceLimit();
}

// Verificar balance periódicamente — cada 10s como seguridad adicional
setInterval(function() {
  if (_slConfig.mode === 'balance' && !_slState.triggered && _autoMode) {
    _checkBalanceLimit();
  }
}, 10000);

function _triggerStopLoss(reason) {
  // Desconectar el bridge
  if (window._autoMode) {
    window.toggleAutoMode(); // apaga AUTO
  }
  window._bridgeEnabled = false;

  // Mostrar alerta en el index
  _showStopLossAlert(reason);

  // Notificar al popup via meta
  console.log('[CMD·AI] STOP LOSS ACTIVADO —', reason);
}

function _showStopLossAlert(reason) {
  var existing = document.getElementById('sl-alert');
  if (existing) existing.remove();

  var div = document.createElement('div');
  div.id = 'sl-alert';
  div.style.cssText = [
    'position:fixed;top:50px;left:50%;transform:translateX(-50%)',
    'z-index:9999;background:rgba(40,0,8,.97)',
    'border:1px solid rgba(255,23,68,.4)',
    'border-radius:10px;padding:14px 18px;max-width:280px;width:90%',
    'font-family:var(--mono);text-align:center',
  ].join(';');

  div.innerHTML =
    '<div style="color:#ff1744;font-size:.7em;font-weight:700;letter-spacing:.1em;margin-bottom:6px">⛔ STOP LOSS ACTIVADO</div>' +
    '<div style="color:rgba(255,100,100,.7);font-size:.52em;margin-bottom:10px">' + reason + '</div>' +
    '<div style="color:rgba(255,255,255,.3);font-size:.46em;margin-bottom:12px">Bridge desconectado. Revisa tu estrategia antes de continuar.</div>' +
    '<button onclick="window._resetStopLoss()" style="font-family:var(--mono);font-size:.52em;padding:5px 14px;border-radius:8px;border:1px solid rgba(255,23,68,.3);background:rgba(255,23,68,.08);color:#ff5252;cursor:pointer">Reactivar manualmente</button>';

  document.body.appendChild(div);
}

window._resetStopLoss = function() {
  _slState.triggered   = false;
  _slState.consecutive = 0;
  var alert = document.getElementById('sl-alert');
  if (alert) alert.remove();
};

// Exponer config para el popup
window._slConfig  = _slConfig;
window._slState   = _slState;
window._saveSlConfig = _saveSlConfig;

// ════════════════════════════════════════════════════════════════
// ALERTA DE MERCADO AMBIVALENTE
// ════════════════════════════════════════════════════════════════
var _ambivDismissed = false;
try { _ambivDismissed = localStorage.getItem('cmdai_ambiv_dismiss') === '1'; } catch(e) {}

function _checkAmbivalentMarket() {
  if (_ambivDismissed) return;
  var n = sessionLog.length;
  if (n < 20) return; // necesita historial suficiente

  // Accuracy de las últimas 20 predicciones
  var last20   = sessionLog.slice(-20);
  var hits20   = last20.filter(function(e){ return e.hit; }).length;
  var acc20    = hits20 / 20;

  // Si accuracy < 45% = mercado muy ambivalente
  if (acc20 >= 0.45) return;

  // Calcular mejor hora según memoria permanente
  var bestH = _getBestHour();
  var curH  = new Date().getUTCHours();

  // No mostrar si ya está visible
  if (document.getElementById('ambiv-alert')) return;

  var msg = 'Últimas 20 predicciones: ' + Math.round(acc20*100) + '% acierto';
  var suggestion = '';
  if (bestH && bestH.hour !== curH && bestH.pct > 55) {
    suggestion = 'Mejor hora según tu historial: ' + bestH.hour + ':00 UTC (' + bestH.pct + '% acierto)';
  } else {
    suggestion = 'Considera pausar hasta que el mercado muestre más dirección.';
  }

  _showAmbivalentAlert(msg, suggestion);
}

function _showAmbivalentAlert(msg, suggestion) {
  var div = document.createElement('div');
  div.id  = 'ambiv-alert';
  div.style.cssText = [
    'position:fixed;top:50px;left:50%;transform:translateX(-50%)',
    'z-index:9998;background:rgba(30,20,0,.97)',
    'border:1px solid rgba(255,196,0,.3)',
    'border-radius:10px;padding:13px 16px;max-width:280px;width:90%',
    'font-family:var(--mono);text-align:center',
  ].join(';');

  div.innerHTML =
    '<div style="color:#ffc400;font-size:.68em;font-weight:700;letter-spacing:.08em;margin-bottom:5px">⚠ MERCADO AMBIVALENTE</div>' +
    '<div style="color:rgba(255,196,0,.65);font-size:.5em;margin-bottom:6px">' + msg + '</div>' +
    '<div style="color:rgba(255,220,100,.5);font-size:.48em;margin-bottom:11px">' + suggestion + '</div>' +
    '<div style="display:flex;gap:8px;justify-content:center">' +
      '<button onclick="window._dismissAmbiv(false)" style="font-family:var(--mono);font-size:.5em;padding:4px 11px;border-radius:7px;border:1px solid rgba(255,196,0,.25);background:rgba(255,196,0,.07);color:#ffc400;cursor:pointer">Entendido</button>' +
      '<button onclick="window._dismissAmbiv(true)" style="font-family:var(--mono);font-size:.5em;padding:4px 11px;border-radius:7px;border:1px solid rgba(255,255,255,.1);background:transparent;color:rgba(255,255,255,.3);cursor:pointer">No mostrar más</button>' +
    '</div>';

  document.body.appendChild(div);
}

window._dismissAmbiv = function(permanent) {
  if (permanent) {
    _ambivDismissed = true;
    try { localStorage.setItem('cmdai_ambiv_dismiss', '1'); } catch(e) {}
  }
  var el = document.getElementById('ambiv-alert');
  if (el) el.remove();
};

var _autoMode = false;
var _lastCandleTs = 0;

function _updateBridgeDot(state) {
  var d=$('bridge-dot'), l=$('bridge-label');
  if(!d) return;
  if(state==='on')   { d.className='on';   if(l) l.textContent='LIVE';    }
  else if(state==='warn'){ d.className='warn'; if(l) l.textContent='…';   }
  else               { d.className='';     if(l) l.textContent='OFFLINE'; }
}

// quickAddCandle ya es window.quickAddCandle — background.js la llama directo
// Aquí solo envolvemos para actualizar el dot del bridge
var _origQuickAdd = window.quickAddCandle;
window.quickAddCandle = function(color, strength, ohlc, deal) {
  _lastCandleTs = Date.now();
  _updateBridgeDot('on');
  _origQuickAdd(color, strength, ohlc, deal);
};

window.toggleAutoMode = function() {
  _autoMode = !_autoMode;
  window._bridgeEnabled = _autoMode;
  // Support both possible IDs
  var btn = document.getElementById('auto-btn-el') || document.getElementById('auto-btn');
  if(btn){ btn.textContent=_autoMode?'🟢 AUTO':'⚫ AUTO'; btn.className=_autoMode?'ctrl-btn on':'ctrl-btn'; }
  if(!_autoMode) _updateBridgeDot('off');
};
// _bridgeEnabled = false por defecto — bridge no inserta hasta que el usuario active
window._bridgeEnabled = false;

// Dot status — verifica cuándo fue la última vela recibida
setInterval(function() {
  var age = _lastCandleTs ? Date.now()-_lastCandleTs : Infinity;
  if      (age < 15000)  _updateBridgeDot('on');
  else if (age < 90000)  _updateBridgeDot('warn');
  else                   _updateBridgeDot('off');
}, 3000);

// ── localStorage polling fallback (por si background.js executeScript falla) ──
var _extLastTs = 0;
setInterval(function() {
  if (!_autoMode) return;
  try {
    var ts = parseInt(localStorage.getItem('cmd-candle-ts')||'0');
    if (ts <= _extLastTs) return;
    _extLastTs = ts;
    var raw = localStorage.getItem('cmd-candle');
    if (!raw) return;
    var d = JSON.parse(raw);
    if (!d.color || Date.now()-d.timestamp>8000) return;
    quickAddCandle(d.color, d.strength||5.0, d.ohlc||null, d.deal||null);
  } catch(e) {}
}, 1000);

console.log('[CMD·AI] Engine v2.0 listo');
