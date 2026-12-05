import test from 'node:test';
import assert from 'node:assert/strict';
import { mailtoHref, qrFilename, shareMessage, shareSupport, withWhiteBackground } from '../share/share-qr.js';

test('qrFilename: slug of the name, accents folded', () => {
  assert.equal(qrFilename('Dlouhá 3, Praha'), 'hotspots-dlouha-3-praha-qr.png');
  assert.equal(qrFilename('', 'svg'), 'hotspots-qr.svg');
  assert.equal(qrFilename('!!!'), 'hotspots-qr.png');
});

test('shareMessage names the site', () => {
  const m = shareMessage('NTK site');
  assert.equal(m.subject, 'Hotspots AR: NTK site');
  assert.match(m.text, /NTK site/);
  assert.equal(shareMessage('').subject, 'Hotspots AR');
  assert.ok(!/—/.test(m.text + shareMessage('').text));   // no em dashes
});

test('mailtoHref: subject and body percent-encoded (no "+" for spaces), link on its own line', () => {
  const h = mailtoHref({ url: 'https://h.dev/web/open.html?site=a&x=1', name: 'A b' });
  assert.ok(h.startsWith('mailto:?subject=Hotspots%20AR%3A%20A%20b&body='));
  assert.ok(!h.includes('+'));
  const body = decodeURIComponent(h.split('&body=')[1]);
  assert.ok(body.includes('\n\nhttps://h.dev/web/open.html?site=a&x=1\n'));
  assert.ok(mailtoHref({ url: 'u', to: 'a@b.c' }).startsWith('mailto:a%40b.c?'));
});

test('withWhiteBackground adds one white rect after the svg tag', () => {
  const s = '<svg width="33mm" viewBox="0 0 33 33" xmlns="http://www.w3.org/2000/svg"><path d="M2,2H3V3H2z"/></svg>';
  const w = withWhiteBackground(s);
  assert.equal(w, '<svg width="33mm" viewBox="0 0 33 33" xmlns="http://www.w3.org/2000/svg"><rect data-qr-bg="" width="100%" height="100%" fill="#fff"/><path d="M2,2H3V3H2z"/></svg>');
  assert.equal(withWhiteBackground(w), w);
});

test('shareSupport: share sheet and file sharing', () => {
  assert.deepEqual(shareSupport(null, {}), { share: false, files: false });
  assert.deepEqual(shareSupport({}, { share() {}, canShare: () => true }), { share: true, files: true });
  assert.deepEqual(shareSupport({}, { share() {} }), { share: true, files: false });
  assert.deepEqual(shareSupport({}, { share() {}, canShare: () => { throw new Error('x'); } }), { share: true, files: false });
});
