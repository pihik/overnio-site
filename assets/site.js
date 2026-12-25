// Overnio website: language menu, contact form and the map. No libraries, nothing is stored in the browser.
'use strict';

// ---------------------------------------------------------------- language menu: closes on a click elsewhere or Escape
{
  const menu = document.querySelector('.lang-menu');
  document.addEventListener('click', (e) => {
    if (!menu.contains(e.target)) menu.open = false;
  });
  menu.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !menu.open) return;
    menu.open = false;
    menu.querySelector('summary').focus();
  });
}

// ---------------------------------------------------------------- contact: prepares an email in the visitor's own app
{
  const form = document.getElementById('contact');
  if (form) {
    form.hidden = false;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const subject = `[Overnio] ${form.elements.topic.value}`;
      const body = `${form.elements.message.value.trim()}\n\n---\nOvernio website, ${form.dataset.lang}`;
      location.href = `mailto:${form.dataset.to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    });
  }
}

// ---------------------------------------------------------------- map
{
  const root = document.getElementById('map');
  if (root) startMap(root, JSON.parse(document.getElementById('map-texts').textContent));
}

function startMap(root, T) {
  root.hidden = false;
  const canvas = root.querySelector('canvas');
  const ctx = canvas.getContext('2d');
  const box = root.querySelector('.map-box');
  const form = root.querySelector('.map-tools');
  const results = root.querySelector('.results');
  const status = root.querySelector('.map-count');
  const card = root.querySelector('.place');

  const TILE = 256;
  const MAX_ZOOM = 18;
  /** From this zoom on every place is drawn on its own. */
  const SINGLE_ZOOM = 14;
  const CELL = 64;
  const MAX_RESULTS = 40;
  const KIND = Object.fromEntries(T.kinds.map((k) => [k.key, { ...k, path: new Path2D(k.icon) }]));
  const still = matchMedia('(prefers-reduced-motion: reduce)');

  let spots = [];
  let featureKeys = [];
  let shown = [];
  let groups = new Map();
  let drawn = [];
  let selected = null;
  let width = 0;
  let height = 0;
  // Middle of the view in "world" units: the whole Mercator map is 1 x 1.
  const view = { x: worldX(11), y: worldY(42), zoom: 3 };

  function worldX(lng) {
    return lng / 360 + 0.5;
  }
  function worldY(lat) {
    const s = Math.sin((lat * Math.PI) / 180);
    return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
  }
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
  const scale = () => TILE * 2 ** view.zoom;
  /** Out to the whole world, but not so far that it shows twice side by side. */
  const minZoom = () => clamp(Math.log2(Math.max(width, TILE) / TILE), 1, 3);
  const text = (template, values) => template.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key]);

  // -------------------------------------------------------------- drawing

  let frame = 0;
  const redraw = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
  };

  const tiles = new Map();
  /** The picture of a tile once it has loaded, else null. Asking for it starts the download. */
  function tile(z, x, y, load) {
    const key = `${z}/${x}/${y}`;
    let image = tiles.get(key);
    if (!image && load) {
      image = new Image();
      image.onload = redraw;
      image.src = `https://tile.openstreetmap.org/${key}.png`;
    }
    if (!image) return null;
    // Most recently used last: the oldest ones are dropped first.
    tiles.delete(key);
    tiles.set(key, image);
    if (tiles.size > 400) tiles.delete(tiles.keys().next().value);
    return image.complete && image.naturalWidth ? image : null;
  }

  function drawTiles() {
    const z = clamp(Math.round(view.zoom), 0, 19);
    const count = 2 ** z;
    const size = scale() / count;
    const left = width / 2 - view.x * scale();
    const top = height / 2 - view.y * scale();
    for (let y = Math.max(0, Math.floor(-top / size)); y < count && top + y * size < height; y++) {
      for (let column = Math.floor(-left / size); left + column * size < width; column++) {
        // The world goes on past its edge in the Pacific.
        const x = ((column % count) + count) % count;
        const at = [left + column * size, top + y * size, size + 0.5, size + 0.5];
        const image = tile(z, x, y, true);
        if (image) {
          ctx.drawImage(image, ...at);
          continue;
        }
        // Until it arrives, show the matching part of a coarser tile that is already here.
        for (let up = 1; up <= 4 && up <= z; up++) {
          const parent = tile(z - up, x >> up, y >> up, false);
          if (!parent) continue;
          const part = TILE / 2 ** up;
          ctx.drawImage(parent, (x % 2 ** up) * part, (y % 2 ** up) * part, part, part, ...at);
          break;
        }
      }
    }
  }

  /** Places that would overlap at this zoom, joined on a grid. Kept until the filters change. */
  function groupsAt(level) {
    if (level >= SINGLE_ZOOM) level = SINGLE_ZOOM;
    let list = groups.get(level);
    if (list) return list;
    if (level === SINGLE_ZOOM) {
      list = shown.map((s) => ({ x: s.x, y: s.y, count: 1, spot: s }));
    } else {
      const cells = 2 ** level * (TILE / CELL);
      const byCell = new Map();
      for (const s of shown) {
        const key = Math.floor(s.x * cells) * cells + Math.floor(s.y * cells);
        const g = byCell.get(key);
        if (!g) {
          byCell.set(key, { x: s.x, y: s.y, count: 1, spot: s, x0: s.x, x1: s.x, y0: s.y, y1: s.y });
          continue;
        }
        g.count++;
        g.x += (s.x - g.x) / g.count;
        g.y += (s.y - g.y) / g.count;
        g.x0 = Math.min(g.x0, s.x);
        g.x1 = Math.max(g.x1, s.x);
        g.y0 = Math.min(g.y0, s.y);
        g.y1 = Math.max(g.y1, s.y);
      }
      list = [...byCell.values()];
    }
    groups.set(level, list);
    return list;
  }

  const short = (n) => (n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10000 ? 1 : 0).replace(/\.0$/, '')}k`);

  function disc(x, y, r, fill) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
  }

  function pin(spot, x, y, r) {
    const kind = KIND[spot.k];
    disc(x, y, r, kind.color);
    const size = r * 1.25;
    ctx.save();
    ctx.translate(x - size / 2, y - size / 2);
    ctx.scale(size / 24, size / 24);
    ctx.fillStyle = '#ffffff';
    ctx.fill(kind.path, 'evenodd');
    ctx.restore();
  }

  function draw() {
    if (!width) return;
    ctx.clearRect(0, 0, width, height);
    drawTiles();
    const size = scale();
    const toX = (x) => (x - view.x) * size + width / 2;
    const toY = (y) => (y - view.y) * size + height / 2;
    drawn = [];
    ctx.font = '800 13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const g of groupsAt(Math.floor(view.zoom))) {
      const y = toY(g.y);
      if (y < -30 || y > height + 30) continue;
      const r = g.count === 1 ? 13 : g.count < 10 ? 14 : g.count < 100 ? 17 : g.count < 1000 ? 20 : 23;
      for (const x of [toX(g.x - 1), toX(g.x), toX(g.x + 1)]) {
        if (x < -30 || x > width + 30) continue;
        if (g.count === 1) {
          pin(g.spot, x, y, r);
        } else {
          disc(x, y, r, '#2f3f8f');
          ctx.fillStyle = '#ffffff';
          ctx.fillText(short(g.count), x, y + 1);
        }
        drawn.push({ g, x, y, r });
      }
    }
    if (selected) for (const turn of [-1, 0, 1]) pin(selected, toX(selected.x + turn), toY(selected.y), 20);
  }

  // -------------------------------------------------------------- moving

  let animation = 0;
  function set(x, y, zoom) {
    view.zoom = clamp(zoom, minZoom(), MAX_ZOOM);
    view.x = x - Math.floor(x);
    view.y = clamp(y, 0, 1);
    redraw();
  }
  function glide(x, y, zoom) {
    cancelAnimationFrame(animation);
    zoom = clamp(zoom, minZoom(), MAX_ZOOM);
    if (still.matches) return set(x, y, zoom);
    const from = { ...view };
    // The shorter way round the world.
    x += Math.round(from.x - x);
    const start = performance.now();
    const step = (now) => {
      const p = clamp((now - start) / 280, 0, 1);
      const e = 1 - (1 - p) ** 3;
      set(from.x + (x - from.x) * e, from.y + (y - from.y) * e, from.zoom + (zoom - from.zoom) * e);
      if (p < 1) animation = requestAnimationFrame(step);
    };
    animation = requestAnimationFrame(step);
  }
  /** Zooms and keeps the point under the pointer where it is. */
  function zoomAt(px, py, zoom, move) {
    zoom = clamp(zoom, minZoom(), MAX_ZOOM);
    const before = scale();
    const after = TILE * 2 ** zoom;
    const dx = px - width / 2;
    const dy = py - height / 2;
    move(view.x + dx / before - dx / after, view.y + dy / before - dy / after, zoom);
  }
  function fit(x0, y0, x1, y1, most) {
    const room = Math.min(Math.max(width - 90, 90) / Math.max(x1 - x0, 1e-9), Math.max(height - 90, 90) / Math.max(y1 - y0, 1e-9));
    glide((x0 + x1) / 2, (y0 + y1) / 2, Math.min(most, Math.log2(room / TILE)));
  }

  const pointers = new Map();
  let travelled = 0;
  const spread = () => {
    const [a, b] = [...pointers.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  const local = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  canvas.addEventListener('pointerdown', (e) => {
    cancelAnimationFrame(animation);
    canvas.setPointerCapture(e.pointerId);
    if (pointers.size === 0) travelled = 0;
    pointers.set(e.pointerId, local(e));
  });
  canvas.addEventListener('pointermove', (e) => {
    const last = pointers.get(e.pointerId);
    if (!last) return;
    const now = local(e);
    if (pointers.size === 1) {
      travelled += Math.hypot(now.x - last.x, now.y - last.y);
      pointers.set(e.pointerId, now);
      if (travelled > 5) set(view.x - (now.x - last.x) / scale(), view.y - (now.y - last.y) / scale(), view.zoom);
    } else if (pointers.size === 2) {
      travelled = 99;
      const a = spread();
      pointers.set(e.pointerId, now);
      const b = spread();
      set(view.x - (b.x - a.x) / scale(), view.y - (b.y - a.y) / scale(), view.zoom);
      zoomAt(b.x, b.y, view.zoom + Math.log2(Math.max(b.d, 1) / Math.max(a.d, 1)), set);
    }
  });
  const release = (e) => {
    const at = pointers.get(e.pointerId);
    pointers.delete(e.pointerId);
    if (at && e.type === 'pointerup' && pointers.size === 0 && travelled <= 5) tap(at.x, at.y);
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);

  function tap(x, y) {
    let best = null;
    let distance = Infinity;
    for (const d of drawn) {
      const away = Math.hypot(d.x - x, d.y - y) - d.r;
      if (away < 8 && away < distance) [best, distance] = [d.g, away];
    }
    if (!best) return select(null);
    if (best.count === 1) return select(best.spot);
    fit(best.x0, best.y0, best.x1, best.y1, Math.max(view.zoom + 1, SINGLE_ZOOM + 1));
  }

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      cancelAnimationFrame(animation);
      const { x, y } = local(e);
      const lines = e.deltaMode === 1 ? e.deltaY * 30 : e.deltaY;
      zoomAt(x, y, view.zoom - clamp(lines, -200, 200) / 250, set);
    },
    { passive: false },
  );
  canvas.addEventListener('keydown', (e) => {
    const step = 90 / scale();
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (moves[e.key]) glide(view.x + moves[e.key][0], view.y + moves[e.key][1], view.zoom);
    else if (e.key === '+' || e.key === '=') glide(view.x, view.y, view.zoom + 1);
    else if (e.key === '-') glide(view.x, view.y, view.zoom - 1);
    else if (e.key === 'Escape') select(null);
    else return;
    e.preventDefault();
  });
  for (const button of root.querySelectorAll('[data-zoom]')) {
    button.addEventListener('click', () => glide(view.x, view.y, view.zoom + Number(button.dataset.zoom)));
  }

  // -------------------------------------------------------------- one place

  const placeOf = (s) => s.t ?? (s.r ? text(T.spot.near, { town: s.r }) : '');
  const titleOf = (s) => s.n ?? [KIND[s.k].one, placeOf(s)].filter(Boolean).join(', ');

  /** Everything shown is set as text, never as HTML: anyone can write into OpenStreetMap. */
  function add(parent, tag, content, className) {
    const node = document.createElement(tag);
    if (content) node.textContent = content;
    if (className) node.className = className;
    parent.append(node);
    return node;
  }

  function select(spot) {
    selected = spot;
    card.hidden = !spot;
    card.replaceChildren();
    redraw();
    if (!spot) return;
    const sleeps = spot.k === 'stopover' || spot.k === 'campsite';
    const has = (mask) => featureKeys.filter((_, bit) => (mask ?? 0) & (1 << bit)).map((f) => T.features[f]);

    const close = add(card, 'button', '×', 'close');
    close.type = 'button';
    close.setAttribute('aria-label', T.close);
    close.addEventListener('click', () => {
      select(null);
      canvas.focus({ preventScroll: true });
    });
    add(card, 'h2', titleOf(spot));
    const fee = spot.f === 1 ? T.spot.free : spot.f === 2 ? T.spot.paid : T.spot.feeUnknown;
    const about = spot.n ? [KIND[spot.k].one, placeOf(spot)] : [];
    add(card, 'p', [...about, T.countries[spot.c], fee, spot.u === 1 ? T.spot.customers : ''].filter(Boolean).join(' · '), 'meta');
    const warning = spot.k === 'parking' ? 'warnParking' : spot.k === 'service' ? 'warnService' : sleeps && spot.m !== 1 ? 'warnVan' : 'warnGeneral';
    add(card, 'p', T.spot[warning], 'note');

    const yes = has(spot.yes);
    const no = has(spot.not);
    if (yes.length) {
      add(card, 'h3', T.spot.has);
      add(card, 'p', yes.join(', '));
    }
    if (no.length) {
      add(card, 'h3', T.spot.hasNot);
      add(card, 'p', no.join(', '));
    }
    const facts = [
      [T.spot.price, spot.g],
      [T.spot.pitches, spot.p],
      [T.spot.hours, spot.h],
      [T.spot.maxStay, spot.s],
      [T.spot.maxHeight, /^[\d.]+$/.test(spot.l ?? '') ? `${spot.l} m` : spot.l],
    ].filter(([, value]) => value);
    if (facts.length) {
      const list = add(card, 'dl');
      for (const [label, value] of facts) {
        const row = add(list, 'div');
        add(row, 'dt', label);
        add(row, 'dd', String(value));
      }
    }
    add(card, 'p', T.spot.unknown, 'small');

    const links = add(card, 'p', '', 'links');
    const link = (label, href) => {
      const a = add(links, 'a', label);
      a.href = href;
      a.rel = 'noopener';
      if (href.startsWith('http')) a.target = '_blank';
    };
    link(T.spot.navigate, `https://www.google.com/maps/dir/?api=1&destination=${spot.a}%2C${spot.o}`);
    if (/^https?:\/\//i.test(spot.w ?? '')) link(T.spot.website, spot.w);
    if (spot.q) link(T.spot.call, `tel:${spot.q.replace(/[^\d+]/g, '')}`);
    const type = { n: 'node', w: 'way', r: 'relation' }[spot.i[0]];
    link(T.spot.fix, `https://www.openstreetmap.org/${type}/${spot.i.slice(1)}`);
    card.scrollTop = 0;
  }

  // -------------------------------------------------------------- filters and search

  const plain = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

  function apply() {
    const kinds = new Set(new FormData(form).getAll('kind'));
    const country = form.elements.country.value;
    shown = spots.filter((s) => kinds.has(s.k) && (!country || s.c === country));
    groups = new Map();
    if (selected && !shown.includes(selected)) select(null);
    status.textContent = shown.length ? text(T.count, { count: shown.length.toLocaleString(T.locale) }) : T.none;
    search();
    redraw();
  }

  function search() {
    const query = plain(form.elements.q.value.trim());
    results.hidden = query.length < 2;
    results.replaceChildren();
    if (results.hidden) return;
    const found = [];
    for (const s of shown) {
      s.find ??= plain(`${s.n ?? ''}\n${s.t ?? s.r ?? ''}`);
      const at = s.find.indexOf(query);
      // Names and towns that start with the words come first.
      if (at >= 0) found.push([at === 0 || s.find[at - 1] === '\n' ? 0 : 1, s]);
    }
    found.sort((a, b) => a[0] - b[0]);
    for (const [, s] of found.slice(0, MAX_RESULTS)) {
      const button = add(add(results, 'li'), 'button');
      button.type = 'button';
      add(button, 'span', `${titleOf(s)} `);
      add(button, 'small', [s.n ? KIND[s.k].one : '', s.n ? placeOf(s) : '', T.countries[s.c]].filter(Boolean).join(' · '));
      button.addEventListener('click', () => {
        select(s);
        const zoom = Math.max(view.zoom, SINGLE_ZOOM);
        // On a phone the card covers the lower part of the map: the place goes to the middle of what is left.
        const free = card.offsetWidth > width * 0.7 ? card.offsetTop : height;
        glide(s.x, s.y + (height - free) / 2 / (TILE * 2 ** zoom), zoom);
        box.scrollIntoView({ block: 'nearest', behavior: still.matches ? 'auto' : 'smooth' });
      });
    }
    if (!found.length) add(results, 'li', T.empty, 'empty');
  }

  let typing = 0;
  form.elements.q.addEventListener('input', () => {
    clearTimeout(typing);
    typing = setTimeout(search, 150);
  });
  form.addEventListener('submit', (e) => e.preventDefault());
  form.addEventListener('change', (e) => {
    if (e.target.name === 'q') return;
    apply();
    if (e.target.name !== 'country' || !e.target.value || !shown.length) return;
    const xs = shown.map((s) => s.x).sort((a, b) => a - b);
    const ys = shown.map((s) => s.y).sort((a, b) => a - b);
    // Without the outermost places, so far islands do not push the mainland out of view.
    const cut = (list, part) => list[Math.floor((list.length - 1) * part)];
    fit(cut(xs, 0.02), cut(ys, 0.02), cut(xs, 0.98), cut(ys, 0.98), 11);
  });

  // -------------------------------------------------------------- start

  function resize() {
    const ratio = Math.min(devicePixelRatio || 1, 2);
    width = box.clientWidth;
    height = box.clientHeight;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    draw();
  }
  resize();
  new ResizeObserver(resize).observe(box);

  status.textContent = T.loading;
  fetch(T.data)
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((data) => {
      featureKeys = data.features;
      // In the file x and y are the features that are not there and that are; here they hold the position.
      spots = data.items.map((s) => ({ ...s, yes: s.y, not: s.x, x: worldX(s.o), y: worldY(s.a) }));
      apply();
    })
    .catch((error) => {
      console.error(error);
      status.textContent = T.error;
    });
}
