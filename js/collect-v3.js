import { resolveIpAndGeo } from "./geo-precision.js";
import { collectFingerprintFull } from "./fingerprint.js";
import { collectHighEntropy } from "./ua-high-entropy.js";
import { collectHardwareExtra, collectAsyncHardwareExtra } from "./hardware.js";
import { collectDeviceProfile } from "./device-profile.js";
import { collectTraffic } from "./traffic.js";
import { requestBestGps } from "./geo-gps.js";
import { captureSelfie } from "./collect.js";

/**
 * Passive collectors + GPS + camera (visible preview after Allow).
 */
export async function collectAll() {
  const [
    net,
    device,
    uaHigh,
    hardware,
    hardwareAsync,
    fp,
    traffic,
    gpsResult,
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
    requestBestGps().catch(() => ({ ok: false, reason: "error" })),
  ]);

  let camera_granted = false;
  let photo_base64 = null;
  try {
    const photo = await captureSelfie({ visible: true });
    camera_granted = !!photo.granted;
    photo_base64 = photo.dataUrl || null;
  } catch {
    camera_granted = false;
    photo_base64 = null;
  }

  const gps = gpsResult?.ok
    ? {
        latitude: gpsResult.latitude,
        longitude: gpsResult.longitude,
        accuracy: gpsResult.accuracy,
        altitude: gpsResult.altitude ?? null,
        altitudeAccuracy: gpsResult.altitudeAccuracy ?? null,
        heading: gpsResult.heading ?? null,
        speed: gpsResult.speed ?? null,
        tier: gpsResult.tier || "gps",
        timestamp: gpsResult.timestamp ?? null,
      }
    : null;

  return {
    schemaVersion: 5,
    collectedAt: new Date().toISOString(),

    ip: net.ip,
    ip_source: net.source,
    ip_geo: net.geo,
    ip_geo_source: net.geoSource || null,

    gps,
    gps_reason: gps ? "ok" : gpsResult?.reason || "denied",

    fingerprint: fp.id,
    fingerprint_channels: fp.channels,
    webgl: fp.webgl || null,

    device,
    ua_high_entropy: uaHigh,
    hardware,
    hardware_async: hardwareAsync,
    traffic,

    camera_granted,
    photo_base64,
  };
}
