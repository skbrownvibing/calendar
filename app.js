// When am I free? — Google Calendar → paste-ready time suggestions.

const SCOPE = "https://www.googleapis.com/auth/calendar.readonly";
const STORE = {
  clientId: "wamif:client_id",
  tzIn: "wamif:tz_in",
  tzOut: "wamif:tz_out",
  days: "wamif:days",
  includeWeekends: "wamif:weekends",
};

// Working window (interpreted in the input timezone) and slot rules.
const WORK_START = { h: 10, m: 0 }; // 10am
const WORK_END = { h: 19, m: 0 };   // 7pm
const MIN_SLOT_MS = 30 * 60000;     // don't offer slots shorter than 30 min
const MAX_DAYS = 10;
const DEFAULT_DAYS = 5;

let tokenClient = null;
let accessToken = null;
let gapiReady = false;
let gisReady = false;
let lastDays = []; // [{parts, tzOut, slots: [{start, end}]}]

const $ = (id) => document.getElementById(id);

// ---------- formatting ----------

const MONTHS = ["January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"];

function fmtTzAbbrev(tz) {
  if (tz === "America/New_York") return "ET";
  if (tz === "America/Los_Angeles") return "PT";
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

function fmtTime(h, m, withSuffix) {
  const suffix = h >= 12 ? "pm" : "am";
  let h12 = h % 12;
  if (h12 === 0) h12 = 12;
  const mm = m === 0 ? "" : ":" + String(m).padStart(2, "0");
  return `${h12}${mm}${withSuffix ? suffix : ""}`;
}

function fmtRange(startH, startM, endH, endM) {
  // Suffix on the end time only, e.g. "9:30-4pm", "9-11am", "12-6pm".
  return `${fmtTime(startH, startM, false)}-${fmtTime(endH, endM, true)}`;
}

function ordinal(n) {
  if (n % 100 >= 11 && n % 100 <= 13) return n + "th";
  return n + ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th");
}

function fmtDayLabel(parts) {
  return `${parts.weekday}, ${MONTHS[parts.m - 1]} ${ordinal(parts.day)}`;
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

function mergeBusy(busy) {
  // Sort and merge overlapping/adjacent busy blocks.
  const sorted = busy.slice().sort((a, b) => a.start - b.start);
  const merged = [];
  for (const b of sorted) {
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
    $("signin").textContent = "Add a Google client ID in Setup below ↓";
    openSetup();
  }
}

function openSetup() {
  const d = document.querySelector("details.config");
  if (d && !d.open) d.open = true;
}

function loadGapi() {
  gapi.load("client", async () => {
    await gapi.client.init({
      discoveryDocs: ["https://www.googleapis.com/discovery/v1/apis/calendar/v3/rest"],
    });
    gapiReady = true;
    maybeReady();
  });
}

function initTokenClient() {
  const clientId = getClientId();
  if (!clientId) return;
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
  maybeReady();
}

function showAuthError(msg) {
  const el = $("auth-error");
  el.textContent = msg;
  el.classList.remove("hidden");
}

function getClientId() {
  return localStorage.getItem(STORE.clientId) || "";
}

// ---------- fetching events ----------

async function loadEvents() {
  const tzIn = $("tz-in").value;   // zone the 10am-7pm window lives in
  const tzOut = $("tz-out").value; // zone the blurb is written in
  const wantDays = clampInt($("days").value, 1, MAX_DAYS, DEFAULT_DAYS);
  const includeWeekends = $("include-weekends").checked;

  saveSettings();

  // Enumerate qualifying days starting tomorrow (in the input zone),
  // skipping weekends unless included, until we have wantDays of them.
  const now = new Date();
  const todayParts = dateParts(now, tzIn);
  // Noon anchor avoids DST edge cases when stepping by 24h.
  const todayNoon = zonedDate(todayParts.y, todayParts.m, todayParts.day, 12, 0, tzIn).getTime();
  const dayList = [];
  for (let i = 1; dayList.length < wantDays && i <= MAX_DAYS * 2 + 4; i++) {
    const p = dateParts(new Date(todayNoon + i * 86400000), tzIn);
    const isWeekend = p.weekday === "Saturday" || p.weekday === "Sunday";
    if (isWeekend && !includeWeekends) continue;
    dayList.push(p);
  }

  const first = dayList[0];
  const last = dayList[dayList.length - 1];
  const rangeStart = zonedDate(first.y, first.m, first.day, 0, 0, tzIn);
  const rangeEnd = new Date(zonedDate(last.y, last.m, last.day, 0, 0, tzIn).getTime() + 86400000);

  let events;
  try {
    events = await fetchAllEvents(rangeStart.toISOString(), rangeEnd.toISOString(), tzIn);
  } catch (err) {
    renderError(err.message || String(err));
    return;
  }

  const busyByDay = new Map();
  for (const p of dayList) {
    busyByDay.set(`${p.y}-${p.m}-${p.day}`, { parts: p, busy: [] });
  }

  for (const ev of events) {
    if (ev.transparency === "transparent") continue; // user marked as free
    const s = ev.start.dateTime ? new Date(ev.start.dateTime) : null;
    const e = ev.end.dateTime ? new Date(ev.end.dateTime) : null;
    if (!s || !e) {
      // all-day: block whole day(s) in the input tz
      if (ev.start.date && ev.end.date) {
        const sd = ev.start.date.split("-").map(Number);
        const ed = ev.end.date.split("-").map(Number);
        const start = zonedDate(sd[0], sd[1], sd[2], 0, 0, tzIn);
        const end = zonedDate(ed[0], ed[1], ed[2], 0, 0, tzIn);
        for (const [, bucket] of busyByDay) {
          const dayStart = zonedDate(bucket.parts.y, bucket.parts.m, bucket.parts.day, 0, 0, tzIn);
          const dayEnd = new Date(dayStart.getTime() + 86400000);
          if (start < dayEnd && end > dayStart) {
            bucket.busy.push({ start: dayStart.getTime(), end: dayEnd.getTime() });
          }
        }
      }
      continue;
    }
    const sp = dateParts(s, tzIn);
    const key = `${sp.y}-${sp.m}-${sp.day}`;
    const bucket = busyByDay.get(key);
    if (bucket) bucket.busy.push({ start: s.getTime(), end: e.getTime() });
    // Could span midnight in tz; also add to subsequent buckets if so.
    const ep = dateParts(e, tzIn);
    if (sp.day !== ep.day || sp.m !== ep.m || sp.y !== ep.y) {
      const nextKey = `${ep.y}-${ep.m}-${ep.day}`;
      const next = busyByDay.get(nextKey);
      if (next) next.busy.push({ start: s.getTime(), end: e.getTime() });
    }
  }

  const result = [];
  for (const [, bucket] of busyByDay) {
    const p = bucket.parts;
    const dayStart = zonedDate(p.y, p.m, p.day, WORK_START.h, WORK_START.m, tzIn);
    const dayEnd = zonedDate(p.y, p.m, p.day, WORK_END.h, WORK_END.m, tzIn);
    const merged = mergeBusy(bucket.busy);
    const slots = freeSlotsForDay(dayStart.getTime(), dayEnd.getTime(), merged, MIN_SLOT_MS);
    result.push({ parts: p, tzOut, slots });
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
    h3.textContent = fmtDayLabel(day.parts);
    card.appendChild(h3);
    if (day.slots.length === 0) {
      const none = document.createElement("div");
      none.className = "slot none";
      none.textContent = "no openings";
      card.appendChild(none);
    } else {
      for (const slot of day.slots) {
        const sp = dateParts(new Date(slot.start), day.tzOut);
        const ep = dateParts(new Date(slot.end), day.tzOut);
        const row = document.createElement("div");
        row.className = "slot";
        row.textContent = fmtRange(sp.hour, sp.minute, ep.hour, ep.minute);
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
    if (!day.slots.length) continue; // skip fully-booked days
    const ranges = day.slots.map((s) => {
      const sp = dateParts(new Date(s.start), day.tzOut);
      const ep = dateParts(new Date(s.end), day.tzOut);
      return fmtRange(sp.hour, sp.minute, ep.hour, ep.minute);
    });
    const tzAbbrev = fmtTzAbbrev(day.tzOut);
    lines.push(`* ${fmtDayLabel(day.parts)}: ${ranges.join(", ")} ${tzAbbrev}`);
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

function clampInt(v, lo, hi, def) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

function saveSettings() {
  localStorage.setItem(STORE.tzIn, $("tz-in").value);
  localStorage.setItem(STORE.tzOut, $("tz-out").value);
  localStorage.setItem(STORE.days, $("days").value);
  localStorage.setItem(STORE.includeWeekends, $("include-weekends").checked ? "1" : "");
}

function loadSettings() {
  const set = (id, key, fallback) => {
    const v = localStorage.getItem(key);
    if (v != null && v !== "") $(id).value = v;
    else if (fallback != null) $(id).value = fallback;
  };
  set("tz-in", STORE.tzIn, "America/New_York");
  set("tz-out", STORE.tzOut, "America/New_York");
  set("days", STORE.days, String(DEFAULT_DAYS));
  $("include-weekends").checked = !!localStorage.getItem(STORE.includeWeekends);
  $("client-id").value = getClientId();
}

// ---------- wiring ----------

document.addEventListener("DOMContentLoaded", () => {
  $("origin-hint").textContent = location.origin;
  loadSettings();

  $("tz-in").addEventListener("change", loadEvents);
  $("tz-out").addEventListener("change", loadEvents);
  $("days").addEventListener("change", loadEvents);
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
    if (accessToken) google.accounts.oauth2.revoke(accessToken, () => {});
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
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      $("blurb").select();
      document.execCommand("copy");
    }
    const ok = $("copied");
    ok.classList.remove("hidden");
    setTimeout(() => ok.classList.add("hidden"), 1500);
  });

  $("gmail").addEventListener("click", () => {
    const text = $("blurb").value;
    if (!text) return;
    // Deep-link to a fresh Gmail compose window with the blurb prefilled.
    // view=cm + fs=1 = full compose; no extra OAuth scope needed.
    const url = "https://mail.google.com/mail/?view=cm&fs=1"
      + "&su=" + encodeURIComponent("My availability")
      + "&body=" + encodeURIComponent(text);
    window.open(url, "_blank", "noopener");
  });

  // Wait for GIS + gapi to load.
  const waitGis = () => {
    if (typeof google !== "undefined" && google.accounts && google.accounts.oauth2) {
      gisReady = true;
      initTokenClient(); // builds the token client only if a client ID exists
      maybeReady();      // otherwise prompts for one + opens Setup
    } else {
      setTimeout(waitGis, 100);
    }
  };
  waitGis();

  const waitGapi = () => {
    if (typeof gapi !== "undefined") loadGapi();
    else setTimeout(waitGapi, 100);
  };
  waitGapi();

  // If Google's scripts never load (ad-blocker, network, CSP), don't hang
  // forever on "Loading…" — say what's wrong.
  setTimeout(() => {
    if (!gisReady || !gapiReady) {
      $("signin").textContent = "Couldn't load Google sign-in";
      showAuthError(
        "Google's sign-in scripts didn't load. This is usually a browser "
        + "extension (ad/tracker blocker) or network blocking "
        + "accounts.google.com / apis.google.com. Disable blocking for this "
        + "page and reload."
      );
    }
  }, 8000);
});
