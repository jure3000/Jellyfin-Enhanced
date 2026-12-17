import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHarness } from '../helpers/harness.mjs';
import { readFileSync } from 'node:fs';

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

test('canonical English has the request-standard label used by movie dialogs', () => {
  const messages = JSON.parse(readFileSync(new URL('../../../Jellyfin.Plugin.JellyfinEnhanced/js/locales/en.json', import.meta.url), 'utf8'));
  assert.equal(messages.jellyseerr_btn_request_standard, 'Request Standard');
});

test('optional priority refusal falls back only for a linked user', async t => {
  for (const found of [true, false]) {
    const h = createHarness({ JE: {
      t: key => key, pluginConfig: {},
      session: { getEpoch: () => 0, isCurrent: () => true, onUserChange() {} },
      core: { api: { fetch: async url => {
        if (url.includes('movie-request-priority')) throw Object.assign(new Error('refused'), { status: 403 });
        return { active: true, userFound: found };
      } } },
    } });
    t.after(() => h.close());
    h.load('jellyseerr/api.js');
    if (found) assert.equal(await h.JE.jellyseerrAPI.fetchMoviePriority(), null);
    else await assert.rejects(h.JE.jellyseerrAPI.fetchMoviePriority());
  }
});

// Source-only regression cases for the review follow-up; intentionally unrun.
function cardHarness(t, priority) {
  const h = createHarness({ JE: {
    t: key => key, escapeHtml: v => String(v ?? ''),
    pluginConfig: { JellyseerrEnable4KRequests: true },
    jellyseerrAPI: { resolveJellyseerrBaseUrl: () => '', fetchMoviePriority: async () => priority,
      shouldShowAdvanced: () => false },
    cdn: { url: p => p, selfhst: p => p },
  } });
  t.after(() => h.close());
  for (const file of ['core/ui-kit.js', 'jellyseerr/seerr-status.js', 'jellyseerr/ui/ui-icons.js',
    'jellyseerr/ui/ui-popover.js', 'jellyseerr/ui/ui-badges.js', 'jellyseerr/ui/ui-cards.js',
    'jellyseerr/ui/ui-buttons.js', 'jellyseerr/ui/ui-results.js']) h.load(file);
  return h;
}

test('stock and priority transitions replace rather than nest request groups', async t => {
  const h = cardHarness(t, null);
  let selected = null;
  h.JE.jellyseerrAPI.fetchMoviePriority = async () => selected;
  const item = { id: 11, mediaType: 'movie', title: 'Movie', mediaInfo: { status: 1, status4k: 1 } };
  const parent = h.document.createElement('div');
  parent.innerHTML = '<button class="jellyseerr-request-button" data-tmdb-id="11" data-media-type="movie"></button>';
  h.document.body.appendChild(parent);
  const configure = async () => {
    h.JE.internals.jellyseerrUi.configureRequestButton(parent.querySelector('.jellyseerr-request-button'), item, true, true);
    await Promise.resolve(); await Promise.resolve();
    assert.equal(parent.querySelectorAll('.jellyseerr-button-group .jellyseerr-button-group').length, 0);
    assert.equal(parent.querySelectorAll('.jellyseerr-split-arrow').length, 1);
  };
  await configure();
  selected = { ...capability(), context: 'ctx' };
  await configure();
  assert.equal(parent.querySelector('[data-je-priority-resolution]').dataset.jePriorityResolution, '4k');
  selected = null;
  await configure();
  assert.equal(parent.querySelector('[data-je-priority-resolution]'), null);
  selected = { ...capability('standard', '4k'), context: 'ctx' };
  await configure();
  await configure();
  assert.equal(parent.querySelector('[data-je-priority-resolution]').dataset.jePriorityResolution, 'standard');
});

test('movie prebuild key tracks 4k status without changing tv or collection keys', t => {
  const h = cardHarness(t, null);
  for (const mediaType of ['movie', 'tv', 'collection']) {
    const item = { id: 8, mediaType, title: 'Title', mediaInfo: { status: 1, status4k: 1 } };
    const before = h.JE.jellyseerrUI.cardInputsKey([item]);
    item.mediaInfo.status4k = 5;
    const after = h.JE.jellyseerrUI.cardInputsKey([item]);
    if (mediaType === 'movie') assert.notEqual(after, before);
    else assert.equal(after, before);
  }
});

test('priority badge updates fragment prebuilds before insertion', async t => {
  const h = cardHarness(t, null);
  let resolve;
  h.JE.jellyseerrAPI.fetchMoviePriority = () => new Promise(r => { resolve = r; });
  const item = { id: 8, mediaType: 'movie', title: 'Movie', mediaInfo: { status: 1, status4k: 5 } };
  const card = h.JE.jellyseerrUI.createJellyseerrCard(item, true, true);
  const fragment = h.document.createDocumentFragment();
  fragment.appendChild(card);
  resolve({ ...capability(), context: 'ctx' });
  await Promise.resolve(); await Promise.resolve();
  assert.ok(card.querySelector('.jellyseerr-status-badge').classList.contains('status-available'));
  h.document.body.appendChild(fragment);
  assert.ok(card.querySelector('.jellyseerr-status-badge').classList.contains('status-available'));
});

test('priority badge ignores a card detached before the capability resolves', async t => {
  const h = cardHarness(t, null);
  let resolve;
  h.JE.jellyseerrAPI.fetchMoviePriority = () => new Promise(r => { resolve = r; });
  const item = { id: 8, mediaType: 'movie', title: 'Movie', mediaInfo: { status: 1, status4k: 5 } };
  const card = h.JE.jellyseerrUI.createJellyseerrCard(item, true, true);
  h.document.body.appendChild(card);
  card.remove();
  resolve({ ...capability(), context: 'ctx' });
  await Promise.resolve(); await Promise.resolve();
  assert.ok(!card.querySelector('.jellyseerr-status-badge').classList.contains('status-available'));
});

test('priority badge ignores item data changed during capability lookup', async t => {
  const h = cardHarness(t, null);
  let resolve;
  h.JE.jellyseerrAPI.fetchMoviePriority = () => new Promise(r => { resolve = r; });
  const item = { id: 8, mediaType: 'movie', title: 'Movie', mediaInfo: { status: 1, status4k: 5 } };
  const card = h.JE.jellyseerrUI.createJellyseerrCard(item, true, true);
  h.document.body.appendChild(card);
  item.mediaInfo.status4k = 1;
  resolve({ ...capability(), context: 'ctx' });
  await Promise.resolve(); await Promise.resolve();
  assert.ok(!card.querySelector('.jellyseerr-status-badge').classList.contains('status-available'));
});

for (const active of [true, false]) {
  test(`initial card badge respects priority active=${active}`, async t => {
    const h = cardHarness(t, active ? { ...capability(), context: 'ctx' } : null);
    const movie = { id: 8, mediaType: 'movie', title: 'Movie', mediaInfo: { status: 1, status4k: 5 } };
    const card = h.JE.jellyseerrUI.createJellyseerrCard(movie, true, true);
    h.document.body.appendChild(card);
    await Promise.resolve(); await Promise.resolve();
    assert.equal(card.querySelector('.jellyseerr-status-badge').classList.contains('status-available'), active);
    assert.equal(movie.mediaInfo.status, 1);
  });
}

for (const primary of ['4k', 'standard']) {
  for (const submitted of ['4k', 'standard']) {
    test(`confirmed ${submitted} preserves closed card and promotes alternative, primary ${primary}`, async t => {
      const secondary = primary === '4k' ? 'standard' : '4k';
      const h = cardHarness(t, { ...capability(primary, secondary), context: 'ctx' });
      const item = { id: 9, mediaType: 'movie', title: 'Movie', mediaInfo: { status: 1, status4k: 1 } };
      const card = h.JE.jellyseerrUI.createJellyseerrCard(item, true, true);
      h.document.body.appendChild(card);
      const tv = { id: 9, mediaType: 'tv', name: 'Show', mediaInfo: { status: 1 } };
      h.document.body.appendChild(h.JE.jellyseerrUI.createJellyseerrCard(tv, true, true));
      await Promise.resolve(); await Promise.resolve();
      h.document.dispatchEvent(new h.window.CustomEvent('jellyseerr-media-requested', { detail: {
        tmdbId: '9', mediaType: 'movie', priorityMode: true, is4k: submitted === '4k', requestStatus: 1
      } }));
      assert.equal(tv.mediaInfo.status, 1);
      assert.equal(item.mediaInfo[submitted === '4k' ? 'status4k' : 'status'], 2);
      assert.equal(item.mediaInfo[submitted === '4k' ? 'status' : 'status4k'], 1);
      const actions = h.JE.seerrStatus.moviePriorityActions({ ...capability(primary, secondary), context: 'ctx' }, item.mediaInfo, true);
      assert.deepEqual(Array.from(actions), [submitted === '4k' ? 'standard' : '4k']);
      const scalable = card.querySelector('.cardScalable');
      const open = async () => {
        scalable.dispatchEvent(new h.window.MouseEvent('mouseover', { bubbles: true }));
        scalable.dispatchEvent(new h.window.MouseEvent('mouseenter', { bubbles: false }));
        await Promise.resolve(); await Promise.resolve();
        return card.querySelector('.jellyseerr-split-main');
      };
      assert.equal((await open()).dataset.jePriorityResolution, submitted === '4k' ? 'standard' : '4k');
      scalable.dispatchEvent(new h.window.MouseEvent('mouseleave', { bubbles: false }));
      assert.equal(card.querySelector('.jellyseerr-overview'), null);
      assert.equal((await open()).dataset.jePriorityResolution, submitted === '4k' ? 'standard' : '4k');
      h.document.dispatchEvent(new h.window.CustomEvent('jellyseerr-media-requested', { detail: {
        tmdbId: '9', mediaType: 'movie', priorityMode: true, is4k: submitted !== '4k', requestStatus: 2
      } }));
      await Promise.resolve(); await Promise.resolve();
      assert.deepEqual(Array.from(h.JE.seerrStatus.moviePriorityActions({ ...capability(primary, secondary), context: 'ctx' }, item.mediaInfo, true)), []);
      assert.equal(card.querySelector('.jellyseerr-request-button').disabled, true);
      assert.notEqual(card.querySelector('.jellyseerr-status-badge').style.display, 'none');
    });
  }
}

test('a stale card refresh does not immediately undo a confirmed request', async t => {
  const h = cardHarness(t, { ...capability(), context: 'ctx' });
  const item = { id: 45, mediaType: 'movie', title: 'Movie', mediaInfo: { status: 1, status4k: 1 } };
  const card = h.JE.jellyseerrUI.createJellyseerrCard(item, true, true);
  h.document.body.appendChild(card);
  await Promise.resolve(); await Promise.resolve();
  h.document.dispatchEvent(new h.window.CustomEvent('jellyseerr-media-requested', { detail: {
    tmdbId: '45', mediaType: 'movie', priorityMode: true, is4k: true, requestStatus: 1
  } }));
  const scalable = card.querySelector('.cardScalable');
  scalable.dispatchEvent(new h.window.MouseEvent('mouseover', { bubbles: true }));
  scalable.dispatchEvent(new h.window.MouseEvent('mouseenter', { bubbles: false }));
  await Promise.resolve(); await Promise.resolve();
  h.JE.jellyseerrUI.updateJellyseerrResults([{ ...item, mediaInfo: { status: 1, status4k: 1 } }], true, true);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(card.querySelector('.jellyseerr-split-main').dataset.jePriorityResolution, 'standard');
});

test('acknowledged card confirmation permits later deletion without changing other resolution', async t => {
  const h = cardHarness(t, { ...capability(), context: 'ctx' });
  const item = { id: 46, mediaType: 'movie', title: 'Movie', mediaInfo: { status: 3, status4k: 1 } };
  const card = h.JE.jellyseerrUI.createJellyseerrCard(item, true, true);
  h.document.body.appendChild(card);
  await Promise.resolve(); await Promise.resolve();
  h.document.dispatchEvent(new h.window.CustomEvent('jellyseerr-media-requested', { detail: {
    tmdbId: '46', mediaType: 'movie', priorityMode: true, is4k: true, requestStatus: 1
  } }));
  const scalable = card.querySelector('.cardScalable');
  scalable.dispatchEvent(new h.window.MouseEvent('mouseover', { bubbles: true }));
  scalable.dispatchEvent(new h.window.MouseEvent('mouseenter', { bubbles: false }));
  await Promise.resolve(); await Promise.resolve();
  const refresh = async status4k => {
    h.JE.jellyseerrUI.updateJellyseerrResults([{ ...item, mediaInfo: { status: 3, status4k } }], true, true);
    await Promise.resolve(); await Promise.resolve();
    return JSON.parse(card.querySelector('.jellyseerr-request-button').dataset.searchResultItem).mediaInfo;
  };
  assert.deepEqual({ ...await refresh(1) }, { status: 3, status4k: 2 });
  assert.deepEqual({ ...await refresh(2) }, { status: 3, status4k: 2 });
  assert.deepEqual({ ...await refresh(1) }, { status: 3, status4k: 1 });
  assert.equal(card.querySelector('.jellyseerr-split-main').dataset.jePriorityResolution, '4k');
});

test('card stale guard expires even without acknowledgement', async t => {
  const h = cardHarness(t, { ...capability(), context: 'ctx' });
  let now = 100000;
  h.window.Date.now = () => now;
  const item = { id: 47, mediaType: 'movie', title: 'Movie', mediaInfo: { status: 1, status4k: 1 } };
  const card = h.JE.jellyseerrUI.createJellyseerrCard(item, true, true);
  h.document.body.appendChild(card);
  await Promise.resolve(); await Promise.resolve();
  h.document.dispatchEvent(new h.window.CustomEvent('jellyseerr-media-requested', { detail: {
    tmdbId: '47', mediaType: 'movie', priorityMode: true, is4k: true, requestStatus: 1
  } }));
  const scalable = card.querySelector('.cardScalable');
  scalable.dispatchEvent(new h.window.MouseEvent('mouseover', { bubbles: true }));
  scalable.dispatchEvent(new h.window.MouseEvent('mouseenter', { bubbles: false }));
  await Promise.resolve(); await Promise.resolve();
  now += 30001;
  h.JE.jellyseerrUI.updateJellyseerrResults([{ ...item, mediaInfo: { status: 1, status4k: 1 } }], true, true);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(card.querySelector('.jellyseerr-split-main').dataset.jePriorityResolution, '4k');
});

test('More Info priority action updates a matching closed card', async t => {
  const priority = { ...capability(), context: 'ctx' };
  const h = cardHarness(t, priority);
  h.JE.jellyseerrAPI.requestMedia = async (id, type, settings, is4k) => {
    h.document.dispatchEvent(new h.window.CustomEvent('jellyseerr-media-requested', { detail: {
      tmdbId: String(id), mediaType: type, priorityMode: true, is4k, requestStatus: 1
    } }));
    return { id: 1, is4k, status: 1 };
  };
  const item = { id: 31, mediaType: 'movie', title: 'Movie', mediaInfo: { status: 1, status4k: 1 } };
  const card = h.JE.jellyseerrUI.createJellyseerrCard(item, true, true);
  h.document.body.appendChild(card);
  h.load('jellyseerr/moreinfo/more-info-modal-data.js');
  h.load('jellyseerr/moreinfo/more-info-modal-badges.js');
  h.load('jellyseerr/moreinfo/more-info-modal-actions.js');
  const modal = h.document.createElement('div');
  modal.innerHTML = ['je-actions', 'je-status-chip', 'je-downloads', 'je-secondary-actions', 'je-requested-by']
    .map(name => `<div data-mount="${name}"></div>`).join('');
  h.document.body.appendChild(modal);
  h.JE.internals.moreInfoModal.state.currentModal = modal;
  h.JE.internals.moreInfoModal.renderActions({ ...item, mediaInfo: { ...item.mediaInfo }, jeMoviePriority: priority }, 'movie');
  assert.equal(card.querySelector('.jellyseerr-overview'), null);
  modal.querySelector('[data-je-priority-resolution="4k"]').click();
  await Promise.resolve(); await Promise.resolve();
  assert.equal(item.mediaInfo.status4k, h.JE.seerrStatus.MEDIA.PENDING);
  assert.equal(item.mediaInfo.status, h.JE.seerrStatus.MEDIA.UNKNOWN);
});

test('advanced movie request updates a card whose overview is closed', async t => {
  const priority = { ...capability(), context: 'ctx' };
  const h = cardHarness(t, priority);
  let save;
  const modalElement = h.document.createElement('div');
  h.JE.jellyseerrModal = {
    autoApproveNoticeHTML: () => '', createAdvancedOptionsHTML: () => '',
    create: options => { save = options.onSave; return { modalElement, show() {} }; },
    readAdvancedOptions: () => ({}), populateAdvancedOptions() {},
  };
  Object.assign(h.JE.jellyseerrAPI, {
    canSetRequestUser: () => false, fetchAdvancedRequestData: async () => ({ servers: [] }), fetchUserQuota: async () => null,
    requestMedia: async (id, type, settings, is4k) => {
      h.document.dispatchEvent(new h.window.CustomEvent('jellyseerr-media-requested', { detail: {
        tmdbId: String(id), mediaType: type, priorityMode: true, is4k, requestStatus: 2
      } }));
      return { id: 1, is4k, status: 2 };
    },
  });
  h.load('jellyseerr/ui/ui-request-modals.js');
  const item = { id: 32, mediaType: 'movie', title: 'Movie', mediaInfo: { status: 1, status4k: 1 } };
  const card = h.JE.jellyseerrUI.createJellyseerrCard(item, true, true);
  h.document.body.appendChild(card);
  await h.JE.jellyseerrUI.showMovieRequestModal(32, 'Movie', item, true, 'ctx');
  let closed = false;
  await save(modalElement, h.document.createElement('button'), () => { closed = true; });
  assert.equal(closed, true);
  assert.equal(card.querySelector('.jellyseerr-overview'), null);
  assert.equal(item.mediaInfo.status4k, h.JE.seerrStatus.MEDIA.PROCESSING);
  assert.equal(item.mediaInfo.status, h.JE.seerrStatus.MEDIA.UNKNOWN);
});

test('More Info keeps both confirmed resolutions when stale reads finish out of order', async t => {
  const h = cardHarness(t, { ...capability(), context: 'ctx' });
  h.load('jellyseerr/moreinfo/more-info-modal-data.js');
  const internal = h.JE.internals.moreInfoModal;
  const data = { id: 33, mediaInfo: { status: 1, status4k: 1 }, jeMoviePriority: { ...capability(), context: 'ctx' } };
  const waiters = [];
  internal.fetchMediaDetails = async () => {
    if (!internal.state.currentModal) return data;
    return new Promise(resolve => waiters.push(resolve));
  };
  internal.buildModalContent = () => '';
  internal.renderActions = () => {};
  internal.fetchRatings = async () => null;
  h.load('jellyseerr/moreinfo/more-info-modal-init.js');
  await h.JE.jellyseerrMoreInfo.open(33, 'movie');
  for (const is4k of [true, false]) {
    h.document.dispatchEvent(new h.window.CustomEvent('jellyseerr-media-requested', { detail: {
      tmdbId: '33', mediaType: 'movie', priorityMode: true, is4k, requestStatus: 1
    } }));
  }
  assert.equal(waiters.length, 2);
  waiters[1]({ id: 33, mediaInfo: { status: 1, status4k: 1 }, jeMoviePriority: data.jeMoviePriority });
  await Promise.resolve(); await Promise.resolve();
  waiters[0]({ id: 33, mediaInfo: { status: 1, status4k: 1 }, jeMoviePriority: data.jeMoviePriority });
  await Promise.resolve(); await Promise.resolve();
  assert.equal(data.mediaInfo.status, 2);
  assert.equal(data.mediaInfo.status4k, 2);
});

test('More Info acknowledged confirmation permits later deletion independently', async t => {
  const h = cardHarness(t, { ...capability(), context: 'ctx' });
  h.load('jellyseerr/moreinfo/more-info-modal-data.js');
  const internal = h.JE.internals.moreInfoModal;
  const data = { id: 34, mediaInfo: { status: 3, status4k: 1 }, jeMoviePriority: { ...capability(), context: 'ctx' } };
  let response;
  internal.fetchMediaDetails = async () => internal.state.currentModal ? { id: 34, mediaInfo: { ...response }, jeMoviePriority: data.jeMoviePriority } : data;
  internal.buildModalContent = () => '';
  internal.renderActions = () => {};
  internal.fetchRatings = async () => null;
  h.load('jellyseerr/moreinfo/more-info-modal-init.js');
  await h.JE.jellyseerrMoreInfo.open(34, 'movie');
  response = { status: 3, status4k: 1 };
  h.document.dispatchEvent(new h.window.CustomEvent('jellyseerr-media-requested', { detail: {
    tmdbId: '34', mediaType: 'movie', priorityMode: true, is4k: true, requestStatus: 1
  } }));
  await Promise.resolve(); await Promise.resolve();
  assert.deepEqual({ ...data.mediaInfo }, { status: 3, status4k: 2 });
  const refresh = async status4k => {
    response = { status: 3, status4k };
    h.document.dispatchEvent(new h.window.CustomEvent('jellyseerr-priority-refresh', { detail: { tmdbId: '34' } }));
    await Promise.resolve(); await Promise.resolve();
  };
  await refresh(1);
  assert.deepEqual({ ...data.mediaInfo }, { status: 3, status4k: 2 });
  await refresh(2);
  await refresh(1);
  assert.deepEqual({ ...data.mediaInfo }, { status: 3, status4k: 1 });
});

test('priority probe refusal does not discard linked movie details', async t => {
  const h = createHarness({ JE: {
    pluginConfig: { JellyseerrEnable4KRequests: true },
    jellyseerrAPI: { fetchMovieDetails: async () => ({ id: 8, mediaInfo: { status: 1 } }),
      fetchMoviePriority: async () => { throw Object.assign(new Error('refused'), { status: 403 }); },
      checkUserStatus: async () => ({ active: true, userFound: true }) },
  } });
  t.after(() => h.close());
  h.load('jellyseerr/seerr-status.js');
  h.load('jellyseerr/moreinfo/more-info-modal-data.js');
  const movie = await h.JE.internals.moreInfoModal.fetchMediaDetails(8, 'movie');
  assert.equal(movie.id, 8);
  assert.equal(movie.jeMoviePriority, null);
  h.JE.jellyseerrAPI.checkUserStatus = async () => ({ active: true, userFound: false });
  h.expectConsoleError(/Failed to fetch movie details for TMDB ID 8:/);
  await assert.rejects(h.JE.internals.moreInfoModal.fetchMediaDetails(8, 'movie'));
});

test('advanced movie dialog labels the selected standard resolution', async t => {
  let subtitle;
  const h = createHarness({ JE: {
    t: key => key === 'jellyseerr_btn_request_standard' ? 'Request Standard' : key,
    pluginConfig: {},
    jellyseerrModal: { autoApproveNoticeHTML: () => '', createAdvancedOptionsHTML: () => '',
      create: options => { subtitle = options.subtitle; return { modalElement: h.document.createElement('div'), show() {} }; },
      populateAdvancedOptions() {} },
    jellyseerrAPI: { canSetRequestUser: () => false, fetchAdvancedRequestData: async () => ({ servers: [] }), fetchUserQuota: async () => null },
  } });
  t.after(() => h.close());
  h.load('core/ui-kit.js');
  h.load('jellyseerr/seerr-status.js');
  h.load('jellyseerr/ui/ui-icons.js');
  h.load('jellyseerr/ui/ui-request-modals.js');
  await h.JE.jellyseerrUI.showMovieRequestModal(8, 'Movie', null, false, 'ctx');
  assert.equal(subtitle, 'Movie — Request Standard');
});
