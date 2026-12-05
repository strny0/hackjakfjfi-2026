// "Here (my location)" site: place the data at the phone's GPS fix. DOM-free.

/** Manifest site object, same as a configured site: the data-area centre at {lat, lon}, grid rotated
 *  clockwise by rotation_deg (0 = grid north is true north). */
export function hereSite(lat, lon, rotationDeg = 0) {
  const r = Number(rotationDeg) || 0;
  return { center_lat: lat, center_lon: lon, rotation_deg: ((r % 360) + 360) % 360 };
}

/** config.yaml line that makes the placement permanent (under `sites:`). */
export function hereYaml(site) {
  return `here: {lat: ${site.center_lat.toFixed(7)}, lon: ${site.center_lon.toFixed(7)}, rotation_deg: ${+site.rotation_deg.toFixed(2)}}`;
}

/** Watch GPS until a fix with accuracy <= goodM or timeoutMs, resolve the best fix {lat, lon, accuracyM}.
 *  onFix(best) is called on every improvement. Rejects on permission denied or when no fix arrived. */
export function bestFix(geo, { goodM = 15, timeoutMs = 10000, onFix = () => {} } = {}) {
  return new Promise((resolve, reject) => {
    let best = null, id = null, done = false, error = null;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (id != null) geo.clearWatch(id);
      if (best) resolve(best);
      else reject(new Error(error?.message || 'no GPS fix'));
    };
    const timer = setTimeout(finish, timeoutMs);
    id = geo.watchPosition((p) => {
      const fix = { lat: p.coords.latitude, lon: p.coords.longitude, accuracyM: p.coords.accuracy };
      if (done || (best && fix.accuracyM >= best.accuracyM)) return;
      best = fix;
      onFix(best);
      if (best.accuracyM <= goodM) finish();
    }, (e) => {
      error = e;
      if (e.code === 1) finish(); // PERMISSION_DENIED; other errors: keep waiting
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: timeoutMs });
    if (done) geo.clearWatch(id); // settled synchronously inside watchPosition
  });
}
