import test from 'node:test';
import assert from 'node:assert/strict';
import { appClipHref, isAppleMobile, clipPageUrl } from '../core/ios-xr.js';

test('appClipHref encodes the page url', () => {
  assert.equal(appClipHref('https://x.dev/web/?session=a&b=1'), 'https://appclip.apple.com/id?p=tools.needle.launch-app.Clip&url=https%3A%2F%2Fx.dev%2Fweb%2F%3Fsession%3Da%26b%3D1');
});
test('isAppleMobile: iPhone, iPad, iPadOS as Mac; not desktop Mac, Android, Windows', () => {
  assert.ok(isAppleMobile({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', maxTouchPoints: 5 }));
  assert.ok(isAppleMobile({ userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)' }));
  assert.ok(isAppleMobile({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5 }));
  assert.ok(!isAppleMobile({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 0 }));
  assert.ok(!isAppleMobile({ userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8)', maxTouchPoints: 5 }));
  assert.ok(!isAppleMobile({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', maxTouchPoints: 10 }));
  assert.ok(!isAppleMobile(undefined));
});
test('clipPageUrl: drops local flags, keeps session / results, adds the site', () => {
  assert.equal(clipPageUrl('https://x.dev/web/?tour=1&nosw&session=s1&role=operator'), 'https://x.dev/web/?session=s1&role=operator');
  assert.equal(clipPageUrl('https://x.dev/web/?results=%2Fr%2F', { site: 'room' }), 'https://x.dev/web/?results=%2Fr%2F&site=room');
  assert.equal(clipPageUrl('https://x.dev/web/?session=s1', { site: 'room' }), 'https://x.dev/web/?session=s1');
});
