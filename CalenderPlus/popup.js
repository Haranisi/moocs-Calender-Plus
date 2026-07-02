// ============================================================
// INIAD Calendar+ – Popup Script
// ============================================================

const $ = (id) => document.getElementById(id);

function todayStr() { return new Date().toISOString().slice(0, 10); }

function setStatus(msg, type = "info") {
  const el = $("status-msg");
  el.textContent = msg;
  el.className = `msg-${type}`;
  if (type !== "info") setTimeout(() => { el.textContent = ""; }, 3000);
}

function escHtml(s) {
  return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
}

// CSVのセルをエスケープ（カンマ・改行・ダブルクォートを含む場合はダブルクォートで囲む）
function csvCell(val) {
  const s = String(val ?? "");
  if (s.includes(",") || s.includes("\n") || s.includes('"')) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

// CSVの1行をパース
function parseCSVLine(line) {
  const result = [];
  let cur = "", inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"' && line[i+1] === '"') { cur += '"'; i++; }
      else if (c === '"') inQ = false;
      else cur += c;
    } else {
      if (c === '"') inQ = true;
      else if (c === ',') { result.push(cur); cur = ""; }
      else cur += c;
    }
  }
  result.push(cur);
  return result;
}

// ── データ読み込み ──────────────────────────────────────────
async function loadData() {
  const { iniadEvents = [] } = await chrome.storage.local.get("iniadEvents");
  const today = todayStr();

  $("stat-total").textContent = iniadEvents.length;
  $("stat-upcoming").textContent = iniadEvents.filter(e => e.date >= today).length;
  const todayEvents = iniadEvents.filter(e => e.date === today);
  $("stat-today").textContent = todayEvents.length;

  const listEl = $("today-list");
  if (todayEvents.length === 0) {
    listEl.innerHTML = '<div class="today-empty">今日の予定はありません 🎉</div>';
  } else {
    listEl.innerHTML = todayEvents.map(ev => `
      <div class="today-item">
        <div class="today-item-title">${escHtml(ev.title)}</div>
        <div class="today-item-time">🕐 ${ev.time && ev.time !== "23:59" ? ev.time : "終日"}</div>
      </div>`).join("");
  }
}

// ── CSVエクスポート ─────────────────────────────────────────
// 日付を YYYY-MM-DD → MM/DD/YYYY に変換（Googleカレンダー形式）
function toGCalDate(dateStr) {
  if (!dateStr) return "";
  const [y, m, d] = dateStr.split("-");
  return `${m}/${d}/${y}`;
}
// 時刻を HH:MM → HH:MM AM/PM に変換
function toGCalTime(timeStr) {
  if (!timeStr || timeStr === "23:59") return "12:00 AM";
  const [h, m] = timeStr.split(":").map(Number);
  const ampm = h < 12 ? "AM" : "PM";
  const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
  return `${String(h12).padStart(2,"0")}:${String(m).padStart(2,"0")} ${ampm}`;
}
// 終了時刻（開始+1時間）
function toGCalEndTime(timeStr) {
  if (!timeStr || timeStr === "23:59") return "01:00 AM";
  const [h, m] = timeStr.split(":").map(Number);
  const endH = (h + 1) % 24;
  const ampm = endH < 12 ? "AM" : "PM";
  const h12 = endH === 0 ? 12 : endH > 12 ? endH - 12 : endH;
  return `${String(h12).padStart(2,"0")}:${String(m).padStart(2,"0")} ${ampm}`;
}

async function exportCSV() {
  const { iniadEvents = [] } = await chrome.storage.local.get("iniadEvents");
  if (iniadEvents.length === 0) {
    setStatus("エクスポートする予定がありません", "error");
    return;
  }

  // Googleカレンダー互換形式
  const headers = ["Subject","Start Date","Start Time","End Date","End Time","All Day Event","Description"];
  const rows = iniadEvents.map(ev => {
    const isAllDay = !ev.time || ev.time === "23:59";
    return [
      csvCell(ev.title),
      csvCell(toGCalDate(ev.date)),
      csvCell(isAllDay ? "" : toGCalTime(ev.time)),
      csvCell(toGCalDate(ev.date)),
      csvCell(isAllDay ? "" : toGCalEndTime(ev.time)),
      csvCell(isAllDay ? "True" : "False"),
      csvCell(ev.description || ""),
    ];
  });

  const csv = [headers.map(csvCell), ...rows].map(r => r.join(",")).join("\r\n");
  const bom = "\uFEFF";
  const dataUrl = "data:text/csv;charset=utf-8," + encodeURIComponent(bom + csv);
  await chrome.downloads.download({
    url: dataUrl,
    filename: `iniad-calendar-${todayStr()}.csv`,
    saveAs: false,
  });
  setStatus(`✅ ${iniadEvents.length}件をCSV出力しました`, "success");
}

// ── iCalendarエクスポート ──────────────────────────────────
function toICSDate(dateStr, timeStr) {
  const [y, m, d] = dateStr.split("-");
  if (!timeStr || timeStr === "23:59") {
    return `${y}${m}${d}`;  // 終日イベント
  }
  const [h, mi] = timeStr.split(":");
  return `${y}${m}${d}T${h}${mi}00`;
}
function toICSEndDate(dateStr, timeStr) {
  const [y, m, d] = dateStr.split("-");
  if (!timeStr || timeStr === "23:59") {
    // 終日は翌日
    const next = new Date(`${dateStr}T00:00:00`);
    next.setDate(next.getDate() + 1);
    return next.toISOString().slice(0,10).replace(/-/g,"");
  }
  const [h, mi] = timeStr.split(":").map(Number);
  const endH = (h + 1) % 24;
  return `${y}${m}${d}T${String(endH).padStart(2,"0")}${String(mi).padStart(2,"0")}00`;
}

async function exportICS() {
  const { iniadEvents = [] } = await chrome.storage.local.get("iniadEvents");
  if (iniadEvents.length === 0) {
    setStatus("エクスポートする予定がありません", "error");
    return;
  }

  const stamp = new Date().toISOString().replace(/[-:]/g,"").slice(0,15) + "Z";
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//INIAD Calendar+//JP",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
  ];

  for (const ev of iniadEvents) {
    const isAllDay = !ev.time || ev.time === "23:59";
    const dtStart = toICSDate(ev.date, ev.time);
    const dtEnd   = toICSEndDate(ev.date, ev.time);
    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${ev.id}@iniad-calendar-plus`);
    lines.push(`DTSTAMP:${stamp}`);
    if (isAllDay) {
      lines.push(`DTSTART;VALUE=DATE:${dtStart}`);
      lines.push(`DTEND;VALUE=DATE:${dtEnd}`);
    } else {
      lines.push(`DTSTART:${dtStart}`);
      lines.push(`DTEND:${dtEnd}`);
    }
    lines.push("SUMMARY:" + ev.title.replace(/\n/g,"\\n"));
    if (ev.description) lines.push("DESCRIPTION:" + ev.description.replace(/\n/g,"\\n"));
    if (ev.reminder) {
      lines.push("BEGIN:VALARM");
      lines.push("ACTION:DISPLAY");
      lines.push(`DESCRIPTION:リマインダー: ${ev.title}`);
      lines.push(`TRIGGER:-P${ev.reminderDays ?? 1}D`);
      lines.push("END:VALARM");
    }
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");

  const ics = lines.join("\r\n");
  const dataUrl = "data:text/calendar;charset=utf-8," + encodeURIComponent(ics);
  await chrome.downloads.download({
    url: dataUrl,
    filename: `iniad-calendar-${todayStr()}.ics`,
    saveAs: false,
  });
  setStatus(`✅ ${iniadEvents.length}件をiCal出力しました`, "success");
}

// ── CSVインポート ───────────────────────────────────────────
let pendingImportEvents = null;

$("import-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;

  try {
    const text = await file.text();

    // ICSファイルの場合
    if (file.name.endsWith(".ics") || text.includes("BEGIN:VCALENDAR")) {
      const events = parseICS(text);
      if (events.length === 0) throw new Error("有効な予定が見つかりません");
      pendingImportEvents = events;
      $("preview-count").textContent = events.length;
      $("preview-list").innerHTML = events.slice(0,5).map(ev =>
        `<div style="padding:2px 0;border-top:1px solid var(--border);">・${escHtml(ev.title)} (${ev.date})</div>`
      ).join("") + (events.length > 5 ? `<div style="color:var(--text2);font-size:10px;">…他${events.length-5}件</div>` : "");
      $("import-preview").style.display = "block";
      $("import-confirm-row").style.display = "flex";
      setStatus(`${events.length}件を読み込みました。確認してください`, "info");
      e.target.value = "";
      return;
    }

    // CSVファイルの場合
    const lines = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n").filter(l => l.trim());
    if (lines.length < 2) throw new Error("データが見つかりません");

    const headers = parseCSVLine(lines[0]);
    // ヘッダーの列インデックスを取得（日本語・英語両対応）
    const idx = {
      title:       headers.findIndex(h => /タイトル|title/i.test(h)),
      date:        headers.findIndex(h => /日付|date/i.test(h)),
      time:        headers.findIndex(h => /時刻|time/i.test(h)),
      description: headers.findIndex(h => /メモ|description|memo/i.test(h)),
      reminder:    headers.findIndex(h => /リマインダー|reminder/i.test(h)),
      reminderDays:headers.findIndex(h => /通知日数|reminderdays/i.test(h)),
    };

    if (idx.title < 0 || idx.date < 0) throw new Error("「タイトル」「日付」列が見つかりません");

    const events = [];
    for (let i = 1; i < lines.length; i++) {
      const cols = parseCSVLine(lines[i]);
      const title = cols[idx.title]?.trim();
      const date  = cols[idx.date]?.trim();
      if (!title || !date) continue;
      events.push({
        id: `ev_import_${Date.now()}_${Math.random().toString(36).slice(2,5)}_${i}`,
        title,
        date,
        time: idx.time >= 0 ? (cols[idx.time]?.trim() || "00:00") : "00:00",
        description: idx.description >= 0 ? (cols[idx.description]?.trim() || "") : "",
        reminder: idx.reminder >= 0 ? cols[idx.reminder]?.trim() === "はい" : true,
        reminderDays: idx.reminderDays >= 0 ? (parseInt(cols[idx.reminderDays]) || 1) : 1,
        notified: false,
        createdAt: Date.now(),
      });
    }

    if (events.length === 0) throw new Error("有効な予定が見つかりません");

    pendingImportEvents = events;

    $("preview-count").textContent = events.length;
    $("preview-list").innerHTML = events.slice(0, 5).map(ev =>
      `<div style="padding:2px 0;border-top:1px solid var(--border);">・${escHtml(ev.title)} (${ev.date})</div>`
    ).join("") + (events.length > 5 ? `<div style="color:var(--text2);font-size:10px;">…他${events.length - 5}件</div>` : "");

    $("import-preview").style.display = "block";
    $("import-confirm-row").style.display = "flex";
    setStatus(`${events.length}件を読み込みました。確認してください`, "info");

  } catch(err) {
    setStatus(`❌ 読み込みエラー: ${err.message}`, "error");
  }
  e.target.value = "";
});

// ── iCalendarインポート ────────────────────────────────────
function parseICS(text) {
  const events = [];
  const blocks = text.split("BEGIN:VEVENT");
  for (let i = 1; i < blocks.length; i++) {
    const block = blocks[i];
    const get = (key) => {
      const m = block.match(new RegExp(`${key}[^:]*:([^\r\n]+)`));
      return m ? m[1].trim().replace(/\\n/g,"\n") : "";
    };
    const title = get("SUMMARY");
    if (!title) continue;

    // 日付パース（DATE or DATETIME）
    let dateStr = "", timeStr = "";
    const dtStart = get("DTSTART");
    if (dtStart) {
      const d = dtStart.replace(/[TZ]/g,"").slice(0,8);
      dateStr = `${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)}`;
      if (dtStart.includes("T")) {
        timeStr = `${dtStart.slice(9,11)}:${dtStart.slice(11,13)}`;
      }
    }
    if (!dateStr) continue;

    events.push({
      id: `ev_ics_${Date.now()}_${Math.random().toString(36).slice(2,5)}_${i}`,
      title,
      date: dateStr,
      time: timeStr || "00:00",
      description: get("DESCRIPTION") || "",
      reminder: true,
      reminderDays: 1,
      notified: false,
      createdAt: Date.now(),
    });
  }
  return events;
}

async function confirmImport() {
  if (!pendingImportEvents) return;
  const { iniadEvents = [] } = await chrome.storage.local.get("iniadEvents");
  await chrome.storage.local.set({ iniadEvents: [...iniadEvents, ...pendingImportEvents] });
  setStatus(`✅ ${pendingImportEvents.length}件をインポートしました`, "success");
  pendingImportEvents = null;
  $("import-preview").style.display = "none";
  $("import-confirm-row").style.display = "none";
  loadData();
}

function cancelImport() {
  pendingImportEvents = null;
  $("import-preview").style.display = "none";
  $("import-confirm-row").style.display = "none";
  setStatus("キャンセルしました", "info");
}

// ── ボタン ──────────────────────────────────────────────────
$("btn-export-csv").addEventListener("click", exportCSV);
$("btn-export-ics").addEventListener("click", exportICS);
$("btn-import-open").addEventListener("click", () => $("import-file").click());
$("btn-import-confirm").addEventListener("click", confirmImport);
$("btn-import-cancel").addEventListener("click", cancelImport);
$("btn-open-moocs").addEventListener("click", () => {
  chrome.tabs.create({ url: "https://moocs.iniad.org/courses" });
  window.close();
});

// ── 初期化 ──────────────────────────────────────────────────
loadData();
