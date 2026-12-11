(function () {
  'use strict';

  var F = window.Feeder;
  var $app = document.getElementById('app');
  var $toast = document.getElementById('toast');

  /* ---------- storage ---------- */
  var store = {
    get: function (k, d) {
      try { var v = localStorage.getItem('pf.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; }
    },
    set: function (k, v) { try { localStorage.setItem('pf.' + k, JSON.stringify(v)); } catch (e) {} }
  };

  /* ---------- state ---------- */
  var now0 = new Date();
  var S = {
    tab: 'home',
    conn: 'idle',          // idle | connecting | reconnecting | connected
    connInfo: '',
    connName: '',
    target: null,          // {address, name} the user asked for
    info: { btOn: true, scanPerm: true, connectPerm: true, locationOn: true, sdk: 0 },
    needLocation: false,
    devices: [],
    scanning: false,
    scannedOnce: false,
    showAll: false,
    mode: 'paired',        // paired | scan
    selected: null,
    last: store.get('last', null),
    portion: F.clampSec(store.get('portion', 2)),
    schedules: store.get('schedules', []),
    sentSig: store.get('sentSig', null),
    deviceCount: null,
    feederOk: null,        // null unknown, true answered, false silent
    month: { y: now0.getFullYear(), m: now0.getMonth() },
    day: F.ymd(now0),
    sheet: null,
    sending: null,         // progress text while sending schedules
    feeding: null,         // {ms, start, started}
    log: [],
    showRaw: false,
    logOpen: false
  };

  /* ---------- helpers ---------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var toastTimer = null;
  function toast(msg, ms) {
    $toast.textContent = msg;
    $toast.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { $toast.classList.remove('on'); }, ms || 2800);
  }

  function nowHM() { return F.hm(new Date()); }

  function log(msg, raw) {
    S.log.unshift({ t: nowHM(), msg: msg, raw: !!raw });
    if (S.log.length > 80) S.log.length = 80;
  }

  function saveSchedules() { store.set('schedules', S.schedules); }

  function pruneOld() {
    var cut = new Date();
    cut.setDate(cut.getDate() - 1);
    var key = F.ymd(cut);
    var n = S.schedules.length;
    S.schedules = S.schedules.filter(function (x) { return x.date >= key; });
    if (S.schedules.length !== n) saveSchedules();
  }

  function futureCount() { return F.futureOnly(S.schedules, new Date()).length; }

  /* ---------- icons ---------- */
  function ic(p, size, sw) {
    return '<svg width="' + (size || 22) + '" height="' + (size || 22) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="' + (sw || 2) + '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  }
  var P = {
    home: '<path d="M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    cal: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    bt: '<path d="M7 7l10 10-5 5V2l5 5L7 17"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    right: '<path d="M9 6l6 6-6 6"/>',
    left: '<path d="M15 6l-6 6 6 6"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/>'
  };
  function paw(size, color, op) {
    return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 24 24" fill="' + color + '" fill-opacity="' + (op == null ? 1 : op) + '" aria-hidden="true"><ellipse cx="5.8" cy="10.4" rx="2.1" ry="2.7"/><ellipse cx="9.9" cy="5.9" rx="2.1" ry="2.8"/><ellipse cx="14.5" cy="5.9" rx="2.1" ry="2.8"/><ellipse cx="18.6" cy="10.4" rx="2.1" ry="2.7"/><path d="M12.2 11c-2.8 0-5.7 3.4-5.7 6 0 2 1.7 2.7 3.4 2.3.9-.2 1.5-.4 2.3-.4s1.4.2 2.3.4c1.7.4 3.4-.3 3.4-2.3 0-2.6-2.9-6-5.7-6z"/></svg>';
  }
  function bowl(w) {
    var h = Math.round(w * 130 / 220);
    return '<svg width="' + w + '" height="' + h + '" viewBox="0 0 220 130" aria-hidden="true"><ellipse cx="110" cy="119" rx="84" ry="8" fill="#DCCDF5"/><path d="M28 62h164c0 36-32 58-82 58S28 98 28 62z" fill="#B79CED"/><ellipse cx="110" cy="62" rx="82" ry="15" fill="#9B7EDE"/><ellipse cx="110" cy="63" rx="70" ry="10" fill="#E9DFFB"/><g fill="#6A4BB5"><circle cx="76" cy="58" r="7"/><circle cx="98" cy="53" r="7.5"/><circle cx="122" cy="54" r="7.5"/><circle cx="146" cy="58" r="7"/><circle cx="88" cy="46" r="7"/><circle cx="111" cy="42" r="7.5"/><circle cx="134" cy="46" r="7"/></g><g transform="translate(97 80)">' + paw(26, '#ffffff', 0.92) + '</g></svg>';
  }
  function bars(n) {
    var out = '';
    for (var h = 1; h <= 4; h++) {
      var x = [2, 8, 14, 20][h - 1];
      out += '<rect x="' + x + '" y="' + (20 - h * 4) + '" width="4" height="' + (h * 4) + '" rx="1.5" fill="' + (h <= n ? '#7C5CCB' : '#D9CEF0') + '"/>';
    }
    return '<svg width="26" height="20" viewBox="0 0 26 20" aria-hidden="true">' + out + '</svg>';
  }

  /* ======================================================
     Transport: real Android bridge, or a demo feeder in a browser
     ====================================================== */
  var H = {};   // handlers, filled below, called by the transport

  var NativeTR = {
    isNative: true,
    info: function () { try { return JSON.parse(window.Android.getInfo()); } catch (e) { return null; } },
    requestPerms: function () { window.Android.requestPermissions(); },
    enableBt: function () { window.Android.enableBluetooth(); },
    openLocation: function () { window.Android.openLocationSettings(); },
    openAppSettings: function () { window.Android.openAppSettings(); },
    scan: function () { window.Android.startScan(); },
    paired: function () { try { return JSON.parse(window.Android.getPaired()) || []; } catch (e) { return []; } },
    btSettings: function () { window.Android.openBluetoothSettings(); },
    stopScan: function () { window.Android.stopScan(); },
    connect: function (a, n) { window.Android.connect(a, n || ''); },
    disconnect: function () { window.Android.disconnect(); },
    write: function (t) { try { return !!window.Android.write(t); } catch (e) { return false; } }
  };

  var DemoTR = (function () {
    var q = location.search || '';
    var mode = /demo=silent/.test(q) ? 'silent' : (/demo=fail/.test(q) ? 'fail' : 'ok');
    var devs = [
      { address: '3C:A3:08:5E:19:42', name: 'HMSoft', rssi: -52 },
      { address: '50:65:83:1B:C0:7A', name: 'AT-09', rssi: -66 },
      { address: 'A4:CF:12:90:2D:E8', name: 'CC41-A', rssi: -78 },
      { address: 'B8:27:EB:44:0F:31', name: 'JDY-08', rssi: -88 },
      { address: '11:22:33:44:55:66', name: '', rssi: -91 }
    ];
    var linked = false, timeSet = false, count = 0, busy = false, inbuf = '', failsLeft = 2, token = 0;
    var native = function () { return window.__native; };

    function reply(text) {
      var s = text + '\r\n', i = 0;
      (function next() {
        if (!linked || i >= s.length) return;
        native().onData(s.slice(i, i + 7));
        i += 7;
        setTimeout(next, 10);
      })();
    }

    function handle(line) {
      if (mode === 'silent') return;
      var c = line.charAt(0);
      if (c === 'T') { timeSet = true; reply('OK TIME'); }
      else if (c === 'A') { if (count >= 10) reply('ERR FULL'); else { reply('OK ADD ' + count); count++; } }
      else if (c === 'C') { count = 0; reply('OK CLEAR'); }
      else if (c === 'L') { reply('OK LIST ' + count); }
      else if (c === 'F') {
        var ms = parseInt(line.split(',')[1], 10) || 0;
        reply('OK FEED');
        busy = true;
        setTimeout(function () { busy = false; reply('DONE'); }, ms + 600);
      }
    }

    return {
      isNative: false,
      info: function () { return { btOn: true, scanPerm: true, connectPerm: true, locationOn: true, sdk: 34, demo: true }; },
      requestPerms: function () { native().onPerm('1'); },
      enableBt: function () { native().onBt('1'); },
      openLocation: function () {}, openAppSettings: function () {},
      scan: function () {
        native().onScan('1');
        setTimeout(function () { native().onDevices(JSON.stringify(devs)); }, 500);
        setTimeout(function () { native().onScan('0'); }, 1500);
      },
      stopScan: function () { native().onScan('0'); },
      paired: function () { return devs.slice(0, 2).map(function (d) { return { address: d.address, name: d.name, rssi: null }; }); },
      btSettings: function () {},
      connect: function (addr, name) {
        var my = ++token;
        native().onState('connecting', '1/3');
        setTimeout(function () {
          if (my !== token) return;
          if (mode === 'fail') { native().onState('failed', 'no response from the module (15 s)'); return; }
          if (failsLeft > 0 && /demo=flaky/.test(q)) { failsLeft--; native().onState('connecting', '2/3'); }
          linked = true;
          native().onState('connected', name || 'HMSoft');
        }, 700);
      },
      disconnect: function () { token++; linked = false; native().onState('disconnected', 'user'); },
      write: function (text) {
        if (!linked) return false;
        inbuf += text;
        var i;
        while ((i = inbuf.indexOf('\n')) >= 0) {
          var line = inbuf.slice(0, i).trim();
          inbuf = inbuf.slice(i + 1);
          if (line) (function (l) { setTimeout(function () { handle(l); }, 60); })(line);
        }
        return true;
      },
      // test hooks
      drop: function () {
        linked = false;
        native().onState('reconnecting', '0/10');
        var my = ++token;
        setTimeout(function () {
          if (my !== token) return;
          linked = true;
          native().onState('connected', 'HMSoft');
        }, 900);
      },
      reboot: function () { count = 0; timeSet = false; reply('READY'); },
      fed: function () { reply('FED 0'); },
      state: function () { return { count: count, timeSet: timeSet, linked: linked, busy: busy }; }
    };
  })();

  var TR = window.Android ? NativeTR : DemoTR;
  window.__demo = window.Android ? null : DemoTR;

  /* ======================================================
     Feeder command queue (one command in flight, wait for the reply)
     ====================================================== */
  var lb = F.LineBuffer();
  var cq = { chain: Promise.resolve(), pending: null, busyUntil: 0, lastAct: Date.now(), lastTx: 0, misses: 0 };

  function failPending(msg) {
    if (cq.pending) {
      var p = cq.pending;
      cq.pending = null;
      clearTimeout(p.timer);
      p.reject(new Error(msg || 'disconnected'));
    }
  }

  function sendCmd(line, opts) {
    opts = opts || {};
    var p = cq.chain.then(function () { return runCmd(line, opts); });
    cq.chain = p.catch(function () {});
    return p;
  }

  function runCmd(line, opts) {
    return new Promise(function (resolve, reject) {
      if (S.conn !== 'connected') { reject(new Error('not connected')); return; }
      var wait = Math.max(0, cq.busyUntil - Date.now(), cq.lastTx + 150 - Date.now());
      setTimeout(function () {
        if (S.conn !== 'connected') { reject(new Error('not connected')); return; }
        var timer = setTimeout(function () {
          cq.pending = null;
          reject(new Error('timeout'));
        }, opts.timeout || 2500);
        cq.pending = { kinds: F.expectFor(line), resolve: resolve, reject: reject, timer: timer, quiet: !!opts.quiet };
        if (!opts.quiet) log('> ' + line, true);
        cq.lastTx = Date.now();
        cq.lastAct = Date.now();
        if (!TR.write(line + '\n')) {
          clearTimeout(timer);
          cq.pending = null;
          reject(new Error('write failed'));
        }
      }, wait);
    });
  }

  function onLine(line) {
    cq.lastAct = Date.now();
    cq.misses = 0;
    var r = F.parseReply(line);
    if (!(r.kind === 'list' && cq.pending && cq.pending.quiet)) log('< ' + line, true);
    if (r.kind === 'list') S.deviceCount = r.n;
    if (r.kind === 'ready') {
      log('Feeder restarted');
      S.deviceCount = 0;
      toast('Feeder restarted. Send your schedules again.', 4000);
      syncTime();
      render();
      return;
    }
    if (r.kind === 'fed') {
      log('Scheduled feeding done');
      toast('Scheduled feeding done');
      render();
      return;
    }
    if (r.kind === 'done') {
      cq.busyUntil = 0;
      finishFeeding(true);
      return;
    }
    if (cq.pending && cq.pending.kinds.indexOf(r.kind) >= 0) {
      var p = cq.pending;
      cq.pending = null;
      clearTimeout(p.timer);
      p.resolve(r);
    }
  }

  async function withRetry(line, tries, timeout, quiet) {
    var last;
    for (var i = 0; i < tries; i++) {
      try { return await sendCmd(line, { timeout: timeout, quiet: quiet }); } catch (e) {
        last = e;
        if (S.conn !== 'connected') break;
      }
    }
    throw last;
  }

  async function syncTime() {
    try {
      var r = await withRetry(F.timeLine(new Date()), 3, 3000);
      if (r.kind === 'time') {
        S.feederOk = true;
        log('Time synced with feeder');
        try { await withRetry('L', 2, 2500, true); } catch (e) {}
      } else {
        S.feederOk = true;
        log('Feeder rejected the time');
      }
    } catch (e) {
      if (S.conn === 'connected') {
        S.feederOk = false;
        log('Module linked, but the feeder is silent');
      }
    }
    render();
  }

  /* ---------- keepalive: ping after 8 s of silence ---------- */
  setInterval(function () {
    if (S.conn !== 'connected' || cq.pending || S.sending || S.feeding) return;
    if (Date.now() < cq.busyUntil) return;
    if (Date.now() - cq.lastAct < 8000) return;
    sendCmd('L', { quiet: true, timeout: 3000 }).then(function () {
      if (S.feederOk === false) { S.feederOk = true; render(); }
    }).catch(function () {});
  }, 2000);

  /* ======================================================
     Native -> JS handlers
     ====================================================== */
  H.devices = function (json) {
    try { S.devices = JSON.parse(json) || []; } catch (e) { S.devices = []; }
    S.scannedOnce = true;
    if (S.tab === 'device') render();
  };
  var scanGuard = null;
  H.scan = function (v) {
    S.scanning = v === '1';
    clearTimeout(scanGuard);
    if (S.scanning) scanGuard = setTimeout(function () { S.scanning = false; render(); }, 9000);
    if (S.tab === 'device') render();
  };
  H.state = function (st, info) {
    if (st === 'connecting') {
      S.conn = 'connecting';
      S.connInfo = info;
    } else if (st === 'reconnecting') {
      var first = S.conn === 'connected';
      S.conn = 'reconnecting';
      S.connInfo = info;
      failPending('link dropped');
      if (first) log('Link dropped, reconnecting');
    } else if (st === 'connected') {
      S.conn = 'connected';
      S.connName = info || (S.target && S.target.name) || 'Feeder';
      lb.reset();
      cq.busyUntil = 0;
      cq.lastAct = Date.now();
      S.feederOk = null;
      if (S.target) {
        S.last = { address: S.target.address, name: S.connName };
        store.set('last', S.last);
        S.selected = S.target.address;
      }
      log('Connected to ' + S.connName);
      toast('Connected to ' + S.connName);
      syncTime();
    } else if (st === 'failed') {
      S.conn = 'idle';
      failPending('failed');
      log('Connection failed: ' + info);
      toast('Could not connect: ' + info, 6000);
    } else if (st === 'disconnected') {
      var was = S.conn === 'connected';
      S.conn = 'idle';
      failPending('disconnected');
      if (S.feeding) { S.feeding = null; stopRing(); }
      if (info === 'bt-off') { toast('Bluetooth was turned off'); log('Bluetooth turned off'); }
      else if (was && info !== 'user') log('Disconnected');
      else if (info === 'user') log('Disconnected');
    }
    render();
  };
  H.data = function (text) {
    var lines = lb.push(text);
    for (var i = 0; i < lines.length; i++) onLine(lines[i]);
  };
  H.bt = function (v) { S.info.btOn = v === '1'; refreshInfo(); if (S.info.btOn && S.tab === 'device' && S.conn === 'idle') startScan(); render(); };
  H.perm = function (ok) {
    refreshInfo();
    if (ok !== '1') toast('Bluetooth permission is needed to find the feeder', 4500);
    else if (S.tab === 'device' && S.conn === 'idle' && S.info.btOn && !S.scanning) { startScan(); return; }
    render();
  };
  H.need = function (what) { if (what === 'location') { S.needLocation = true; S.scanning = false; render(); } };
  H.error = function (msg) { toast(msg, 5000); log('Error: ' + msg); S.scanning = false; render(); };

  window.__native = {
    onDevices: H.devices, onScan: H.scan, onState: H.state, onData: H.data,
    onBt: H.bt, onPerm: H.perm, onNeed: H.need, onError: H.error
  };

  function refreshInfo() {
    var i = TR.info();
    if (i) {
      S.info = i;
      if (i.locationOn) S.needLocation = false;
    }
  }

  /* ======================================================
     Actions
     ====================================================== */
  function permOk() {
    return S.mode === 'paired' ? (S.info.connectPerm || S.info.sdk < 31) : (S.info.scanPerm || S.info.sdk < 23);
  }

  function startScan() {
    refreshInfo();
    if (!S.info.btOn) { render(); return; }
    if (S.mode === 'paired') {
      S.needLocation = false;
      S.scanning = false;
      S.devices = S.info.connectPerm ? TR.paired() : [];
      S.scannedOnce = true;
      render();
      return;
    }
    S.needLocation = false;
    S.scanning = true;
    TR.scan();
    render();
  }

  function connectTo(address, name) {
    if (!address) return;
    refreshInfo();
    if (!S.info.btOn) { toast('Turn Bluetooth on first'); render(); return; }
    S.target = { address: address, name: name || '' };
    S.selected = address;
    S.conn = 'connecting';
    S.connInfo = '1/3';
    S.connName = name || address;
    TR.connect(address, name || '');
    render();
  }

  function disconnect() {
    TR.disconnect();
  }

  function needConn() {
    if (S.conn === 'connected') return true;
    if (S.conn === 'connecting' || S.conn === 'reconnecting') toast('Still connecting to the feeder...');
    else toast('Connect to the feeder first');
    if (S.conn === 'idle') go('device');
    return false;
  }

  function go(tab) {
    S.tab = tab;
    if (tab === 'device' && S.conn === 'idle') {
      refreshInfo();
      if (!S.scanning && S.info.btOn && permOk() && !S.scannedOnce) startScan();
    }
    render();
  }

  /* ---- feed now ---- */
  var ringTimer = null;
  function stopRing() { clearInterval(ringTimer); ringTimer = null; }

  async function feedNow() {
    if (S.feeding || !needConn()) return;
    var ms = F.secToMs(S.portion);
    S.feeding = { ms: ms, start: 0, started: false };
    render();
    try {
      var r = await sendCmd(F.feedLine(S.portion), { timeout: 3500 });
      if (r.kind !== 'feed') throw new Error('The feeder refused the command');
      log('Feed now sent, ' + F.fmtSec(S.portion) + ' s');
      if (!S.feeding) return;
      S.feeding.started = true;
      S.feeding.start = Date.now();
      cq.busyUntil = Date.now() + ms + 900;
      stopRing();
      ringTimer = setInterval(tickRing, 100);
      render();
      var mine = S.feeding;
      setTimeout(function () { if (S.feeding === mine) finishFeeding(false); }, ms + 3000);
    } catch (e) {
      S.feeding = null;
      stopRing();
      toast(S.feederOk === false ? 'The feeder is not answering. Check the wires.' : 'The feeder did not answer. Try again.');
      log('Feed now failed: ' + e.message);
      render();
    }
  }

  function tickRing() {
    var f = S.feeding;
    if (!f || !f.started) return;
    var left = Math.max(0, f.ms - (Date.now() - f.start));
    var p = f.ms ? 1 - left / f.ms : 1;
    var c = document.getElementById('ringp');
    var t = document.getElementById('ringt');
    if (c) c.setAttribute('stroke-dasharray', (p * 590.6).toFixed(1) + ' 591');
    if (t) t.textContent = (left / 1000).toFixed(1);
  }

  function finishFeeding(ok) {
    if (!S.feeding) return;
    S.feeding = null;
    stopRing();
    log(ok ? 'Feeder said DONE' : 'Feeding finished');
    toast('Feeding done');
    render();
  }

  /* ---- send schedules ---- */
  async function sendSchedules() {
    if (S.sending || !needConn()) return;
    var items = F.futureOnly(S.schedules, new Date());
    if (items.length > F.MAX_SCHEDULES) { toast('The feeder holds a maximum of 10 feedings'); return; }
    S.sending = 'Sending...';
    render();
    try {
      var t = await withRetry(F.timeLine(new Date()), 2, 3000);
      if (t.kind !== 'time') throw new Error('the feeder rejected the time');
      var c = await withRetry('C', 2, 3000);
      if (c.kind !== 'clear') throw new Error('the feeder did not clear its list');
      for (var i = 0; i < items.length; i++) {
        S.sending = 'Sending ' + (i + 1) + ' of ' + items.length + '...';
        render();
        var line = F.addLine(items[i]);
        var r = await sendCmd(line, { timeout: 3000 });
        if (r.kind === 'full') throw new Error('the feeder list is full');
        if (r.kind !== 'add') throw new Error('the feeder rejected feeding ' + (i + 1));
      }
      var l = await withRetry('L', 2, 2500);
      S.deviceCount = l.n;
      S.sentSig = F.signature(S.schedules);
      store.set('sentSig', S.sentSig);
      log(items.length + ' feeding' + (items.length === 1 ? '' : 's') + ' sent to feeder');
      toast(items.length ? items.length + ' feeding' + (items.length === 1 ? '' : 's') + ' saved in the feeder' : 'Feeder list cleared');
    } catch (e) {
      var msg = e.message === 'timeout' ? 'the feeder did not answer' : e.message;
      log('Sending stopped: ' + msg);
      toast('Sending stopped: ' + msg + '. Press Send again.', 5000);
    }
    S.sending = null;
    render();
  }

  /* ---- schedule editing ---- */
  function openSheet() {
    var now = new Date();
    var today = F.ymd(now);
    var date = S.day < today ? today : S.day;
    var time = '08:00';
    if (date === today) {
      var d = new Date(now.getTime() + 2 * 60000);
      time = F.ymd(d) === today ? F.hm(d) : '23:59';
    }
    S.sheet = { date: date, time: time, sec: S.portion };
    render();
  }

  function addFromSheet() {
    var sh = S.sheet;
    if (!sh) return;
    var now = new Date();
    var err = F.validateNew(sh, F.futureOnly(S.schedules, now), now);
    if (err) { toast(err); return; }
    S.schedules.push({ id: Date.now() + '' + Math.floor(Math.random() * 1000), date: sh.date, time: sh.time, sec: F.clampSec(sh.sec) });
    S.schedules = F.sortSchedules(S.schedules);
    saveSchedules();
    var w = F.parseWhen(sh.date, sh.time);
    S.day = sh.date;
    S.month = { y: w.getFullYear(), m: w.getMonth() };
    S.sheet = null;
    toast('Added. Press Send to feeder to save it in the feeder.');
    render();
  }

  function removeItem(id) {
    S.schedules = S.schedules.filter(function (x) { return x.id !== id; });
    saveSchedules();
    render();
  }

  function stepPortion(dir) {
    var v = S.portion;
    if (dir > 0) v = v >= 1 ? v + 0.5 : v + 0.1;
    else v = v > 1 ? v - 0.5 : v - 0.1;
    S.portion = F.clampSec(v);
    store.set('portion', S.portion);
    render();
  }

  /* ======================================================
     Views
     ====================================================== */
  function chipHtml() {
    if (S.conn === 'connected') return '<div class="chip"><i></i>Connected</div>';
    if (S.conn === 'connecting') return '<div class="chip busy"><i></i>Connecting ' + esc(S.connInfo) + '</div>';
    if (S.conn === 'reconnecting') return '<div class="chip busy"><i></i>Reconnecting ' + esc(S.connInfo) + '</div>';
    return '<div class="chip off"><i></i>Not connected</div>';
  }

  function header(title, right) {
    return '<header class="hdr"><h1>' + title + '</h1>' + right + '</header>';
  }

  function tabsHtml() {
    var items = [['home', 'Home', P.home], ['schedule', 'Schedule', P.cal], ['device', 'Device', P.bt]];
    return '<nav class="tabs">' + items.map(function (it) {
      return '<button class="tab' + (S.tab === it[0] ? ' on' : '') + '" data-act="tab" data-v="' + it[0] + '"><span>' + ic(it[2], 22, 2) + '</span>' + it[1] + '</button>';
    }).join('') + '</nav>';
  }

  function activityHtml() {
    var rows = S.log.filter(function (x) { return S.showRaw || !x.raw; });
    var n = S.logOpen ? 40 : 4;
    var shown = rows.slice(0, n);
    var body = shown.length ? shown.map(function (x) {
      return '<div class="r' + (x.raw ? ' raw' : '') + '"><span>' + esc(x.msg) + '</span><span>' + x.t + '</span></div>';
    }).join('') : '<div class="none">Nothing yet. Connect to the feeder to begin.</div>';
    return '<div class="card"><div class="act' + (S.logOpen ? ' open' : '') + '"><div class="h"><span>Activity</span>' +
      '<span><button class="link" style="padding:0 0 0 12px;font-size:13px" data-act="raw">' + (S.showRaw ? 'Hide details' : 'Details') + '</button>' +
      '<button class="link" style="padding:0 0 0 12px;font-size:13px" data-act="logopen">' + (S.logOpen ? 'Less' : 'More') + '</button></span></div>' + body + '</div></div>';
  }

  function notice(text, act, label) {
    return '<div class="note warn">' + ic(P.info, 22, 2) + '<span>' + text + (act ? '<br><button class="link" style="padding:6px 0 0" data-act="' + act + '">' + label + '</button>' : '') + '</span></div>';
  }

  function homeHtml() {
    if (S.feeding) return feedingHtml();
    var nf = F.nextFeeding(S.schedules, new Date());
    var next;
    if (nf) {
      next = '<button class="next" data-act="tab" data-v="schedule"><div class="ico">' + ic(P.clock, 24, 2) + '</div><div class="t"><small>Next feeding</small><strong>' + F.dayLabel(nf.date, new Date()) + ', ' + nf.time + '</strong></div><div class="pill">' + F.fmtSec(nf.sec) + ' s</div></button>';
    } else {
      next = '<button class="next" data-act="tab" data-v="schedule"><div class="ico">' + ic(P.clock, 24, 2) + '</div><div class="t"><small>Next feeding</small><strong>Nothing scheduled</strong></div><div class="pill">Add</div></button>';
    }
    var top = '';
    if (S.conn === 'idle') {
      top = notice('The feeder is not connected.', 'dev', 'Find my feeder');
    } else if (S.conn === 'connected' && S.feederOk === false) {
      top = notice('The Bluetooth module is linked, but the Arduino is not answering. Check the module wires on D10 and D11, the 9600 baud rate and the power.');
    }
    return '<main class="main">' + top +
      '<section class="hero">' + bowl(200) +
      '<div class="portion"><div><b>Portion</b><small>How long the gate stays open</small></div>' +
      '<div class="step"><button data-act="pminus" aria-label="Shorter">' + ic(P.minus, 20, 2.6) + '</button><output>' + F.fmtSec(S.portion) + '<small> s</small></output><button data-act="pplus" aria-label="Longer">' + ic(P.plus, 20, 2.6) + '</button></div></div>' +
      '<button class="btn" data-act="feed">' + paw(24, '#ffffff') + 'Feed now</button></section>' +
      '<div class="card">' + next + '</div>' + activityHtml() + '</main>';
  }

  function feedingHtml() {
    var f = S.feeding;
    var secs = F.fmtSec(f.ms / 1000);
    var ring = '<svg width="220" height="220" viewBox="0 0 220 220" role="img" aria-label="Dispensing"><circle cx="110" cy="110" r="94" fill="none" stroke="#EFE7FC" stroke-width="14"/><circle id="ringp" cx="110" cy="110" r="94" fill="none" stroke="#7C5CCB" stroke-width="14" stroke-linecap="round" stroke-dasharray="0 591" transform="rotate(-90 110 110)"/></svg>';
    return '<main class="main" style="gap:20px"><section class="hero" style="padding:28px 20px 24px;gap:18px">' +
      '<div class="ring">' + ring + '<div class="c"><b id="ringt">' + secs + '</b><span>seconds left</span></div></div>' +
      '<div class="center"><h2>' + (f.started ? 'Dispensing ' + secs + ' s portion' : 'Sending to feeder...') + '</h2><p>The gate closes by itself</p></div></section>' +
      activityHtml() + '<div class="grow"></div>' +
      '<button class="btn ghost" disabled>Feeding...</button></main>';
  }

  function scheduleHtml() {
    var nowD = new Date();
    var grid = F.monthGrid(S.month.y, S.month.m);
    var has = {};
    S.schedules.forEach(function (x) { has[x.date] = true; });
    var today = F.ymd(nowD);
    var dow = 'MTWTFSS'.split('').map(function (c) { return '<div class="dow">' + c + '</div>'; }).join('');
    var cells = grid.map(function (c) {
      var cls = 'cell' + (c.inMonth ? '' : ' out') + (c.date === today ? ' today' : '') + (c.date === S.day ? ' sel' : '') + (has[c.date] ? ' has' : '');
      return '<button class="' + cls + '" data-act="day" data-v="' + c.date + '" aria-label="' + F.longDay(c.date) + '"><span>' + c.day + '</span></button>';
    }).join('');
    var dayItems = F.sortSchedules(S.schedules).filter(function (x) { return x.date === S.day; });
    var rows = dayItems.length ? dayItems.map(function (x) {
      var past = !F.isFuture(x, nowD);
      return '<div class="card"><div class="srow' + (past ? ' past' : '') + '"><div class="ico" style="width:40px;height:40px;border-radius:14px">' + ic(P.clock, 22, 2) + '</div>' +
        '<div class="t"><strong>' + x.time + '</strong><small>' + (past ? 'Done or missed, ' : 'Gate open ') + F.fmtSec(x.sec) + ' s</small></div>' +
        '<button class="del" data-act="del" data-v="' + x.id + '" aria-label="Remove ' + x.time + ' feeding">' + ic(P.trash, 20, 2) + '</button></div></div>';
    }).join('') : '<div class="card"><div class="empty">No feedings on this day.</div></div>';
    var n = futureCount();
    var sig = F.signature(S.schedules);
    var synced = S.sentSig === sig && S.deviceCount !== 0 && S.schedules.length > 0;
    var syncLine;
    if (S.sending) syncLine = '';
    else if (S.schedules.length === 0 && S.sentSig === null) syncLine = '';
    else if (synced) syncLine = '<div class="syncl ok">The feeder has this list</div>';
    else syncLine = '<div class="syncl">Not sent to the feeder yet</div>';
    var label = S.sending ? S.sending : (n === 0 ? 'Clear feeder list' : 'Send ' + n + ' to feeder');
    return header('Schedule', '<div class="chip off" style="background:var(--lil);color:var(--deep)">' + n + ' of 10 used</div>') +
      '<main class="main" style="gap:12px;padding-top:4px">' +
      '<section class="cal"><div class="top"><button class="nav" data-act="mprev" aria-label="Previous month">' + ic(P.left, 18, 2.6) + '</button><b>' + F.MONTHS[S.month.m] + ' ' + S.month.y + '</b><button class="nav" data-act="mnext" aria-label="Next month">' + ic(P.right, 18, 2.6) + '</button></div>' +
      '<div class="grid7">' + dow + cells + '</div></section>' +
      '<div class="dayh">' + F.longDay(S.day) + '</div>' +
      '<div style="display:flex;flex-direction:column;gap:8px">' + rows + '</div>' +
      '<button class="addb" data-act="add">' + ic(P.plus, 20, 2.6) + 'Add feeding</button>' +
      '<div class="grow"></div><div class="stick">' + syncLine +
      '<button class="btn sm" data-act="send"' + (S.sending ? ' disabled' : '') + '>' + label + '</button></div></main>';
  }

  var LIKELY = /^(HMSoft|HM-?1\d|AT-?09|CC41|JDY|BT-?0?5|MLT|BLE|SH-HC|FEED|PET)/i;

  function deviceHtml() {
    var inner = '';
    var connected = S.conn === 'connected';
    var busy = S.conn === 'connecting' || S.conn === 'reconnecting';
    var info = S.info;

    if (!info.btOn) {
      return header('Device', chipHtml()) + '<main class="main">' +
        '<div class="hero" style="padding:28px 20px;gap:14px"><div class="ico" style="width:64px;height:64px;border-radius:22px">' + ic(P.bt, 32, 2) + '</div><div class="center"><h2>Bluetooth is off</h2><p>Turn it on to find the feeder.</p></div></div>' +
        '<div class="grow"></div><button class="btn" data-act="btOn">Turn on Bluetooth</button></main>';
    }
    if (!permOk() && !connected && !busy) {
      return header('Device', chipHtml()) + '<main class="main">' +
        '<div class="hero" style="padding:28px 20px;gap:14px"><div class="ico" style="width:64px;height:64px;border-radius:22px">' + ic(P.bt, 32, 2) + '</div><div class="center"><h2>Allow Bluetooth access</h2><p>' + (info.sdk >= 31 ? 'The app needs the Nearby devices permission to find and talk to the feeder.' : 'Android needs the Location permission to scan for Bluetooth devices. The app does not read your location.') + '</p></div></div>' +
        '<div class="grow"></div><button class="btn" data-act="perm">Allow</button><button class="link" data-act="appset">Open app settings</button></main>';
    }
    if (S.mode === 'scan' && S.needLocation && !connected && !busy) {
      return header('Device', chipHtml()) + '<main class="main">' +
        '<div class="hero" style="padding:28px 20px;gap:14px"><div class="ico" style="width:64px;height:64px;border-radius:22px">' + ic(P.bt, 32, 2) + '</div><div class="center"><h2>Turn on Location</h2><p>On this Android version, Bluetooth scanning only works while Location is on. The app does not use your position.</p></div></div>' +
        '<div class="grow"></div><button class="btn" data-act="locset">Open Location settings</button><button class="btn ghost" data-act="scan">I turned it on, scan</button></main>';
    }

    var paired = S.mode === 'paired';
    var list = S.devices.filter(function (d) { return paired || S.showAll || d.name; }).slice();
    list.sort(function (a, b) {
      var la = LIKELY.test(a.name) ? 1 : 0, lb2 = LIKELY.test(b.name) ? 1 : 0;
      if (la !== lb2) return lb2 - la;
      return b.rssi - a.rssi;
    });
    var seen = {};
    list.forEach(function (d) { seen[d.address] = true; });
    var rowsHtml = '';
    if (!paired && S.last && !seen[S.last.address]) {
      list.unshift({ address: S.last.address, name: S.last.name, rssi: null, lastOnly: true });
    }
    if (!S.selected && S.last) S.selected = S.last.address;
    if (!S.selected && list.length) S.selected = list[0].address;
    rowsHtml = list.map(function (d) {
      var sel = d.address === S.selected;
      var isLast = S.last && S.last.address === d.address;
      return '<button class="dev' + (sel ? ' sel' : '') + '" data-act="pick" data-v="' + esc(d.address) + '" data-n="' + esc(d.name) + '"><div class="ico">' + ic(P.bt, 22, 2) + '</div>' +
        '<div class="t"><strong>' + esc(d.name || 'Unnamed device') + '</strong><small>' + esc(d.address) + (isLast ? ' <em>Last used</em>' : '') + '</small></div>' +
        (d.rssi == null ? '' : bars(F.signalBars(d.rssi))) + '</button>';
    }).join('');
    var named = S.devices.filter(function (d) { return d.name; }).length;
    var hidden = S.devices.length - named;
    var count = paired
      ? (list.length ? list.length + ' paired device' + (list.length === 1 ? '' : 's') : 'No paired devices yet')
      : (S.scanning ? 'Scanning...' : (list.length ? list.length + ' Bluetooth LE device' + (list.length === 1 ? '' : 's') : 'No devices found yet'));

    var bottom, selName = '';
    list.forEach(function (d) { if (d.address === S.selected) selName = d.name || d.address; });
    if (connected) {
      bottom = '<button class="btn line" data-act="disc">Disconnect</button>';
    } else if (busy) {
      bottom = '<button class="btn" disabled>Connecting...</button><button class="link" data-act="disc">Cancel</button>';
    } else {
      bottom = '<button class="btn"' + (S.selected ? '' : ' disabled') + ' data-act="conn">' + (S.selected ? 'Connect to ' + esc(selName) : 'Select a device') + '</button>';
    }

    var status = '';
    if (connected) {
      status = '<div class="note">' + ic(P.info, 22, 2) + '<span>' + (S.feederOk === false ? '<b>No reply from the feeder.</b> The module is linked, but the Arduino is not answering. Check the wires on D10 and D11, the 9600 baud rate and the power.' : (S.feederOk ? '<b>Feeder is answering.</b> The time was synced from this phone.' : 'Checking the feeder...')) + '</span></div>';
    }

    return header('Device', chipHtml()) + '<main class="main">' +
      '<div class="row2"><p>' + count + '</p><button class="scanb" data-act="scan"' + (S.scanning || busy ? ' disabled' : '') + '>' + (paired ? 'Refresh' : 'Scan again') + '</button></div>' +
      '<div class="devs">' + rowsHtml + '</div>' +
      (!paired && hidden > 0 ? '<button class="link" data-act="showall">' + (S.showAll ? 'Hide unnamed devices' : 'Show ' + hidden + ' unnamed device' + (hidden === 1 ? '' : 's')) + '</button>' : '') +
      status +
      (connected ? '' : (paired
        ? '<div class="note">' + ic(P.info, 22, 2) + '<span>First pair the feeder module in your phone\'s Bluetooth settings, then come back and choose it here. If the link drops, the app reconnects by itself. HC-05 and HC-06 are not Bluetooth LE and will not work. Use HM-10, AT-09, CC41 or JDY-08.</span></div>' +
          '<button class="btn ghost" data-act="btset">Open Bluetooth settings</button>' +
          '<button class="link" data-act="modescan">Module not in the list? Search nearby</button>'
        : '<div class="note">' + ic(P.info, 22, 2) + '<span>Searching nearby Bluetooth LE devices. Some modules cannot be paired, so you can connect to them directly from here.</span></div>' +
          '<button class="link" data-act="modepaired">Back to paired devices</button>')) +
      '<div class="grow"></div><div class="stick">' + bottom + '</div></main>';
  }

  function sheetHtml() {
    var sh = S.sheet;
    if (!sh) return '';
    var w = F.parseWhen(sh.date, '00:00');
    var dl = w ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][w.getDay()] + ', ' + w.getDate() + ' ' + F.MONTHS[w.getMonth()].slice(0, 3) + ' ' + w.getFullYear() : sh.date;
    var hh = sh.time.split(':')[0], mm = sh.time.split(':')[1];
    var pct = ((F.clampSec(sh.sec) - F.MIN_SEC) / (F.MAX_SEC - F.MIN_SEC) * 100).toFixed(1);
    return '<div class="scrim" data-act="closesheet"></div><section class="sheet" role="dialog" aria-label="Add feeding">' +
      '<div class="grab"></div>' +
      '<div class="top"><h1>Add feeding</h1><span>' + futureCount() + ' of 10 used</span></div>' +
      '<div><div class="lbl">Date</div><label class="field">' + ic(P.cal, 22, 2) + '<b>' + dl + '</b>' + ic(P.right, 18, 2.4) +
      '<input class="ovl" id="f-date" type="date" value="' + sh.date + '" min="' + F.ymd(new Date()) + '" aria-label="Date"></label></div>' +
      '<div><div class="lbl">Time, 24 hour</div><div class="tbox"><div>' + hh + '</div><em>:</em><div>' + mm + '</div>' +
      '<input class="ovl" id="f-time" type="time" value="' + sh.time + '" aria-label="Time"></div></div>' +
      '<div><div class="srange"><div class="lbl" style="margin:0">Gate open time</div><b><span id="secv">' + F.fmtSec(sh.sec) + '</span><small> s</small></b></div>' +
      '<input id="f-sec" type="range" min="0.1" max="20" step="0.1" value="' + F.clampSec(sh.sec) + '" style="--p:' + pct + '%" aria-label="Gate open time in seconds">' +
      '<div class="rl"><span>0.1 s</span><span>20 s</span></div></div>' +
      '<div class="hint">A longer time gives a bigger portion. Weigh the food once to calibrate.</div>' +
      '<button class="btn sm" data-act="addok">Add to list</button>' +
      '<button class="link" data-act="closesheet">Cancel</button></section>';
  }

  /* ---------- render ---------- */
  function render() {
    var mainEl = $app.querySelector('.main');
    var scroll = mainEl ? mainEl.scrollTop : 0;
    var body;
    if (S.tab === 'home') {
      body = header('Pet Feeder', chipHtml()) + homeHtml();
    } else if (S.tab === 'schedule') {
      body = scheduleHtml();
    } else {
      body = deviceHtml();
    }
    $app.innerHTML = body + tabsHtml() + sheetHtml();
    var m2 = $app.querySelector('.main');
    if (m2 && scroll) m2.scrollTop = scroll;
    if (S.feeding && S.feeding.started) tickRing();
  }

  /* ---------- events ---------- */
  $app.addEventListener('click', function (ev) {
    var el = ev.target.closest('[data-act]');
    if (!el) return;
    var act = el.getAttribute('data-act'), v = el.getAttribute('data-v');
    switch (act) {
      case 'tab': go(v); break;
      case 'dev': go('device'); break;
      case 'feed': feedNow(); break;
      case 'pminus': stepPortion(-1); break;
      case 'pplus': stepPortion(1); break;
      case 'raw': S.showRaw = !S.showRaw; render(); break;
      case 'logopen': S.logOpen = !S.logOpen; render(); break;
      case 'day': {
        S.day = v;
        var d = F.parseWhen(v, '00:00');
        if (d) S.month = { y: d.getFullYear(), m: d.getMonth() };
        render();
        break;
      }
      case 'mprev': S.month = S.month.m === 0 ? { y: S.month.y - 1, m: 11 } : { y: S.month.y, m: S.month.m - 1 }; render(); break;
      case 'mnext': S.month = S.month.m === 11 ? { y: S.month.y + 1, m: 0 } : { y: S.month.y, m: S.month.m + 1 }; render(); break;
      case 'add':
        if (futureCount() >= F.MAX_SCHEDULES) toast('The feeder holds a maximum of 10 feedings');
        else openSheet();
        break;
      case 'del': removeItem(v); break;
      case 'send': sendSchedules(); break;
      case 'closesheet': S.sheet = null; render(); break;
      case 'addok': addFromSheet(); break;
      case 'scan': startScan(); break;
      case 'btset': TR.btSettings(); break;
      case 'modescan': S.mode = 'scan'; S.devices = []; S.scannedOnce = false; startScan(); break;
      case 'modepaired': S.mode = 'paired'; S.devices = []; S.scannedOnce = false; startScan(); break;
      case 'showall': S.showAll = !S.showAll; render(); break;
      case 'pick': S.selected = v; render(); break;
      case 'conn': {
        var name = '';
        S.devices.forEach(function (d) { if (d.address === S.selected) name = d.name; });
        if (!name && S.last && S.last.address === S.selected) name = S.last.name;
        connectTo(S.selected, name);
        break;
      }
      case 'disc': disconnect(); break;
      case 'btOn': TR.enableBt(); break;
      case 'perm': TR.requestPerms(); break;
      case 'appset': TR.openAppSettings(); break;
      case 'locset': TR.openLocation(); break;
    }
  });

  $app.addEventListener('input', function (ev) {
    if (ev.target.id === 'f-sec' && S.sheet) {
      var s = F.clampSec(ev.target.value);
      S.sheet.sec = s;
      var out = document.getElementById('secv');
      if (out) out.textContent = F.fmtSec(s);
      ev.target.style.setProperty('--p', ((s - F.MIN_SEC) / (F.MAX_SEC - F.MIN_SEC) * 100).toFixed(1) + '%');
    }
  });

  $app.addEventListener('change', function (ev) {
    var t = ev.target;
    if (!S.sheet) return;
    if (t.id === 'f-date' && t.value) { S.sheet.date = t.value; render(); }
    else if (t.id === 'f-time' && t.value) { S.sheet.time = t.value.slice(0, 5); render(); }
  });

  window.__back = function () {
    if (S.sheet) { S.sheet = null; render(); return true; }
    if (S.tab !== 'home') { go('home'); return true; }
    return false;
  };

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      refreshInfo();
      if (S.tab === 'device' && S.conn === 'idle' && S.info.btOn && permOk() && !S.scanning && !S.sheet) startScan();
      else render();
    }
  });

  // keep "Today" labels and the past/future state fresh
  setInterval(function () { if (!S.sheet && !S.feeding) render(); }, 30000);

  /* ---------- boot ---------- */
  pruneOld();
  refreshInfo();
  render();
  if (TR.isNative && (!S.info.scanPerm || !S.info.connectPerm)) {
    setTimeout(function () { TR.requestPerms(); }, 400);
  }
  if (S.last && S.info.btOn && S.info.connectPerm) {
    setTimeout(function () { if (S.conn === 'idle') connectTo(S.last.address, S.last.name); }, 600);
  }
})();
