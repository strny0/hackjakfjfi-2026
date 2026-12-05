import test from 'node:test';
import assert from 'node:assert/strict';
import { allSettled, deniedHelp, platform } from '../ar/permissions.js';

const ua = {
  braveAndroid: { userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36', brave: {} },
  chromeAndroid: { userAgent: 'Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36' },
  safari: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1' },
  chromeIos: { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 CriOS/131.0 Mobile/15E148 Safari/604.1' },
};
const win = { matchMedia: () => ({ matches: false }) };

test('platform: browser and OS from the user agent', () => {
  assert.deepEqual(platform(ua.braveAndroid, win), { ios: false, android: true, brave: true, standalone: false, browser: 'Brave' });
  assert.equal(platform(ua.chromeAndroid, win).browser, 'Chrome');
  assert.deepEqual(platform(ua.safari, win), { ios: true, android: false, brave: false, standalone: false, browser: 'Safari' });
  assert.equal(platform(ua.chromeIos, win).browser, 'Chrome');
  assert.equal(platform(ua.chromeAndroid, { matchMedia: () => ({ matches: true }) }).standalone, true);
});

test('deniedHelp: platform-specific ways back', () => {
  const brave = deniedHelp('motion', platform(ua.braveAndroid, win)).join(' ');
  assert.match(brave, /Motion sensors → Allow/);
  assert.match(brave, /Brave ⋮ → Settings → Site settings/);
  assert.match(deniedHelp('motion', platform(ua.safari, win)).join(' '), /app switcher/);
  assert.match(deniedHelp('location', platform(ua.safari, win)).join(' '), /aA .*Location → Allow/);
  assert.match(deniedHelp('location', platform(ua.chromeIos, win)).join(' '), /Chrome → While Using/);
  assert.match(deniedHelp('camera', platform(ua.chromeAndroid, win)).join(' '), /Apps → Chrome → Permissions → Camera/);
  const pwa = platform(ua.chromeAndroid, { matchMedia: () => ({ matches: true }) });
  assert.match(deniedHelp('location', pwa)[0], /Installed app: open Chrome/);
});

test('allSettled: only granted / unsupported count as done', () => {
  assert.equal(allSettled({ location: 'granted', motion: 'unsupported', camera: 'granted' }), true);
  assert.equal(allSettled({ location: 'granted', motion: 'prompt', camera: 'granted' }), false);
  assert.equal(allSettled({ location: 'denied', motion: 'granted', camera: 'granted' }), false);
  assert.equal(allSettled({}), false);
});
