// Home screen: the week ahead, then numbers from every connected account in one place.
const DAY = 86400000;
const METRICS = { views: 'Views', likes: 'Likes', comments: 'Comments' };
const RANGES = { 7: 'Last 7 days', 30: 'Last 30 days', 90: 'Last 90 days', 0: 'All time' };
const short = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const view = { account: '', days: 30, metric: 'views', busy: '' };
let rows = [];
let ui; // helpers from app.js

const num = (n) => (n == null ? '—' : short.format(n));
const sum = (list, key) => (list.some((r) => r[key] != null) ? list.reduce((a, r) => a + (r[key] || 0), 0) : null);
const startOfDay = (t) => new Date(t).setHours(0, 0, 0, 0);

export async function loadDashboard(helpers) {
  ui = helpers;
  rows = await ui.api('analytics');
  ui.onRows(rows);
  draw();
  // first visit after an update: old rows have no likes yet, so read them once
  if (!view.fetched && ui.state().channels.length && !rows.some((r) => r.likes != null || r.url)) refresh();
  view.fetched = true;
}

async function refresh() {
  if (view.busy) return;
  const channels = ui.state().channels.filter((c) => c.platform !== 'facebook');
  const failed = [];
  for (const [i, c] of channels.entries()) {
    view.busy = `Reading ${c.name} (${i + 1} of ${channels.length})`;
    draw();
    try { await ui.api(`channels/${c.id}/sync`, {}); } catch (e) { failed.push(`${c.name}: ${e.message}`); }
  }
  view.busy = '';
  if (failed.length) ui.toast(failed.join(' | '));
  rows = await ui.api('analytics');
  ui.onRows(rows);
  draw();
}

function matches(channelId) {
  if (!view.account) return true;
  const c = ui.channel(channelId);
  const [kind, id] = view.account.split(':');
  return kind === 'brand' ? c?.brand_id === Number(id) : channelId === Number(id);
}

function week(posts) {
  const { el, badge, channel } = ui;
  const today = startOfDay(Date.now());
  return el('section', { className: 'week', 'aria-label': 'Next 7 days' }, [...Array(7).keys()].map((i) => {
    const date = new Date(today); date.setDate(date.getDate() + i);
    const next = new Date(date); next.setDate(next.getDate() + 1);
    const list = posts.filter((p) => p.publish_at >= date && p.publish_at < next);
    return el('div', { className: 'day' + (i ? '' : ' today') + (list.length ? '' : ' free') },
      el('div', { className: 'date' }, el('b', {}, String(date.getDate())), i ? date.toLocaleDateString('en-IN', { weekday: 'short' }) : 'Today'),
      list.map((p) => el('div', { className: `slot ${channel(p.channel_id).platform}`, title: `${channel(p.channel_id).name}: ${p.title || p.file_name}` },
        el('span', { className: 'time' }, new Date(p.publish_at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })),
        badge(channel(p.channel_id)), el('span', { className: 'what' }, p.title || p.file_name))),
      !list.length && el('button', { className: 'add', onclick: () => ui.go('upload') }, '+ Add'));
  }));
}

function buckets(list) {
  const today = startOfDay(Date.now());
  if (!view.days) { // by month, latest 12
    const first = new Date(); first.setDate(1); first.setHours(0, 0, 0, 0);
    return [...Array(12).keys()].map((i) => {
      const from = new Date(first); from.setMonth(from.getMonth() - (11 - i));
      const to = new Date(from); to.setMonth(to.getMonth() + 1);
      return { label: from.toLocaleDateString('en-IN', { month: 'short' }), name: from.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }), rows: list.filter((r) => r.at >= from && r.at < to) };
    });
  }
  const size = view.days === 7 ? 1 : 7;
  const count = Math.ceil(view.days / size);
  return [...Array(count).keys()].map((i) => {
    const to = today + DAY - (count - 1 - i) * size * DAY;
    const from = to - size * DAY;
    const label = new Date(from).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    return { label, name: size === 1 ? label : `Week from ${label}`, rows: list.filter((r) => r.at >= from && r.at < to) };
  });
}

function chart(list) {
  const { el, channel, PLATFORM } = ui;
  const data = buckets(list).map((b) => ({ ...b, parts: Object.keys(PLATFORM).map((p) => [p, sum(b.rows.filter((r) => channel(r.channel_id).platform === p), view.metric) || 0]) }));
  data.forEach((d) => (d.total = d.parts.reduce((a, [, v]) => a + v, 0)));
  const max = Math.max(...data.map((d) => d.total));
  const used = Object.keys(PLATFORM).filter((p) => data.some((d) => d.parts.some(([k, v]) => k === p && v)));
  const tip = el('div', { className: 'tip', hidden: true });
  const show = (d) => () => {
    tip.replaceChildren(el('b', {}, d.name), ...d.parts.filter(([, v]) => v).map(([p, v]) => el('div', {}, el('i', { className: `dot ${p}` }), `${PLATFORM[p][0]}: ${num(v)}`)),
      el('div', {}, `${d.rows.length} post${d.rows.length === 1 ? '' : 's'}`));
    tip.hidden = false;
  };
  const hide = () => (tip.hidden = true);
  return el('div', { className: 'panel' },
    el('div', { className: 'line' }, el('h2', {}, `${METRICS[view.metric]} by publish date`),
      el('div', { className: 'seg' }, Object.entries(METRICS).map(([k, t]) => el('button', { className: view.metric === k ? 'on' : '', onclick: () => { view.metric = k; draw(); } }, t)))),
    used.length > 1 && el('div', { className: 'legend' }, used.map((p) => el('span', {}, el('i', { className: `dot ${p}` }), PLATFORM[p][0]))),
    max ? el('div', { className: 'bars' }, data.map((d) => el('div', { className: 'bar', tabIndex: 0, 'aria-label': `${d.name}: ${d.total}`, onmouseenter: show(d), onfocus: show(d), onmouseleave: hide, onblur: hide },
      el('div', { className: 'stack' },
        d.total === max && el('span', { className: 'peak' }, num(max)),
        d.parts.filter(([, v]) => v).map(([p, v]) => el('i', { className: p, style: `height:${(v / max) * 100}%` }))),
      el('small', {}, d.label))))
      : el('div', { className: 'empty' }, `No ${view.metric} for posts in this period.`),
    tip,
    el('p', { className: 'mute' }, 'Each bar adds up the lifetime numbers of the posts published then.'));
}

function draw() {
  const { el, badge, channel, brand, fmt, PLATFORM } = ui;
  const state = ui.state();
  const box = document.querySelector('#home');
  if (!state.channels.length) {
    return box.replaceChildren(el('div', { className: 'panel empty' }, el('h2', {}, 'Connect your first account'),
      el('p', {}, 'Your schedule and numbers will show up here.'), el('button', { className: 'primary', onclick: () => ui.go('channels') }, 'Connect an account')));
  }
  const mine = rows.filter((r) => channel(r.channel_id) && matches(r.channel_id));
  const list = view.days ? mine.filter((r) => r.at >= startOfDay(Date.now()) + DAY - view.days * DAY) : mine;
  const queued = state.channels.filter((c) => matches(c.id)).reduce((a, c) => a + c.queued, 0);
  const upcoming = state.posts.filter((p) => channel(p.channel_id) && matches(p.channel_id) && !['failed', 'check', 'published'].includes(p.status));

  const pick = el('select', { 'aria-label': 'Account', onchange: (e) => { view.account = e.target.value; draw(); } },
    el('option', { value: '' }, 'All accounts'),
    state.brands.map((b) => el('option', { value: `brand:${b.id}` }, `${b.name} (all)`)),
    state.channels.map((c) => el('option', { value: `channel:${c.id}` }, `${PLATFORM[c.platform][0]}: ${c.name}`)));
  pick.value = view.account;
  const range = el('select', { 'aria-label': 'Period', onchange: (e) => { view.days = Number(e.target.value); draw(); } },
    [7, 30, 90, 0].map((d) => el('option', { value: d, selected: view.days === d }, RANGES[d])));

  const attention = [
    ...state.posts.filter((p) => ['failed', 'check'].includes(p.status) && matches(p.channel_id)).map((p) => [`${p.title || p.file_name}: ${p.error || 'needs a check'}`, 'queue', 'Open queue']),
    ...state.channels.filter((c) => c.error && matches(c.id)).map((c) => [`${c.name}: ${c.error}`, 'channels', 'Open accounts']),
    ...state.channels.filter((c) => !c.queued && c.platform !== 'facebook' && matches(c.id)).map((c) => [`${c.name} has nothing queued`, 'upload', 'Add a video']),
    ...state.channels.filter((c) => c.queued && matches(c.id)).flatMap((c) => (c.gaps || []).slice(0, 1).map((g) => [`${c.name}: nothing posted for ${g.days} days from ${new Date(g.from).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`, 'upload', 'Add a video'])),
    ...((ui.pairs?.() || { brands: [] }).brands).filter((b) => (view.account === '' || view.account === `brand:${b.brandId}`)).flatMap((b) => {
      const onlyYt = b.missingOnInstagram.filter((i) => i.upcoming).length;
      const onlyIg = b.missingOnYouTube.filter((i) => i.upcoming).length;
      return [
        onlyYt && [`${b.brand}: ${onlyYt} scheduled on YouTube, not on Instagram`, 'pairs', 'See which'],
        onlyIg && [`${b.brand}: ${onlyIg} scheduled on Instagram, not on YouTube`, 'pairs', 'See which'],
      ].filter(Boolean);
    }),
  ];
  const tile = (name, value, tone) => el('div', { className: `tile ${tone}` }, el('b', {}, value), el('span', {}, name));
  const noIgViews = list.some((r) => channel(r.channel_id).platform === 'instagram') && !list.some((r) => channel(r.channel_id).platform === 'instagram' && r.views != null);
  const best = [...list].filter((r) => r[view.metric] != null).sort((a, b) => b[view.metric] - a[view.metric]).slice(0, 5);

  // replaceChildren would print "false" for skipped sections, so drop them first
  box.replaceChildren(...[
    week(upcoming),
    el('div', { className: 'filters' }, pick, range,
      el('button', { onclick: refresh, disabled: !!view.busy }, view.busy || 'Refresh numbers')),
    el('div', { className: 'tiles' },
      tile('Views', num(sum(list, 'views')), 'violet'), tile('Likes', num(sum(list, 'likes')), 'coral'),
      tile('Comments', num(sum(list, 'comments')), 'sun'), tile('Posts published', num(list.length), 'plain'),
      tile('Waiting in queue', num(queued), 'plain')),
    noIgViews && el('p', { className: 'mute' }, 'Instagram views need an extra Meta permission, so Views counts other platforms. Instagram likes and comments are included.'),
    attention.length > 0 && el('div', { className: 'panel attention' }, el('h2', {}, 'Needs attention'),
      attention.slice(0, 6).map(([text, tab, action]) => el('div', { className: 'line item' }, el('span', {}, text), el('button', { onclick: () => ui.go(tab) }, action)))),
    chart(list),
    el('div', { className: 'panel' }, el('h2', {}, 'Accounts'), el('div', { className: 'scroll' }, el('table', {},
      el('thead', {}, el('tr', {}, ['Account', 'Posts', 'Views', 'Views per post', 'Likes', 'Comments', 'Queued'].map((h) => el('th', {}, h)))),
      el('tbody', {}, state.channels.filter((c) => matches(c.id)).map((c) => {
        const own = list.filter((r) => r.channel_id === c.id);
        const views = sum(own, 'views');
        const counted = own.filter((r) => r.views != null).length;
        return el('tr', {}, el('td', {}, el('span', { className: 'name' }, badge(c), el('span', {}, el('b', {}, c.name), el('small', {}, brand(c.brand_id)?.name)))),
          [String(own.length), num(views), num(views == null ? null : Math.round(views / counted)), num(sum(own, 'likes')), num(sum(own, 'comments')), String(c.queued)].map((v) => el('td', {}, v)));
      }))))),
    el('div', { className: 'panel' }, el('h2', {}, `Top posts by ${view.metric}`),
      best.length ? best.map((r) => el('div', { className: 'line item' },
        el('span', { className: 'name' }, badge(channel(r.channel_id)), el('span', {},
          r.url?.startsWith('https://') ? el('a', { href: r.url, target: '_blank', rel: 'noopener' }, r.title || 'Untitled') : el('b', {}, r.title || 'Untitled'),
          el('small', {}, `${channel(r.channel_id).name}, ${fmt(r.at)}`))),
        el('b', { className: 'figure' }, num(r[view.metric]))))
        : el('div', { className: 'empty' }, 'Nothing to rank yet.')),
    el('p', { className: 'mute' }, 'Numbers cover each account’s latest 50 YouTube and 25 Instagram posts, refreshed twice a day.'),
  ].filter(Boolean));
}
