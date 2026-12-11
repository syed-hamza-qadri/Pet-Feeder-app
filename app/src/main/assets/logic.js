(function (root) {
  'use strict';

  var MAX_SCHEDULES = 10;
  var MIN_SEC = 0.1;
  var MAX_SEC = 20;

  function pad(n) { return String(n).padStart(2, '0'); }

  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

  function hm(d) { return pad(d.getHours()) + ':' + pad(d.getMinutes()); }

  // 'YYYY-MM-DD' + 'HH:MM' -> Date, or null if the text is not a real date and time
  function parseWhen(dateStr, timeStr) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr || '');
    var t = /^(\d{1,2}):(\d{2})$/.exec(timeStr || '');
    if (!m || !t) return null;
    var y = +m[1], mo = +m[2], d = +m[3], h = +t[1], mi = +t[2];
    if (h > 23 || mi > 59) return null;
    var dt = new Date(y, mo - 1, d, h, mi, 0, 0);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    return dt;
  }

  function clampSec(s) {
    s = Math.round(Number(s) * 10) / 10;
    if (!isFinite(s)) s = 2;
    return Math.min(MAX_SEC, Math.max(MIN_SEC, s));
  }

  function secToMs(s) { return Math.round(clampSec(s) * 1000); }

  // firmware commands
  function timeLine(d) {
    return 'T,' + d.getFullYear() + ',' + (d.getMonth() + 1) + ',' + d.getDate() + ',' +
      d.getHours() + ',' + d.getMinutes() + ',' + d.getSeconds();
  }

  function addLine(item) {
    var w = parseWhen(item.date, item.time);
    if (!w) return null;
    return 'A,' + w.getFullYear() + ',' + (w.getMonth() + 1) + ',' + w.getDate() + ',' +
      w.getHours() + ',' + w.getMinutes() + ',' + secToMs(item.sec);
  }

  function feedLine(sec) { return 'F,' + secToMs(sec); }

  // feeder reply line -> {kind, n?, raw}
  function parseReply(line) {
    var s = String(line || '').trim();
    var m;
    if (s === 'READY') return { kind: 'ready', raw: s };
    if (s === 'OK TIME') return { kind: 'time', raw: s };
    if (s === 'ERR TIME') return { kind: 'time-err', raw: s };
    if ((m = /^OK ADD (\d+)$/.exec(s))) return { kind: 'add', n: +m[1], raw: s };
    if (s === 'ERR FULL') return { kind: 'full', raw: s };
    if (s === 'ERR ADD') return { kind: 'add-err', raw: s };
    if (s === 'OK CLEAR') return { kind: 'clear', raw: s };
    if (s === 'OK FEED') return { kind: 'feed', raw: s };
    if (s === 'ERR FEED') return { kind: 'feed-err', raw: s };
    if (s === 'DONE') return { kind: 'done', raw: s };
    if ((m = /^OK LIST (\d+)$/.exec(s))) return { kind: 'list', n: +m[1], raw: s };
    if ((m = /^FED (\d+)$/.exec(s))) return { kind: 'fed', n: +m[1], raw: s };
    return { kind: 'other', raw: s };
  }

  // which reply kinds finish a command
  function expectFor(line) {
    var c = line.charAt(0);
    if (c === 'T') return ['time', 'time-err'];
    if (c === 'A') return ['add', 'full', 'add-err'];
    if (c === 'C') return ['clear'];
    if (c === 'F') return ['feed', 'feed-err'];
    if (c === 'L') return ['list'];
    return [];
  }

  // newline framing: feed text in, get complete lines out
  function LineBuffer() {
    var buf = '';
    return {
      push: function (text) {
        buf += text;
        var out = [];
        var i;
        while ((i = buf.indexOf('\n')) >= 0) {
          var line = buf.slice(0, i).replace(/\r/g, '').trim();
          buf = buf.slice(i + 1);
          if (line) out.push(line);
        }
        if (buf.length > 256) buf = '';
        return out;
      },
      reset: function () { buf = ''; }
    };
  }

  function sortSchedules(list) {
    return list.slice().sort(function (a, b) {
      var ka = a.date + ' ' + a.time, kb = b.date + ' ' + b.time;
      if (ka < kb) return -1;
      if (ka > kb) return 1;
      return a.sec - b.sec;
    });
  }

  function whenOf(item) { return parseWhen(item.date, item.time); }

  function isFuture(item, now) {
    var w = whenOf(item);
    return !!w && w.getTime() > now.getTime();
  }

  function futureOnly(list, now) {
    return sortSchedules(list).filter(function (x) { return isFuture(x, now); });
  }

  function nextFeeding(list, now) {
    var f = futureOnly(list, now);
    return f.length ? f[0] : null;
  }

  // validation for the Add sheet. Returns an error text, or '' when fine.
  function validateNew(item, list, now) {
    var w = parseWhen(item.date, item.time);
    if (!w) return 'Pick a valid date and time';
    if (w.getTime() <= now.getTime()) return 'That time has already passed';
    var s = Number(item.sec);
    if (!(s >= MIN_SEC && s <= MAX_SEC)) return 'Gate open time must be 0.1 to 20 seconds';
    if (list.length >= MAX_SCHEDULES) return 'The feeder holds a maximum of 10 feedings';
    return '';
  }

  // signature of the whole list, used to tell if the feeder has the same list as the app
  function signature(list) {
    return sortSchedules(list).map(function (x) { return x.date + 'T' + x.time + '/' + clampSec(x.sec); }).join('|');
  }

  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var DAYS3 = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
    'September', 'October', 'November', 'December'];
  var MONTHS3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function dateFromYmd(s) { return parseWhen(s, '00:00'); }

  function sameDay(a, b) { return ymd(a) === ymd(b); }

  function dayLabel(dateStr, now) {
    var d = dateFromYmd(dateStr);
    if (!d) return dateStr;
    var t = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var diff = Math.round((d.getTime() - t.getTime()) / 86400000);
    if (diff === 0) return 'Today';
    if (diff === 1) return 'Tomorrow';
    return DAYS3[d.getDay()] + ' ' + d.getDate() + ' ' + MONTHS3[d.getMonth()];
  }

  function longDay(dateStr) {
    var d = dateFromYmd(dateStr);
    if (!d) return dateStr;
    return DAYS[d.getDay()] + ', ' + d.getDate() + ' ' + MONTHS[d.getMonth()];
  }

  // month grid starting on Monday: array of {date:'YYYY-MM-DD', day, inMonth}
  function monthGrid(year, month) {
    var first = new Date(year, month, 1);
    var lead = (first.getDay() + 6) % 7;
    var daysIn = new Date(year, month + 1, 0).getDate();
    var total = Math.ceil((lead + daysIn) / 7) * 7;
    var cells = [];
    for (var i = 0; i < total; i++) {
      var d = new Date(year, month, 1 - lead + i);
      cells.push({ date: ymd(d), day: d.getDate(), inMonth: d.getMonth() === month });
    }
    return cells;
  }

  function signalBars(rssi) {
    if (rssi >= -60) return 4;
    if (rssi >= -70) return 3;
    if (rssi >= -80) return 2;
    return 1;
  }

  function fmtSec(s) { return (Math.round(Number(s) * 10) / 10).toFixed(1); }

  var api = {
    MAX_SCHEDULES: MAX_SCHEDULES, MIN_SEC: MIN_SEC, MAX_SEC: MAX_SEC,
    pad: pad, ymd: ymd, hm: hm, parseWhen: parseWhen, clampSec: clampSec, secToMs: secToMs,
    timeLine: timeLine, addLine: addLine, feedLine: feedLine, parseReply: parseReply,
    expectFor: expectFor, LineBuffer: LineBuffer, sortSchedules: sortSchedules,
    isFuture: isFuture, futureOnly: futureOnly, nextFeeding: nextFeeding,
    validateNew: validateNew, signature: signature, dayLabel: dayLabel, longDay: longDay,
    monthGrid: monthGrid, signalBars: signalBars, fmtSec: fmtSec, sameDay: sameDay,
    MONTHS: MONTHS
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Feeder = api;
})(typeof window !== 'undefined' ? window : this);
