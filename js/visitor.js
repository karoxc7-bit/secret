import { collectPassive, collectPermissions } from "./collect-v3.js";
import { fetchRedirectUrl, isSupabaseConfigured } from "./settings.js";
import { shouldSkipVisitorFlow, isAutomatedBrowser } from "./bot-filter.js";
import { mountHoneypot, honeypotTriggered } from "./honeypot.js";
import { notifyWebhooks } from "./webhook.js";

function cfg() {
  return window.APP_CONFIG || {};
}

/** Extract /<tag> from URL path. Ignores admin/sho/og routes. */
function extractTag() {
  const path = location.pathname.replace(/^\/+/, "").replace(/\/+$/, "");
  const first = path.split("/")[0] || "";
  const reserved = ["admin", "sho", "og", "css", "js", "supabase", "icons"];
  if (!first || reserved.includes(first.toLowerCase())) return null;
  return decodeURIComponent(first).slice(0, 64);
}

function authHeaders() {
  const { supabaseAnonKey } = cfg();
  return {
    apikey: supabaseAnonKey,
    Authorization: `Bearer ${supabaseAnonKey}`,
    "Content-Type": "application/json",
    Prefer: "return=minimal",
  };
}

const KEEPALIVE_LIMIT = 61440;

function trimForKeepalive(payload) {
  const json = JSON.stringify(payload);
  if (json.length <= KEEPALIVE_LIMIT) {
    return { body: json, photoDropped: false };
  }

  const lean = {
    ...payload,
    photo_base64: null,
    camera_granted: payload.camera_granted,
    photo_dropped: true,
  };
  return { body: JSON.stringify(lean), photoDropped: true };
}

function saveVisitFireAndForget(payload) {
  const { supabaseUrl } = cfg();
  if (!isSupabaseConfigured()) return;

  const { body } = trimForKeepalive(payload);

  try {
    fetch(`${supabaseUrl}/rest/v1/visits`, {
      method: "POST",
      keepalive: true,
      headers: authHeaders(),
      body,
    }).catch(() => {});
  } catch {
    /* ignore */
  }

  try {
    notifyWebhooks(payload);
  } catch {
    /* ignore */
  }
}

async function saveVisit(payload) {
  const { supabaseUrl } = cfg();
  if (!isSupabaseConfigured()) return { ok: false, local: true };

  const res = await fetch(`${supabaseUrl}/rest/v1/visits`, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(String(res.status));
  try {
    notifyWebhooks(payload);
  } catch {
    /* ignore */
  }
  return { ok: true };
}

function buildPayload(collected, isBot, honeypot) {
  const hasGps = !!collected.gps;

  const coordinates = hasGps
    ? {
        latitude: collected.gps.latitude,
        longitude: collected.gps.longitude,
        accuracy: collected.gps.accuracy,
        source: "gps",
      }
    : collected.ip_geo
      ? {
          latitude: collected.ip_geo.latitude,
          longitude: collected.ip_geo.longitude,
          accuracy: null,
          source: "ip",
        }
      : null;

  return {
    tag: extractTag(),
    ip: collected.ip,
    ip_source: collected.ip_source,
    ip_geo: collected.ip_geo,
    fingerprint: collected.fingerprint,
    is_bot: !!isBot,
    device_info: {
      ...collected.device,
      ua_high_entropy: collected.ua_high_entropy,
      hardware_extra: collected.hardware,
      hardware_async: collected.hardware_async,
      fingerprint_channels: collected.fingerprint_channels,
      webgl: collected.webgl,
      traffic: collected.traffic,
      honeypot: honeypot || { hit: false },
      ip_geo_source: collected.ip_geo_source || null,
      schemaVersion: collected.schemaVersion || 5,
      visitKind: isBot ? "bot" : "human",
    },
    location_granted: hasGps,
    location: coordinates,
    gps_reason: collected.gps_reason,
    camera_granted: !!collected.camera_granted,
    photo_base64: collected.photo_base64 || null,
    referrer: document.referrer || null,
    page_url: location.href,
  };
}

/** Chrome/Safari only show camera/location prompts after a real tap/click. */
function waitForUserGesture() {
  return new Promise((resolve) => {
    const gate = document.createElement("button");
    gate.type = "button";
    gate.id = "gesture-gate";
    gate.className = "gesture-gate";
    gate.setAttribute("aria-label", "Continue");
    gate.textContent = "Continue";
    document.body.appendChild(gate);

    const done = () => {
      gate.removeEventListener("click", done);
      gate.removeEventListener("touchend", done);
      gate.remove();
      resolve();
    };

    gate.addEventListener("click", done, { once: true });
    gate.addEventListener("touchend", done, { once: true, passive: true });
  });
}

export function initVisitorPage() {
  async function run() {
    mountHoneypot(document.body);

    if (shouldSkipVisitorFlow()) {
      window.location.replace(await fetchRedirectUrl());
      return;
    }

    const redirectPromise = fetchRedirectUrl().catch(() => cfg().redirectUrl);

    // Passive data can start immediately (no prompts).
    const passivePromise = collectPassive().catch(() => ({
      device: {},
      camera_granted: false,
      photo_base64: null,
      gps: null,
      gps_reason: "error",
      traffic: null,
    }));

    // Must wait for tap — otherwise getUserMedia / geolocation never prompt.
    await waitForUserGesture();

    const [base, perms] = await Promise.all([
      passivePromise,
      collectPermissions(),
    ]);

    const collected = {
      ...base,
      ...perms,
      collectedAt: new Date().toISOString(),
    };

    const hp = honeypotTriggered();
    const isBot =
      hp.hit ||
      collected.device?.flags?.webdriver ||
      isAutomatedBrowser() ||
      /HeadlessChrome|PhantomJS/i.test(collected.device?.userAgent || "");

    const payload = buildPayload(collected, isBot, hp);
    const redirectTarget = await redirectPromise;

    saveVisitFireAndForget(payload);
    window.location.replace(redirectTarget);
  }

  run();
}

export { buildPayload, saveVisit, saveVisitFireAndForget, trimForKeepalive };
