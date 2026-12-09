// The Pairs tab: each video's YouTube post next to its Instagram post, and the ones missing on either side.
const DAYMS = 86400000;

export function renderPairs(h, data, { add, refresh }) {
  const { el, fmt, toast, api } = h;
  const act = (path, body) => async (e) => {
    e.target.disabled = true;
    try { await api(path, body); await refresh(); } catch (err) { toast(err.message); e.target.disabled = false; }
  };
  const when = (i) => `${fmt(i.at)}${i.upcoming ? '' : ' (published)'}`;
  const words = (i) => i.text || (i.hand ? 'Scheduled by you in the app, no title' : 'No title');
  const short = (t) => (t.length > 70 ? t.slice(0, 67) + '…' : t);

  const lonelyRow = (i, others, side) => el('div', { className: 'row' },
    el('div', {}, el('strong', {}, short(words(i))), el('span', { className: 'mute' }, ` · ${i.channel}`)),
    el('div', { className: 'mute' }, when(i)),
    el('div', { className: 'line' },
      i.upcoming && el('button', { onclick: () => add(i, side) }, side === 'instagram' ? 'Add the Instagram video' : 'Add the YouTube video'),
      others.length > 0 && el('select', { 'aria-label': 'Link to a post that already exists', onchange: (e) => {
        if (!e.target.value) return;
        const other = others.find((o) => o.key === e.target.value);
        const [a, b] = i.platform === 'youtube' ? [i.key, other.key] : [other.key, i.key];
        act('pairs/link', { a, b })(e);
      } }, el('option', { value: '' }, 'It is already there: link it…'),
        ...others.map((o) => el('option', { value: o.key }, `${fmt(o.at)}: ${short(words(o))}`))),
      el('button', { className: 'link', onclick: act('pairs/skip', { key: i.key }) }, 'Not needed')));

  return data.brands.map((b) => {
    const miss = (list, side, others) => [
      el('h3', {}, side === 'instagram' ? `On YouTube, not on Instagram (${list.length})` : `On Instagram, not on YouTube (${list.length})`),
      ...(list.length ? list.map((i) => lonelyRow(i, others, side)) : [el('p', { className: 'mute' }, 'Nothing missing.')]),
    ];
    return el('div', { className: 'card' },
      el('div', { className: 'line' }, el('h2', {}, b.brand),
        el('span', { className: 'mute' }, `${b.pairs.length} paired · ${b.missingOnInstagram.length} missing on Instagram · ${b.missingOnYouTube.length} missing on YouTube`)),
      ...miss(b.missingOnInstagram, 'instagram', b.missingOnYouTube),
      ...miss(b.missingOnYouTube, 'youtube', b.missingOnInstagram),
      el('details', {}, el('summary', {}, `Paired (${b.pairs.length})`),
        b.pairs.length ? b.pairs.map((p) => {
          const gap = Math.round((p.ig.at - p.yt.at) / DAYMS);
          const same = new Date(p.yt.at).toDateString() === new Date(p.ig.at).toDateString();
          return el('div', { className: 'row' },
            el('div', {}, el('strong', {}, short(words(p.yt))), el('div', { className: 'mute' }, `YouTube · ${when(p.yt)}`)),
            el('div', {}, short(words(p.ig)), el('div', { className: 'mute' }, `Instagram · ${when(p.ig)}`)),
            el('div', { className: 'line' },
              el('span', { className: same ? 'mute' : 'warn' }, `${p.how}${same ? '' : `. Instagram is ${Math.abs(gap)} day${Math.abs(gap) === 1 ? '' : 's'} ${gap > 0 ? 'later' : 'earlier'}`}`),
              p.how !== 'Same video file' && el('button', { className: 'link', onclick: act('pairs/unlink', { a: p.yt.key, b: p.ig.key }) }, 'Not a pair')));
        }) : el('p', { className: 'mute' }, 'No pairs found yet.')));
  });
}
