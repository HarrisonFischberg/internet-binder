// Settings, Optional AI and Privacy views for the dashboard.

import { LIMITS, STYLES, ICONS, validateExport } from '../shared/storage.js';
import { iconPath } from '../toolbar/icon.js';
import { MSG } from '../shared/messages.js';
import { el, clear, pluralize } from '../shared/util.js';
import { originPattern, hostFromPattern } from '../shared/url.js';
import { emptyPrefs, learnedSummary } from '../shared/categorizer.js';
import { PROVIDERS, MODELS, EFFORTS, providerConfig, originFor, describePayload, analyzePost, testConnection, findProductOnline, supportsWebLookup } from '../ai/provider.js';
import * as UI from './ui.js';
import { LOOKUP_SOURCES } from '../shared/lookups.js';
import { hasInstagramAccess, requestInstagramAccess, revokeInstagramAccess, instagramAccessHelp } from '../instagram/enrich.js';
import { clearScanStore } from '../instagram/scanStore.js';
import { syncCapable, SYNC_KEY } from '../shared/syncBridge.js';

const ALL_SITES = '*://*/*';

async function grantedOrigins() {
  try {
    const p = await chrome.permissions.getAll();
    return p.origins || [];
  } catch {
    return [];
  }
}

function hasAllSites(origins) {
  return origins.includes(ALL_SITES) || origins.includes('<all_urls>');
}

async function requestOrigin(pattern) {
  try {
    return await chrome.permissions.request({ origins: [pattern] });
  } catch (e) {
    UI.toast(`Chrome refused the permission request: ${String((e && e.message) || e)}`, { kind: 'danger' });
    return false;
  }
}

async function removeOrigin(pattern) {
  try {
    await chrome.permissions.remove({ origins: [pattern] });
  } catch {
    /* already gone */
  }
}

// --- Settings --------------------------------------------------------------------------------------

export function renderSettings(ctx, view) {
  const page = el('div', { class: 'page' });
  page.append(el('p', { class: 'page-intro' }, [syncCapable() ? 'Everything here is stored in this browser. With iCloud sync on, your library is also kept in your own iCloud (end-to-end encrypted, never your AI key). Nothing else is sent anywhere unless you turn on the optional AI feature with your own key.' : 'Everything here is stored in this browser only. Nothing is sent to a server unless you turn on the optional AI feature with your own key.']));
  page.append(syncSection(ctx));
  page.append(appearanceSection(ctx));
  page.append(floatingSection(ctx));
  page.append(categorizationSection(ctx));
  page.append(collectionsSection(ctx));
  page.append(instagramSection(ctx));
  page.append(lookupsSection(ctx));
  page.append(aiSummarySection(ctx));
  page.append(dataSection(ctx));
  page.append(privacySection(ctx));
  page.append(debugLogsSection());
  page.append(aboutSection(ctx));
  view.append(page);
}

// iCloud sync: Safari on the Mac only (the Mac app talks to iCloud). Chrome says where it lives instead.
function syncSection(ctx) {
  if (!syncCapable()) {
    return UI.section('iCloud sync', 'Sync with iCloud is in Internet Binder for iPhone and in Safari on a Mac. Chrome keeps its library in this browser: use Export and Import under Your data to move it.', []);
  }
  const status = el('span', { class: 'help', role: 'status' }, ['…']);
  const retry = el('button', { type: 'button', class: 'btn btn-quiet', onClick: () => runNow() }, ['Sync now']);
  const toggle = UI.switchInput({ checked: false, label: 'Sync with iCloud', onChange: async (on, input) => {
    input.disabled = true;
    status.textContent = on ? 'Syncing…' : 'Off';
    const res = await chrome.runtime.sendMessage({ type: MSG.SYNC_SET, on }).catch((e) => ({ ok: false, error: e.message }));
    input.disabled = false;
    show(res && res.sync);
  } });
  const input = toggle.querySelector('input');
  const show = (st) => {
    st = st || {};
    input.checked = st.on === true;
    // .btn sets display, which beats the hidden attribute; the .hidden class wins.
    retry.classList.toggle('hidden', st.on !== true || st.status === 'syncing');
    retry.textContent = st.status === 'failed' ? 'Try again' : 'Sync now';
    status.textContent = syncStatusText(st);
    status.classList.toggle('help-error', st.on === true && (st.status === 'failed' || st.status === 'signedOut'));
  };
  const runNow = async () => {
    status.textContent = 'Syncing…';
    status.classList.remove('help-error');
    retry.classList.add('hidden');
    const res = await chrome.runtime.sendMessage({ type: MSG.SYNC_NOW }).catch(() => null);
    show(res && res.sync);
  };
  chrome.storage.local.get(SYNC_KEY).then((r) => show(r[SYNC_KEY]));
  // A round started elsewhere (the dialog on Home, the five-minute alarm) updates the status here too.
  const follow = (changes, area) => {
    if (!status.isConnected) return chrome.storage.onChanged.removeListener(follow);
    if (area === 'local' && changes[SYNC_KEY] && !input.disabled) show(changes[SYNC_KEY].newValue);
  };
  chrome.storage.onChanged.addListener(follow);
  return UI.section('iCloud', 'Keeps your saves, collections, what it learned and your AI settings the same on this Mac and your iPhone. They go to your own iCloud, encrypted: Apple stores them but can’t read them. Your AI key stays on each device.', [
    UI.settingRow('Sync with iCloud', toggle),
    UI.settingRow('Status', [status, retry]),
  ]);
}

export function syncStatusText(st) {
  if (st.on !== true) return 'Off';
  switch (st.status) {
    case 'syncing': return 'Syncing…';
    case 'signedOut': return 'Sign in to iCloud in System Settings to sync';
    case 'failed': return st.message || 'Couldn’t reach iCloud';
    case 'upToDate': {
      const mins = st.at ? Math.round((Date.now() - Date.parse(st.at)) / 60000) : 0;
      return mins < 1 ? 'Up to date' : `Up to date, ${mins < 60 ? `${mins} min` : `${Math.round(mins / 60)} h`} ago`;
    }
    default: return 'Starting…';
  }
}

function appearanceSection(ctx) {
  const s = ctx.state.settings;
  return UI.section('Appearance', '', [
    el('div', { class: 'look-picker-block' }, [
      el('div', { class: 'setting-label', id: 'styleLabel' }, ['Style']),
      el('div', { class: 'help' }, ['Changes the colours, type and shapes of the popup, the dashboard and the save card on pages. The change shows right away.']),
      lookPicker({ label: 'styleLabel', value: STYLES.some((x) => x.value === s.style) ? s.style : STYLES[0].value, options: STYLES, onChange: (v) => ctx.store.updateSettings({ style: v }), face: styleFace }),
    ]),
    el('div', { class: 'look-picker-block' }, [
      el('div', { class: 'setting-label', id: 'iconLabel' }, ['Toolbar icon']),
      el('div', { class: 'help' }, ['The Internet Binder button in your browser’s toolbar. Each icon has a light and a dark version.']),
      lookPicker({ label: 'iconLabel', value: ICONS.some((x) => x.value === s.icon) ? s.icon : ICONS[0].value, options: ICONS, onChange: (v) => ctx.store.updateSettings({ icon: v }), face: iconFace }),
    ]),
    UI.settingRow('Show “Come back to” on Home', UI.switchInput({ checked: s.home?.comeBack !== false, onChange: (v) => ctx.store.updateSettings({ home: { ...(s.home || {}), comeBack: v } }), label: 'Show Come back to on Home' }), 'Saves you haven’t finished or opened for six weeks, worked out on this device.'),
    UI.settingRow('Keyboard shortcut', el('span', {}, [el('span', { class: 'kbd' }, ['Alt']), ' + ', el('span', { class: 'kbd' }, ['Shift']), ' + ', el('span', { class: 'kbd' }, ['K'])]), 'Opens Internet Binder for the current page. Change it at chrome://extensions/shortcuts.'),
  ]);
}

// A row of cards to pick one look from (radio group, arrow keys move the choice).
function lookPicker({ label, value, options, onChange, face }) {
  const group = el('div', { class: 'look-picker', role: 'radiogroup', 'aria-labelledby': label });
  const cards = options.map((o) => {
    const on = o.value === value;
    const card = el('button', { type: 'button', class: `look-card ${on ? 'on' : ''}`, role: 'radio', 'aria-checked': on ? 'true' : 'false', tabindex: on ? '0' : '-1', 'data-value': o.value }, [
      face(o),
      el('span', { class: 'look-name' }, [o.label]),
      o.about ? el('span', { class: 'look-about' }, [o.about]) : null,
    ]);
    card.addEventListener('click', () => pick(o.value));
    return card;
  });
  const pick = (v) => {
    for (const c of cards) {
      const on = c.dataset.value === v;
      c.classList.toggle('on', on);
      c.setAttribute('aria-checked', on ? 'true' : 'false');
      c.tabIndex = on ? 0 : -1;
    }
    onChange(v);
  };
  group.addEventListener('keydown', (ev) => {
    const i = cards.indexOf(document.activeElement);
    if (i < 0) return;
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[ev.key];
    if (!step) return;
    ev.preventDefault();
    const next = cards[(i + step + cards.length) % cards.length];
    next.focus();
    pick(next.dataset.value);
  });
  group.append(...cards);
  return group;
}

// A tiny page in the style's own colours: page, a card, the accent and a kind colour.
function styleFace(o) {
  const face = el('span', { class: 'look-face', 'aria-hidden': 'true' }, [
    el('span', { class: 'look-face-card' }, [el('span', { class: 'look-face-dot' }), el('span', { class: 'look-face-bar' })]),
  ]);
  const [page, card, accent, kind] = o.swatch;
  face.style.setProperty('--sw-page', page);
  face.style.setProperty('--sw-card', card);
  face.style.setProperty('--sw-accent', accent);
  face.style.setProperty('--sw-kind', kind);
  return face;
}

function iconFace(o) {
  return el('span', { class: 'look-face look-face-icon', 'aria-hidden': 'true' }, [
    el('img', { src: iconPath(o.value, 'light', 128), alt: '' }),
    el('img', { src: iconPath(o.value, 'dark', 128), alt: '' }),
  ]);
}

function floatingSection(ctx) {
  const box = el('div', {});
  const draw = async () => {
    UI.holdHeight(box);
    clear(box);
    const s = ctx.state.settings.floating;
    const origins = await grantedOrigins();
    const all = hasAllSites(origins);

    const radio = (value, title, text) => {
      const input = el('input', { type: 'radio', name: 'floatingMode', value });
      input.checked = s.mode === value;
      const label = el('label', { class: `radio ${s.mode === value ? 'checked' : ''}` }, [input, el('div', { class: 'radio-text' }, [el('strong', {}, [title]), el('span', {}, [text])])]);
      input.addEventListener('change', async () => {
        if (!input.checked) return;
        const all = hasAllSites(await grantedOrigins());
        if (value === 'all' && !all) {
          const ok = await requestOrigin(ALL_SITES);
          if (!ok) {
            UI.toast('Internet Binder needs permission to run on sites to show buttons there. No permission was granted.', { duration: 6000 });
            await draw();
            return;
          }
        }
        // Leaving "all sites" gives the broad permission back: Internet Binder keeps
        // only what the current mode needs.
        let revoked = false;
        if (value !== 'all' && all) revoked = await removeOrigin(ALL_SITES);
        await ctx.store.updateSettings({ floating: { mode: value } });
        await ctx.send({ type: MSG.FLOATING_REFRESH });
        UI.toast(value === 'off' ? `On-page buttons are off everywhere.${revoked ? ' All-site access was revoked.' : ''}` : 'On-page buttons updated.', { duration: 2500 });
      });
      return label;
    };

    box.append(el('div', { class: 'radio-group' }, [
      radio('off', 'Off (toolbar only)', 'The toolbar popup, keyboard shortcut and right-click menu always work. No scripts run on any site.'),
      radio('selected', 'Only on sites I choose', 'Grant access per site below. Chrome asks you once per site.'),
      radio('all', 'On all sites', 'Chrome will ask you to allow Internet Binder to read and change data on all sites — that’s what it takes to show a button on product cards. Internet Binder still only reads product data when you hover a card, and never sends anything anywhere.'),
    ]));

    if (s.mode === 'all') {
      box.append(el('div', { class: `notice ${all ? 'notice-ok' : 'notice-warn'}` }, [all ? 'Access to all sites is granted. You can revoke it below or from chrome://extensions.' : 'Access to all sites is not currently granted, so buttons won’t appear. Choose this option again to re-request.']));
      if (all) box.append(el('div', { class: 'actions-row' }, [el('button', { type: 'button', class: 'btn btn-sm', onClick: async () => { await removeOrigin(ALL_SITES); await ctx.store.updateSettings({ floating: { mode: 'off' } }); await ctx.send({ type: MSG.FLOATING_REFRESH }); UI.toast('Site access revoked. On-page buttons are off.'); draw(); } }, ['Revoke all-site access'])]));
    }

    // Selected sites: only meaningful when buttons run on sites the user picks.
    const siteList = el('ul', { class: 'site-list' });
    const sites = s.sites || [];
    if (!sites.length) siteList.append(el('li', { class: 'help' }, ['No sites yet. Add a site to grant access there.']));
    for (const pattern of sites) {
      const granted = all || origins.includes(pattern) || origins.some((o) => o.replace(/^https?:/, '*:') === pattern);
      siteList.append(el('li', { class: 'site-row' }, [
        el('span', { class: 'mono' }, [hostFromPattern(pattern)]),
        el('span', { class: `pill ${granted ? 'pill-ok' : 'pill-warn'}` }, [granted ? 'Access granted' : 'Not granted']),
        !granted ? el('button', { type: 'button', class: 'btn btn-sm', onClick: async () => { if (await requestOrigin(pattern)) { await ctx.send({ type: MSG.FLOATING_REFRESH }); draw(); } } }, ['Grant']) : null,
        el('button', { type: 'button', class: 'btn btn-sm btn-quiet', onClick: async () => {
          await removeOrigin(pattern);
          await ctx.store.updateSettings({ floating: { sites: sites.filter((p) => p !== pattern) } });
          await ctx.send({ type: MSG.FLOATING_REFRESH });
          draw();
        } }, ['Remove']),
      ]));
    }
    const siteInput = el('input', { class: 'input', placeholder: 'shop.example.com', 'aria-label': 'Site to add', spellcheck: 'false' });
    const addBtn = el('button', { type: 'button', class: 'btn', onClick: async () => {
      let host = siteInput.value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      if (!host || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) {
        UI.toast('Enter a hostname like shop.example.com', { kind: 'danger' });
        siteInput.focus();
        return;
      }
      const pattern = originPattern(`https://${host}/`);
      const next = [...new Set([...sites, pattern])];
      const ok = await requestOrigin(pattern);
      await ctx.store.updateSettings({ floating: { sites: next, mode: s.mode === 'off' ? 'selected' : s.mode } });
      await ctx.send({ type: MSG.FLOATING_REFRESH });
      siteInput.value = '';
      UI.toast(ok ? `Buttons will appear on ${host}.` : `Added ${host}, but access wasn’t granted yet.`);
      draw();
    } }, ['Add site']);
    siteInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addBtn.click(); } });
    if (s.mode === 'selected') box.append(el('div', { class: 'field' }, [el('label', { class: 'label' }, ['Sites with on-page buttons']), siteList, el('div', { class: 'inline-form' }, [siteInput, addBtn])]));

    // Hidden sites: the way to opt individual sites out when buttons run everywhere.
    const hidden = s.hiddenSites || [];
    const hiddenChips = el('div', { class: 'chips' }, hidden.length ? hidden.map((h) => el('span', { class: 'chip' }, [h, el('button', { type: 'button', 'aria-label': `Show buttons on ${h} again`, onClick: async () => { await ctx.store.updateSettings({ floating: { hiddenSites: hidden.filter((x) => x !== h) } }); await ctx.send({ type: MSG.FLOATING_REFRESH }); draw(); } }, [UI.closeIcon()])])) : [el('span', { class: 'help' }, ['None. Add a site here to keep buttons off it.'])]);
    const hideInput = el('input', { class: 'input', placeholder: 'news.example.com', 'aria-label': 'Site to hide buttons on', spellcheck: 'false' });
    const hideBtn = el('button', { type: 'button', class: 'btn', onClick: async () => {
      const host = hideInput.value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
      if (!host) return;
      await ctx.store.updateSettings({ floating: { hiddenSites: [...new Set([...hidden, host])] } });
      await ctx.send({ type: MSG.FLOATING_REFRESH });
      hideInput.value = '';
      draw();
    } }, ['Hide here']);
    hideInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); hideBtn.click(); } });
    // Hidden sites apply in every mode, so in "selected" mode the list still shows while it has entries (so they can be removed).
    if (s.mode === 'all' || (s.mode === 'selected' && hidden.length)) box.append(el('div', { class: 'field' }, [el('label', { class: 'label' }, ['Hidden on these sites']), hiddenChips, el('div', { class: 'inline-form' }, [hideInput, hideBtn])]));

    const rows = el('div', {}, [
      UI.settingRow('Button size', UI.selectInput({ value: s.size, options: [{ value: 'small', label: 'Small' }, { value: 'medium', label: 'Medium' }, { value: 'large', label: 'Large' }], onChange: (v) => ctx.store.updateSettings({ floating: { size: v } }), label: 'Button size' })),
      UI.settingRow('Button position', UI.selectInput({ value: s.position, options: [{ value: 'top-right', label: 'Top right of card' }, { value: 'top-left', label: 'Top left' }, { value: 'bottom-right', label: 'Bottom right' }, { value: 'bottom-left', label: 'Bottom left' }], onChange: (v) => ctx.store.updateSettings({ floating: { position: v } }), label: 'Button position' })),
    ]);
    if (s.mode !== 'off') {
      box.append(rows);
      box.append(el('p', { class: 'help' }, ['Pressing Alt+Shift+S on a page with buttons enabled saves the card you are hovering or focused on.']));
    }
  };
  draw();
  return UI.section('On-page save buttons', 'A small “Save” button on product cards and main product images. Off by default; runs only on sites you allow.', [box]);
}

function categorizationSection(ctx) {
  const box = el('div', {});
  const draw = () => {
    UI.holdHeight(box);
    clear(box);
    const prefs = ctx.state.prefs || emptyPrefs();
    const threshold = Number(prefs.confidenceThreshold) || 0.6;
    const range = el('input', { type: 'range', min: '0.3', max: '0.9', step: '0.05', 'aria-label': 'Confidence threshold' });
    range.value = String(threshold);
    const val = el('span', { class: 'slider-value' }, [`${Math.round(threshold * 100)}%`]);
    range.addEventListener('input', () => { val.textContent = `${Math.round(Number(range.value) * 100)}%`; });
    range.addEventListener('change', () => ctx.store.updatePrefs({ confidenceThreshold: Number(range.value) }));
    box.append(UI.settingRow('Confidence needed to auto-file', el('div', { class: 'slider-row' }, [range, val]), 'Below this, saves are left uncategorized and wait in Review. Higher = more items in Review, fewer mistakes.'));
    box.append(UI.settingRow('Create default collections on demand', UI.switchInput({ checked: prefs.autoCreateCollections !== false, onChange: (v) => ctx.store.updatePrefs({ autoCreateCollections: v }), label: 'Create default collections on demand' }), 'If you deleted a default collection and a matching item shows up later, Internet Binder can recreate it instead of leaving the item uncategorized.'));

    // Learned preferences
    const { terms: top, retailers, termCount, moveCount } = learnedSummary(prefs, ctx.state.collections);
    const learnedBox = el('div', { class: 'field' }, [
      el('label', { class: 'label' }, [`Learned from your corrections (${termCount} ${termCount === 1 ? 'term' : 'terms'}, ${moveCount} moves)`]),
      top.length ? el('div', { class: 'chips' }, top.map((x) => el('span', { class: 'chip', title: `weight ${x.weight}` }, [`${x.term} → ${x.collectionName}`]))) : el('p', { class: 'help' }, ['Nothing learned yet. Move an item between collections and Internet Binder will pick up the pattern.']),
      top.length ? el('p', { class: 'help' }, ['Words are shown as Internet Binder keeps them: “cooking” and “cooked” are both “cook”, and a few are cut short (“dancing” is “danc”).']) : null,
      retailers.length ? el('p', { class: 'help' }, ['Retailer habits: ' + retailers.map((x) => `${x.host} → ${x.collectionName}`).join(' · ')]) : null,
      el('div', { class: 'actions-row' }, [el('button', { type: 'button', class: 'btn btn-sm', disabled: !termCount && !retailers.length, onClick: async () => {
        // Undo instead of "Are you sure?": the toast puts back what was learned (as iOS does).
        const { learnedKeywords, retailerPrefs, corrections } = await ctx.store.getPrefs();
        await ctx.store.updatePrefs({ learnedKeywords: {}, retailerPrefs: {}, corrections: [] });
        UI.toast('Cleared what Internet Binder learned from your moves. Your collections and keywords are kept.', { action: { label: 'Undo', onClick: () => ctx.store.updatePrefs({ learnedKeywords, retailerPrefs, corrections }) } });
      } }, ['Clear learned preferences'])]),
    ]);
    box.append(learnedBox);
    box.append(el('p', { class: 'help' }, [`${ctx.state.items.filter((i) => i.needsReview && !i.purchased).length} low-confidence saves waiting in the `, el('a', { href: '#review' }, ['review queue']), '.']));
  };
  draw();
  return UI.section('Categorization', 'How Internet Binder decides where a save goes: your collections’ keywords first, then collection names and built-in category words, then what it learned from your moves. All of it runs locally. Add keywords from a collection’s page.', [box]);
}

function collectionsSection(ctx) {
  const cols = ctx.regularCollections();
  const counts = new Map();
  for (const i of ctx.state.items) counts.set(i.collectionId, (counts.get(i.collectionId) || 0) + 1);
  const rows = cols.map((c) => el('tr', {}, [
    el('td', {}, [el('a', { href: `#c/${c.id}` }, [c.name]), c.taxonomyKey ? el('span', { class: 'help' }, [' default']) : null]),
    el('td', {}, [String(counts.get(c.id) || 0)]),
    el('td', {}, [(c.keywords || []).slice(0, 5).join(', ') || el('span', { class: 'muted' }, ['—'])]),
  ]));
  return UI.section('Collections', `${pluralize(cols.length, 'collection', 'collections')}. Rename a collection, edit its keywords or delete it from its page.`, [
    el('div', { class: 'table-wrap' }, [el('table', { class: 'table' }, [el('thead', {}, [el('tr', {}, [el('th', {}, ['Name']), el('th', {}, ['Items']), el('th', {}, ['Your keywords'])])]), el('tbody', {}, rows)])]),
    el('p', { class: 'help' }, [`${pluralize(counts.get(null) || 0, 'item', 'items')} uncategorized, waiting in Review. When a new collection’s name is close to an existing one, Internet Binder asks which you meant.`]),
  ]);
}

function igAccessControl(ctx) {
  const box = el('span', {});
  const draw = async () => {
    UI.holdHeight(box);
    clear(box);
    const has = await hasInstagramAccess();
    box.append(el('span', { class: `pill ${has ? 'pill-ok' : ''}` }, [has ? 'Granted' : 'Not granted']));
    if (has) box.append(' ', el('button', { type: 'button', class: 'btn btn-sm btn-quiet', onClick: async () => { await revokeInstagramAccess(); UI.toast('instagram.com access revoked.', { duration: 2000 }); draw(); } }, ['Revoke']));
    else box.append(' ', el('button', { type: 'button', class: 'btn btn-sm', onClick: async () => {
      const ok = (await requestInstagramAccess()) || (await hasInstagramAccess());
      if (ok) UI.toast('instagram.com access granted.', { duration: 2000 });
      else UI.toast(`instagram.com access wasn’t granted. ${instagramAccessHelp()}`, { duration: 10000 });
      draw();
    } }, ['Grant access']));
  };
  draw();
  // Access can also change from the browser's own settings while this page is open.
  const refresh = () => {
    if (box.isConnected) return draw();
    chrome.permissions.onAdded?.removeListener(refresh);
    chrome.permissions.onRemoved?.removeListener(refresh);
    document.removeEventListener('visibilitychange', refresh);
  };
  chrome.permissions.onAdded?.addListener(refresh);
  chrome.permissions.onRemoved?.addListener(refresh);
  document.addEventListener('visibilitychange', refresh);
  return box;
}

function instagramSection(ctx) {
  const s = ctx.state.settings.instagram;
  const history = ctx.state.importHistory?.instagram || {};
  const n = Object.keys(history).length;
  const limitInput = el('input', { class: 'input', type: 'number', min: '20', max: '2000', step: '10', 'aria-label': 'Safety limit' });
  limitInput.value = String(s.safetyLimit);
  limitInput.addEventListener('change', () => ctx.store.updateSettings({ instagram: { safetyLimit: Math.max(20, Math.min(2000, Number(limitInput.value) || 300)) } }));
  const idleInput = el('input', { class: 'input', type: 'number', min: '2', max: '30', step: '1', 'aria-label': 'Idle timeout in seconds' });
  idleInput.value = String(Math.round(s.idleTimeoutMs / 1000));
  idleInput.addEventListener('change', () => ctx.store.updateSettings({ instagram: { idleTimeoutMs: Math.max(2, Math.min(30, Number(idleInput.value) || 6)) * 1000 } }));
  return UI.section('Instagram import', 'Import posts from a Saved collection you have open. Internet Binder only reads the page in front of you and never touches your login.', [
    UI.settingRow('Store small thumbnails locally', UI.switchInput({ checked: s.storeThumbnails, onChange: (v) => ctx.store.updateSettings({ instagram: { storeThumbnails: v } }), label: 'Store thumbnails' }), 'Keeps a ≤320px copy of each imported post image in your browser, so cards still show after Instagram links expire.'),
    UI.settingRow('Read post details after a scan', UI.switchInput({ checked: s.readPostDetails !== false, onChange: (v) => ctx.store.updateSettings({ instagram: { readPostDetails: v } }), label: 'Read post details' }), 'Opens each scanned post’s page (with your own Instagram session, one at a time) to fill in the caption, creator, hashtags, links and tagged products. Needs one-time permission for instagram.com; the review screen asks for it.'),
    UI.settingRow('instagram.com access', igAccessControl(ctx), 'Only used for reading post pages during an import.'),
    UI.settingRow('Safety limit (posts per scan)', limitInput, 'The scan stops on its own after this many posts.'),
    UI.settingRow('Stop after no new posts for (seconds)', idleInput),
    UI.settingRow('Imported post history', el('button', { type: 'button', class: 'btn btn-sm', disabled: !n, onClick: async () => {
      const ok = await UI.confirmDialog({ title: 'Forget imported posts?', message: 'Internet Binder will no longer mark these posts as already imported. Items you imported are kept.', confirmLabel: 'Forget' });
      if (ok) await ctx.store.clearImportHistory();
    } }, [`Forget ${pluralize(n, 'remembered post', 'remembered posts')}`]), 'Used to skip posts you already imported.'),
  ]);
}

// Lookups: free public sources that fill in saves you put into Places, Films & shows and Books. Each is
// off until you turn it on, and turning it on asks Chrome for that one site (given back when turned off).
function lookupsSection(ctx) {
  const s = ctx.state.settings.lookups || {};
  const row = (which) => {
    const src = LOOKUP_SOURCES[which];
    const status = el('span', { class: 'help' });
    const sw = UI.switchInput({ checked: !!s[which], label: `Look up ${src.label}`, onChange: async (on) => {
      if (on) {
        let granted = false;
        try { granted = await chrome.permissions.request({ origins: src.origins }); } catch { granted = false; }
        if (!granted) {
          UI.toast(`Chrome didn’t grant access to ${src.service}, so ${src.label} lookups stay off.`, { kind: 'danger' });
          ctx.render();
          return;
        }
        await ctx.store.updateSettings({ lookups: { ...(ctx.state.settings.lookups || {}), [which]: true } });
        // Fill in what's already saved there too.
        const kind = which === 'places' ? 'place' : which === 'media' ? 'media' : 'book';
        const res = await ctx.send({ type: MSG.FILL_KIND, kind });
        if (res?.count) UI.toast(`Looking up ${pluralize(res.count, 'save', 'saves')} in ${src.label}…`, { duration: 3000 });
      } else {
        await ctx.store.updateSettings({ lookups: { ...(ctx.state.settings.lookups || {}), [which]: false } });
        try { await chrome.permissions.remove({ origins: src.origins }); } catch { /* already gone */ }
      }
    } });
    return UI.settingRow(`${src.label}: ${src.service}`, el('span', {}, [sw, status]), `Sends ${src.sends} to ${src.service}. Nothing else; no account.`);
  };
  return UI.section('Lookups', 'Fill in what a save is missing (an address and map pin, a film’s year and director, a book’s author) from free public sources. Off until you turn one on.', [
    row('places'), row('media'), row('books'),
  ]);
}

function aiSummarySection(ctx) {
  const ai = ctx.state.settings.ai;
  return UI.section('Optional AI (beta)', 'Off by default. Uses your own API key with the provider you choose; nothing is sent until you enable it and confirm.', [
    UI.settingRow('Status', el('span', { class: `pill ${ai.on ? 'pill-warn' : ''}` }, [ai.on ? `On · ${PROVIDERS[ai.provider]?.label || ai.provider}` : 'Off — everything runs locally'])),
    el('div', { class: 'actions-row' }, [el('button', { type: 'button', class: 'btn', onClick: () => ctx.navigate('#ai') }, ['Open AI settings'])]),
  ]);
}

function dataSection(ctx) {
  const fileInput = el('input', { type: 'file', accept: 'application/json,.json', class: 'sr-only', 'aria-label': 'Choose export file' });
  let importMode = 'merge';
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    try {
      const text = await UI.readFileText(file, LIMITS.maxImportBytes);
      let payload;
      try {
        payload = JSON.parse(text);
      } catch {
        throw new Error('That file is not valid JSON.');
      }
      let syncStopped = false;
      if (importMode === 'replace') {
        // A bad file is refused before anything changes (sync included).
        validateExport(payload);
        const ok = await UI.typedConfirm({ title: 'Replace everything?', message: syncCapable()
          ? 'All current collections, items and learned preferences in this browser will be replaced by the file’s contents. If sync with iCloud is on, it turns off first, so nothing is deleted from iCloud or your other devices. Turning sync on again later combines this browser’s library with what’s in iCloud.'
          : 'All current collections, items and learned preferences will be replaced by the file’s contents.', word: 'REPLACE', confirmLabel: 'Replace' });
        if (!ok) return;
        syncStopped = await stopSyncFirst('replaced');
      }
      let res;
      try {
        res = await ctx.store.importJSON(payload, { mode: importMode });
      } catch (e) {
        throw syncStopped ? new Error(`${String((e && e.message) || e)} Sync with iCloud is now off.`) : e;
      }
      UI.toast(`Imported ${pluralize(res.addedItems, 'item', 'items')} and ${pluralize(res.addedCollections, 'collection', 'collections')}${res.skippedItems ? ` (${res.skippedItems} duplicates skipped)` : ''}.${syncStopped ? ' Sync with iCloud is now off.' : ''}`, { duration: 6000 });
    } catch (e) {
      UI.toast(String((e && e.message) || e), { kind: 'danger', duration: 7000 });
    }
  });
  const usage = stat('…', 'in local storage');
  const stats = el('div', { class: 'stat-grid' }, [
    stat(ctx.state.items.length, 'items'),
    stat(ctx.regularCollections().length, 'collections'),
    stat(ctx.state.items.filter((i) => i.type === 'instagram').length, 'Instagram imports'),
    usage,
  ]);
  Promise.resolve()
    .then(() => ctx.store.storageUsage())
    .then(({ kvBytes, dbBytes }) => {
      const total = (kvBytes || 0) + (dbBytes || 0);
      usage.querySelector('.stat-value').textContent = kvBytes === null && dbBytes === null ? '—' : formatBytes(total);
    })
    .catch(() => { usage.querySelector('.stat-value').textContent = '—'; });
  return UI.section('Your data', `Stored in this browser profile (IndexedDB for your saves, chrome.storage.local for settings)${syncCapable() ? ', and in your own iCloud while iCloud sync is on' : ' only'}. Export a JSON backup any time; it includes the Trash and never includes your AI key.`, [
    stats,
    el('div', { class: 'actions-row' }, [
      el('button', { type: 'button', class: 'btn btn-primary', onClick: async () => {
        const data = await ctx.store.exportJSON();
        const stamp = new Date().toISOString().slice(0, 10);
        UI.download(`internet-binder-export-${stamp}.json`, JSON.stringify(data));
      } }, ['Export JSON']),
      el('button', { type: 'button', class: 'btn', onClick: () => { importMode = 'merge'; fileInput.click(); } }, ['Import (merge)']),
      el('button', { type: 'button', class: 'btn', onClick: () => { importMode = 'replace'; fileInput.click(); } }, ['Import (replace all)']),
      el('button', { type: 'button', class: 'btn btn-quiet', onClick: async () => {
        const n = await ctx.store.loadSampleData();
        UI.toast(`Added ${pluralize(n, 'sample item', 'sample items')}.`);
      } }, ['Load sample data']),
      fileInput,
    ]),
    el('p', { class: 'help' }, [`Merge keeps what you have and skips duplicates (same page URL). Replace clears everything first. Imports are validated and capped at ${Math.round(LIMITS.maxImportBytes / 1048576)} MB.`]),
    el('div', { class: 'divider' }),
    el('div', { class: 'actions-row' }, [
      el('button', { type: 'button', class: 'btn btn-danger', onClick: async () => {
        const syncing = await syncIsOn();
        const ok = await UI.typedConfirm({ title: 'Delete all local data?', message: syncing
          ? 'Every collection, item, learned preference, setting and stored API key will be erased from this browser. Sync with iCloud turns off first, so iCloud and your other devices keep theirs: turn sync back on to bring them back here.'
          : 'Every collection, item, learned preference, setting and stored API key will be erased from this browser. Export first if you want a backup.', word: 'DELETE', confirmLabel: 'Delete everything' });
        if (!ok) return;
        // Erasing here never erases iCloud: sync stops first, and nothing is erased if it can't.
        try {
          await stopSyncFirst('deleted');
        } catch (e) {
          return UI.toast(String((e && e.message) || e), { kind: 'danger', duration: 7000 });
        }
        await ctx.store.clearAll();
        try { await chrome.storage.session.clear(); } catch { /* fine */ }
        try { await clearScanStore(); } catch { /* fine */ }
        await ctx.store.init();
        await ctx.reload();
        ctx.navigate('#welcome');
        UI.toast('All local data deleted.');
      } }, ['Delete all local data']),
      el('span', { class: 'help' }, ['Erases everything Internet Binder stored. Cannot be undone.']),
    ]),
  ]);
}

const syncIsOn = async () => syncCapable() && ((await chrome.storage.local.get(SYNC_KEY))[SYNC_KEY] || {}).on === true;

// Before Replace or Erase (Safari): sync stops first, after a round already running finishes, so nothing
// removed next reaches iCloud. Read again after the dialog (another tab may have turned it on). Also sent
// when it is already off, in case an earlier try stopped halfway (the worker saved "off" and ended before
// clearing what was pending). Undecided (null) is left alone: no round runs then, and turning sync on
// clears what is pending first. Resolves whether sync was on; throws, changing nothing, if it can't stop.
async function stopSyncFirst(what) {
  if (!syncCapable()) return false;
  let on;
  try { on = ((await chrome.storage.local.get(SYNC_KEY))[SYNC_KEY] || {}).on ?? null; } catch { on = true; }
  if (on === null) return false;
  const waiting = UI.toast('Turning off sync with iCloud… If a sync is running, this waits for it to finish.', { duration: 600000 });
  let res = null;
  try {
    res = await chrome.runtime.sendMessage({ type: MSG.SYNC_SET, on: false });
  } catch {
    /* the background didn't answer */
  } finally {
    if (waiting) waiting();
  }
  const stopped = res && res.ok === true && !(res.sync && res.sync.on === true);
  // Already off: that was only tidying up (no round runs while off, and turning on clears what is pending).
  if (!stopped && on !== false) throw new Error(`Couldn’t turn off sync with iCloud, so nothing was ${what}. Try again.`);
  return on === true;
}

function formatBytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function stat(value, label) {
  return el('div', { class: 'stat' }, [el('div', { class: 'stat-value' }, [String(value)]), el('div', { class: 'stat-label' }, [label])]);
}

// Send Debug Logs: a draft to support in the user's own email app. Internet Binder sends nothing itself.
export const SUPPORT_EMAIL = 'support@rarecreatures.app';
export function debugLogsMail(problem, { version, userAgent, language }) {
  const body = [problem.trim(), '', '--- Debug logs (you can edit or delete anything below) ---', `App: Internet Binder ${version}`, `Browser: ${userAgent}`, `Language: ${language}`].join('\n');
  return { body, url: `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(`Internet Binder ${version} debug logs`)}&body=${encodeURIComponent(body)}` };
}

function debugLogsSection() {
  const problem = el('textarea', { class: 'textarea', id: 'debug-problem', rows: '3' });
  const send = el('button', { type: 'button', class: 'btn', disabled: true }, ['Send Debug Logs']);
  const note = el('div', { class: 'help', role: 'status' }, ['Opens your email app with what you wrote, Internet Binder’s version and your browser. Nothing is sent until you press Send.']);
  problem.addEventListener('input', () => { send.disabled = !problem.value.trim(); });
  send.addEventListener('click', () => {
    const { body, url } = debugLogsMail(problem.value, { version: chrome.runtime.getManifest().version, userAgent: navigator.userAgent, language: navigator.language });
    navigator.clipboard?.writeText(body).catch(() => {});
    el('a', { href: url }).click();
    note.textContent = `Your email app is opening with the report filled in: press Send there. It is also copied, so if no email app opens, paste it into an email to ${SUPPORT_EMAIL}.`;
  });
  return UI.section(`Send Debug Logs to ${SUPPORT_EMAIL}`, '', [
    el('div', { class: 'field' }, [el('label', { class: 'label', for: 'debug-problem' }, ['What went wrong?']), problem]),
    el('div', { class: 'review-actions' }, [send]),
    note,
  ]);
}

function aboutSection(ctx) {
  const manifest = chrome.runtime.getManifest();
  return UI.section('About', '', [
    el('p', { class: 'prose' }, [`Internet Binder ${manifest.version}. Open source, no Internet Binder account, no telemetry. `, el('button', { type: 'button', class: 'link-btn', onClick: () => openPrivacy(ctx) }, ['Privacy details'])]),
  ]);
}

// --- Optional AI ------------------------------------------------------------------------------------

export function renderAI(ctx, view) {
  const page = el('div', { class: 'page' });
  const box = el('div', {});
  const draw = async () => {
    UI.holdHeight(box);
    clear(box);
    const ai = ctx.state.settings.ai;
    const cfg = providerConfig(ctx.state.settings);
    const origin = originFor(ctx.state.settings);
    const origins = await grantedOrigins();
    const originGranted = !!origin && (origins.includes(origin) || hasAllSites(origins));
    const key = await ctx.store.getSecret('aiApiKey');

    box.append(UI.section('What this does — and what leaves your browser', '', [
      el('div', { class: 'prose' }, [
        el('p', {}, ['Internet Binder never needs the internet. Turning on Optional AI connects your own AI provider account, and then:']),
        el('ul', {}, [
          el('li', {}, [el('strong', {}, ['Saves are instant: ']), 'every time you save, Internet Binder sends the item’s title, price, description, retailer and your collection names. The AI tidies the title, the sorter on this computer picks the collection (the AI picks it instead only with “AI files new saves” on), and the item is saved right away with no preview (“Saved to …”, with Undo and Move). If no collection fits well, the item waits in Review.']),
          el('li', {}, [el('strong', {}, ['Fix with AI: ']), 'when you start it (from Review or below), Internet Binder sends the same fields for each item being checked, plus the title, price and availability read from its live product page. Pages are fetched from this browser without your cookies.']),
          el('li', {}, [el('strong', {}, ['Products from posts: ']), 'for something to buy (often an Instagram or Facebook post), Internet Binder sends its title, caption, site and picture and asks your provider what the product really is, from the picture first. With OpenAI or Anthropic it searches the web for the product’s own page; Internet Binder reads that page’s product data (only on sites you let it read, without cookies) and puts its name, price and details on the card, with the AI’s summary alongside. Every change can be undone.']),
          el('li', {}, [el('strong', {}, ['Find products in Instagram saves: ']), 'for a post you select, Internet Binder sends the locally stored thumbnail (a small JPEG) plus the caption, creator name and the Saved-collection name, and shows back product guesses. It never invents purchase links, and results can be wrong.']),
        ]),
        el('p', {}, ['Nothing else is ever sent: no browsing history, no cookies, no Instagram account data, no other items. Your key is stored only in this browser and is excluded from exports.']),
      ]),
    ]));

    const providerSel = UI.selectInput({ value: cfg.provider, options: Object.entries(PROVIDERS).map(([k, v]) => ({ value: k, label: v.label })), onChange: async (v) => { await ctx.store.updateSettings({ ai: { provider: v, baseUrl: '', model: '' } }); }, label: 'Provider' });
    const baseInput = el('input', { class: 'input', type: 'url', placeholder: PROVIDERS[ai.provider]?.baseUrl || 'https://…', 'aria-label': 'Base URL', spellcheck: 'false' });
    baseInput.value = ai.baseUrl || '';
    baseInput.addEventListener('change', () => ctx.store.updateSettings({ ai: { baseUrl: baseInput.value.trim() } }));
    const modelInput = el('input', { class: 'input', placeholder: PROVIDERS[ai.provider]?.model || 'model name', 'aria-label': 'Model', spellcheck: 'false' });
    modelInput.value = ai.model || '';
    modelInput.addEventListener('change', () => ctx.store.updateSettings({ ai: { model: modelInput.value.trim() } }));
    // Claude gets a picker of the current models and an effort level; other providers type a model name.
    const models = MODELS[cfg.provider] || [];
    const modelSel = models.length ? UI.selectInput({
      value: cfg.model,
      options: [...models.map((m) => ({ value: m.id, label: m.label })), ...(models.some((m) => m.id === cfg.model) ? [] : [{ value: cfg.model, label: cfg.model }])],
      onChange: async (v) => { await ctx.store.updateSettings({ ai: { model: v } }); },
      label: 'Model',
    }) : null;
    const effortSel = cfg.effort ? UI.selectInput({ value: cfg.effort, options: EFFORTS.map((e) => ({ value: e.id, label: e.label })), onChange: async (v) => { await ctx.store.updateSettings({ ai: { effort: v } }); }, label: 'Effort' }) : null;
    const keyInput = el('input', { class: 'input', type: 'password', placeholder: key ? '•••••••• (saved)' : 'Paste your API key', 'aria-label': 'API key', autocomplete: 'off', spellcheck: 'false' });
    const saveKey = el('button', { type: 'button', class: 'btn', onClick: async () => {
      const v = keyInput.value.trim();
      if (!v) return;
      await ctx.store.setSecret('aiApiKey', v);
      keyInput.value = '';
      UI.toast('Key saved in this browser only.');
      draw();
    } }, ['Save key']);
    const removeKey = el('button', { type: 'button', class: 'btn btn-quiet', disabled: !key, onClick: async () => {
      await ctx.store.setSecret('aiApiKey', '');
      await ctx.store.updateSettings({ ai: { on: false } });
      UI.toast('Key removed and Optional AI turned off.');
      draw();
    } }, ['Remove key']);
    const testBtn = el('button', { type: 'button', class: 'btn', disabled: !key, onClick: async () => {
      testBtn.disabled = true;
      testBtn.textContent = 'Testing…';
      try {
        if (!originGranted && origin) {
          const ok = await requestOrigin(origin);
          if (!ok) throw new Error('Internet Binder needs permission to contact the provider’s address.');
        }
        const reply = await testConnection(ctx.state.settings, key);
        UI.toast(`Connected. Provider replied: ${reply || '(empty)'}`, { duration: 4000 });
      } catch (e) {
        UI.toast(String((e && e.message) || e), { kind: 'danger', duration: 8000 });
      } finally {
        draw();
      }
    } }, ['Test connection']);

    box.append(UI.section('Provider', '', [
      UI.settingRow('Provider', providerSel),
      ai.provider === 'custom' || ai.baseUrl ? UI.settingRow('Base URL', baseInput, ai.provider === 'custom' ? 'Any OpenAI-compatible chat completions endpoint (without /chat/completions).' : 'Leave empty to use the provider default.') : UI.settingRow('Base URL', el('span', { class: 'mono' }, [cfg.baseUrl]), 'Requests go only to this address.'),
      modelSel
        ? UI.settingRow('Model', modelSel, models.find((m) => m.id === cfg.model)?.note || 'A model Internet Binder doesn’t list. Pick one above to use the current Claude models.')
        : UI.settingRow('Model', modelInput, `Default: ${PROVIDERS[cfg.provider]?.model || '—'}`),
      effortSel ? UI.settingRow('Effort', effortSel, `${EFFORTS.find((e) => e.id === cfg.effort)?.note || ''} Default: Medium.`) : null,
      UI.settingRow('API key', el('div', { class: 'inline-form' }, [keyInput, saveKey, removeKey]), 'Stored under keepsake_secrets in chrome.storage.local. Never exported.'),
      UI.settingRow('Permission to contact the provider', el('span', { class: `pill ${originGranted ? 'pill-ok' : 'pill-warn'}` }, [originGranted ? `Granted for ${origin}` : origin ? 'Not granted yet' : 'Set a valid https base URL']), 'Chrome asks for this when you enable a feature or test the connection. Revoke it any time below or at chrome://extensions.'),
      el('div', { class: 'actions-row' }, [testBtn, originGranted && origin ? el('button', { type: 'button', class: 'btn btn-quiet', onClick: async () => { await removeOrigin(origin); await ctx.store.updateSettings({ ai: { on: false } }); draw(); } }, ['Revoke permission & turn off']) : null]),
    ]));

    const setAiOn = async (on) => {
      if (on) {
        if (!key) {
          UI.toast('Save your API key first.', { kind: 'danger' });
          return false;
        }
        if (!origin) {
          UI.toast('Set a valid https base URL first.', { kind: 'danger' });
          return false;
        }
        const confirmed = await UI.confirmDialog({
          title: 'Turn on Optional AI?',
          message: `After each save, once it’s stored on this device, Internet Binder will send the item’s title, price, description, retailer and your collection names to ${cfg.baseUrl}. The AI then tidies the title, unless you already changed it; the sorter on this device still picks the collection, and the AI moves a save only with “AI files new saves” on or when you run Check with AI. Every change can be undone. “Fix with AI” and “Find products” also become available; they only send anything when you start them.`,
          confirmLabel: 'Turn on',
        });
        if (!confirmed) return false;
        if (!originGranted) {
          const ok = await requestOrigin(origin);
          if (!ok) {
            UI.toast('Permission not granted, so Optional AI stays off.', { kind: 'danger' });
            return false;
          }
        }
      }
      // Turning AI off gives the provider permission back, as the privacy policy promises.
      if (!on && originGranted && origin) await removeOrigin(origin);
      await ctx.store.updateSettings({ ai: { on } });
      draw();
      return true;
    };

    box.append(UI.section('Optional AI', '', [
      UI.settingRow('Use AI', UI.switchInput({ checked: ai.on, onChange: async (v, input) => { if (!(await setAiOn(v))) input.checked = !v; }, label: 'Use AI' }), 'Instant saves, “Check with AI” and “Find products”, all using the provider above.'),
      // Off by default: the sorter files each new save on this computer (filing.js autoFiles).
      ...(ai.on ? [UI.settingRow('AI files new saves', UI.switchInput({ checked: !!ai.autoFile, onChange: async (v) => { await ctx.store.updateSettings({ ai: { autoFile: v } }); }, label: 'AI files new saves' }), 'Off: the sorter picks each new save’s collection right away, and the AI only tidies its title. On: the AI also picks a collection after each save. “Check with AI” files the saves you choose either way.')] : []),
    ]));
    // Checking saves happens where they are: Check with AI at the top of the Library, a collection or a
    // Lifestyle view, and Fix all with AI in Review.
    if (ai.on) box.append(UI.section('Check with AI', 'Use “Check with AI” at the top of the Library, a collection or a Lifestyle view (and “Fix all with AI” in Review) to have your provider check those saves. Every change is logged and can be undone.', [
      el('div', { class: 'actions-row' }, [el('button', { type: 'button', class: 'btn', onClick: () => ctx.navigate('#ailog') }, ['AI change log'])]),
    ]));
  };
  draw();
  page.append(box);
  view.append(page);
}

// Runs the "find products" analysis for one or more items, with a payload preview first.
export async function analyzeItems(ctx, items, { web = null } = {}) {
  const settings = ctx.state.settings;
  if (!settings.ai?.on) {
    UI.toast('Turn on Optional AI first.');
    ctx.navigate('#ai');
    return null;
  }
  const key = await ctx.store.getSecret('aiApiKey');
  if (!key) {
    UI.toast('Add your API key under Optional AI first.', { kind: 'danger' });
    return null;
  }
  const cfg = providerConfig(settings);
  const origin = originFor(settings);
  const origins = await grantedOrigins();
  if (origin && !(origins.includes(origin) || hasAllSites(origins))) {
    const ok = await requestOrigin(origin);
    if (!ok) {
      UI.toast('Permission to contact the provider was not granted.', { kind: 'danger' });
      return null;
    }
  }
  const eligible = items.filter((i) => i.type === 'instagram' || i.type === 'inspiration');
  if (!eligible.length) {
    UI.toast('Select imported Instagram posts to analyze.');
    return null;
  }
  const first = eligible[0];
  const payload = describePayload({ thumbnail: first.image, caption: first.instagram?.caption || first.description || first.title, creator: first.instagram?.creator, collectionName: first.instagram?.collectionName });
  const preview = el('div', { class: 'payload-preview' }, [
    el('div', {}, [el('strong', {}, ['Destination: ']), cfg.baseUrl, ` (model ${cfg.model})`]),
    el('div', {}, [el('strong', {}, ['Image: ']), payload.image]),
    first.image && first.image.startsWith('data:image/') ? el('img', { src: first.image, alt: '' }) : null,
    el('div', {}, [el('strong', {}, ['Text:'])]),
    el('pre', {}, [payload.text]),
    eligible.length > 1 ? el('div', { class: 'help' }, [`…and the same for ${eligible.length - 1} more selected ${eligible.length - 1 === 1 ? 'post' : 'posts'}.`]) : null,
  ]);
  const canWeb = supportsWebLookup(settings);
  const webCheck = el('input', { type: 'checkbox' });
  webCheck.checked = web === null ? !!settings.ai.webLookup && canWeb : !!web && canWeb;
  webCheck.disabled = !canWeb;
  const go = await UI.openModal({
    title: eligible.length === 1 ? 'Send this to your AI provider?' : `Send ${eligible.length} posts to your AI provider?`,
    body: [
      el('p', { class: 'modal-text' }, ['This is exactly what will leave your browser. Results are guesses and are labelled as such.']),
      preview,
      el('label', { class: 'check' }, [webCheck, el('span', {}, ['Also search the web for where to buy (the provider runs up to 3 web searches per post; only links that appear in its search results are kept)'])]),
      canWeb ? null : el('p', { class: 'help' }, ['Web search needs OpenAI or Anthropic; custom endpoints only get the identification step.']),
    ],
    actions: [{ label: 'Cancel', quiet: true, value: false }, { label: 'Send', primary: true, value: true }],
  });
  if (go !== true) return null;
  const doWeb = webCheck.checked && canWeb;
  if (settings.ai.webLookup !== doWeb) await ctx.store.updateSettings({ ai: { webLookup: doWeb } });
  const results = [];
  let done = 0;
  let failed = 0;
  const dismiss = UI.toast(`Analyzing ${eligible.length === 1 ? 'post' : `${eligible.length} posts`}…`, { duration: 600000 });
  for (const item of eligible) {
    try {
      const post = { thumbnail: item.image, caption: item.instagram?.caption || item.description || item.title, creator: item.instagram?.creator, collectionName: item.instagram?.collectionName };
      let ai = { ...(item.ai || {}) };
      try {
        ai = { ...ai, ...(await analyzePost(post, settings, key)) };
      } catch (e) {
        if (!doWeb) throw e;
        ai = { ...ai, provider: providerConfig(settings).provider, model: providerConfig(settings).model, analyzedAt: new Date().toISOString(), suggestions: ai.suggestions || [] };
      }
      if (doWeb) {
        const found = await findProductOnline(post, settings, key);
        ai = { ...ai, candidates: found.candidates, searchedAt: found.searchedAt };
      }
      await ctx.store.updateItem(item.id, { ai });
      results.push(ai);
      done++;
    } catch (e) {
      failed++;
      results.push(null);
      UI.toast(`“${String(item.title).slice(0, 40)}”: ${String((e && e.message) || e)}`, { kind: 'danger', duration: 7000 });
    }
  }
  if (dismiss) dismiss();
  UI.toast(`Done — ${done} analyzed${failed ? `, ${failed} failed` : ''}. Open an item to see the suggestions.`, { duration: 5000 });
  return results;
}

// --- Privacy --------------------------------------------------------------------------------------------

// Privacy lives in Settings: a short summary and a button that opens the full page in a dialog.
export function openPrivacy(ctx) {
  const box = el('div', { class: 'privacy-modal' });
  renderPrivacy(ctx, box);
  return UI.openModal({ title: 'Privacy', body: box, wide: true, actions: [{ label: 'Close', primary: true, value: true }] });
}

function privacySection(ctx) {
  return UI.section('Privacy', syncCapable() ? 'Everything stays in this browser and, with iCloud sync on, your own iCloud. No Internet Binder account or server, no tracking; the only network calls are the ones you turn on.' : 'Everything stays in this browser. No account, no tracking; the only network calls are the ones you turn on.', [
    el('div', { class: 'review-actions' }, [el('button', { type: 'button', class: 'btn', onClick: () => openPrivacy(ctx) }, ['See what Internet Binder stores and sends'])]),
  ]);
}

export function renderPrivacy(ctx, view) {
  const page = el('div', { class: 'page' });
  page.append(UI.section('The short version', '', [
    el('div', { class: 'prose' }, [
      el('ul', {}, [
        syncCapable()
          ? el('li', {}, [el('strong', {}, ['Yours only. ']), 'Everything you save lives in this browser profile, and nowhere else unless you turn on iCloud sync: then a copy goes to your own iCloud, end-to-end encrypted, and to your iPhone. There is no Internet Binder server or account. Deleted saves wait in the Trash for 30 days.'])
          : el('li', {}, [el('strong', {}, ['Local only. ']), 'Everything you save lives in this browser profile (IndexedDB and chrome.storage.local). There is no Internet Binder server, account or sync. Deleted saves wait in the Trash for 30 days.']),
        el('li', {}, [el('strong', {}, ['No tracking. ']), 'No analytics, no telemetry, no crash reports, no ads, no third-party scripts.']),
        el('li', {}, [el('strong', {}, ['Nothing runs on pages until you ask. ']), 'The toolbar popup reads a page only when you click it. On-page buttons are off until you enable them and grant a site.']),
        el('li', {}, [el('strong', {}, ['Instagram: ']), 'the importer only reads the Saved collection you have open. It never reads cookies, tokens, messages, or anything about your account.']),
        el('li', {}, [el('strong', {}, ['Optional AI is opt-in and BYOK. ']), 'If you enable it, only the data shown on the AI page is sent to the provider you configured. Your key stays in this browser and is excluded from exports.']),
        el('li', {}, [el('strong', {}, ['You are in control. ']), 'Export to JSON, import it back, or delete everything from Settings at any time.']),
      ]),
    ]),
  ]));
  page.append(UI.section('Permissions Internet Binder asks for', '', [
    el('div', { class: 'table-wrap' }, [el('table', { class: 'table' }, [
      el('thead', {}, [el('tr', {}, [el('th', {}, ['Permission']), el('th', {}, ['Why'])])]),
      el('tbody', {}, [
        permRow('storage', 'Keep your settings in your browser.'),
        permRow('unlimitedStorage', syncCapable() ? 'Let your library grow past the browser’s default storage limit.' : 'Let your library grow past Chrome’s 10 MB default. It still stays in this browser.'),
        permRow('activeTab + scripting', 'Read the page you clicked the icon on (title, price, images) at that moment only, and show the save toast.'),
        permRow('contextMenus', 'The “Save to Internet Binder” right-click item.'),
        ...(syncCapable() ? [
          permRow('nativeMessaging', 'Hand your library to the Internet Binder app on this Mac, which keeps it in step with your iCloud when sync is on.'),
          permRow('alarms', 'Check iCloud for changes from your iPhone every few minutes while sync is on.'),
        ] : []),
        permRow('Site access (optional)', 'Only requested if you enable on-page buttons for a site or all sites, use Import from tabs (all sites, to read the tabs you import), connect an AI provider (its address only), or let “Fix with AI” read your saved items’ product pages (all sites). Revoke any time here or at chrome://extensions.'),
      ]),
    ])]),
  ]));
  page.append(UI.section('What is stored', '', [
    el('div', { class: 'prose' }, [
      el('p', {}, ['For each save: title, price, retailer, page URL, image URL (or, for Instagram imports, a small stored thumbnail), your note, flags such as favorite/purchased, which collection it is in and why, and the store’s product type and tags when the page publishes them. For categorization: your collections’ keywords, and word/retailer weights learned from moves. For Instagram: which post URLs were already imported. Optional AI: your API key and provider settings, and a log of what the AI changed (after a save or in “Fix with AI”) so it can be undone. Deleted saves stay in the Trash for 30 days.']),
      el('p', {}, ['Internet Binder does not store browsing history, page contents beyond the fields above, or anything from pages you did not save from.']),
    ]),
  ]));
  page.append(el('div', { class: 'actions-row' }, [
    el('button', { type: 'button', class: 'btn', onClick: () => ctx.navigate('#settings') }, ['Export or delete my data']),
    el('button', { type: 'button', class: 'btn btn-quiet', onClick: () => ctx.navigate('#ai') }, ['AI settings']),
  ]));
  view.append(page);
}

function permRow(name, why) {
  return el('tr', {}, [el('td', {}, [el('span', { class: 'mono' }, [name])]), el('td', {}, [why])]);
}
