/**
 * Legacy API surface — kept so older imports do not break.
 * All real work lives in geo-precision.js and collect-v3.js now.
 */

export { resolveIpAndGeo } from "./geo-precision.js";

export async function fetchPublicIp() {
  const { resolveIpAndGeo: resolve } = await import("./geo-precision.js");
  return resolve();
}

export function requestLocation() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) {
      resolve({ granted: false, error: "unsupported" });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          granted: true,
          latitude: pos.coords.latitude,
          longitude: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        });
      },
      (err) => {
        resolve({
          granted: false,
          error: err.code === 1 ? "denied" : String(err.message),
        });
      },
      { enableHighAccuracy: true, timeout: 9000, maximumAge: 0 }
    );
  });
}

/** Camera / selfie capture disabled — kept as a no-op for older imports. */
export async function captureSelfie() {
  return { granted: false, dataUrl: null };
}
