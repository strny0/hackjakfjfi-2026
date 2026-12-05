// iOS Safari has no WebXR immersive-ar. Needle's free App Clip ("Needle Go", no install) runs any public https page
// with WebXR over ARKit. DOM-free (node tests).
// The link is Apple's App Clip URL, the one Needle's own launch button goes to: Safari opens the App Clip card
// straight away. Needle's web page (appclip.needle.tools/ar?url=) sniffs /iPad|iPhone/ in the user agent, so an
// iPad (desktop user agent by default) and every other device get a QR code there instead.
export const APPCLIP_BASE = 'https://appclip.apple.com/id?p=tools.needle.launch-app.Clip';

/** The App Clip link that opens pageUrl with WebXR. */
export const appClipHref = (pageUrl) => `${APPCLIP_BASE}&url=${encodeURIComponent(String(pageUrl))}`;

/** iPhone, iPod, iPad, and iPadOS posing as a Mac (desktop UA, but touch). */
export function isAppleMobile(nav = globalThis.navigator) {
  const ua = String(nav?.userAgent || '');
  if (/iPhone|iPod|iPad/.test(ua)) return true;
  return /Macintosh/.test(ua) && (nav?.maxTouchPoints || 0) > 1;
}

/** This start page's link for the App Clip: the current URL without the tour / service-worker flags, with the pick
 *  that has a URL form kept (site=<id> for an uploaded or other site, room). A ?session= link stays as it is. */
export function clipPageUrl(href, { site = null } = {}) {
  const u = new URL(href);
  for (const k of ['tour', 'nosw', 'fakeios', 'back']) u.searchParams.delete(k);
  if (site && !u.searchParams.has('session')) u.searchParams.set('site', site);
  return u.href;
}
