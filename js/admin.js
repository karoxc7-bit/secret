import { visitLooksLikeBot, botSourceLabel } from "./bot-filter.js";
import {
  fetchSettings,
  saveRedirectUrl,
  normalizeRedirectUrl,
  supabaseHeaders,
} from "./settings.js";
import { mountVisitMap, getVisitCoords } from "./map-view.js";
import {
  downloadVisitJson,
  downloadSelfie,
  exportArchive,
} from "./export.js";

function cfg() {
  return window.APP_CONFIG || {};
}

async function fetchVisits(accessToken) {
  const { supabaseUrl, supabaseAnonKey } = cfg();
  const res = await fetch(
    `${supabaseUrl}/rest/v1/visits?select=*&order=created_at.desc&limit=200`,
    {
      headers: {
        ...supabaseHeaders(supabaseAnonKey, accessToken),
      },
    }
  );
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

async function deleteVisit(accessToken, id) {
  return deleteVisits(accessToken, [id]);
}

/** Delete many visits by id (PostgREST id=in.(...)). Chunks to avoid long URLs. */
async function deleteVisits(accessToken, ids) {
  const unique = [...new Set((ids || []).filter(Boolean))];
  if (!unique.length) return;

  const { supabaseUrl, supabaseAnonKey } = cfg();
  const headers = {
    ...supabaseHeaders(supabaseAnonKey, accessToken),
    Prefer: "return=minimal",
  };
  const chunkSize = 40;

  for (let i = 0; i < unique.length; i += chunkSize) {
    const chunk = unique.slice(i, i + chunkSize);
    const filter = chunk.map((id) => encodeURIComponent(id)).join(",");
    const res = await fetch(
      `${supabaseUrl}/rest/v1/visits?id=in.(${filter})`,
      { method: "DELETE", headers }
    );
    if (!res.ok) throw new Error(await res.text());
  }
}

/**
 * Wipe visits: delete known ids first (same path as single delete),
 * then clear any remaining rows with id=not.is.null.
 */
async function deleteAllVisits(accessToken, ids = []) {
  if (ids.length) {
    await deleteVisits(accessToken, ids);
  }

  const { supabaseUrl, supabaseAnonKey } = cfg();
  const res = await fetch(
    `${supabaseUrl}/rest/v1/visits?id=not.is.null`,
    {
      method: "DELETE",
      headers: {
        ...supabaseHeaders(supabaseAnonKey, accessToken),
        Prefer: "return=minimal",
      },
    }
  );
  if (!res.ok) throw new Error(await res.text());
}

function formatAuthError(data, status) {
  const code = data?.error_code || data?.code;
  const msg = data?.error_description || data?.msg || data?.message;

  const map = {
    invalid_credentials:
      "ئیمەیڵ یان وشەی نهێنی هەڵەیە — یان یوزەر لە Supabase دروست نەکراوە.",
    email_not_confirmed:
      "ئیمەیڵ confirm نەکراوە. لە Supabase → Users → «Auto Confirm» چالاک بکە یان ئیمەیڵ confirm بکە.",
    user_banned: "ئەم هەژمارە قەدەغەیە.",
    too_many_requests: "زۆر هەوڵ — چەند خولەک چاوەڕوان بکە.",
    signup_disabled:
      "چوونەژوورەوە بە ئیمەیڵ کوژاوە. Supabase → Authentication → Providers → Email → Enable.",
  };

  if (code && map[code]) return map[code];
  if (msg) return String(msg);
  if (status === 0 || status >= 500) {
    return "پەیوەندی Supabase شکستی هێنا — ئینتەرنێت یان config.js بپشکنە.";
  }
  return "چوونەژوورەوە سەرکەوتوو نەبوو.";
}

async function signIn(email, password) {
  const { supabaseUrl, supabaseAnonKey } = cfg();
  if (!supabaseUrl || !supabaseAnonKey || supabaseUrl.includes("YOUR_PROJECT")) {
    throw new Error("config.js ڕێک نییە — supabaseUrl و supabaseAnonKey پڕ بکەرەوە.");
  }

  let res;
  try {
    res = await fetch(
      `${supabaseUrl}/auth/v1/token?grant_type=password`,
      {
        method: "POST",
        headers: supabaseHeaders(supabaseAnonKey),
        body: JSON.stringify({ email, password }),
      }
    );
  } catch {
    throw new Error(
      "ناتوانرێت پەیوەندی Supabase بکرێت (CORS/Network). Site URL لە Supabase: https://toktik.lol/"
    );
  }

  let data = {};
  try {
    data = await res.json();
  } catch {
    /* empty */
  }

  if (!res.ok) {
    throw new Error(formatAuthError(data, res.status));
  }
  if (!data.access_token) {
    throw new Error("وەڵامی چوونەژوورەوە نادروستە — publishable key لە Supabase بپشکنە.");
  }
  return data;
}

function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function deviceTypeLabel(type) {
  const map = { mobile: "مۆبایل", tablet: "تابلێت", desktop: "کۆمپیوتەر" };
  return map[type] || type || "—";
}

function renderDeviceSummary(di) {
  const s = di.summary || {};
  const disp = di.display || {};
  const hw = di.hardware || {};
  const loc = di.locale || {};
  const conn = di.connectivity || {};
  const geo = di.network?.ipGeo;
  const gpu = hw.gpu;
  const screen = disp.screen || di.screen || {};
  const res =
    screen.width && screen.height
      ? `${screen.width}×${screen.height}${disp.pixelRatio ? ` @${disp.pixelRatio}x` : ""}`
      : "—";

  const uaHigh = di.ua_high_entropy || {};
  const hwExtra = di.hardware_extra || {};
  const fpCh = di.fingerprint_channels || {};

  const rows = [
    ["جۆر", deviceTypeLabel(s.deviceType)],
    ["سیستەم", [s.os, s.osVersion].filter(Boolean).join(" ") || "—"],
    ["مۆدێل", s.model || uaHigh.model || "—"],
    ["براوزەر", [s.browser, s.browserVersion].filter(Boolean).join(" ") || "—"],
    ["شاشە", res],
    ["کاتژمێر", loc.timezone || di.timezone || "—"],
    ["زمان", loc.language || di.language || "—"],
    [
      "CPU",
      hw.cpuCores != null
        ? `${hw.cpuCores} cores`
        : di.hardwareConcurrency ?? hwExtra?.cpu?.cores ?? "—",
    ],
    [
      "RAM",
      hw.deviceMemoryGb != null
        ? `~${hw.deviceMemoryGb} GB`
        : di.deviceMemory != null
          ? `~${di.deviceMemory} GB`
          : hwExtra?.cpu?.memoryGb != null
            ? `~${hwExtra.cpu.memoryGb} GB`
            : "—",
    ],
    [
      "تۆڕ",
      conn.effectiveType ||
        di.connection?.effectiveType ||
        (conn.online === false ? "offline" : "—"),
    ],
    ["GPU", gpu?.renderer || "—"],
  ];

  if (uaHigh.architecture) {
    rows.push(["Arch", `${uaHigh.architecture}${uaHigh.bitness ? ` ${uaHigh.bitness}-bit` : ""}`]);
  }

  const hwAsync = di.hardware_async || {};
  if (hwAsync.battery?.level != null) {
    rows.push([
      "باتری",
      `${hwAsync.battery.level}%${hwAsync.battery.charging ? " (شارژ)" : ""}`,
    ]);
  } else if (di.battery?.level != null) {
    rows.push([
      "باتری",
      `${di.battery.level}%${di.battery.charging ? " (شارژ)" : ""}`,
    ]);
  }

  if (geo) {
    rows.push([
      "IP Geo",
      [geo.district, geo.city, geo.region, geo.country].filter(Boolean).join(", ") || "—",
    ]);
    if (geo.postal) rows.push(["پۆستکۆد", geo.postal]);
    if (geo.org) rows.push(["ISP", geo.org]);
    if (geo.asn) rows.push(["ASN", geo.asn]);
    if (geo.latitude != null && geo.longitude != null) {
      rows.push(["IP Coords", `${geo.latitude}, ${geo.longitude}`]);
    }
  }

  const traffic = di.traffic || {};
  const cur = traffic.current || {};
  const first = traffic.first_touch || {};
  if (cur.utm_source || cur.gclid || cur.fbclid || cur.referrer_host) {
    rows.push([
      "UTM",
      [cur.utm_source, cur.utm_medium, cur.utm_campaign].filter(Boolean).join(" / ") ||
        cur.ref ||
        "—",
    ]);
    if (cur.referrer_host) rows.push(["Referrer", cur.referrer_host]);
    if (cur.gclid || cur.fbclid || cur.ttclid) {
      rows.push([
        "Click ID",
        cur.gclid || cur.fbclid || cur.ttclid || cur.msclkid || "—",
      ]);
    }
  }
  if (first.at && traffic.returning) {
    rows.push(["First touch", first.utm_source || first.referrer_host || first.at]);
  }
  if (di.honeypot?.hit) {
    rows.push(["Honeypot", di.honeypot.reason || "hit"]);
  }
  if (fpCh.audio && fpCh.audio !== "0") {
    rows.push(["Audio FP", fpCh.audio]);
  }

  const grid = rows
    .map(
      ([k, v]) =>
        `<div class="device-kv"><span class="device-k">${escapeHtml(k)}</span><span class="device-v">${escapeHtml(v)}</span></div>`
    )
    .join("");

  const badge = s.deviceType
    ? `<span class="device-badge device-badge--${escapeHtml(s.deviceType)}">${escapeHtml(deviceTypeLabel(s.deviceType))}</span>`
    : "";

  const fpSummary = fpCh.canvas
    ? `<div class="device-fp" title="fingerprint channels">
         <span>FP ${escapeHtml(Object.values(fpCh).join(""))}</span>
       </div>`
    : "";

  const json = escapeHtml(JSON.stringify(di, null, 2));

  return `
    <div class="device-summary">
      <div class="device-summary__head">${badge}<span class="device-summary__title">${escapeHtml(s.label || s.browser || "ئامێر")}</span></div>
      <div class="device-grid">${grid}</div>
      ${fpSummary}
      <details class="device-raw">
        <summary>زانیاری تەواو (JSON)</summary>
        <pre>${json}</pre>
      </details>
    </div>
  `;
}

function renderLocation(v) {
  const loc = v.location;
  const kind = loc?.source || (v.location_granted ? "gps" : v.ip_geo ? "ip" : null);
  const coords = loc || (v.ip_geo ? { latitude: v.ip_geo.latitude, longitude: v.ip_geo.longitude } : null);
  const hasCoords = coords?.latitude != null && coords?.longitude != null;

  const badge = kind
    ? `<span class="loc-badge loc-badge--${escapeHtml(kind)}">${kind === "gps" ? "GPS" : "IP"}</span>`
    : "";

  const accuracy = loc?.accuracy != null ? ` · ±${Math.round(loc.accuracy)} m` : "";

  if (!hasCoords) {
    return `<div class="meta"><strong>لۆکەیشن:</strong> ${badge} نەزانراو · ${escapeHtml(v.gps_reason || "—")}</div>`;
  }

  const gmaps = `https://www.google.com/maps?q=${coords.latitude},${coords.longitude}`;
  return `
    <div class="meta"><strong>لۆکەیشن:</strong> ${badge}${accuracy}
      <a href="${gmaps}" target="_blank" rel="noopener">Google</a>
      · <a href="https://www.openstreetmap.org/?mlat=${coords.latitude}&mlon=${coords.longitude}#map=17/${coords.latitude}/${coords.longitude}" target="_blank" rel="noopener">OSM</a>
    </div>
    <div class="meta loc-coords" dir="ltr">${coords.latitude.toFixed(6)}, ${coords.longitude.toFixed(6)}</div>
  `;
}


function isFreshVisit(v, withinMs = 15 * 60 * 1000) {
  const t = Date.parse(v.created_at);
  if (!Number.isFinite(t)) return false;
  return Date.now() - t < withinMs;
}

function visitSearchBlob(v) {
  const di = v.device_info || {};
  const s = di.summary || {};
  const geo = di.network?.ipGeo || v.ip_geo || {};
  const loc = v.location || {};
  const tr = di.traffic?.current || {};
  return [
    v.id,
    v.tag,
    v.ip,
    v.fingerprint,
    v.ip_source,
    s.label,
    s.os,
    s.browser,
    s.model,
    geo.city,
    geo.region,
    geo.country,
    geo.org,
    loc.latitude,
    loc.longitude,
    tr.utm_source,
    tr.utm_campaign,
    tr.referrer_host,
    tr.gclid,
    tr.fbclid,
    JSON.stringify(di),
  ]
    .filter((x) => x != null && x !== "")
    .join(" ")
    .toLowerCase();
}

function renderVisit(v, showBotBadge = false, selected = false) {
  const di = v.device_info || {};
  const isBot = visitLooksLikeBot(v);
  const fresh = isFreshVisit(v);

  const hasPhoto = v.photo_base64 && v.camera_granted;
  const photo = hasPhoto
    ? `<button type="button" class="thumb-wrap" data-action="zoom-photo" title="گەورەکردن">
        <img class="thumb" src="${v.photo_base64}" alt="selfie" />
      </button>`
    : "<span class=\"meta\">وێنە: ڕەزامەندی نەدراوە</span>";

  const fp = v.fingerprint
    ? `<div class="meta"><strong>FP:</strong> <code dir="ltr">${escapeHtml(v.fingerprint)}</code></div>`
    : "";

  const shortId = v.id ? String(v.id).slice(0, 8) : "—";

  return `
    <article class="visit-item${isBot ? " visit-item--bot" : ""}${fresh ? " visit-item--fresh" : ""}${selected ? " visit-item--selected" : ""}" data-visit-id="${v.id}" data-is-bot="${isBot}">
      <label class="visit-item__check filter-check">
        <input type="checkbox" data-action="select-visit" ${selected ? "checked" : ""} />
        هەڵبژاردن
      </label>
      <time>${new Date(v.created_at).toLocaleString("ku")}${showBotBadge && isBot ? ` <span class="device-badge device-badge--bot">بۆت · ${escapeHtml(botSourceLabel(v))}</span>` : !isBot ? ' <span class="device-badge device-badge--human">ڕاستەقینە</span>' : ""}${fresh ? ' <span class="device-badge" style="background:#0b3a3a;color:#5eead4">LIVE</span>' : ""}</time>
      <div class="visit-item__id">${escapeHtml(shortId)}</div>
      ${v.tag ? `<div class="meta"><strong>تاگ:</strong> <code dir="ltr" class="visit-tag">/${escapeHtml(v.tag)}</code></div>` : ""}
      <div class="meta"><strong>IP:</strong> ${escapeHtml(v.ip || "—")}${v.ip_source ? ` <span class="meta-dim">(${escapeHtml(v.ip_source)})</span>` : ""}</div>
      ${renderLocation(v)}
      ${renderDeviceSummary(di)}
      ${fp}
      ${photo}
      <div class="visit-item__actions">
        <button type="button" class="btn-ghost btn-sm" data-action="export-json">JSON</button>
        ${hasPhoto ? `<button type="button" class="btn-ghost btn-sm" data-action="export-photo">وێنە</button>` : ""}
        <button type="button" class="btn-danger" data-action="delete-visit">سڕینەوە</button>
      </div>
    </article>
  `;
}


export function initAdminPage() {
  const loginView = document.getElementById("login-view");
  const dashView = document.getElementById("dash-view");
  const listEl = document.getElementById("visit-list");
  const errEl = document.getElementById("login-error");
  const form = document.getElementById("login-form");
  const logoutBtn = document.getElementById("btn-logout");
  const redirectForm = document.getElementById("redirect-form");
  const redirectInput = document.getElementById("redirect-url");
  const redirectStatus = document.getElementById("redirect-status");
  const redirectUpdated = document.getElementById("redirect-updated");
  const lightbox = document.getElementById("photo-lightbox");
  const lightboxImg = document.getElementById("lightbox-img");
  const lightboxClose = document.getElementById("lightbox-close");
  const visitStatsEl = document.getElementById("visit-stats");
  const mapEl = document.getElementById("visit-map");
  const mapStatsEl = document.getElementById("map-stats");
  const exportAllBtn = document.getElementById("btn-export-all");
  const refreshBtn = document.getElementById("btn-refresh");
  const searchInput = document.getElementById("visit-search");
  const opsClock = document.getElementById("ops-clock");
  const opsRefreshLabel = document.getElementById("ops-refresh-label");
  const kpiHits = document.getElementById("kpi-hits");
  const kpiGps = document.getElementById("kpi-gps");
  const kpiTags = document.getElementById("kpi-tags");
  const kpiBots = document.getElementById("kpi-bots");
  const selectAllCheckbox = document.getElementById("select-all-visits");
  const deleteSelectedBtn = document.getElementById("btn-delete-selected");
  const deleteAllBtn = document.getElementById("btn-delete-all");
  const bulkSelectedCount = document.getElementById("bulk-selected-count");
  const visitKindTabs = document.querySelectorAll("[data-visit-kind]");

  const TOKEN_KEY = "admin_access_token";
  const VISIT_KIND_KEY = "admin_visit_kind";
  const POLL_MS = 20000;
  let allVisits = [];
  let selectedIds = new Set();
  let pollTimer = null;
  let searchQuery = "";
  let visitKind = localStorage.getItem(VISIT_KIND_KEY) || "humans";
  if (!["humans", "bots", "all"].includes(visitKind)) visitKind = "humans";
  let realtimeChannel = null;
  let supabaseClient = null;

  function getToken() {
    return sessionStorage.getItem(TOKEN_KEY);
  }

  async function ensureSupabaseClient(token) {
    if (cfg().realtimeEnabled === false) return null;
    if (supabaseClient) return supabaseClient;
    const { supabaseUrl, supabaseAnonKey } = cfg();
    if (!supabaseUrl || !supabaseAnonKey) return null;
    try {
      const mod = await import(
        "https://esm.sh/@supabase/supabase-js@2.49.1"
      );
      supabaseClient = mod.createClient(supabaseUrl, supabaseAnonKey, {
        global: { headers: { Authorization: `Bearer ${token}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      });
      return supabaseClient;
    } catch {
      return null;
    }
  }

  function stopRealtime() {
    if (realtimeChannel && supabaseClient) {
      try {
        supabaseClient.removeChannel(realtimeChannel);
      } catch {
        /* ignore */
      }
    }
    realtimeChannel = null;
  }

  async function startRealtime(token) {
    stopRealtime();
    const client = await ensureSupabaseClient(token);
    if (!client) {
      if (opsRefreshLabel) opsRefreshLabel.textContent = `poll ${POLL_MS / 1000}s`;
      return;
    }

    realtimeChannel = client
      .channel("ops-visits")
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "visits" },
        (payload) => {
          const row = payload.new;
          if (!row?.id) return;
          if (allVisits.some((v) => v.id === row.id)) return;
          allVisits = [row, ...allVisits].slice(0, 200);
          renderVisitList();
          if (opsRefreshLabel) opsRefreshLabel.textContent = "realtime · hit";
        }
      )
      .subscribe((status) => {
        if (opsRefreshLabel) {
          opsRefreshLabel.textContent =
            status === "SUBSCRIBED"
              ? "realtime on"
              : `poll ${POLL_MS / 1000}s · ${status}`;
        }
      });
  }

  function tickClock() {
    if (!opsClock) return;
    opsClock.textContent = new Date().toISOString().replace("T", " ").slice(0, 19) + "Z";
  }

  function updateKpis(pool) {
    const bots = pool.filter((v) => visitLooksLikeBot(v)).length;
    const gps = pool.filter((v) => v.location?.source === "gps" || (v.location_granted && v.location)).length;
    const uniqueTags = new Set(pool.filter((v) => v.tag).map((v) => v.tag)).size;
    if (kpiHits) kpiHits.textContent = String(pool.length);
    if (kpiGps) kpiGps.textContent = String(gps);
    if (kpiTags) kpiTags.textContent = String(uniqueTags);
    if (kpiBots) kpiBots.textContent = String(bots);
  }

  function filteredVisits() {
    let pool = allVisits;
    if (visitKind === "humans") {
      pool = allVisits.filter((v) => !visitLooksLikeBot(v));
    } else if (visitKind === "bots") {
      pool = allVisits.filter((v) => visitLooksLikeBot(v));
    }
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      pool = pool.filter((v) => visitSearchBlob(v).includes(q));
    }
    return pool;
  }

  function syncVisitKindTabs() {
    visitKindTabs.forEach((btn) => {
      btn.classList.toggle(
        "is-active",
        btn.getAttribute("data-visit-kind") === visitKind
      );
    });
  }

  function stopPoll() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function startPoll() {
    stopPoll();
    pollTimer = setInterval(() => {
      if (!getToken()) {
        stopPoll();
        stopRealtime();
        return;
      }
      if (document.hidden) return;
      loadVisitsQuiet();
    }, POLL_MS);
  }

  function openLightbox(src) {
    if (!lightbox || !lightboxImg) return;
    lightboxImg.src = src;
    lightbox.classList.remove("hidden");
    lightbox.setAttribute("aria-hidden", "false");
  }

  function closeLightbox() {
    if (!lightbox || !lightboxImg) return;
    lightbox.classList.add("hidden");
    lightbox.setAttribute("aria-hidden", "true");
    lightboxImg.removeAttribute("src");
  }

  lightboxClose?.addEventListener("click", closeLightbox);
  lightbox?.addEventListener("click", (e) => {
    if (e.target === lightbox) closeLightbox();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeLightbox();
  });

  async function loadSettings(token) {
    const settings = await fetchSettings(token);
    redirectInput.value = settings.redirect_url || "";
    if (settings.updated_at && redirectUpdated) {
      redirectUpdated.textContent = `دوایین نوێکردنەوە: ${new Date(settings.updated_at).toLocaleString("ku")}`;
    }
  }

  function pruneSelection() {
    const alive = new Set(allVisits.map((v) => v.id));
    selectedIds = new Set([...selectedIds].filter((id) => alive.has(id)));
  }

  function syncBulkUi(visible) {
    const selectedVisible = visible.filter((v) => selectedIds.has(v.id)).length;
    if (bulkSelectedCount) {
      bulkSelectedCount.textContent = selectedIds.size
        ? `${selectedIds.size} هەڵبژێردراو`
        : "";
    }
    if (deleteSelectedBtn) {
      deleteSelectedBtn.disabled = selectedIds.size === 0;
    }
    if (selectAllCheckbox) {
      const n = visible.length;
      selectAllCheckbox.checked = n > 0 && selectedVisible === n;
      selectAllCheckbox.indeterminate =
        selectedVisible > 0 && selectedVisible < n;
    }
  }

  function renderVisitList() {
    const visible = filteredVisits();
    const botCount = allVisits.filter((v) => visitLooksLikeBot(v)).length;
    const humanCount = allVisits.length - botCount;
    pruneSelection();
    updateKpis(allVisits);
    syncVisitKindTabs();

    if (visitStatsEl) {
      if (!allVisits.length) {
        visitStatsEl.textContent = "";
      } else if (searchQuery.trim()) {
        visitStatsEl.textContent = `${visible.length} ئەنجام · ${humanCount} ڕاستەقینە · ${botCount} بۆت`;
      } else if (visitKind === "humans") {
        visitStatsEl.textContent = `${visible.length} ڕاستەقینە · ${botCount} بۆت لە تابی بۆت`;
      } else if (visitKind === "bots") {
        visitStatsEl.textContent = `${visible.length} بۆت / پڕێڤیو · ${humanCount} ڕاستەقینە`;
      } else {
        visitStatsEl.textContent = `${allVisits.length} سەردان · ${humanCount} ڕاستەقینە · ${botCount} بۆت`;
      }
    }

    const showKindBadge = true;
    listEl.innerHTML = visible.length
      ? visible
          .map((v) => renderVisit(v, showKindBadge, selectedIds.has(v.id)))
          .join("")
      : searchQuery.trim()
        ? "<p class=\"status\">هیچ ئەنجامێک بۆ ئەم فلتەرە نییە.</p>"
        : visitKind === "humans" && botCount > 0 && !humanCount
          ? "<p class=\"status\">تەنها بۆت هەیە — تابی «بۆت / پڕێڤیو» بکەرەوە.</p>"
          : visitKind === "bots" && !botCount
            ? "<p class=\"status\">هیچ بۆتێک تۆمار نەکراوە.</p>"
            : "<p class=\"status\">هێشتا سەردانێک نییە.</p>";

    syncBulkUi(visible);

    if (mapEl) {
      mountVisitMap(mapEl, visible).catch(() => {
        if (mapStatsEl) mapStatsEl.textContent = "نەخشە بار نەبوو — ئینتەرنێت بپشکنە.";
      });
    }
  }

  async function loadVisitsQuiet() {
    const token = getToken();
    if (!token) return;
    try {
      allVisits = await fetchVisits(token);
      renderVisitList();
      if (opsRefreshLabel) {
        opsRefreshLabel.textContent = `poll ${POLL_MS / 1000}s · ok`;
      }
    } catch {
      if (opsRefreshLabel) opsRefreshLabel.textContent = "poll fail";
    }
  }

  visitKindTabs.forEach((btn) => {
    btn.addEventListener("click", () => {
      const kind = btn.getAttribute("data-visit-kind");
      if (!kind || kind === visitKind) return;
      visitKind = kind;
      localStorage.setItem(VISIT_KIND_KEY, visitKind);
      selectedIds.clear();
      renderVisitList();
    });
  });
  syncVisitKindTabs();

  async function loadDashboard() {
    const token = getToken();
    if (!token) return;
    loginView.classList.add("hidden");
    dashView.classList.remove("hidden");
    redirectStatus.textContent = "";
    tickClock();
    try {
      await loadSettings(token);
      allVisits = await fetchVisits(token);
      renderVisitList();
      startPoll();
      await startRealtime(token);
      if (opsRefreshLabel && !opsRefreshLabel.textContent.includes("realtime")) {
        opsRefreshLabel.textContent = `poll ${POLL_MS / 1000}s`;
      }
    } catch (e) {
      listEl.innerHTML = `<p class="status error">${e.message}</p>`;
    }
  }

  searchInput?.addEventListener("input", () => {
    searchQuery = searchInput.value || "";
    renderVisitList();
  });

  refreshBtn?.addEventListener("click", () => {
    loadVisitsQuiet();
  });

  setInterval(tickClock, 1000);
  tickClock();

  listEl.addEventListener("change", (e) => {
    const box = e.target.closest("[data-action='select-visit']");
    if (!box) return;
    const item = e.target.closest("[data-visit-id]");
    const id = item?.getAttribute("data-visit-id");
    if (!id) return;
    if (box.checked) selectedIds.add(id);
    else selectedIds.delete(id);
    item.classList.toggle("visit-item--selected", box.checked);
    syncBulkUi(filteredVisits());
  });

  listEl.addEventListener("click", async (e) => {
    const token = getToken();
    if (!token) return;

    if (e.target.closest("[data-action='select-visit']")) return;

    const item = e.target.closest("[data-visit-id]");
    const id = item?.getAttribute("data-visit-id");
    const visit = id ? allVisits.find((v) => v.id === id) : null;
    if (!visit) return;

    const zoomBtn = e.target.closest("[data-action='zoom-photo']");
    if (zoomBtn) {
      const img = zoomBtn.querySelector("img");
      if (img?.src) openLightbox(img.src);
      return;
    }

    if (e.target.closest("[data-action='export-json']")) {
      downloadVisitJson(visit);
      return;
    }

    if (e.target.closest("[data-action='export-photo']")) {
      downloadSelfie(visit);
      return;
    }

    const deleteBtn = e.target.closest("[data-action='delete-visit']");
    if (!deleteBtn) return;

    if (!confirm("ئەم سەردانە بسڕیتەوە؟")) return;

    deleteBtn.disabled = true;
    try {
      await deleteVisit(token, id);
      selectedIds.delete(id);
      allVisits = allVisits.filter((v) => v.id !== id);
      renderVisitList();
    } catch (err) {
      deleteBtn.disabled = false;
      alert("سڕینەوە سەرکەوتوو نەبوو: " + err.message);
    }
  });

  selectAllCheckbox?.addEventListener("change", () => {
    const visible = filteredVisits();
    if (selectAllCheckbox.checked) {
      for (const v of visible) selectedIds.add(v.id);
    } else {
      for (const v of visible) selectedIds.delete(v.id);
    }
    renderVisitList();
  });

  deleteSelectedBtn?.addEventListener("click", async () => {
    const token = getToken();
    if (!token || !selectedIds.size) return;
    const ids = [...selectedIds];
    if (!confirm(`${ids.length} سەردان بسڕیتەوە؟`)) return;

    deleteSelectedBtn.disabled = true;
    if (deleteAllBtn) deleteAllBtn.disabled = true;
    try {
      await deleteVisits(token, ids);
      const gone = new Set(ids);
      selectedIds.clear();
      allVisits = allVisits.filter((v) => !gone.has(v.id));
      renderVisitList();
    } catch (err) {
      alert("سڕینەوە سەرکەوتوو نەبوو: " + err.message);
      syncBulkUi(filteredVisits());
    } finally {
      if (deleteAllBtn) deleteAllBtn.disabled = false;
    }
  });

  deleteAllBtn?.addEventListener("click", async () => {
    const token = getToken();
    if (!token) return;

    const ids = allVisits.map((v) => v.id).filter(Boolean);
    if (!ids.length && !allVisits.length) {
      alert("هیچ سەردانێک نییە بۆ سڕینەوە.");
      return;
    }

    if (
      !confirm(
        `هەموو سەردانەکان (${ids.length || "هەموو"}) بە یەک جار بسڕیتەوە؟ ئەمە ناگەڕێتەوە.`
      )
    ) {
      return;
    }

    deleteAllBtn.disabled = true;
    if (deleteSelectedBtn) deleteSelectedBtn.disabled = true;
    try {
      await deleteAllVisits(token, ids);
      selectedIds.clear();
      allVisits = [];
      renderVisitList();
    } catch (err) {
      alert("سڕینەوە سەرکەوتوو نەبوو: " + err.message);
      try {
        allVisits = await fetchVisits(token);
      } catch {
        /* ignore */
      }
      renderVisitList();
    } finally {
      deleteAllBtn.disabled = false;
      if (deleteSelectedBtn) {
        deleteSelectedBtn.disabled = selectedIds.size === 0;
      }
    }
  });

  exportAllBtn?.addEventListener("click", () => {
    const visible = filteredVisits();
    if (!visible.length) return;
    exportArchive(visible);
  });

  redirectForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const token = getToken();
    if (!token) return;
    redirectStatus.textContent = "";
    redirectStatus.classList.remove("error");
    try {
      const url = normalizeRedirectUrl(redirectInput.value);
      await saveRedirectUrl(token, url);
      redirectInput.value = url;
      redirectStatus.textContent = "لینک پاشەکەوت کرا — سەردانکەران ئێستا بۆ ئەم URL دەچن.";
      await loadSettings(token);
    } catch (err) {
      redirectStatus.textContent = err.message;
      redirectStatus.classList.add("error");
    }
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    errEl.textContent = "";
    const email = form.email.value.trim();
    const password = form.password.value;
    const submitBtn = document.getElementById("login-submit");
    if (submitBtn) submitBtn.disabled = true;
    try {
      const session = await signIn(email, password);
      sessionStorage.setItem(TOKEN_KEY, session.access_token);
      await loadDashboard();
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  logoutBtn.addEventListener("click", () => {
    stopPoll();
    stopRealtime();
    supabaseClient = null;
    sessionStorage.removeItem(TOKEN_KEY);
    dashView.classList.add("hidden");
    loginView.classList.remove("hidden");
    closeLightbox();
  });

  loadDashboard();
}
