// First-launch tour of the start page: the step list and the "offer it now?" decision. DOM-free (node tests).
// The step model (start / next / back / skip / done) and the target lookup are the Site management tutorial's.
export { tutorialStep as tourStep, findTarget } from './manage/manage-tutorial.js';

export const TOUR_KEY = 'hotspots.tour.seen';

export const TOUR_STEPS = [
  { id: 'what', target: '', title: 'What this app does',
    text: 'Hotspots AR shows the results of a gamma survey on the site itself. The measured dose rates and spectra are analysed into a dose rate map, isolines and a map for each radionuclide found. Walk the site with a phone or tablet and see on the ground where the dose rate is high, which radionuclide causes it, where it is safe to work and what is off limits for now.' },
  { id: 'upload', target: '.k-manage', title: 'Upload a zone',
    text: 'Open Site management on a computer to add a zone from survey files. Pick a location preset or place it on the map. The server turns the files into hotspots and a dose map.' },
  { id: 'overview', target: '.k-manage', title: 'The map of all zones',
    text: 'Site management also shows every zone on one map. Click a zone to see its hotspots and readings, and to plan a dig session on it.' },
  { id: 'explore', target: '#tabletop-link, .k-manage', title: 'Tabletop 3D',
    text: 'Tabletop 3D shows the results as a model on the table: where they were measured, or on our 3D photo scan with the dose painted on. Zoom in all the way to walk it; on Android you can put it on a real table in AR.' },
  { id: 'ar', target: '#start-btn, #pick-list', title: 'See it in AR',
    text: 'On your phone open Site management, pick a zone and tap Open in AR, or pick an AR mode above and tap Start AR. Point the camera at the ground: the dose is drawn around you, red where it is highest. On iPhone or iPad, use the App Clip button for full AR.' },
  { id: 'share', target: '#tour-btn', title: 'Share a zone',
    text: 'In Site management, Share on a zone gives a link and a QR code. Scan it on another phone and it opens straight at that zone\'s AR start. You can replay this tour any time with the Tour button.' },
];

export const SKIP_NOTE = 'Tour skipped. Replay it any time with the Tour button.';
export const DONE_NOTE = 'That is the tour. Replay it any time with the Tour button.';

/** What to do on page load: 'start' (?tour=1, straight into the steps), 'offer' (first visit: ask), or 'none'.
 *  A shared ?session= link (a crew phone) is not offered the tour; storage off: not offered. */
export function tourDecision(search, storage = globalThis.localStorage) {
  const p = new URLSearchParams(search || '');
  if (p.get('tour') === '1') return 'start';
  // deep links (a session, the simulator, a desktop XR run) go straight in: no offer over them
  if (p.has('session') || p.get('tour') === '0' || p.has('mode') || p.has('xrsim')) return 'none';
  try { return storage.getItem(TOUR_KEY) ? 'none' : 'offer'; } catch { return 'none'; }
}
export function markTourSeen(storage = globalThis.localStorage) {
  try { storage.setItem(TOUR_KEY, String(Date.now())); } catch { /* storage off */ }
}
