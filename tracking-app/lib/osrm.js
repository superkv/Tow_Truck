// lib/osrm.js — Server-side OSRM ETA (Phase 2)
// Uses public OSRM router with 3s timeout, falls back to Haversine

const OSRM_BASE = 'https://router.project-osrm.org/route/v1/driving';

export async function getRouteETA(driverLat, driverLng, customerLat, customerLng) {
  try {
    const url = `${OSRM_BASE}/${driverLng},${driverLat};${customerLng},${customerLat}?overview=false`;
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    const data = await res.json();

    if (data.code === 'Ok' && data.routes?.[0]) {
      return {
        distance_km: Math.round(data.routes[0].distance / 1000 * 10) / 10,
        eta_minutes: Math.max(1, Math.round(data.routes[0].duration / 60)),
      };
    }
  } catch {
    // OSRM timeout or down — fall through to Haversine
  }

  const dist = haversineKm(driverLat, driverLng, customerLat, customerLng);
  return {
    distance_km: Math.round(dist * 10) / 10,
    eta_minutes: Math.max(5, Math.round(dist / 30 * 60)),
  };
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
