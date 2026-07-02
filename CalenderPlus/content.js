// ============================================================
// INIAD Calendar+ - Content Script
// https://moocs.iniad.org/courses に カレンダーUIを注入
// ============================================================

(async function () {
  "use strict";

  // 二重起動防止
  if (document.getElementById("iniad-cal-root")) return;

  // ── ストレージ helpers ──────────────────────────────────────
  const storage = {
    async getEvents() {
      const res = await chrome.storage.local.get("iniadEvents");
      return res.iniadEvents || [];
    },
    async saveEvents(events) {
      await chrome.storage.local.set({ iniadEvents: events });
    },
  };

  // ── ユーティリティ ──────────────────────────────────────────
  function genId() {
    return `ev_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function todayStr() {
    return new Date().toISOString().slice(0, 10);
  }

  function formatDate(str) {
    if (!str) return "";
    const d = new Date(str + "T00:00:00");
    return d.toLocaleDateString("ja-JP", {
      month: "short",
      day: "numeric",
      weekday: "short",
    });
  }

  function daysUntil(dateStr) {
    const today = new Date(todayStr());
    const target = new Date(dateStr);
    return Math.round((target - today) / 86400000);
  }

  function urgencyClass(dateStr) {
    const d = daysUntil(dateStr);
    if (d < 0) return "past";
    if (d === 0) return "today";
    if (d <= 2) return "urgent";
    if (d <= 7) return "soon";
    return "future";
  }

  // ── 当日イベントの通知 ──────────────────────────────────────
  async function checkTodayEvents() {
    const events = await storage.getEvents();
    const today = todayStr();
    const todayEvents = events.filter((e) => e.date === today && !e.notified);

    for (const ev of todayEvents) {
      chrome.runtime.sendMessage({ type: "SHOW_SITE_NOTIFICATION", event: ev });
      ev.notified = true;
    }
    if (todayEvents.length > 0) await storage.saveEvents(events);
  }

  // ── メインUI構築 ────────────────────────────────────────────
  async function buildUI() {
    const events = await storage.getEvents();

    const root = document.createElement("div");
    root.id = "iniad-cal-root";
    root.innerHTML = `
      <div id="ic-panel">
        <div id="ic-header">
          <span id="ic-logo">📅</span>
          <span id="ic-title">INIAD Calendar+</span>
          <div id="ic-header-actions">
            <button id="ic-btn-add" title="イベント追加">＋</button>
            <button id="ic-btn-toggle" title="折りたたむ">▾</button>
          </div>
        </div>

        <div id="ic-body">
          <!-- カレンダービュー -->
          <div id="ic-cal-section">
            <div id="ic-cal-nav">
              <button id="ic-cal-prev">‹</button>
              <span id="ic-cal-month-label"></span>
              <button id="ic-cal-next">›</button>
            </div>
            <div id="ic-cal-grid"></div>
          </div>

          <!-- 選択日の予定 -->
          <div id="ic-day-events" style="display:none;">
            <div id="ic-day-events-header">
              <span id="ic-day-events-title"></span>
              <button id="ic-day-events-add" title="この日に追加">＋</button>
              <button id="ic-day-events-close">✕</button>
            </div>
            <div id="ic-day-events-list"></div>
          </div>

          <!-- イベントリスト -->
          <div id="ic-list-section">
            <div id="ic-list-header">
              <span>予定一覧</span>
              <select id="ic-filter">
                <option value="upcoming">今後</option>
                <option value="all">すべて</option>
                <option value="today">今日</option>
              </select>
            </div>
            <div id="ic-event-list"></div>
            <div id="ic-empty-msg">予定がありません ✨</div>
          </div>
        </div>
      </div>

      <!-- イベント追加/編集モーダル -->
      <div id="ic-modal-overlay" hidden>
        <div id="ic-modal">
          <div id="ic-modal-header">
            <span id="ic-modal-title">新しい予定を追加</span>
            <button id="ic-modal-close">✕</button>
          </div>
          <div id="ic-modal-body">
            <label>タイトル <span class="ic-req">*</span>
              <input id="ic-input-title" type="text" placeholder="例: 情報ネットワーク 第3回講義" />
            </label>
            <label>日付 <span class="ic-req">*</span>
              <input id="ic-input-date" type="date" />
            </label>
            <label>時刻
              <input id="ic-input-time" type="time" value="23:59" />
            </label>
            <label>メモ
              <textarea id="ic-input-desc" placeholder="詳細・課題など"></textarea>
            </label>
            <div id="ic-reminder-row">
              <label class="ic-check-row" id="ic-reminder-inline">
                <input id="ic-input-reminder" type="checkbox" checked />
                <span>Chrome通知でリマインド</span>
              </label>
              <div id="ic-reminder-days-row">
                <span>イベントの</span>
                <input id="ic-input-reminder-days" type="number" min="0" max="365" value="1" />
                <span>日前</span>
              </div>
            </div>
            <div id="ic-reminder-date-preview"></div>

          </div>
          <div id="ic-modal-footer">
            <button id="ic-btn-delete" hidden>🗑 削除</button>
            <button id="ic-btn-cancel">キャンセル</button>
            <button id="ic-btn-save">保存</button>
          </div>
          <div id="ic-modal-status"></div>
        </div>
      </div>
    `;

    document.body.appendChild(root);
    // 最初はパネルを非表示
    document.getElementById('ic-panel').style.display = 'none';

    // ─ 状態 ─────────────────────────────────────────────────
    let calYear = new Date().getFullYear();
    let calMonth = new Date().getMonth();
    let editingId = null;
    let collapsed = false;
    let selectedDate = null;

    // ─ DOM 参照 ─────────────────────────────────────────────
    const $ = (id) => document.getElementById(id);
    const panel = $("ic-panel");
    const body = $("ic-body");
    const toggleBtn = $("ic-btn-toggle");
    const overlay = $("ic-modal-overlay");
    const modalTitle = $("ic-modal-title");
    const inputTitle = $("ic-input-title");
    const inputDate = $("ic-input-date");
    const inputTime = $("ic-input-time");
    const inputDesc = $("ic-input-desc");
    const inputReminder = $("ic-input-reminder");
    const inputReminderDays = $("ic-input-reminder-days");
    const btnDelete = $("ic-btn-delete");
    const modalStatus = $("ic-modal-status");
    const emptyMsg = $("ic-empty-msg");

    // ─ カレンダー描画 ────────────────────────────────────────
    async function renderCalendar() {
      const events = await storage.getEvents();
      const label = $("ic-cal-month-label");
      const grid = $("ic-cal-grid");

      label.textContent = `${calYear}年 ${calMonth + 1}月`;

      const firstDay = new Date(calYear, calMonth, 1).getDay();
      const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
      const today = todayStr();

      // イベント日付 Set
      const eventDays = new Set(
        events
          .filter((e) => {
            const d = new Date(e.date);
            return d.getFullYear() === calYear && d.getMonth() === calMonth;
          })
          .map((e) => parseInt(e.date.slice(-2)))
      );

      let html = `<div class="ic-cal-weekdays">`;
      ["日", "月", "火", "水", "木", "金", "土"].forEach((d, i) => {
        html += `<span class="${i === 0 ? "sun" : i === 6 ? "sat" : ""}">${d}</span>`;
      });
      html += `</div><div class="ic-cal-days">`;

      for (let i = 0; i < firstDay; i++) html += `<span class="ic-cal-empty"></span>`;

      for (let d = 1; d <= daysInMonth; d++) {
        const dateStr = `${calYear}-${String(calMonth + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
        const isToday = dateStr === today;
        const hasEvent = eventDays.has(d);
        const isSelected = dateStr === selectedDate;
        const dow = (firstDay + d - 1) % 7;
        const cls = [
          "ic-cal-day",
          isToday ? "ic-today" : "",
          hasEvent ? "ic-has-event" : "",
          isSelected ? "ic-selected" : "",
          dow === 0 ? "sun" : dow === 6 ? "sat" : "",
        ]
          .filter(Boolean)
          .join(" ");

        html += `<span class="${cls}" data-date="${dateStr}">${d}${hasEvent ? '<i class="ic-dot"></i>' : ""}</span>`;
      }

      html += `</div>`;
      grid.innerHTML = html;

      grid.querySelectorAll(".ic-cal-day").forEach((el) => {
        el.addEventListener("click", () => {
          const clickedDate = el.dataset.date;
          if (selectedDate === clickedDate) {
            // 同じ日を再クリックで選択解除
            selectedDate = null;
            $("ic-day-events").style.display = "none";
          } else {
            selectedDate = clickedDate;
            showDayEvents(selectedDate);
          }
          renderCalendar();
        });
      });
    }

    // ─ 選択日の予定表示 ──────────────────────────────────────
    async function showDayEvents(dateStr) {
      const events = await storage.getEvents();
      const dayEvs = events.filter(e => e.date === dateStr);
      const container = $("ic-day-events");
      const titleEl = $("ic-day-events-title");
      const listEl = $("ic-day-events-list");

      const d = new Date(dateStr + "T00:00:00");
      titleEl.textContent = d.toLocaleDateString("ja-JP", {
        month: "long", day: "numeric", weekday: "short"
      }) + "の予定";

      if (dayEvs.length === 0) {
        listEl.innerHTML = '<div class="ic-day-empty">予定はありません</div>';
      } else {
        listEl.innerHTML = dayEvs.map(ev => `
          <div class="ic-day-event-item" data-id="${ev.id}">
            <span class="ic-day-event-time">${ev.time && ev.time !== "23:59" ? ev.time : "終日"}</span>
            <span class="ic-day-event-title">${escHtml(ev.title)}</span>
            ${ev.description ? `<div class="ic-day-event-desc">${escHtml(ev.description)}</div>` : ""}
          </div>`).join("");
        listEl.querySelectorAll(".ic-day-event-item").forEach(el => {
          el.addEventListener("click", () => openModal(el.dataset.id));
        });
      }

      container.style.display = "";
    }

    // ─ イベントリスト描画 ────────────────────────────────────
    async function renderList() {
      const events = await storage.getEvents();
      const filter = $("ic-filter").value;
      const today = todayStr();

      let filtered = events;
      if (filter === "today") filtered = events.filter((e) => e.date === today);
      else if (filter === "upcoming") filtered = events.filter((e) => e.date >= today);

      filtered.sort((a, b) => a.date.localeCompare(b.date));

      const list = $("ic-event-list");

      if (filtered.length === 0) {
        list.innerHTML = "";
        emptyMsg.style.display = "block";
        return;
      }
      emptyMsg.style.display = "none";

      list.innerHTML = filtered
        .map((ev) => {
          const urg = urgencyClass(ev.date);
          const d = daysUntil(ev.date);
          const badge =
            urg === "today"
              ? '<span class="ic-badge today">今日</span>'
              : urg === "urgent"
              ? `<span class="ic-badge urgent">あと${d}日</span>`
              : urg === "past"
              ? '<span class="ic-badge past">終了</span>'
              : `<span class="ic-badge future">あと${d}日</span>`;

          return `
          <div class="ic-event-item ${urg}" data-id="${ev.id}">
            <div class="ic-event-main">
              <span class="ic-event-title">${escHtml(ev.title)}</span>
              ${badge}
            </div>
            <div class="ic-event-meta">
              <span>📅 ${formatDate(ev.date)}${ev.time ? " " + ev.time : ""}</span>
              ${ev.reminder ? '<span class="ic-remind-icon" title="リマインダーON">🔔</span>' : ""}
            </div>
            ${ev.description ? `<div class="ic-event-desc">${escHtml(ev.description)}</div>` : ""}
          </div>`;
        })
        .join("");

      list.querySelectorAll(".ic-event-item").forEach((el) => {
        el.addEventListener("click", () => openModal(el.dataset.id));
      });
    }

    function escHtml(s) {
      return String(s)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    }

    // ─ モーダル開閉 ──────────────────────────────────────────
    async function openModal(id, prefillDate = null) {
      editingId = id;
      modalStatus.textContent = "";
      btnDelete.hidden = !id;
      modalTitle.textContent = id ? "予定を編集" : "新しい予定を追加";

      if (id) {
        const events = await storage.getEvents();
        const ev = events.find((e) => e.id === id);
        if (!ev) return;
        inputTitle.value = ev.title;
        inputDate.value = ev.date;
        inputTime.value = ev.time || "23:59";
        inputDesc.value = ev.description || "";
        inputReminder.checked = ev.reminder !== false;
        inputReminderDays.value = ev.reminderDays || 1;
      } else {
        inputTitle.value = "";
        inputDate.value = prefillDate || todayStr();
        inputTime.value = "23:59";
        inputDesc.value = "";
        inputReminder.checked = true;
        inputReminderDays.value = 1;
      }

      overlay.hidden = false;
      updateReminderPreview();
      inputTitle.focus();
    }

    function closeModal() {
      overlay.hidden = true;
      editingId = null;
      selectedDate = null;
    }

    // ─ 保存 ─────────────────────────────────────────────────
    async function saveEvent() {
      const title = inputTitle.value.trim();
      const date = inputDate.value;
      if (!title || !date) {
        setStatus("⚠ タイトルと日付は必須です", "error");
        return;
      }

      setStatus("保存中…", "info");

      const events = await storage.getEvents();
      const isNew = !editingId;
      const id = editingId || genId();

      const ev = {
        id,
        title,
        date,
        time: inputTime.value,
        description: inputDesc.value.trim(),
        reminder: inputReminder.checked,
        reminderDays: parseInt(inputReminderDays.value) || 1,
        notified: false,
        createdAt: isNew ? Date.now() : (events.find((e) => e.id === id)?.createdAt || Date.now()),
      };

      if (isNew) {
        events.push(ev);
      } else {
        const idx = events.findIndex((e) => e.id === id);
        if (idx >= 0) {
          events[idx] = ev;
        }
      }

      await storage.saveEvents(events);

      // アラーム登録
      if (ev.reminder) {
        await chrome.runtime.sendMessage({ type: "SCHEDULE_REMINDER", event: ev });
      } else {
        await chrome.runtime.sendMessage({ type: "CANCEL_REMINDER", eventId: id });
      }

      setStatus("✅ 保存しました！", "success");

      await renderCalendar();
      await renderList();

      setTimeout(closeModal, 1200);
    }

    // ─ 削除 ─────────────────────────────────────────────────
    async function deleteEvent() {
      if (!editingId) return;
      if (!confirm("この予定を削除しますか？")) return;

      let events = await storage.getEvents();
      events = events.filter((e) => e.id !== editingId);
      await storage.saveEvents(events);
      await chrome.runtime.sendMessage({ type: "CANCEL_REMINDER", eventId: editingId });

      await renderCalendar();
      await renderList();
      closeModal();
    }

    function setStatus(msg, type = "info") {
      modalStatus.textContent = msg;
      modalStatus.className = `ic-status-${type}`;
    }

    // ─ イベントリスナー登録 ──────────────────────────────────
    $("ic-btn-add").addEventListener("click", () => openModal(null));
    $("ic-btn-toggle").addEventListener("click", () => {
      collapsed = !collapsed;
      body.style.display = collapsed ? "none" : "";
      toggleBtn.textContent = collapsed ? "▸" : "▾";
    });
    $("ic-modal-close").addEventListener("click", closeModal);
    $("ic-btn-cancel").addEventListener("click", closeModal);
    $("ic-btn-save").addEventListener("click", saveEvent);
    $("ic-btn-delete").addEventListener("click", deleteEvent);
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) closeModal();
    });
    $("ic-cal-prev").addEventListener("click", () => {
      calMonth--;
      if (calMonth < 0) { calMonth = 11; calYear--; }
      renderCalendar();
    });
    $("ic-cal-next").addEventListener("click", () => {
      calMonth++;
      if (calMonth > 11) { calMonth = 0; calYear++; }
      renderCalendar();
    });
    $("ic-filter").addEventListener("change", renderList);
    $("ic-day-events-add").addEventListener("click", () => openModal(null, selectedDate));
    $("ic-day-events-close").addEventListener("click", () => {
      $("ic-day-events").style.display = "none";
      selectedDate = null;
      renderCalendar();
    });

    // リマインダー通知日プレビュー
    function updateReminderPreview() {
      const preview = $("ic-reminder-date-preview");
      if (!preview) return;
      const dateVal = inputDate.value;
      const days = parseInt(inputReminderDays.value) || 1;
      if (!inputReminder.checked || !dateVal) {
        preview.textContent = "";
        preview.style.display = "none";
        return;
      }
      const notifyDate = new Date(new Date(dateVal + "T00:00:00").getTime() - days * 86400000);
      preview.textContent = "🔔 通知日: " + notifyDate.toLocaleDateString("ja-JP", {
        year: "numeric", month: "long", day: "numeric", weekday: "short"
      });
      preview.style.display = "";
    }
    inputReminder.addEventListener("change", () => {
      $("ic-reminder-days-row").style.display = inputReminder.checked ? "flex" : "none";
      updateReminderPreview();
    });
    inputReminderDays.addEventListener("input", updateReminderPreview);
    inputDate.addEventListener("change", updateReminderPreview);

    // Enter キーで保存
    inputTitle.addEventListener("keydown", (e) => {
      if (e.key === "Enter") saveEvent();
    });

    // ─ ドラッグ機能 ──────────────────────────────────────────
    (function initDrag() {
      const header = $("ic-header");
      let dragging = false, startX, startY, origRight, origTop;

      header.style.cursor = "grab";

      header.addEventListener("mousedown", (e) => {
        // ボタンクリックはドラッグしない
        if (e.target.closest("button")) return;
        dragging = true;
        startX = e.clientX;
        startY = e.clientY;
        const rect = panel.getBoundingClientRect();
        origRight = window.innerWidth - rect.right;
        origTop = rect.top;
        header.style.cursor = "grabbing";
        e.preventDefault();
      });

      document.addEventListener("mousemove", (e) => {
        if (!dragging) return;
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        const newRight = Math.max(0, origRight - dx);
        const newTop = Math.max(0, origTop + dy);
        panel.style.right = newRight + "px";
        panel.style.top = newTop + "px";
      });

      document.addEventListener("mouseup", () => {
        if (dragging) {
          dragging = false;
          header.style.cursor = "grab";
        }
      });
    })();

    // ─ 初期描画 ─────────────────────────────────────────────
    await renderCalendar();
    await renderList();
    await checkTodayEvents();

    // ── INIAD++サイドバーにカレンダーアイコンを挿入 ──────────
    function injectSidebarIcon() {
      // 既に挿入済みなら何もしない
      if (document.getElementById('ic-sidebar-btn')) return;

      // INIAD++ のサイドバーナビリストを探す
      const navList = document.querySelector(
        'ul.sidebar-menu, nav.sidebar ul, .sidebar-menu'
      );
      if (!navList) return;

      let panelVisible = false;
      const panel = document.getElementById('ic-panel');

      // li要素を作成してアイコンを追加
      const li = document.createElement('li');
      li.id = 'ic-sidebar-btn';
      li.title = 'INIAD Calendar+';
      li.style.cssText = 'cursor:pointer; list-style:none;';
      li.innerHTML = `
        <a href="#" id="ic-sidebar-link" style="display:flex;align-items:center;padding:12px 15px;color:#b8c7ce;text-decoration:none;">
          <i class="fa fa-calendar" style="font-size:16px;width:20px;text-align:center;"></i>
          <span style="margin-left:8px;" class="sidebar-menu-text">カレンダー</span>
        </a>`;

      // クリックでパネル表示/非表示
      li.addEventListener('click', (e) => {
        e.preventDefault();
        panelVisible = !panelVisible;
        panel.style.display = panelVisible ? '' : 'none';
        const link = document.getElementById('ic-sidebar-link');
        if (link) {
          link.style.color = panelVisible ? '#38bdf8' : '#b8c7ce';
        }
      });

      // リストの末尾に追加
      navList.appendChild(li);
    }

    // DOM構築完了後に挿入、遅延描画にも対応
    injectSidebarIcon();
    setTimeout(injectSidebarIcon, 500);
    setTimeout(injectSidebarIcon, 1500);
    new MutationObserver(injectSidebarIcon).observe(document.body, { childList: true, subtree: true });
  }

  buildUI();
})();
