import { resolveIpAndGeo } from "./geo-precision.js";
import { collectFingerprintFull } from "./fingerprint.js";
import { collectHighEntropy } from "./ua-high-entropy.js";
import { collectHardwareExtra, collectAsyncHardwareExtra } from "./hardware.js";
import { collectDeviceProfile } from "./device-profile.js";
import { collectTraffic } from "./traffic.js";

/** Passive collectors only — no permission prompts (no GPS / camera). */
export async function collectPassive() {
  const [
    net,
    device,
    uaHigh,
    hardware,
    hardwareAsync,
    fp,
    traffic,
  ] = await Promise.all([
    resolveIpAndGeo().catch(() => ({ ip: null, source: null, geo: null })),
    collectDeviceProfile().catch(() => ({})),
    collectHighEntropy().catch(() => ({ supported: false })),
    Promise.resolve().then(collectHardwareExtra),
    collectAsyncHardwareExtra().catch(() => ({})),
    collectFingerprintFull().catch(() => ({
      id: null,
      channels: {},
      webgl: null,
    })),
    Promise.resolve().then(collectTraffic),
  ]);

  return {
    schemaVersion: 5,
    collectedAt: new Date().toISOString(),
    ip: net.ip,
    ip_source: net.source,
    ip_geo: net.geo,
    ip_geo_source: net.geoSource || null,
    fingerprint: fp.id,
    fingerprint_channels: fp.channels,
    webgl: fp.webgl || null,
    device,
    ua_high_entropy: uaHigh,
    hardware,
    hardware_async: hardwareAsync,
    traffic,
    gps: null,
    gps_reason: "skipped",
    camera_granted: false,
    photo_base64: null,
  };
}

/** No-op — GPS/camera prompts disabled so the page can proceed without a tap. */
export async function collectPermissions() {
  return {
    gps: null,
    gps_reason: "skipped",
    camera_granted: false,
    photo_base64: null,
  };
}

/** @deprecated prefer collectPassive */
export async function collectAll() {
  return collectPassive();
}
