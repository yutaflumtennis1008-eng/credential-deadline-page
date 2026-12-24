"use strict";
// 専門医・学会の期限管理 — ページ（LINE の中の LIFF、ブラウザ、ホーム画面に入れたアプリの 3 か所で同じものが動く）。
// 前半は表示ロジック（純粋関数。Node のテストから読む）、後半は画面（ブラウザでだけ動く）。
// 鍵・個人情報はこのファイルに書かない。鍵は URL のクエリ k か端末の保存場所から読み、GAS 側で照合する。

var DEFAULT_API = "https://script.google.com/macros/s/AKfycbxXOGdyCBI2dHdrIqcpK7AOyPQZFQ9OWvj2yHP_QkQirzCA9cE3596xsQat5W4Nr_SHjQ/exec";

// ---------------------------------------------------------------- 表示ロジック（純粋関数）

/** ?k=…&liff=…&api=… と、LIFF が畳んだ ?liff.state=%3Fk%3D… の両方を読む */
function readQuery(search) {
  var params = new URLSearchParams(search || "");
  var state = params.get("liff.state");
  if (state) {
    var inner = new URLSearchParams(state.charAt(0) === "?" ? state.slice(1) : state);
    inner.forEach(function (v, k) { if (!params.has(k)) params.set(k, v); });
  }
  return { k: params.get("k") || "", liff: params.get("liff") || "", api: params.get("api") || "" };
}

function parseYmd(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ""));
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

function dayDiff(fromYmd, toYmd) {
  var a = parseYmd(fromYmd), b = parseYmd(toYmd);
  if (!a || !b) return null;
  return Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86400000);
}

/** 判定する日: 終了日があり開始日が過ぎていれば終了日、それ以外は開始日 */
function targetYmd(row, today) {
  if (!parseYmd(row.開始日)) return null;
  if (row.終了日 && parseYmd(row.終了日) && dayDiff(row.開始日, today) >= 0) return row.終了日;
  return row.開始日;
}

function labelOf(row) {
  return row.名称 + (row["確定/推定"] === "推定" ? "（推定）" : "");
}

function withDays(row, today) {
  var t = targetYmd(row, today);
  var copy = {};
  Object.keys(row).forEach(function (k) { copy[k] = row[k]; });
  copy.target = t;
  copy.daysLeft = t ? dayDiff(today, t) : null;
  copy.label = labelOf(row);
  copy.inProgress = !!(t && t === row.終了日 && row.終了日 !== row.開始日);
  return copy;
}

/** 今日以降 horizonDays 以内の日付を、判定する日の順に */
function upcomingDates(dates, today, horizonDays) {
  return dates.map(function (d) { return withDays(d, today); })
    .filter(function (d) { return d.daysLeft !== null && d.daysLeft >= 0 && d.daysLeft <= horizonDays; })
    .sort(function (a, b) { return a.daysLeft - b.daysLeft; });
}

/** 過ぎた日付（新しい順） */
function pastDates(dates, today) {
  return dates.map(function (d) { return withDays(d, today); })
    .filter(function (d) { return d.daysLeft !== null && d.daysLeft < 0; })
    .sort(function (a, b) { return b.daysLeft - a.daysLeft; });
}

/** 開始日のない・読めない行 */
function undatedRows(dates) {
  return dates.filter(function (d) { return !parseYmd(d.開始日); });
}

/** 親の順で、子を付ける */
function groupRequirements(reqs) {
  var parents = reqs.filter(function (r) { return !r.親要件id; });
  return parents.map(function (p) {
    return { parent: p, children: reqs.filter(function (r) { return r.親要件id === p.id; }) };
  });
}

var DONE = { "済": true, "不要": true };

/** 資格ごとのカード */
function credentialCards(creds, reqs, dates, today) {
  var upcoming = upcomingDates(dates, today, 3650);
  return creds.map(function (c) {
    var parents = reqs.filter(function (r) { return r.資格id === c.id && r.derived && r.derived.isParent; });
    var done = parents.filter(function (r) { return DONE[r.derived.status]; }).length;
    var next = null;
    for (var i = 0; i < upcoming.length; i++) { if (upcoming[i].資格id === c.id) { next = upcoming[i]; break; } }
    return { cred: c, total: parents.length, done: done, rate: parents.length ? done / parents.length : 0, unmetCount: parents.length - done, next: next };
  });
}

/** "3/5回" / "3.5/4年" / 数値なしは状態 */
function statusLabel(req) {
  var target = req.目標値 === "" || req.目標値 === null || req.目標値 === undefined ? null : Number(req.目標値);
  if (target !== null && !isNaN(target)) {
    var cur = req.derived && req.derived.current !== null && req.derived.current !== undefined ? req.derived.current : 0;
    return cur + "/" + req.目標値 + (req.単位 || "");
  }
  return req.derived ? req.derived.status : (req.状態 || "未");
}

function nextStatus(current) {
  if (current === "未") return "進行中";
  if (current === "進行中") return "済";
  return "未";
}

// ---------------------------------------------------------------- アプリ（PWA）の画面用の表示ロジック（純粋関数）

/** 締切までの日数の急ぎ具合: 7 日以内 urgent、30 日以内 warn、過ぎたもの past */
function urgency(daysLeft) {
  if (daysLeft === null || daysLeft === undefined) return "";
  if (daysLeft < 0) return "past";
  if (daysLeft <= 7) return "urgent";
  if (daysLeft <= 30) return "warn";
  return "";
}

function daysLabel(n) {
  if (n === null || n === undefined) return "日付なし";
  return n === 0 ? "今日" : n < 0 ? (-n) + " 日前" : "あと " + n + " 日";
}

/** 画面の幅の 3 段: スマホ（下のタブ）／中（細いナビ）／パソコン（ナビと 2 列） */
function sizeClass(width) {
  return width >= 840 ? "expanded" : width >= 600 ? "medium" : "compact";
}

/** 合言葉の入力欄に入れられたもの（合言葉そのもの、または LINE に届いたリンク）から合言葉を取り出す */
function parseKeyInput(text) {
  var s = String(text === null || text === undefined ? "" : text).trim();
  if (!s) return "";
  var isLink = /https?:\/\//i.test(s);
  var q = s.indexOf("?");
  if (!isLink && q < 0) return s;
  if (q < 0) return "";
  return readQuery(s.slice(q).split("#")[0].split(/\s/)[0]).k;
}

/** ホーム画面に入れるためのリンク。接続先（api）は既定と違うときだけ付ける */
function installUrl(base, key, api, defaultApi) {
  var url = base + "?k=" + encodeURIComponent(key);
  if (api && api !== defaultApi) url += "&api=" + encodeURIComponent(api);
  return url;
}

/** 資格の親要件の状態を並び順で（進み具合の棒の 1 区切りずつ） */
function parentStatuses(reqs, credId) {
  return reqs.filter(function (r) { return r.資格id === credId && r.derived && r.derived.isParent; })
    .map(function (r) { return r.derived.status; });
}

/** いちばん近い「要件確認 = する」の日付と、その資格の足りない親要件 */
function gapSummary(creds, reqs, dates, today) {
  var up = upcomingDates(dates, today, 3650);
  for (var i = 0; i < up.length; i++) {
    var d = up[i];
    if (d.要件確認 !== "する" || !d.資格id) continue;
    var cred = creds.filter(function (c) { return c.id === d.資格id; })[0];
    if (!cred) continue;
    var unmet = reqs.filter(function (r) { return r.資格id === cred.id && r.derived && r.derived.isParent && !DONE[r.derived.status]; });
    var deadline = d.終了日 && parseYmd(d.終了日) ? d.終了日 : d.target;
    return { date: d, cred: cred, unmet: unmet, deadline: deadline, deadlineDays: dayDiff(today, deadline) };
  }
  return null;
}

/** 判定する日（target）の月ごとにまとめる。順番は保つ */
function groupByMonth(rows) {
  var groups = [];
  rows.forEach(function (r) {
    var d = parseYmd(r.target);
    if (!d) return;
    var key = d.getFullYear() + "-" + (d.getMonth() < 9 ? "0" : "") + (d.getMonth() + 1);
    var last = groups[groups.length - 1];
    if (!last || last.key !== key) { last = { key: key, year: d.getFullYear(), month: d.getMonth() + 1, rows: [] }; groups.push(last); }
    last.rows.push(r);
  });
  return groups;
}

/** しぼりこみ: all / est（推定だけ）/ none（資格に紐づけない）/ 資格の id */
function filterDates(rows, filter) {
  if (!filter || filter === "all") return rows.slice();
  if (filter === "est") return rows.filter(function (r) { return r["確定/推定"] === "推定"; });
  if (filter === "none") return rows.filter(function (r) { return !r.資格id; });
  return rows.filter(function (r) { return r.資格id === filter; });
}

/** "60,30,14" → [60, 30, 14]（0 以上の整数だけ。大きい順。重なりは除く） */
function thresholdList(s) {
  var seen = {}, out = [];
  String(s === null || s === undefined ? "" : s).split(",").forEach(function (x) {
    var t = x.trim();
    if (!/^\d+$/.test(t)) return;
    var n = Number(t);
    if (!seen[n]) { seen[n] = true; out.push(n); }
  });
  return out.sort(function (a, b) { return b - a; });
}

function toggleThreshold(s, n) {
  var list = thresholdList(s);
  var i = list.indexOf(n);
  if (i >= 0) list.splice(i, 1); else list.push(n);
  return list.sort(function (a, b) { return b - a; }).join(",");
}

/** 「これから n か月」の帯。位置はすべて 0〜100（帯の左端から右端） */
function timelineModel(dates, today, monthCount) {
  var t = parseYmd(today);
  if (!t) return { months: [], marks: [], ranges: [], todayPos: 0 };
  var start = new Date(t.getFullYear(), t.getMonth(), 1);
  var end = new Date(start.getFullYear(), start.getMonth() + monthCount, 1);
  var utc = function (d) { return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()); };
  var span = utc(end) - utc(start);
  var pos = function (d) { return Math.max(0, Math.min(100, (utc(d) - utc(start)) / span * 100)); };
  var months = [];
  for (var i = 0; i < monthCount; i++) {
    var m = new Date(start.getFullYear(), start.getMonth() + i, 1);
    months.push({ year: m.getFullYear(), month: m.getMonth() + 1, pos: pos(m), showYear: i === 0 || m.getMonth() === 0, fiscalStart: i > 0 && m.getMonth() === 3 });
  }
  var rows = dates.map(function (d) { return withDays(d, today); })
    .filter(function (d) { return d.daysLeft !== null && d.daysLeft >= 0 && parseYmd(d.target) < end; })
    .sort(function (a, b) { return a.daysLeft - b.daysLeft; });
  var marks = rows.map(function (d) {
    return { id: d.id, pos: pos(parseYmd(d.target)), daysLeft: d.daysLeft, urgency: urgency(d.daysLeft), estimated: d["確定/推定"] === "推定", label: d.label, target: d.target };
  });
  var ranges = [];
  rows.forEach(function (d) {
    var s = parseYmd(d.開始日), e = parseYmd(d.終了日);
    if (!s || !e) return;
    var from = pos(s < t ? t : s), to = pos(e);
    if (to > from) ranges.push({ id: d.id, from: from, to: to });
  });
  return { months: months, marks: marks, ranges: ranges, todayPos: pos(t) };
}

/** 「これから n か月」を月ごとの升にしたもの（スマホの幅で使う）。升には、その月に判定する日がある、これからの予定を近い順に入れる */
function monthCells(dates, today, monthCount) {
  var t = parseYmd(today);
  if (!t) return [];
  var cells = [], byKey = {};
  for (var i = 0; i < monthCount; i++) {
    var m = new Date(t.getFullYear(), t.getMonth() + i, 1);
    var cell = { key: m.getFullYear() + "-" + (m.getMonth() < 9 ? "0" : "") + (m.getMonth() + 1), year: m.getFullYear(), month: m.getMonth() + 1,
      current: i === 0, showYear: i > 0 && m.getMonth() === 0, fiscalStart: i > 0 && m.getMonth() === 3, rows: [] };
    cells.push(cell); byKey[cell.key] = cell;
  }
  dates.map(function (d) { return withDays(d, today); })
    .filter(function (d) { return d.daysLeft !== null && d.daysLeft >= 0; })
    .sort(function (a, b) { return a.daysLeft - b.daysLeft; })
    .forEach(function (d) { var c = byKey[d.target.slice(0, 7)]; if (c) c.rows.push(d); });
  return cells;
}

/** 開いておく月: 選んだ月に予定があればその月、なければ予定のある最初の月（どこにも無ければ ""） */
function pickMonth(cells, wanted) {
  var has = cells.filter(function (c) { return c.rows.length > 0; });
  if (!has.length) return "";
  return has.some(function (c) { return c.key === wanted; }) ? wanted : has[0].key;
}

/**
 * 左右のフリックで移る先のタブ。左へ払うと右隣、右へ払うと左隣。端では止まる（一周しない）。
 * 横に 56 ピクセル以上、縦の動きの 1.7 倍以上、0.7 秒以内のときだけ。それ以外は ""（縦の送りや、ゆっくりのなぞりと取り違えない）。
 */
function swipeTarget(order, current, dx, dy, ms) {
  if (!isFinite(dx) || !isFinite(dy) || !isFinite(ms)) return "";
  if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.7 || ms > 700) return "";
  var i = order.indexOf(current);
  if (i < 0) return "";
  return order[i + (dx < 0 ? 1 : -1)] || "";
}

/** 一番上の題名。読みを小さく上に、名前を大きく出す */
function wordmark() {
  return '<div class="wordmark"><small>みちしるべ</small><span>道標</span></div>';
}

/** 端末の控えの古さ（savedAt・now はミリ秒） */
function freshness(savedAt, now) {
  if (!savedAt) return "";
  var min = Math.floor((now - savedAt) / 60000);
  if (min < 1) return "たった今";
  if (min < 60) return min + " 分前";
  if (min < 1440) return Math.floor(min / 60) + " 時間前";
  return Math.floor(min / 1440) + " 日前";
}

/** 使う合言葉を決める。リンクの合言葉を先に使い、前に合わなかった合言葉（badKey）は使わない。
 *  接続先が既定と違うとき（試験用）は、リンクの合言葉だけを使い、端末に覚えた合言葉は送らない */
function chooseKey(urlKey, storedKey, badKey, customApi) {
  if (customApi) return urlKey || "";
  var list = [urlKey, storedKey].filter(function (k) { return k && k !== badKey; });
  return list[0] || "";
}

/** リンクは http と https だけを通す */
function safeUrl(u) {
  var s = String(u === null || u === undefined ? "" : u).trim();
  return /^https?:\/\//i.test(s) ? s : "";
}

/** パソコン用アプリ（tools/desktop_app）の中で開いているか。アプリが User-Agent に足す名前で見分ける */
function isDesktopApp(ua) {
  return /(^|\s)CredentialDeadlineApp\//.test(String(ua === null || ua === undefined ? "" : ua));
}

if (typeof module !== "undefined") {
  module.exports = { readQuery, upcomingDates, pastDates, undatedRows, groupRequirements, credentialCards, statusLabel, nextStatus, labelOf, targetYmd,
    urgency, daysLabel, sizeClass, parseKeyInput, installUrl, parentStatuses, gapSummary, groupByMonth, filterDates, thresholdList, toggleThreshold, timelineModel, monthCells, pickMonth, wordmark, swipeTarget, freshness, chooseKey, safeUrl, isDesktopApp };
}

// ---------------------------------------------------------------- 画面（ブラウザでだけ動く）
// 幅で 3 段に分ける（スマホ = 下のタブ / 中 = 細いナビ / パソコン = ナビと 2 列）。
// 鍵（合言葉）は URL の k か、この端末の保存場所（localStorage）から読む。データの控えも端末に置き、つながらないときに出す。

if (typeof document !== "undefined") (function () {
  var KINDS = ["申請開始", "申請締切", "エントリー締切", "要件期限", "会費期限", "会場予約", "試験", "結果発表", "認定日", "講習", "学術集会", "演題締切", "抄録締切", "更新期限", "届出", "公式確認", "その他"];
  var REPEATS = ["", "毎年", "2年ごと", "5年ごと"];
  var TH_OPTIONS = [90, 60, 30, 14, 7, 3, 1, 0];
  var WD = ["日", "月", "火", "水", "木", "金", "土"];
  var STORE = { key: "cd.key", cache: "cd.cache", bad: "cd.bad" };
  var NAV = [["home", "ホーム", "home"], ["creds", "資格", "award"], ["dates", "日付", "cal"], ["conf", "設定", "conf"]];
  var state = {
    api: "", key: "", data: null, fresh: false, offline: false, savedAt: 0, busy: false, error: "",
    view: "home", credId: "", filter: "all", month: "", editId: "", draft: null, sheet: null, confirmDel: false, setDraft: null, confirmForget: false,
    needKey: false, keyError: "", persist: true, toast: "", slide: "", size: "compact", inLine: false, standalone: false, installEvt: null,
  };
  var device = document.getElementById("app");
  var root = document.getElementById("root");

  // ---- 小さな道具
  function esc(s) {
    return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  var store = {
    get: function (k) { try { return window.localStorage.getItem(k) || ""; } catch (e) { return ""; } },
    set: function (k, v) { if (!state.persist) return; try { window.localStorage.setItem(k, v); } catch (e) { /* 保存できない端末でも動かす */ } },
    del: function (k) { try { window.localStorage.removeItem(k); } catch (e) { /* 同上 */ } },
  };
  function localYmd() { var n = new Date(); return n.getFullYear() + "-" + (n.getMonth() < 9 ? "0" : "") + (n.getMonth() + 1) + "-" + (n.getDate() < 10 ? "0" : "") + n.getDate(); }
  /** 今日: 読み込んだばかりならサーバーの日付、控えを出しているときは端末の日付 */
  function today() { return state.fresh && state.data && state.data.today ? state.data.today : localYmd(); }
  function md(ymd) { var d = parseYmd(ymd); return d ? (d.getMonth() + 1) + "/" + d.getDate() + "（" + WD[d.getDay()] + "）" : "日付なし"; }
  function mdShort(ymd) { var d = parseYmd(ymd); return d ? (d.getMonth() + 1) + "/" + d.getDate() : ""; }
  function num(v, fallback) { var n = Number(v); return v === "" || v === null || v === undefined || isNaN(n) ? fallback : n; }
  function settings() { return (state.data && state.data.settings) || {}; }
  function horizon() { return num(settings().表示日数, 90); }
  function credOf(id) { return (state.data.credentials || []).filter(function (x) { return x.id === id; })[0] || null; }
  function hhmm(ms) { var d = new Date(ms); return d.getHours() + ":" + (d.getMinutes() < 10 ? "0" : "") + d.getMinutes(); }
  function byId(id) { return document.getElementById(id); }

  var ICON = {
    home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    award: '<circle cx="12" cy="9" r="6"/><path d="M8.5 14 7 22l5-3 5 3-1.5-8"/>',
    cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    conf: '<path d="M4 7h8M18 7h2M4 17h2M12 17h8"/><circle cx="15" cy="7" r="2.5"/><circle cx="9" cy="17" r="2.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>', check: '<path d="m5 12 5 5 9-10"/>', back: '<path d="m15 5-7 7 7 7"/>',
    sync: '<path d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5"/>', x: '<path d="M6 6l12 12M18 6 6 18"/>', arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    link: '<path d="M14 5h5v5M19 5l-8 8M11 7H6a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-5"/>',
  };
  function ic(n) { return '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[n] + "</svg>"; }
  function stClass(s) { return { "済": "s-done", "進行中": "s-doing", "不要": "s-skip" }[s] || "s-todo"; }
  function stIcon(s) { return '<span class="st ' + stClass(s) + '" role="img" aria-label="' + esc(s) + '">' + (s === "済" ? ic("check") : "") + "</span>"; }
  function pill(n) { return '<span class="pill ' + urgency(n) + '">' + daysLabel(n) + "</span>"; }
  function segs(statuses) { return '<span class="segs" aria-hidden="true">' + statuses.map(function (s) { return '<i class="' + stClass(s) + '"></i>'; }).join("") + "</span>"; }
  function option(value, label, selected) { return '<option value="' + esc(value) + '"' + (selected ? " selected" : "") + ">" + esc(label) + "</option>"; }

  // ---- API（今までと同じ: GET ?action=all、POST は本文に op と k）
  function apiGet() {
    return fetch(state.api + "?action=all&k=" + encodeURIComponent(state.key)).then(function (r) { return r.json(); });
  }
  function apiPost(body) {
    body.k = state.key;
    return fetch(state.api, { method: "POST", body: JSON.stringify(body) }).then(function (r) { return r.json(); });
  }
  function load() {
    state.busy = true; state.error = ""; refresh();
    return apiGet().then(function (res) {
      state.busy = false;
      if (!res.ok) {
        if (res.error === "forbidden") {
          if (state.persist) { store.set(STORE.bad, state.key); store.del(STORE.key); store.del(STORE.cache); }
          state.data = null; state.needKey = true; state.keyError = "合言葉が合いません。LINE に届いた新しいリンクを貼ってください。";
        } else state.error = "読み込みに失敗しました: " + res.error;
        refresh(); return;
      }
      state.data = res; state.fresh = true; state.offline = false; state.savedAt = Date.now();
      store.set(STORE.key, state.key);
      store.set(STORE.cache, JSON.stringify({ savedAt: state.savedAt, data: res }));
      refresh();
    }).catch(function (e) {
      state.busy = false; state.offline = true;
      state.error = state.data ? "" : "読み込みに失敗しました（" + e.message + "）。電波のある所で開き直してください。";
      refresh();
    });
  }
  function submit(body, okText) {
    state.busy = true; state.error = ""; render();
    return apiPost(body).then(function (res) {
      if (!res.ok) {
        state.busy = false;
        state.error = res.error === "forbidden" ? "合言葉が合いません。設定から入れ直してください。" : "保存に失敗しました: " + (res.error || "");
        render(); return false;
      }
      state.editId = ""; state.draft = null; state.sheet = null; state.confirmDel = false; state.setDraft = null;
      toast(okText || "保存しました");
      return load().then(function () { return true; });
    }).catch(function (e) {
      state.busy = false; state.error = "保存に失敗しました（" + e.message + "）。つながる所でもう一度押してください。"; render(); return false;
    });
  }

  // ---- 共通の部品
  function navButtons(wrap) {
    return NAV.map(function (n) {
      return '<button type="button" data-act="nav" data-v="' + n[0] + '"' + (state.view === n[0] ? ' aria-current="page"' : "") + ">" +
        (wrap ? '<span class="ic-wrap">' + ic(n[2]) + "</span>" : ic(n[2])) + "<span>" + n[1] + "</span></button>";
    }).join("");
  }
  function syncText() {
    if (state.busy) return "通信中…";
    if (state.offline) return "つながりません";
    return state.savedAt ? hhmm(state.savedAt) + " に更新" : "読み直す";
  }
  function banner() {
    var h = "";
    if (state.offline && state.data) h += '<p class="note-bar" role="status">つながりません。前回（' + esc(freshness(state.savedAt, Date.now())) + "）の控えを表示しています。直すには電波が要ります。</p>";
    if (state.error && !state.sheet && !state.editId) h += '<p class="error" role="alert">' + esc(state.error) + "</p>";
    return h;
  }
  function shell(body) {
    return '<aside class="rail">' + wordmark() +
      '<nav aria-label="メニュー">' + navButtons(false) + "</nav>" +
      '<button type="button" class="rail-foot" data-act="sync" data-k="sync-rail">' + ic("sync") + "<span><b>" + esc(syncText()) + "</b>お知らせは LINE へ</span></button></aside>" +
      '<header class="topbar">' + wordmark() +
      '<button type="button" class="sync" data-act="sync" data-k="sync-top">' + ic("sync") + esc(syncText()) + "</button></header>" +
      '<main id="main"><div class="inner' + (state.slide ? " slide-" + state.slide : "") + '">' + banner() + body + "</div></main>" +
      '<nav class="tabbar" aria-label="メニュー">' + navButtons(true) + "</nav>" +
      (state.busy ? '<div class="progress" aria-hidden="true"></div>' : "") +
      (state.view === "dates" && state.data ? '<button type="button" class="fab" data-act="newdate" aria-label="日付を追加">' + ic("plus") + "</button>" : "") +
      (state.sheet ? sheet() : "") +
      (state.toast ? '<div class="toast" role="status">' + esc(state.toast) + "</div>" : "");
  }
  function dateRow(d) {
    var t = parseYmd(d.target || d.開始日), c = d.資格id ? credOf(d.資格id) : null;
    return '<button type="button" class="drow" data-act="date" data-id="' + esc(d.id) + '" data-k="d-' + esc(d.id) + '">' +
      '<span class="d-day">' + (t ? "<b>" + t.getDate() + "</b><small>" + (t.getMonth() + 1) + "月 " + WD[t.getDay()] + "</small>" : "<small>日付なし</small>") + "</span>" +
      '<span class="d-main"><span class="d-name">' + esc(d.名称) + "</span>" +
      '<span class="d-tags"><span class="tag">' + esc(d.種別) + "</span>" + (c ? "<span>" + esc(c.名称) + "</span>" : "") +
      (d.inProgress ? '<span class="tag open">受付中</span>' : "") + (d["確定/推定"] === "推定" ? '<span class="tag est">推定</span>' : "") + "</span></span>" +
      pill(d.daysLeft) + "</button>";
  }
  function credCard(card, current) {
    var c = card.cred;
    return '<button type="button" class="card cred-card" data-act="cred" data-id="' + esc(c.id) + '" data-k="c-' + esc(c.id) + '"' + (current ? ' aria-current="true"' : "") + ">" +
      '<span class="cc-top"><span><span class="cc-name">' + esc(c.名称) + '</span><span class="cc-org">' + esc(c.種別 || "") + "・目標 " + esc(c.目標年度) + " 年度</span></span>" +
      '<span class="cc-frac" aria-label="要件 ' + card.total + " 件のうち " + card.done + ' 件が済み"><b>' + card.done + "</b>/" + card.total + "</span></span>" +
      segs(parentStatuses(state.data.requirements, c.id)) +
      '<span class="cc-next">' + (card.next ? "<span>次　" + mdShort(card.next.target) + "　" + esc(card.next.名称) + "</span>" + pill(card.next.daysLeft) : "<span>予定はありません</span>") + "</span></button>";
  }
  function cards() { return credentialCards(state.data.credentials, state.data.requirements, state.data.dates, today()); }

  // ---- 「これから 12 か月」: スマホの幅では月ごとの升（押した月の予定を下に出す）、広い幅では横の帯
  function monthGrid() {
    var cells = monthCells(state.data.dates, today(), 12), open = pickMonth(cells, state.month);
    var grid = cells.map(function (c) {
      var n = c.rows.length, note = c.current ? '<small class="now">今月</small>' : c.showYear ? "<small>" + c.year + "</small>" : c.fiscalStart ? "<small>新年度</small>" : "";
      var head = '<span class="mg-h"><span><b>' + c.month + "</b>月</span>" + note + "</span>";
      var dots = c.rows.slice(0, 4).map(function (r) { return '<i class="' + urgency(r.daysLeft) + (r["確定/推定"] === "推定" ? " est" : "") + '"></i>'; }).join("") + (n > 4 ? "<em>+" + (n - 4) + "</em>" : "");
      var label = c.year + " 年 " + c.month + " 月、" + (n ? "予定 " + n + " 件" : "予定なし");
      if (!n) return '<div class="mg-c none" role="img" aria-label="' + label + '">' + head + '<span class="mg-d"></span></div>';
      return '<button type="button" class="mg-c" data-act="month" data-v="' + c.key + '" data-k="mg-' + c.key + '" aria-pressed="' + (c.key === open) + '" aria-label="' + label + '">' + head + '<span class="mg-d">' + dots + "</span></button>";
    }).join("");
    var sel = cells.filter(function (c) { return c.key === open; })[0];
    return '<div class="mg">' + grid + "</div>" + (sel
      ? '<div class="mg-list"><p class="mg-t"><span><b>' + sel.month + "</b>月の予定</span><span>" + sel.rows.length + " 件</span></p>" + sel.rows.map(function (r) { return dateRow(r).replace('data-k="d-', 'data-k="md-'); }).join("") + "</div>"
      : '<p class="empty">これから 12 か月の予定はありません。</p>');
  }
  function timeline() {
    var title = '<div class="sec-title"><h2>これから 12 か月</h2><span class="legend"><span><i></i>確定</span><span><i class="h"></i>推定</span></span></div>';
    if (state.size === "compact") return '<section class="card strip">' + title + monthGrid() + "</section>";
    var m = timelineModel(state.data.dates, today(), 12), h = '<div class="tl-base"></div>';
    m.months.forEach(function (x, i) {
      h += '<span class="tl-m" style="left:' + x.pos + '%">' + (x.showYear && !(i === 0 && state.size !== "expanded") ? "<b>" + x.year + "</b>" : "") + x.month + (state.size === "expanded" ? "月" : "") + "</span>";
      if (i > 0) h += '<span class="tl-g' + (x.fiscalStart ? " fy" : "") + '" style="left:' + x.pos + '%"></span>';
      if (x.fiscalStart) h += '<span class="tl-fy" style="left:' + x.pos + '%">新年度</span>';
    });
    m.ranges.forEach(function (r) { h += '<span class="tl-range" style="left:' + r.from + "%;width:" + (r.to - r.from) + '%"></span>'; });
    h += '<span class="tl-today" style="left:' + m.todayPos + '%"></span>';
    m.marks.forEach(function (x) {
      var text = esc(x.label) + "　" + md(x.target) + "　" + daysLabel(x.daysLeft);
      h += '<button type="button" class="tl-mark ' + x.urgency + (x.estimated ? " est" : "") + '" style="left:' + x.pos + '%" data-act="date" data-id="' + esc(x.id) + '" title="' + text + '" aria-label="' + text + '"><i></i></button>';
    });
    return '<section class="card strip">' + title + '<div class="tl">' + h + "</div></section>";
  }

  // ---- ホーム
  function viewHome() {
    var d = state.data, t = today();
    var next = upcomingDates(d.dates, t, 3650)[0], up = upcomingDates(d.dates, t, horizon());
    var g = gapSummary(d.credentials, d.requirements, d.dates, t), gap = "";
    if (g) {
      gap = '<div class="hero-gap"><p class="eyebrow">申請までに足りないもの</p>' +
        "<h3>" + esc(g.date.名称) + "<span>締切 " + md(g.deadline) + "・" + daysLabel(g.deadlineDays) + "</span></h3>" +
        (g.unmet.length ? '<ul class="gap-list">' + g.unmet.slice(0, 4).map(function (r) {
          return "<li>" + stIcon(r.derived.status) + '<span class="t">' + esc(r.内容) + '</span><span class="v">' + esc(statusLabel(r)) + "</span></li>";
        }).join("") + "</ul>" + (g.unmet.length > 4 ? '<p class="more-note">ほか ' + (g.unmet.length - 4) + " 件</p>" : "") : '<p class="empty">要件はそろっています。</p>') +
        '<button type="button" class="linkbtn" data-act="cred" data-id="' + esc(g.cred.id) + '">' + esc(g.cred.名称) + "の要件をすべて見る" + ic("arrow") + "</button></div>";
    }
    var hero = next ? '<section class="card hero"><button type="button" class="hero-next" data-act="date" data-id="' + esc(next.id) + '">' +
      '<span class="eyebrow">次の締切</span>' +
      '<span class="count ' + urgency(next.daysLeft) + '">' + (next.daysLeft === 0 ? '<span class="num today">今日</span>' : '<span class="pre">あと</span><span class="num">' + next.daysLeft + '</span><span class="unit">日</span>') + "</span>" +
      '<span class="hero-title">' + esc(next.名称) + "</span>" +
      '<span class="meta"><span>' + md(next.target) + '</span><span class="tag">' + esc(next.種別) + "</span>" + (next.inProgress ? '<span class="tag">受付中</span>' : "") + (next["確定/推定"] === "推定" ? '<span class="tag">推定</span>' : "") + "</span>" +
      "</button>" + gap + "</section>" : '<section class="card"><p class="empty">これからの予定はありません。「日付」から足せます。</p></section>';
    return hero + timeline() +
      '<div class="home-cols"><section><div class="sec-title"><h2>資格の進み具合</h2></div><div class="cred-grid">' + cards().map(function (c) { return credCard(c, false); }).join("") + "</div></section>" +
      '<section><div class="sec-title"><h2>これから ' + horizon() + ' 日</h2><button type="button" class="more" data-act="nav" data-v="dates">すべての日付' + ic("arrow") + "</button></div>" +
      '<div class="card dlist">' + (up.length ? up.map(dateRow).join("") : '<p class="empty">この期間の予定はありません。</p>') + "</div></section></div>";
  }

  // ---- 資格
  function isYearsRow(r) { return !!(r.起算日 || (r.区分 === "会員" && r.単位 === "年")); }
  function newDraft(r) {
    return { cur: String(r.derived && r.derived.current !== null && r.derived.current !== undefined ? r.derived.current : (r.現在値 || 0)),
      st: r.derived ? r.derived.status : (r.状態 || "未"), memo: r["根拠・メモ"] || "", start: r.起算日 || "" };
  }
  function reqEditor(r, hasChildren) {
    var f = state.draft, target = num(r.目標値, null), ctl;
    if (isYearsRow(r)) ctl = '<label class="f">起算日（入会日など。ここから毎日自動で数えます）<input type="date" id="rq-start" value="' + esc(f.start) + '"></label>';
    else if (target !== null && !hasChildren) ctl = '<div class="f"><span>現在値（目標 ' + esc(r.目標値) + esc(r.単位 || "") + '）</span><div class="stepper">' +
      '<button type="button" data-act="step" data-d="-1" data-k="rq-minus" aria-label="1 減らす">−</button>' +
      '<input type="number" id="rq-cur" inputmode="decimal" step="any" min="0" value="' + esc(f.cur) + '" aria-label="現在値">' +
      '<button type="button" data-act="step" data-d="1" data-k="rq-plus" aria-label="1 増やす">＋</button></div></div>';
    else if (!hasChildren) ctl = '<div class="f"><span>状態</span><div class="seg" role="group" aria-label="状態">' + ["未", "進行中", "済", "不要"].map(function (x) {
      return '<button type="button" data-act="setst" data-v="' + x + '" data-k="rq-st-' + x + '" aria-pressed="' + (f.st === x) + '">' + x + "</button>";
    }).join("") + "</div></div>";
    else ctl = '<p class="note">この項目の状態は、下の内訳から自動で決まります。</p>';
    var src = safeUrl(r.出典URL);
    return '<div class="editor">' + ctl +
      '<label class="f">根拠・メモ<textarea id="rq-memo" rows="2" placeholder="証明書の有無など">' + esc(f.memo) + "</textarea></label>" +
      (src ? '<a class="ext" href="' + esc(src) + '" target="_blank" rel="noopener">' + ic("link") + "出典を開く</a>" : "") +
      (state.error ? '<p class="error" role="alert">' + esc(state.error) + "</p>" : "") +
      '<div class="row"><button type="button" class="btn" data-act="savereq" data-k="rq-save"' + (state.busy ? " disabled" : "") + ">保存</button>" +
      '<button type="button" class="btn ghost" data-act="req" data-id="' + esc(r.id) + '">閉じる</button></div></div>';
  }
  function reqRow(r, children, child) {
    var st = r.derived ? r.derived.status : (r.状態 || "未"), open = state.editId === r.id, target = num(r.目標値, null);
    var sub = [r.対象期間 ? "対象 " + r.対象期間 : "", r.期限 ? "期限 " + r.期限 : "", r["根拠・メモ"] || ""].filter(Boolean).join("・");
    var val;
    if (target !== null) {
      var cur = r.derived && r.derived.current !== null && r.derived.current !== undefined ? r.derived.current : 0;
      val = "<b>" + esc(cur) + "</b> / " + esc(r.目標値) + " " + esc(r.単位 || "") + '<span class="mini"><i style="width:' + Math.max(0, Math.min(100, target ? cur / target * 100 : 0)) + '%"></i></span>';
    } else val = esc(st);
    return '<div class="req' + (child ? " child" : "") + '"><button type="button" class="req-head" data-act="req" data-id="' + esc(r.id) + '" data-k="r-' + esc(r.id) + '" aria-expanded="' + open + '">' +
      stIcon(st) + '<span class="req-text">' + esc(r.内容) + (r["確定/推定"] === "推定" ? ' <span class="tag est">推定</span>' : "") + (sub ? "<small>" + esc(sub) + "</small>" : "") + "</span>" +
      '<span class="req-val">' + val + "</span></button>" + (open ? reqEditor(r, children.length > 0) : "") +
      children.map(function (c) { return reqRow(c, [], true); }).join("") + "</div>";
  }
  function credDetail(cred) {
    var d = state.data, card = credentialCards([cred], d.requirements, d.dates, today())[0];
    var groups = groupRequirements(d.requirements.filter(function (r) { return r.資格id === cred.id; }));
    var ds = upcomingDates(d.dates, today(), 3650).filter(function (x) { return x.資格id === cred.id; });
    var official = safeUrl(cred.公式URL);
    return '<div class="detail"><button type="button" class="back" data-act="credlist">' + ic("back") + "資格の一覧</button>" +
      '<section class="card cred-head"><div class="row"><div><p class="org">' + esc([cred["学会・機関"], cred.種別, "目標 " + cred.目標年度 + " 年度"].filter(Boolean).join("・")) + "</p><h1>" + esc(cred.名称) + "</h1></div>" +
      '<span class="cc-frac" aria-label="要件 ' + card.total + " 件のうち " + card.done + ' 件が済み"><b>' + card.done + "</b>/" + card.total + "</span></div>" +
      segs(parentStatuses(d.requirements, cred.id)) +
      '<p class="org">' + (card.unmetCount ? "あと " + card.unmetCount + " 件で要件がそろいます。行を押すと数や状態を直せます。" : "要件はそろっています。") + (cred.要件確認日 ? "　要件の確認日 " + esc(cred.要件確認日) : "") + "</p>" +
      (cred.メモ ? '<p class="org">' + esc(cred.メモ) + "</p>" : "") +
      (official ? '<a class="ext" href="' + esc(official) + '" target="_blank" rel="noopener">' + ic("link") + "公式ページを開く</a>" : "") + "</section>" +
      '<section><div class="sec-title"><h2>要件</h2></div><div class="card reqs">' + (groups.length ? groups.map(function (g) { return reqRow(g.parent, g.children, false); }).join("") : '<p class="empty">要件はありません。</p>') + "</div></section>" +
      '<section><div class="sec-title"><h2>この資格の日付</h2></div><div class="card dlist">' + (ds.length ? ds.map(dateRow).join("") : '<p class="empty">予定はありません。</p>') + "</div></section></div>";
  }
  function viewCreds() {
    var wide = state.size === "expanded", list = state.data.credentials;
    var id = state.credId && credOf(state.credId) ? state.credId : (wide && list.length ? list[0].id : "");
    var head = '<div class="page-head"><div><h1>資格</h1><p>要件の進み具合を資格ごとに見て、直します。</p></div></div>';
    var grid = '<div class="cred-grid">' + cards().map(function (c) { return credCard(c, wide && c.cred.id === id); }).join("") + "</div>";
    if (!id) return head + (list.length ? grid : '<p class="empty">資格がありません。</p>');
    if (!wide) return credDetail(credOf(id));
    return head + '<div class="ld">' + grid + credDetail(credOf(id)) + "</div>";
  }

  // ---- 日付
  function formFromRow(row) {
    return { id: row.id || "", 資格id: row.資格id || "", 種別: row.種別 || "その他", 名称: row.名称 || "", 開始日: row.開始日 || "", 終了日: row.終了日 || "",
      "確定/推定": row["確定/推定"] || "確定", 出典URL: row.出典URL || "", メモ: row.メモ || "", 要件確認: row.要件確認 === "する" || row.要件確認 === true, 繰り返し: row.繰り返し || "" };
  }
  function viewDates() {
    var d = state.data, t = today(), f = state.filter;
    var up = filterDates(upcomingDates(d.dates, t, 3650), f), ps = filterDates(pastDates(d.dates, t), f);
    var undated = filterDates(undatedRows(d.dates), f).map(function (x) { return withDays(x, t); });
    var chips = [["all", "すべて"]].concat(d.credentials.map(function (c) { return [c.id, c.名称]; }), [["none", "学会・その他"], ["est", "推定だけ"]]);
    var list = groupByMonth(up).map(function (g) {
      return '<p class="month-h"><b>' + g.month + "</b>月　" + g.year + '</p><div class="card dlist">' + g.rows.map(dateRow).join("") + "</div>";
    }).join("");
    return '<div class="page-head"><div><h1>日付</h1><p>締切・試験・学術集会。行を押すと直せます。</p></div>' +
      '<button type="button" class="btn only-wide" data-act="newdate">' + ic("plus") + "日付を追加</button></div>" +
      '<div class="chips" role="group" aria-label="しぼりこみ">' + chips.map(function (c) {
        return '<button type="button" class="chip" data-act="filter" data-v="' + esc(c[0]) + '" data-k="f-' + esc(c[0]) + '" aria-pressed="' + (f === c[0]) + '">' + esc(c[1]) + "</button>";
      }).join("") + "</div>" +
      "<div>" + (list || '<p class="empty">あてはまる予定はありません。</p>') + "</div>" +
      (undated.length ? '<section><p class="month-h">日付が読めない行</p><div class="card dlist">' + undated.map(dateRow).join("") + "</div></section>" : "") +
      (ps.length ? '<details class="past"><summary>過ぎた日付（' + ps.length + ' 件）</summary><div class="card dlist">' + ps.map(dateRow).join("") + "</div></details>" : "");
  }
  function sheet() {
    var f = state.sheet, ids = [""].concat(state.data.credentials.map(function (c) { return c.id; }));
    var del = "";
    if (f.id) del = state.confirmDel
      ? '<button type="button" class="btn danger" data-act="deldate" data-k="del2"' + (state.busy ? " disabled" : "") + '>本当に削除する</button><button type="button" class="btn ghost" data-act="canceldel">やめる</button>'
      : '<button type="button" class="btn danger" data-act="askdel" data-k="del1">削除</button>';
    return '<div class="scrim" data-act="closesheet"><form class="sheet" id="date-form" role="dialog" aria-modal="true" aria-labelledby="sheet-title" novalidate>' +
      '<div class="sheet-head"><h2 id="sheet-title">' + (f.id ? "日付を直す" : "日付を追加") + '</h2><button type="button" data-act="closesheet" aria-label="閉じる">' + ic("x") + "</button></div>" +
      '<div class="sheet-body">' +
      '<label class="f">名称<input type="text" id="f-name" value="' + esc(f.名称) + '" placeholder="例: 春の総会 演題登録" autocomplete="off"></label>' +
      '<div class="two"><label class="f">種別<select id="f-kind">' + KINDS.concat(KINDS.indexOf(f.種別) < 0 ? [f.種別] : []).map(function (k) { return option(k, k, k === f.種別); }).join("") + "</select></label>" +
      '<label class="f">資格<select id="f-cred">' + ids.map(function (i) { return option(i, i ? credOf(i).名称 : "（なし）", i === f.資格id); }).join("") + "</select></label></div>" +
      '<div class="two"><label class="f">日付（期間なら開始日）<input type="date" id="f-start" value="' + esc(f.開始日) + '"></label>' +
      '<label class="f">終了日（期間のとき）<input type="date" id="f-end" value="' + esc(f.終了日) + '"></label></div>' +
      '<div class="two"><label class="f">確定 / 推定<select id="f-sure">' + ["確定", "推定"].map(function (k) { return option(k, k, k === f["確定/推定"]); }).join("") + "</select></label>" +
      '<label class="f">繰り返し<select id="f-repeat">' + REPEATS.map(function (k) { return option(k, k || "（なし）", k === f.繰り返し); }).join("") + "</select></label></div>" +
      '<label class="c"><input type="checkbox" id="f-check"' + (f.要件確認 ? " checked" : "") + "><span>近づいたら、足りない要件も知らせる（申請締切など）</span></label>" +
      '<label class="f">メモ<textarea id="f-memo" rows="2">' + esc(f.メモ) + "</textarea></label>" +
      '<label class="f">出典 URL<input type="url" id="f-url" value="' + esc(f.出典URL) + '" placeholder="https://" autocomplete="off"></label>' +
      (state.error ? '<p class="error" role="alert">' + esc(state.error) + "</p>" : "") + "</div>" +
      '<div class="sheet-foot">' + del + '<span class="sp"></span><button type="button" class="btn ghost" data-act="closesheet">キャンセル</button>' +
      '<button type="submit" class="btn" data-k="f-save"' + (state.busy ? " disabled" : "") + ">保存</button></div></form></div>";
  }

  // ---- 設定
  function settingsDraft() {
    var s = settings();
    return { th: thresholdList(s.しきい値 === undefined || s.しきい値 === "" ? "60,30,14,7,3,1,0" : s.しきい値).join(","), lead: String(num(s.要件アラート先行日数, 90)),
      monthly: String(s.月初まとめ).toUpperCase() !== "FALSE", time: s.通知時刻 || "07:30", days: String(num(s.表示日数, 90)) };
  }
  function viewConf() {
    if (!state.setDraft) state.setDraft = settingsDraft();
    var f = state.setDraft, on = thresholdList(f.th);
    var opts = TH_OPTIONS.concat(on.filter(function (n) { return TH_OPTIONS.indexOf(n) < 0; })).sort(function (a, b) { return b - a; });
    var install;
    if (state.standalone) install = '<p class="help">この端末には、アプリとして入っています。</p>';
    else if (state.inLine) install = '<p class="help">LINE の中からは入れられないので、いったんブラウザで開きます。開いたら、iPhone は共有から「ホーム画面に追加」、Android はメニューから「アプリをインストール」を選びます。</p>' +
      '<button type="button" class="btn ghost start" data-act="openout">' + ic("link") + "ブラウザで開く</button>";
    else install = (state.installEvt ? '<button type="button" class="btn start" data-act="install">' + ic("plus") + "この端末に入れる</button>" : "") +
      '<dl class="kv"><dt>パソコン</dt><dd>Edge か Chrome のアドレスバーの右にある「インストール」を押す。</dd>' +
      "<dt>iPhone</dt><dd>Safari の共有から「ホーム画面に追加」を選ぶ。</dd><dt>Android</dt><dd>Chrome のメニューから「アプリをインストール」を選ぶ。</dd></dl>";
    return '<div class="page-head"><div><h1>設定</h1><p>お知らせの出し方と、この端末での使い方。</p></div></div><div class="set-grid">' +
      '<form class="card set" id="set-form" novalidate><h2>LINE のお知らせ</h2>' +
      '<div><p class="help gap">締切の何日前に知らせるか（押して切り替え）</p><div class="th" role="group" aria-label="知らせる日">' + opts.map(function (n) {
        return '<button type="button" data-act="th" data-v="' + n + '" data-k="th-' + n + '" aria-pressed="' + (on.indexOf(n) >= 0) + '">' + (n === 0 ? "当日" : n) + "</button>";
      }).join("") + "</div></div>" +
      '<div class="two"><label class="f">知らせる時刻<input type="time" id="set-time" value="' + esc(f.time) + '"></label>' +
      '<label class="f">要件の知らせを始める日数<input type="number" id="set-lead" min="0" inputmode="numeric" value="' + esc(f.lead) + '"></label></div>' +
      '<label class="c"><input type="checkbox" id="set-monthly"' + (f.monthly ? " checked" : "") + "><span>毎月 1 日にまとめを送る</span></label>" +
      '<label class="f">ホームの「これから」に出す日数<input type="number" id="set-days" min="1" inputmode="numeric" value="' + esc(f.days) + '"></label>' +
      '<button type="submit" class="btn start" data-k="set-save"' + (state.busy ? " disabled" : "") + ">保存</button></form>" +
      '<section class="card set"><h2>このアプリを入れる</h2>' + install + "</section>" +
      '<section class="card set"><h2>つながり</h2><dl class="kv"><dt>データ</dt><dd>Google スプレッドシート</dd>' +
      "<dt>最後の更新</dt><dd>" + (state.savedAt ? esc(freshness(state.savedAt, Date.now())) + "（" + hhmm(state.savedAt) + "）" : "まだ") + "</dd>" +
      "<dt>今日の日付</dt><dd>" + esc(today()) + "</dd><dt>色の決まり</dt><dd>7 日以内は赤、30 日以内は橙。日数の文字でも示します。</dd></dl>" +
      '<button type="button" class="btn ghost start" data-act="sync">' + ic("sync") + "今すぐ読み直す</button></section>" +
      '<section class="card set"><h2>この端末の合言葉</h2><p class="help">合言葉とデータの控えを、この端末に覚えさせています。端末を手放すときは消してください。</p>' +
      (state.confirmForget ? '<div class="row"><button type="button" class="btn danger" data-act="forget" data-k="fg2">本当に消す</button><button type="button" class="btn ghost" data-act="cancelforget">やめる</button></div>'
        : '<button type="button" class="btn danger start" data-act="askforget" data-k="fg1">この端末から消す</button>') + "</section></div>";
  }

  // ---- 合言葉を入れる画面
  function viewKey() {
    return '<div class="keyscreen"><form class="card keycard" id="key-form" novalidate>' +
      wordmark() +
      "<p>LINE に届いたリンクを貼るか、合言葉を入れてください。この端末が覚えるので、次からは要りません。</p>" +
      '<label class="f">リンクまたは合言葉<input type="text" id="key-input" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://… または合言葉"></label>' +
      (state.keyError ? '<p class="error" role="alert">' + esc(state.keyError) + "</p>" : "") +
      '<button type="submit" class="btn"' + (state.busy ? " disabled" : "") + ">開く</button></form></div>";
  }

  // ---- 描く
  var lastView = "";
  function render() {
    device.setAttribute("data-size", state.size);
    if (state.needKey || !state.key) { root.innerHTML = viewKey(); lastView = "key"; return; }
    if (!state.api) { root.innerHTML = '<div class="keyscreen"><p class="error">接続先（API）が設定されていません</p></div>'; return; }
    var main = byId("main"), here = state.view + "/" + state.credId, keep = main && lastView === here ? main.scrollTop : 0;
    var k = document.activeElement && document.activeElement.getAttribute ? document.activeElement.getAttribute("data-k") : "";
    var body = !state.data ? (state.error ? "" : '<div class="skeleton" aria-label="読み込み中"><i></i><i></i><i></i></div>')
      : state.view === "creds" ? viewCreds() : state.view === "dates" ? viewDates() : state.view === "conf" ? viewConf() : viewHome();
    root.innerHTML = shell(body);
    lastView = here;
    byId("main").scrollTop = keep;
    if (k) { var e = root.querySelector('[data-k="' + k + '"]'); if (e) e.focus({ preventScroll: true }); }
  }
  /** 入力中の値を控えてから描き直す（読み込みの完了など、操作によらない描き直し用） */
  function refresh() { syncDrafts(); render(); }
  function syncDrafts() {
    if (state.draft && state.editId && byId("rq-memo")) {
      state.draft.memo = byId("rq-memo").value;
      if (byId("rq-cur")) state.draft.cur = byId("rq-cur").value;
      if (byId("rq-start")) state.draft.start = byId("rq-start").value;
    }
    if (state.sheet && byId("f-name")) {
      var f = state.sheet;
      f.名称 = byId("f-name").value; f.種別 = byId("f-kind").value; f.資格id = byId("f-cred").value; f.開始日 = byId("f-start").value; f.終了日 = byId("f-end").value;
      f["確定/推定"] = byId("f-sure").value; f.繰り返し = byId("f-repeat").value; f.要件確認 = byId("f-check").checked; f.メモ = byId("f-memo").value; f.出典URL = byId("f-url").value;
    }
    if (state.setDraft && byId("set-lead")) {
      state.setDraft.lead = byId("set-lead").value; state.setDraft.time = byId("set-time").value; state.setDraft.days = byId("set-days").value; state.setDraft.monthly = byId("set-monthly").checked;
    }
  }
  var toastTimer = 0;
  function toast(text) {
    state.toast = text; clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { state.toast = ""; var e = root.querySelector(".toast"); if (e) e.parentNode.removeChild(e); }, 2400);
  }
  function go(view, credId) {
    state.view = view; state.credId = credId || ""; state.editId = ""; state.draft = null; state.sheet = null; state.confirmDel = false; state.confirmForget = false; state.error = "";
    if (view !== "conf") state.setDraft = null;
    render();
  }
  function findReq(id) { return state.data.requirements.filter(function (r) { return r.id === id; })[0]; }

  // ---- 操作
  var ACT = {
    nav: function (el) { go(el.getAttribute("data-v")); },
    cred: function (el) { go("creds", el.getAttribute("data-id")); },
    credlist: function () { go("creds"); },
    sync: function () { if (!state.busy) load(); },
    filter: function (el) { state.filter = el.getAttribute("data-v"); render(); },
    month: function (el) { state.month = el.getAttribute("data-v"); render(); },
    req: function (el) {
      var id = el.getAttribute("data-id");
      if (state.editId === id) { state.editId = ""; state.draft = null; } else { state.editId = id; state.draft = newDraft(findReq(id)); }
      state.error = ""; render();
    },
    step: function (el) { state.draft.cur = String(Math.max(0, num(state.draft.cur, 0) + Number(el.getAttribute("data-d")))); render(); },
    setst: function (el) { state.draft.st = el.getAttribute("data-v"); render(); },
    savereq: function () {
      var r = findReq(state.editId), f = state.draft, body = { op: "updateRequirement", id: r.id, "根拠・メモ": f.memo };
      var hasChildren = state.data.requirements.some(function (x) { return x.親要件id === r.id; });
      if (isYearsRow(r)) body.起算日 = f.start;
      else if (num(r.目標値, null) !== null && !hasChildren) body.現在値 = f.cur;
      else if (!hasChildren) body.状態 = f.st;
      submit(body);
    },
    date: function (el) {
      var id = el.getAttribute("data-id"), row = state.data.dates.filter(function (x) { return x.id === id; })[0];
      if (!row) return;
      state.sheet = formFromRow(row); state.confirmDel = false; state.error = ""; render();
    },
    newdate: function () {
      state.sheet = formFromRow({ id: "", 種別: "演題締切", "確定/推定": "確定" }); state.confirmDel = false; state.error = ""; render();
      var n = byId("f-name"); if (n) n.focus();
    },
    closesheet: function (el, ev) { if (el.className === "scrim" && ev.target !== el) return; state.sheet = null; state.confirmDel = false; state.error = ""; render(); },
    askdel: function () { state.confirmDel = true; render(); },
    canceldel: function () { state.confirmDel = false; render(); },
    deldate: function () { submit({ op: "deleteDate", id: state.sheet.id }, "削除しました"); },
    th: function (el) { state.setDraft.th = toggleThreshold(state.setDraft.th, Number(el.getAttribute("data-v"))); render(); },
    askforget: function () { state.confirmForget = true; render(); },
    cancelforget: function () { state.confirmForget = false; render(); },
    forget: function () {
      store.del(STORE.key); store.del(STORE.cache);
      state.key = ""; state.data = null; state.savedAt = 0; state.needKey = true; state.keyError = ""; state.confirmForget = false; state.view = "home"; render();
    },
    openout: function () {
      var url = installUrl(location.origin + location.pathname, state.key, state.api, DEFAULT_API);
      try { liff.openWindow({ url: url, external: true }); } catch (e) { window.open(url, "_blank"); }
    },
    install: function () { var e = state.installEvt; state.installEvt = null; if (e && e.prompt) e.prompt(); render(); },
  };
  root.addEventListener("click", function (ev) {
    var el = ev.target.closest ? ev.target.closest("[data-act]") : null;
    if (!el || !root.contains(el)) return;
    var fn = ACT[el.getAttribute("data-act")];
    if (!fn) return;
    syncDrafts();
    fn(el, ev);
  });
  root.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var id = ev.target.id;
    if (id === "key-form") {
      var key = parseKeyInput(byId("key-input").value);
      if (!key) { state.keyError = "合言葉が読めませんでした。LINE に届いたリンクをそのまま貼ってください。"; render(); return; }
      state.key = key; state.needKey = false; state.keyError = ""; if (state.persist) store.del(STORE.bad);
      load();
    } else if (id === "date-form") {
      syncDrafts();
      var f = state.sheet;
      if (!f.名称.trim()) { state.error = "名称を入れてください"; render(); return; }
      submit({ op: "upsertDate", id: f.id || undefined, 名称: f.名称.trim(), 種別: f.種別, 資格id: f.資格id, 開始日: f.開始日, 終了日: f.終了日,
        "確定/推定": f["確定/推定"], 要件確認: f.要件確認 ? "する" : "", 繰り返し: f.繰り返し, メモ: f.メモ, 出典URL: f.出典URL });
    } else if (id === "set-form") {
      syncDrafts();
      var s = state.setDraft;
      submit({ op: "updateSettings", しきい値: s.th, 要件アラート先行日数: s.lead, 月初まとめ: s.monthly ? "TRUE" : "FALSE", 通知時刻: s.time, 表示日数: s.days });
    }
  });
  // 左右のフリックでタブを移る（指でだけ。入力中・シートが開いているとき・画面の端からのなぞりでは動かない）
  var swipe = null;
  function swipeBlocked(el) {
    if (state.sheet || state.editId || state.needKey || !state.key) return true;
    var a = document.activeElement;
    if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return true;
    for (var e = el; e && e !== root; e = e.parentNode) {
      if (e.nodeType !== 1) continue;
      if (e.scrollWidth > e.clientWidth + 1 && /(auto|scroll)/.test(getComputedStyle(e).overflowX)) return true;   // 横に送れる所は、そちらを優先する
    }
    return false;
  }
  root.addEventListener("touchstart", function (ev) {
    var t = ev.touches[0], w = window.innerWidth;
    swipe = null;
    if (ev.touches.length !== 1 || t.clientX < 24 || t.clientX > w - 24 || swipeBlocked(ev.target)) return;   // 端からのなぞりは、ブラウザの「戻る」に譲る
    swipe = { x: t.clientX, y: t.clientY, at: Date.now() };
  }, { passive: true });
  root.addEventListener("touchmove", function (ev) { if (ev.touches.length !== 1) swipe = null; }, { passive: true });
  root.addEventListener("touchcancel", function () { swipe = null; }, { passive: true });
  root.addEventListener("touchend", function (ev) {
    var s = swipe, t = ev.changedTouches[0];
    swipe = null;
    if (!s || !t || ev.touches.length) return;
    var to = swipeTarget(NAV.map(function (n) { return n[0]; }), state.view, t.clientX - s.x, t.clientY - s.y, Date.now() - s.at);
    if (!to || swipeBlocked(null)) return;
    state.slide = t.clientX < s.x ? "l" : "r";
    go(to);
    state.slide = "";
  }, { passive: true });
  document.addEventListener("keydown", function (ev) {
    if (ev.key === "Escape" && state.sheet) { state.sheet = null; state.confirmDel = false; state.error = ""; render(); }
  });
  window.addEventListener("resize", function () {
    var s = sizeClass(window.innerWidth);
    if (s !== state.size) { state.size = s; refresh(); }
  });
  // 開いたままのアプリに戻ってきたら、5 分以上たっていれば読み直す
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible" && state.key && !state.needKey && !state.busy && !state.sheet && !state.editId && Date.now() - state.savedAt > 5 * 60 * 1000) load();
  });
  window.addEventListener("online", function () { if (state.offline && state.key && !state.busy) load(); });
  window.addEventListener("beforeinstallprompt", function (ev) { ev.preventDefault(); state.installEvt = ev; if (state.view === "conf") refresh(); });

  // ---- 起動
  function isIos() { return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1); }
  function setupApp() {
    state.standalone = !!((window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) || navigator.standalone || isDesktopApp(navigator.userAgent));
    // iPhone では、ホーム画面に追加したときに今のリンク（鍵つき）がそのまま残るよう、manifest を付けない
    if (!isIos()) {
      var link = document.createElement("link");
      link.rel = "manifest"; link.href = "manifest.webmanifest";
      document.head.appendChild(link);
    }
    if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
      navigator.serviceWorker.register("sw.js").catch(function () { /* 無くても動く */ });
    }
  }
  function start() {
    var q = readQuery(location.search);
    state.size = sizeClass(window.innerWidth);
    setupApp();
    var init = Promise.resolve();
    if (q.liff && typeof liff !== "undefined") {
      init = liff.init({ liffId: q.liff }).catch(function () { /* LIFF 外でも動く */ });
    }
    init.then(function () {
      var q2 = readQuery(location.search);
      try { state.inLine = typeof liff !== "undefined" && !!liff.isInClient && liff.isInClient(); } catch (e) { state.inLine = false; }
      // 接続先を URL で変えたとき（試験用）は、端末に覚えた合言葉を送らず、端末にも何も残さない
      state.api = q2.api || q.api || DEFAULT_API;
      state.persist = state.api === DEFAULT_API;
      state.key = chooseKey(q2.k || q.k, store.get(STORE.key), store.get(STORE.bad), !state.persist);
      try {
        var c = state.persist ? JSON.parse(store.get(STORE.cache) || "null") : null;
        if (c && c.data && state.key && state.key === store.get(STORE.key)) { state.data = c.data; state.savedAt = c.savedAt || 0; }
      } catch (e) { /* 控えが壊れていたら使わない */ }
      state.needKey = !state.key;
      render();
      if (state.key && state.api) load();
    });
  }
  start();
})();
