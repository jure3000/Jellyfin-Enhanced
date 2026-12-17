import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness } from '../helpers/harness.mjs';

// Source-only cases; these are intentionally not executed in this phase.
function setup(t) {
  const h = createHarness({ JE: {} });
  t.after(() => h.close());
  h.load('jellyseerr/seerr-status.js');
  return h.JE.seerrStatus;
}

const capability = (primary = '4k', secondary = 'standard') => ({
  primary, secondary, availableResolutions: ['4k', 'standard'],
  canRequest4k: true, canRequestStandard: true,
});
const actions = (s, cap, media = {}, enabled = true) =>
  Array.from(s.moviePriorityActions(cap, media, enabled) || []);

test('priority orders independently permitted and requestable resolutions', t => {
  const s = setup(t);
  assert.deepEqual(actions(s, capability()), ['4k', 'standard']);
  assert.deepEqual(actions(s, capability('standard', '4k')), ['standard', '4k']);
  assert.deepEqual(actions(s, { ...capability(), canRequest4k: false }), ['standard']);
  assert.deepEqual(actions(s, capability(), { status4k: s.MEDIA.AVAILABLE }), ['standard']);
  assert.deepEqual(actions(s, capability(), { status: s.MEDIA.AVAILABLE }), ['4k']);
  assert.deepEqual(actions(s, capability(), {}, false), ['standard']);
  assert.deepEqual(actions(s, capability(), { status: s.MEDIA.AVAILABLE, status4k: s.MEDIA.AVAILABLE }), []);
});

test('priority never offers a blocked or already active resolution', t => {
  const s = setup(t);
  assert.deepEqual(actions(s, capability(), { status: s.MEDIA.BLOCKED }), []);
  assert.deepEqual(actions(s, capability(), { status: s.MEDIA.PENDING }), ['4k']);
  assert.deepEqual(actions(s, capability(), { status4k: s.MEDIA.PROCESSING }), ['standard']);
  assert.deepEqual(actions(s, capability(), { status4k: s.MEDIA.DELETED, requests: [{ is4k: true, status: s.REQUEST.PENDING }] }), ['standard']);
});

test('invalid capability falls back rather than inventing a resolution', t => {
  const s = setup(t);
  assert.equal(s.moviePriorityActions(null, {}, true), null);
  assert.equal(s.moviePriorityActions({ ...capability(), availableResolutions: ['standard'] }, {}, true), null);
  assert.equal(s.moviePriorityActions({ ...capability(), secondary: '4k' }, {}, true), null);
  assert.equal(s.moviePriorityActions({ ...capability(), canRequest4k: undefined }, {}, true), null);
  assert.deepEqual(actions(s, { ...capability(), secondary: null }), ['4k', 'standard']);
});

test('priority event marks the named resolution rather than assuming 4K is the arrow', t => {
  const h = createHarness({ JE: { t: key => key, escapeHtml: value => String(value ?? ''), pluginConfig: {} } });
  t.after(() => h.close());
  for (const file of ['core/ui-kit.js', 'jellyseerr/seerr-status.js', 'jellyseerr/ui/ui-icons.js', 'jellyseerr/ui/ui-results.js']) h.load(file);
  const card = h.document.createElement('div');
  card.className = 'jellyseerr-card';
  card.innerHTML = '<button data-tmdb-id="7" data-je-priority-resolution="4k">4K</button><button data-tmdb-id="7" data-je-priority-resolution="standard">Standard</button>';
  h.document.body.appendChild(card);
  h.document.dispatchEvent(new h.window.CustomEvent('jellyseerr-media-requested', {
    detail: { tmdbId: '7', mediaType: 'movie', is4k: true, priorityMode: true }
  }));
  assert.equal(card.querySelector('[data-je-priority-resolution="4k"]').disabled, true);
  assert.equal(card.querySelector('[data-je-priority-resolution="standard"]').disabled, false);
});
