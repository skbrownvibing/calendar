// When am I free? — Google Calendar → paste-ready time suggestions.

const SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
const STORE = {
  clientId: "wamif:client_id",
  tz: "wamif:tz",
  tzCustom: "wamif:tz_custom",
  days: "wamif:days",
  hoursStart: "wamif:hstart",
  hoursEnd: "wamif:hend",
  minSlot: "wamif:min_slot",
  ignoreBusy: "wamif:ignore_busy",
  includeWeekends: "wamif:weekends",
};

let tokenClient = null;
let accessToken = null;
let gapiReady = false;
let gisReady = false;
let lastDays = []; // [{date, tz, slots: [{start, end, selected}]}]

const $ = (id) => document.getElementById(id);

// ---------- formatting ----------

function fmtTzAbbrev(tz) {
  if (tz === "America/New_York") return "ET";
  if (tz === "America/Los_Angeles") return "PT";
  if (tz === "America/Chicago") return "CT";
  if (tz === "America/Denver") return "MT";
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" })
      .formatToParts(new Date());
    const z = parts.find((p) => p.type === "timeZoneName");
    return z ? z.value : tz;
  } catch {
    return tz;
  }
}

function dateParts(d, tz) {
  // returns { y, m, day, weekday, hour, minute } in the given timezone.
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric", month: "numeric", day: "numeric",
    weekday: "long", hour: "numeric", minute: "numeric", hour12: false,
  });
  const out = {};
  for (const p of fmt.formatToParts(d)) {
    if (p.type === "year") out.y = +p.value;
    else if (p.type === "month") out.m = +p.value;
    else if (p.type === "day") out.day = +p.value;
    else if (p.type === "weekday") out.weekday = p.value;
    else if (p.type === "hour") out.hour = +p.value % 24;
    else if (p.type === "minute") out.minute = +p.value;
  }
  return out;
}

function fmtTime(h, m) {
  const suffix = h >= 12 ? "pm" : "am";
  let h12 = h % 12;
  if (h12 === 0) h12 = 12;
  const mm = m === 0 ? "" : ":" + String(m).padStart(2, "0");
  return { h12, mm, suffix };
}

function fmtRange(startH, startM, endH, endM) {
  const a = fmtTime(startH, startM);
  const b = fmtTime(endH, endM);
  if (a.suffix === b.suffix) {
    return `${a.h12}${a.mm}-${b.h12}${b.mm}${b.suffix}`;
  }
  return `${a.h12}${a.mm}${a.suffix}-${b.h12}${b.mm}${b.suffix}`;
}

function joinRanges(ranges) {
  if (ranges.length === 0) return "";
  if (ranges.length === 1) return ranges[0];
  if (ranges.length === 2) return `${ranges[0]} and ${ranges[1]}`;
  return ranges.slice(0, -1).join(", ") + ", and " + ranges[ranges.length - 1];
}

function fmtDayLabel(parts) {
  return `${parts.weekday} ${parts.m}/${parts.day}`;
}

// ---------- slot math ----------

// Make a Date for a given local wall-clock time in a target timezone.
function zonedDate(year, month, day, hour, minute, tz) {
  // Build a UTC guess, then correct by the offset difference for that instant in tz.
  const utcGuess = Date.UTC(year, month - 1, day, hour, minute);
  const asTz = new Date(utcGuess);
  const got = dateParts(asTz, tz);
  // got tells us what wall-clock time the UTC guess maps to in tz.
  // We want got to equal (year, month, day, hour, minute). Adjust by the diff.
  const target = Date.UTC(year, month - 1, day, hour, minute);
  const actual = Date.UTC(got.y, got.m - 1, got.day, got.hour, got.minute);
  return new Date(utcGuess + (target - actual));
}

function parseHHMM(s) {
  const parts = (s || "").split(":");
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return { h: 0, m: 0 };
  return { h, m };
}

function clampMerge(busy, ignoreBusyMs) {
  // Sort, drop too-short busy blocks, merge overlapping/adjacent.
  const filtered = busy.filter((b) => b.end - b.start >= ignoreBusyMs);
  filtered.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const b of filtered) {
    if (merged.length && b.start <= merged[merged.length - 1].end) {
      merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, b.end);
    } else {
      merged.push({ start: b.start, end: b.end });
    }
  }
  return merged;
}

function freeSlotsForDay(dayStart, dayEnd, busy, minSlotMs) {
  const slots = [];
  let cursor = dayStart;
  for (const b of busy) {
    if (b.end <= dayStart) continue;
    if (b.start >= dayEnd) break;
    const bs = Math.max(b.start, dayStart);
    const be = Math.min(b.end, dayEnd);
    if (bs > cursor && bs - cursor >= minSlotMs) {
      slots.push({ start: cursor, end: bs });
    }
    cursor = Math.max(cursor, be);
  }
  if (dayEnd - cursor >= minSlotMs) slots.push({ start: cursor, end: dayEnd });
  return slots;
}

// ---------- google ----------

function maybeReady() {
  if (gapiReady && gisReady && getClientId()) {
    $("signin").disabled = false;
    $("signin").textContent = accessToken ? "Refresh sign-in" : "Sign in with Google";
  } else if (gapiReady && gisReady && !getClientId()) {
    $("signin").disabled = true;
    $("signin").textContent = "Add Google client ID below first";
  }
}

function loadGapi() {
  gapi.load("client", async () => {
    try {
      await gapi.client.init({
        discoveryDocs: ["https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest"],
      });
      gapiReady = true;
      maybeReady();
    } catch (err) {
      showAuthError("Failed to initialize Google API client: " + extractErrorMessage(err));
    }
  });
}

function initTokenClient() {
  const clientId = getClientId();
  if (!clientId) return;
  try {
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: (resp) => {
        if (resp.error) {
          showAuthError(resp.error_description || resp.error);
          return;
        }
        accessToken = resp.access_token;
        gapi.client.setToken({ access_token: accessToken });
        $("auth").classList.add("hidden");
        $("app").classList.remove("hidden");
        loadEvents();
      },
    });
    gisReady = true;
    maybeReady();
  } catch (err) {
    showAuthError("Invalid OAuth client ID: " + extractErrorMessage(err));
  }
}

function showAuthError(msg) {
  const el = $("auth-error");
  el.textContent = msg;
  el.classList.remove("hidden");
}

function extractErrorMessage(err) {
  if (!err) return "Unknown error";
  if (err.result && err.result.error) return err.result.error.message || err.result.error.code || "API error";
  if (err.message) return err.message;
  const s = String(err);
  return s === "[object Object]" ? "Unknown error" : s;
}

function getClientId() {
  return localStorage.getItem(STORE.clientId) || "";
}

// ---------- fetching events ----------

async function loadEvents() {
  const tz = currentTz();
  const days = clampInt($("days").value, 1, 30, 7);
  const hStart = parseHHMM($("hours-start").value || "09:00");
  const hEnd = parseHHMM($("hours-end").value || "18:00");
  const minSlotMs = clampInt($("min-slot").value, 5, 600, 30) * 60000;
  const ignoreBusyMs = clampInt($("ignore-busy").value, 0, 600, 15) * 60000;
  const includeWeekends = $("include-weekends").checked;

  saveSettings();

  const now = new Date();
  const todayParts = dateParts(now, tz);
  const dayStartFirst = zonedDate(todayParts.y, todayParts.m, todayParts.day, 0, 0, tz);
  const rangeStart = dayStartFirst;
  const rangeEnd = new Date(rangeStart.getTime() + days * 86400000);

  let events;
  try {
    events = await fetchAllEvents(rangeStart.toISOString(), rangeEnd.toISOString(), tz);
  } catch (err) {
    renderError(extractErrorMessage(err));
    return;
  }

  const busyByDay = new Map();
  for (let i = 0; i < days; i++) {
    const cursor = new Date(rangeStart.getTime() + i * 86400000);
    const p = dateParts(cursor, tz);
    const key = `${p.y}-${p.m}-${p.day}`;
    busyByDay.set(key, { parts: p, busy: [] });
  }

  for (const ev of events) {
    if (ev.transparency === "transparent") continue; // user marked as free
    const s = ev.start.dateTime ? new Date(ev.start.dateTime) : null;
    const e = ev.end.dateTime ? new Date(ev.end.dateTime) : null;
    if (!s || !e) {
      // all-day: block whole day(s) in target tz
      if (ev.start.date && ev.end.date) {
        const sd = ev.start.date.split("-").map(Number);
        const ed = ev.end.date.split("-").map(Number);
        const start = zonedDate(sd[0], sd[1], sd[2], 0, 0, tz);
        const end = zonedDate(ed[0], ed[1], ed[2], 0, 0, tz);
        for (const [, bucket] of busyByDay) {
          const dayStart = zonedDate(bucket.parts.y, bucket.parts.m, bucket.parts.day, 0, 0, tz);
          const dayEnd = new Date(dayStart.getTime() + 86400000);
          if (start < dayEnd && end > dayStart) {
            bucket.busy.push({ start: dayStart.getTime(), end: dayEnd.getTime() });
          }
        }
      }
      continue;
    }
    const sp = dateParts(s, tz);
    const key = `${sp.y}-${sp.m}-${sp.day}`;
    const bucket = busyByDay.get(key);
    if (bucket) bucket.busy.push({ start: s.getTime(), end: e.getTime() });
    // Could span midnight in tz; also add to subsequent buckets if so.
    const ep = dateParts(e, tz);
    if (sp.day !== ep.day || sp.m !== ep.m || sp.y !== ep.y) {
      const nextKey = `${ep.y}-${ep.m}-${ep.day}`;
      const next = busyByDay.get(nextKey);
      if (next) next.busy.push({ start: s.getTime(), end: e.getTime() });
    }
  }

  const result = [];
  for (const [, bucket] of busyByDay) {
    const p = bucket.parts;
    const isWeekend = p.weekday === "Saturday" || p.weekday === "Sunday";
    if (isWeekend && !includeWeekends) continue;
    const dayStart = zonedDate(p.y, p.m, p.day, hStart.h, hStart.m, tz);
    const dayEnd = zonedDate(p.y, p.m, p.day, hEnd.h, hEnd.m, tz);
    if (dayEnd <= now) continue;
    const effectiveStart = new Date(Math.max(dayStart.getTime(), now.getTime()));
    const merged = clampMerge(bucket.busy, ignoreBusyMs);
    const slots = freeSlotsForDay(effectiveStart.getTime(), dayEnd.getTime(), merged, minSlotMs);
    result.push({
      key: `${p.y}-${p.m}-${p.day}`,
      parts: p,
      tz,
      slots: slots.map((s) => ({ ...s, selected: true })),
    });
  }
  lastDays = result;
  render();
}

async function fetchAllEvents(timeMin, timeMax, tz) {
  let pageToken;
  const all = [];
  do {
    const resp = await gapi.client.calendar.events.list({
      calendarId: "primary",
      timeMin, timeMax,
      singleEvents: true,
      orderBy: "startTime",
      timeZone: tz,
      maxResults: 250,
      pageToken,
    });
    all.push(...(resp.result.items || []));
    pageToken = resp.result.nextPageToken;
  } while (pageToken);
  return all;
}

// ---------- render ----------

function render() {
  const grid = $("days-grid");
  grid.innerHTML = "";
  for (const day of lastDays) {
    const card = document.createElement("div");
    card.className = "day";
    const h3 = document.createElement("h3");
    h3.innerHTML = `${day.parts.weekday} <span class="date">${day.parts.m}/${day.parts.day}</span>`;
    card.appendChild(h3);
    if (day.slots.length === 0) {
      const none = document.createElement("div");
      none.className = "slot none";
      none.textContent = "no openings";
      card.appendChild(none);
    } else {
      for (let i = 0; i < day.slots.length; i++) {
        const slot = day.slots[i];
        const row = document.createElement("label");
        row.className = "slot";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = slot.selected;
        cb.addEventListener("change", () => {
          slot.selected = cb.checked;
          updateBlurb();
        });
        const s = new Date(slot.start);
        const e = new Date(slot.end);
        const sp = dateParts(s, day.tz);
        const ep = dateParts(e, day.tz);
        const text = document.createElement("span");
        text.textContent = fmtRange(sp.hour, sp.minute, ep.hour, ep.minute);
        row.appendChild(cb);
        row.appendChild(text);
        card.appendChild(row);
      }
    }
    grid.appendChild(card);
  }
  updateBlurb();
}

function updateBlurb() {
  const lines = [];
  for (const day of lastDays) {
    const selected = day.slots.filter((s) => s.selected);
    if (!selected.length) continue;
    const ranges = selected.map((s) => {
      const sp = dateParts(new Date(s.start), day.tz);
      const ep = dateParts(new Date(s.end), day.tz);
      return fmtRange(sp.hour, sp.minute, ep.hour, ep.minute);
    });
    const tzAbbrev = fmtTzAbbrev(day.tz);
    lines.push(`${fmtDayLabel(day.parts)}: ${joinRanges(ranges)} ${tzAbbrev}`);
  }
  $("blurb").value = lines.join("\n");
}

function renderError(msg) {
  const grid = $("days-grid");
  grid.innerHTML = `<div class="error">${escapeHtml(msg)}</div>`;
  $("blurb").value = "";
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// ---------- settings ----------

function currentTz() {
  const sel = $("tz").value;
  if (sel === "custom") {
    const custom = $("tz-custom").value.trim();
    if (!custom) return "America/New_York";
    try {
      Intl.DateTimeFormat(undefined, { timeZone: custom });
      return custom;
    } catch {
      renderError("Invalid timezone: " + custom);
      return "America/New_York";
    }
  }
  return sel;
}

function clampInt(v, lo, hi, def) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

function saveSettings() {
  localStorage.setItem(STORE.tz, $("tz").value);
  localStorage.setItem(STORE.tzCustom, $("tz-custom").value);
  localStorage.setItem(STORE.days, $("days").value);
  localStorage.setItem(STORE.hoursStart, $("hours-start").value);
  localStorage.setItem(STORE.hoursEnd, $("hours-end").value);
  localStorage.setItem(STORE.minSlot, $("min-slot").value);
  localStorage.setItem(STORE.ignoreBusy, $("ignore-busy").value);
  localStorage.setItem(STORE.includeWeekends, $("include-weekends").checked ? "1" : "");
}

function loadSettings() {
  const set = (id, key, fallback) => {
    const v = localStorage.getItem(key);
    if (v != null && v !== "") $(id).value = v;
    else if (fallback != null) $(id).value = fallback;
  };
  set("tz", STORE.tz, "America/New_York");
  set("tz-custom", STORE.tzCustom, "");
  set("days", STORE.days, "7");
  set("hours-start", STORE.hoursStart, "09:00");
  set("hours-end", STORE.hoursEnd, "18:00");
  set("min-slot", STORE.minSlot, "30");
  set("ignore-busy", STORE.ignoreBusy, "15");
  $("include-weekends").checked = !!localStorage.getItem(STORE.includeWeekends);
  $("tz-custom").classList.toggle("hidden", $("tz").value !== "custom");
  $("client-id").value = getClientId();
}

// ---------- wiring ----------

document.addEventListener("DOMContentLoaded", () => {
  $("origin-hint").textContent = location.origin;
  loadSettings();

  $("tz").addEventListener("change", () => {
    $("tz-custom").classList.toggle("hidden", $("tz").value !== "custom");
    loadEvents();
  });
  $("tz-custom").addEventListener("change", loadEvents);
  $("days").addEventListener("change", loadEvents);
  $("hours-start").addEventListener("change", loadEvents);
  $("hours-end").addEventListener("change", loadEvents);
  $("min-slot").addEventListener("change", loadEvents);
  $("ignore-busy").addEventListener("change", loadEvents);
  $("include-weekends").addEventListener("change", loadEvents);
  $("refresh").addEventListener("click", loadEvents);

  $("signin").addEventListener("click", () => {
    if (!tokenClient) initTokenClient();
    if (!tokenClient) {
      showAuthError("Add a Google OAuth client ID below.");
      return;
    }
    tokenClient.requestAccessToken({ prompt: accessToken ? "" : "consent" });
  });

  $("signout").addEventListener("click", () => {
    if (accessToken) {
      google.accounts.oauth2.revoke(accessToken, (resp) => {
        if (resp && resp.error) {
          console.warn("Token revocation failed:", resp.error);
        }
      });
    }
    accessToken = null;
    gapi.client.setToken(null);
    $("app").classList.add("hidden");
    $("auth").classList.remove("hidden");
    $("signin").textContent = "Sign in with Google";
  });

  $("save-config").addEventListener("click", () => {
    const v = $("client-id").value.trim();
    if (!v) return;
    localStorage.setItem(STORE.clientId, v);
    initTokenClient();
    maybeReady();
  });

  $("copy").addEventListener("click", async () => {
    const text = $("blurb").value;
    if (!text) return;
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      $("blurb").select();
      copied = document.execCommand("copy");
    }
    if (copied) {
      const ok = $("copied");
      ok.classList.remove("hidden");
      setTimeout(() => ok.classList.add("hidden"), 1500);
    } else {
      renderError("Failed to copy to clipboard. Please select the text and copy manually.");
    }
  });

  $("select-all").addEventListener("click", () => {
    for (const d of lastDays) for (const s of d.slots) s.selected = true;
    render();
  });
  $("select-none").addEventListener("click", () => {
    for (const d of lastDays) for (const s of d.slots) s.selected = false;
    render();
  });

  // Wait for GIS + gapi to load (timeout after 15 s).
  const SCRIPT_TIMEOUT_MS = 15000;

  let gisElapsed = 0;
  const waitGis = () => {
    if (typeof google !== "undefined" && google.accounts && google.accounts.oauth2) {
      initTokenClient();
    } else if (gisElapsed >= SCRIPT_TIMEOUT_MS) {
      showAuthError("Google Identity Services failed to load. Check your network or ad-blocker.");
    } else {
      gisElapsed += 200;
      setTimeout(waitGis, 200);
    }
  };
  waitGis();

  let gapiElapsed = 0;
  const waitGapi = () => {
    if (typeof gapi !== "undefined") {
      loadGapi();
    } else if (gapiElapsed >= SCRIPT_TIMEOUT_MS) {
      showAuthError("Google API client library failed to load. Check your network or ad-blocker.");
    } else {
      gapiElapsed += 200;
      setTimeout(waitGapi, 200);
    }
  };
  waitGapi();
});
