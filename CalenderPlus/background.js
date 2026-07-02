// ============================================================
// INIAD Calendar+ - Background Service Worker
// アラーム管理・通知・Google Calendar API 連携
// ============================================================

const CLIENT_ID = "710633821016-hmfkkhbud9gofccoo8p5uus9au0apd7p.apps.googleusercontent.com";
const SCOPES = "https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/calendar.events";

// ── 起動時: 保存済みイベントのアラームを再登録 ──────────────────
chrome.runtime.onInstalled.addListener(async () => {
  await rescheduleAllAlarms();
  console.log("[INIAD Calendar+] installed / updated");
});

chrome.runtime.onStartup.addListener(async () => {
  await rescheduleAllAlarms();
});

// ── アラーム発火 → 通知 ────────────────────────────────────────
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (!alarm.name.startsWith("iniad_reminder_")) return;

  const eventId = alarm.name.replace("iniad_reminder_", "");
  const { iniadEvents = [] } = await chrome.storage.local.get("iniadEvents");
  const ev = iniadEvents.find((e) => e.id === eventId);
  if (!ev) return;

  chrome.notifications.create(`notif_${eventId}_${Date.now()}`, {
    type: "basic",
    iconUrl: "icons/icon128.png",
    title: "📚 INIAD リマインダー",
    message: `「${ev.title}」が明日あります！\n${ev.date} ${ev.time || ""}`,
    priority: 2,
  });
});

// ── 通知クリック → MOOCs を開く ──────────────────────────────
chrome.notifications.onClicked.addListener(() => {
  chrome.tabs.create({ url: "https://moocs.iniad.org/courses" });
});

// ── メッセージハンドラ ────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  switch (msg.type) {
    case "GET_AUTH_TOKEN":
      getAuthToken(msg.interactive).then(sendResponse).catch((e) =>
        sendResponse({ error: e.message })
      );
      return true;

    case "ADD_TO_GOOGLE_CALENDAR":
      addToGoogleCalendar(msg.event).then(sendResponse).catch((e) =>
        sendResponse({ error: e.message })
      );
      return true;

    case "SCHEDULE_REMINDER":
      scheduleReminder(msg.event).then(sendResponse).catch((e) =>
        sendResponse({ error: e.message })
      );
      return true;

    case "CANCEL_REMINDER":
      cancelReminder(msg.eventId).then(sendResponse).catch((e) =>
        sendResponse({ error: e.message })
      );
      return true;

    case "SHOW_SITE_NOTIFICATION":
      showSiteNotification(msg.event);
      sendResponse({ ok: true });
      return true;

    case "CLEAR_AUTH_TOKEN":
      clearAuthToken().then(sendResponse);
      return true;
  }
});

// ── Google OAuth token 取得 ───────────────────────────────────
async function getAuthToken(interactive = true) {
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive }, (token) => {
      if (chrome.runtime.lastError || !token) {
        reject(new Error(chrome.runtime.lastError?.message || "No token"));
      } else {
        resolve({ token });
      }
    });
  });
}

// ── Google Calendar にイベント追加 ────────────────────────────
async function addToGoogleCalendar(ev) {
  const { token } = await getAuthToken(true);

  // 日付パース
  const dateStr = ev.date; // "YYYY-MM-DD"
  const timeStr = ev.time || "09:00";
  const startDt = new Date(`${dateStr}T${timeStr}:00`);
  const endDt = new Date(startDt.getTime() + 60 * 60 * 1000); // +1h

  const body = {
    summary: `[INIAD] ${ev.title}`,
    description: ev.description || "",
    start: {
      dateTime: startDt.toISOString(),
      timeZone: "Asia/Tokyo",
    },
    end: {
      dateTime: endDt.toISOString(),
      timeZone: "Asia/Tokyo",
    },
    reminders: {
      useDefault: false,
      overrides: [
        { method: "popup", minutes: 24 * 60 }, // 1日前
        { method: "email", minutes: 24 * 60 },
      ],
    },
    colorId: "9", // Blueberry
  };

  const res = await fetch(
    "https://www.googleapis.com/calendar/v3/calendars/primary/events",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    }
  );

  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error?.message || "Calendar API error");
  }
  const data = await res.json();
  return { ok: true, htmlLink: data.htmlLink };
}

// ── Chrome Alarm でリマインダー登録 ──────────────────────────
async function scheduleReminder(ev) {
  const dateStr = ev.date;
  const timeStr = ev.time || "00:00";
  const eventDate = new Date(`${dateStr}T${timeStr}:00`);
  const days = ev.reminderDays ?? 1;
  const reminderDate = new Date(eventDate.getTime() - days * 24 * 60 * 60 * 1000);

  if (reminderDate <= Date.now()) {
    return { ok: false, reason: "past" };
  }

  await chrome.alarms.create(`iniad_reminder_${ev.id}`, {
    when: reminderDate.getTime(),
  });
  return { ok: true, scheduledAt: reminderDate.toISOString() };
}

// ── リマインダー解除 ─────────────────────────────────────────
async function cancelReminder(eventId) {
  await chrome.alarms.clear(`iniad_reminder_${eventId}`);
  return { ok: true };
}

// ── Google認証トークン削除 ────────────────────────────────
async function clearAuthToken() {
  return new Promise((resolve) => {
    chrome.identity.clearAllCachedAuthTokens(() => resolve({ ok: true }));
  });
}

// ── サイト訪問時の当日通知 ───────────────────────────────────
function showSiteNotification(ev) {
  chrome.notifications.create(`site_notif_${ev.id}`, {
    type: "basic",
    iconUrl: "icons/icon128.png",
    title: "📅 本日の予定: INIAD",
    message: `「${ev.title}」が今日あります！ ${ev.time || ""}`,
    priority: 2,
  });
}

// ── 全アラーム再登録 ────────────────────────────────────────
async function rescheduleAllAlarms() {
  const { iniadEvents = [] } = await chrome.storage.local.get("iniadEvents");
  const now = Date.now();

  for (const ev of iniadEvents) {
    if (!ev.reminder) continue;
    const dateStr = ev.date;
    const timeStr = ev.time || "00:00";
    const eventDate = new Date(`${dateStr}T${timeStr}:00`);
    const days = ev.reminderDays ?? 1;
    const reminderDate = new Date(eventDate.getTime() - days * 24 * 60 * 60 * 1000);

    if (reminderDate.getTime() > now) {
      await chrome.alarms.create(`iniad_reminder_${ev.id}`, {
        when: reminderDate.getTime(),
      });
    }
  }
}
