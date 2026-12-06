'use strict';
// Courses: pick one from an event's SI, draw it, hide every mark not in it.
// Event files (data/events/*.json): marks table maps the SI's mark ids to a YRA/club mark ("ref")
// or to an approximate position (inflatables, wind marks); courses list marks as "ID-P"/"ID-S".
// Mark entries may override nick/colors/type/place/desc of the referenced mark.
// An island mark ("island": true) is the whole island, rounded on the given side.
const EVENT_URLS = ['data/events/cyc-fnr-2026.json', 'data/events/yra-dh-midwinter-2027.json', 'data/events/syc-chili-midwinter-2027.json'];
const SIDE = {P: 'port', S: 'stbd'}, SIDE_WORD = {P: 'PORT', S: 'STBD'};

const store = {  // per-device conveniences; the app must work when storage is unavailable
  get(k) { try { return JSON.parse(localStorage.getItem('bayrace:' + k)); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem('bayrace:' + k) : localStorage.setItem('bayrace:' + k, JSON.stringify(v)); } catch {} }
};

const nm = (a, b) => {  // flat-earth distance in nm; plenty accurate across the Bay
  const k = Math.cos((a.lat + b.lat) / 2 * Math.PI / 180);
  return Math.hypot((a.lat - b.lat) * 60, (a.lng - b.lng) * 60 * k);
};
const pathNm = p => p.slice(1).reduce((s, b, i) => s + nm(p[i], b), 0);

const courseLayer = L.layerGroup().addTo(map), leaderLayer = L.layerGroup().addTo(map), arrowLayer = L.layerGroup().addTo(map);
const bar = document.getElementById('coursebar'), dock = document.getElementById('dock');  // dock: the bottom card, covers the map
const select = document.getElementById('course'), eventSel = document.getElementById('event');
const summary = document.getElementById('summary');
let event, events, marksById, current, hiddenGroups = null, drawn = null;

// Position of an event mark: user-placed > event table > referenced YRA/club mark.
function markPos(id) {
  const saved = store.get(`pos:${event.id}:${id}`);
  if (saved) return L.latLng(saved);
  const m = event.marks[id];
  if (!m) return null;
  if (m.ref) { const r = marksById[m.ref]; return r ? L.latLng(r.lat, r.lon) : null; }
  return L.latLng(m.lat, m.lon);
}
function info(id) {
  const em = event.marks[id] || {}, ref = em.ref && marksById[em.ref], p = markPos(id);
  const base = ref ? markInfo(ref) : {org: '', desc: ''};
  const out = {...base, id: ref && ref.id !== id ? `${id} (${ref.id})` : id, lat: p.lat, lng: p.lng};
  ['nick', 'colors', 'type', 'place', 'desc'].forEach(k => { if (em[k] !== undefined) out[k] = em[k]; });
  return out;
}
const placed = id => !!store.get(`pos:${event.id}:${id}`);

function draw(no, remember = true) {
  stopPlay();
  courseLayer.clearLayers();
  leaderLayer.clearLayers();
  arrowLayer.clearLayers();
  drawn = null;
  current = event.courses.find(c => c.no === no);
  if (remember) store.set(`course:${event.id}`, current ? current.no : null);
  // Hide the mark layers while a course is up; restore only the ones that were showing.
  if (current && !hiddenGroups) { hiddenGroups = [groups.yra, groups.other].filter(g => map.hasLayer(g)); hiddenGroups.forEach(g => map.removeLayer(g)); }
  if (!current && hiddenGroups) { hiddenGroups.forEach(g => map.addLayer(g)); hiddenGroups = null; }
  playBtn.hidden = !current;
  if (!current) { summary.textContent = ''; return; }

  const rounds = current.marks.map((t, i) => { const [id, side] = t.split('-'); return {id, side, n: i + 1, pos: markPos(id)}; });
  const missing = [...new Set(rounds.filter(r => !r.pos).map(r => r.id))];
  if (missing.length) showStatus(`No position for mark ${missing.join(', ')}`, 5000);
  const start = L.latLng(event.start.lat, event.start.lon), finish = L.latLng(event.finish.lat, event.finish.lon);
  const stops = [{id: 'SF', pos: start}, ...rounds.filter(r => r.pos), {id: 'SF', pos: finish}];
  // An island stop ends the leg in at the island and starts the leg out with the way around it.
  const isle = stops.map((s, i) => (event.marks[s.id] || {}).island && land.roundIsland(s.pos, stops[i - 1].pos, stops[i + 1].pos, s.side));

  // Legs, routed around land. A leg sailed more than once is drawn once per direction; where
  // lines would lie on top of each other, placeLabels splits them into side-by-side lanes.
  const legs = new Map(), seq = [];  // seq: the legs in sailing order, for Play
  let total = 0, offLand = true;
  stops.slice(1).forEach((b, i) => {
    const a = stops[i], ai = isle[i], bi = isle[i + 1];
    if (nm(a.pos, b.pos) < 0.01) return;
    // Legs to or from an island are its own (the way around depends on where the boat comes from).
    const key = ai || bi ? `${i}` : [a.id, b.id].sort().join('|');
    let leg = legs.get(key);
    if (!leg) {
      const r = land.route(ai ? ai.arc[ai.arc.length - 1] : a.pos, bi ? bi.entry : b.pos);
      offLand = offLand && r.ok;
      const path = ai ? [...ai.arc, ...r.path.slice(1)] : r.path;
      leg = {from: a.id, path, dist: pathNm(path), dirs: new Map()};  // direction → first leg number
      legs.set(key, leg);
    }
    const d = a.id === leg.from ? 1 : -1;
    if (!leg.dirs.has(d)) leg.dirs.set(d, i);
    seq.push({leg, d, to: i});
    total += leg.dist;
  });
  legs.forEach(leg => {
    leg.lanes = [...leg.dirs].map(([d, order]) => {
      const path = d > 0 ? leg.path : [...leg.path].reverse();
      return {d, order, path, line: L.polyline(path, {color: '#0b2a3d', weight: 3, opacity: 0.85, interactive: false}).addTo(courseLayer)};
    });
    leg.tag = L.marker(leg.path[0], {interactive: false, keyboard: false, icon: L.divIcon({className: 'legtag', iconSize: [0, 0],
      html: `<div class="lt">${leg.dist.toFixed(1)} nm</div>`})}).addTo(courseLayer);
  });

  // One dot + one label per mark, listing every rounding of it (e.g. "2·4").
  const byId = {};
  rounds.filter(r => r.pos).forEach(r => (byId[r.id] = byId[r.id] || {...r, order: []}).order.push(r.n));
  const marks = Object.values(byId).map(r => {
    const em = event.marks[r.id] || {}, inf = info(r.id), approx = !!em.approx, unplaced = approx && !placed(r.id);
    const sw = em.island ? '' : `<span class="sw${inf.colors && inf.colors.length ? '' : ' unk'}" style="background:${swatch(inf.colors)}"></span>`;
    const dot = L.marker(r.pos, {draggable: approx, keyboard: false, zIndexOffset: 1000, icon: L.divIcon({iconSize: [0, 0],
      className: `cdot${approx ? ' approx' : ''}`, html: `<span style="background:${swatch(inf.colors)}"></span>`})}).addTo(courseLayer);
    const tag = L.marker(r.pos, {keyboard: false, zIndexOffset: 900, icon: L.divIcon({className: 'mtag', iconSize: [0, 0],
      // Two lines normally; "compact" (one line, set by placeLabels when crowded) hides the type and
      // shows the swatch and side inline. Nickname and color stay visible either way.
      html: `<div class="tag${unplaced ? ' unplaced' : ''}"><div class="t1"><span class="ord">${r.order.join('·')}</span><b>${r.id}</b>`
        + `<span class="${inf.nick ? 'nick' : 'place'}">${inf.nick || inf.place || ''}</span>${sw}<span class="side ${SIDE[r.side]}">${SIDE_WORD[r.side]}</span></div>`
        + `<div class="t2">${sw}<span class="lk">${looksLike(inf.colors, inf.type, true)}</span>`
        + `<span class="side ${SIDE[r.side]}">${SIDE_WORD[r.side]}</span></div></div>`})}).addTo(courseLayer);
    [dot, tag].forEach(m => m.bindPopup(() => popup(r.id, r.side, r.order), {maxWidth: 280}));
    if (approx) dot.on('dragend', () => { store.set(`pos:${event.id}:${r.id}`, dot.getLatLng()); draw(current.no); });
    return {pos: r.pos, tag};
  });
  const sf = L.marker(start, {keyboard: false, zIndexOffset: 800, icon: L.divIcon({className: 'sf', iconSize: [0, 0], html: '<span>S/F</span>'})})
    .bindPopup(`<div class="card"><div class="ct">Start / Finish</div><div class="cd">${event.start.desc}</div><div class="cd">${event.finish.desc}</div></div>`).addTo(courseLayer);

  const unplaced = Object.keys(byId).filter(id => (event.marks[id] || {}).approx && !placed(id));
  summary.innerHTML = `<div class="seq">Start → ${rounds.map((r, i) => `<span class="${SIDE[r.side]}" data-i="${i}">${r.id} ${r.side}</span>`).join(' → ')} → <span data-i="${rounds.length}">Finish</span></div>`
    + `<div class="dist">${total.toFixed(1)} nm${current.dist ? ` <span>(SI ~${current.dist} nm)</span>` : ''}${unplaced.length ? ` · <span class="warn">approx: ${unplaced.join(', ')}</span>` : ''}`
    + `${offLand ? '' : ' · <span class="warn">a leg may cross land</span>'}</div>`;
  drawn = {legs: [...legs.values()], marks, sf: start, seq, refit: 2};
  map.fitBounds(L.latLngBounds([...legs.values()].flatMap(l => l.path)), {paddingTopLeft: [30, 60], paddingBottomRight: [30, dock.offsetHeight + 30], maxZoom: 15});
  placeLabels();
}

// ---- Label placement (screen space; redone after every zoom or pan) ----
// Mark labels go on whichever side of the dot crosses the fewest course lines and other labels.
// Leg labels slide along their leg to a clear spot, and are hidden only if none is found.
const segHitsBox = (p, q, b) => {  // Liang-Barsky clip of segment p-q against box b
  let t0 = 0, t1 = 1;
  const dx = q.x - p.x, dy = q.y - p.y;
  for (const [pp, qq] of [[-dx, p.x - b.x0], [dx, b.x1 - p.x], [-dy, p.y - b.y0], [dy, b.y1 - p.y]]) {
    if (pp === 0) { if (qq < 0) return false; continue; }
    const t = qq / pp;
    if (pp < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return true;
};
const boxesHit = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const grow = (b, m) => ({x0: b.x0 - m, y0: b.y0 - m, x1: b.x1 + m, y1: b.y1 + m});

// Returns false if mark labels still collide.
function placeLabels() {
  if (!drawn) return true;
  const pt = ll => map.latLngToContainerPoint(ll), size = map.getSize();
  layLanes(pt);
  const view = {x0: 4, y0: 50, x1: size.x - 4, y1: size.y - dock.offsetHeight - 30};  // clear of the status bar and the bottom card
  const segs = drawn.legs.flatMap(l => l.lanes.flatMap(n => n.P.slice(1).map((b, i) => [n.P[i], b])));
  const taken = [...drawn.marks.map(m => pt(m.pos)), pt(drawn.sf)].map(p => ({x0: p.x - 16, y0: p.y - 13, x1: p.x + 16, y1: p.y + 13}));
  const score = (b, lineCost) => {
    let s = 0;
    for (const t of taken) if (boxesHit(b, t)) s += 100;
    for (const [p, q] of segs) if (segHitsBox(p, q, b)) s += lineCost;
    if (b.x0 < 4 || b.y0 < 50 || b.x1 > size.x - 4 || b.y1 > size.y - dock.offsetHeight - 30) s += 300;  // off screen or under the controls
    return s;
  };

  // 8 positions around the dot, then further out (joined to the dot by a leader line). Every
  // candidate is pulled back inside the visible map area, so a label is never cut off.
  const bestSpot = ({w, h, c}) => {
    let best;
    [15, 50, 90].forEach((g, ri) => [[g, -h / 2], [-g - w, -h / 2], [-w / 2, -g - h], [-w / 2, g], [g - 4, -g - h + 4], [-g - w + 4, -g - h + 4], [g - 4, g - 4], [-g - w + 4, g - 4]]
      .forEach(([dx, dy], i) => {
        const x = Math.max(view.x0, Math.min(c.x + dx, view.x1 - w)), y = Math.max(view.y0, Math.min(c.y + dy, view.y1 - h));
        const shift = Math.hypot(x - c.x - dx, y - c.y - dy), b = {x0: x, y0: y, x1: x + w, y1: y + h};
        const s = score(grow(b, 3), 10) + i * 0.1 + ri * 6 + shift * 0.1 + (boxesHit(b, {x0: c.x - 12, y0: c.y - 12, x1: c.x + 12, y1: c.y + 12}) ? 100 : 0);
        if (!best || s < best.s) best = {s, b, far: ri > 0 || shift > 8};
      }));
    return best;
  };
  const fixed = taken.slice();
  const placeMarks = compact => {
    const items = drawn.marks.map(m => {
      const el = m.tag.getElement().firstChild;
      el.classList.toggle('compact', compact);
      return {m, el, w: el.offsetWidth, h: el.offsetHeight, c: pt(m.pos), best: null};
    });
    // Greedy in course order, then two passes re-placing each label with every other label's
    // current spot known (so an early label can move out of the way of a later one).
    for (let pass = 0; pass < 3; pass++) items.forEach((it, k) => {
      taken.length = 0;
      taken.push(...fixed, ...items.filter((o, j) => j !== k && o.best).map(o => grow(o.best.b, 2)));
      it.best = bestSpot(it);
    });
    taken.length = 0;
    taken.push(...fixed, ...items.map(o => grow(o.best.b, 2)));
    items.forEach(({el, c, best}) => el.style.transform = `translate(${best.b.x0 - c.x}px,${best.b.y0 - c.y}px)`);
    return {items, worst: Math.max(...items.map(o => o.best.s)),
      leaders: items.filter(o => o.best.far).map(({m, c, best: {b}}) => [m.pos, {x: Math.max(b.x0, Math.min(c.x, b.x1)), y: Math.max(b.y0, Math.min(c.y, b.y1))}])};
  };
  drawn.marks.forEach(m => m.tag.getElement().firstChild.classList.remove('mini'));
  let res = placeMarks(false);
  if (res.worst >= 20) res = placeMarks(true);  // a full label covers 2+ lines or another label
  if (res.worst >= 100) {  // still colliding (tight cluster): shrink just those labels to ID, color and side
    res.items.filter(o => o.best.s >= 100).forEach(o => o.el.classList.add('mini'));
    res = placeMarks(true);
  }
  // Leaders: gray dotted, so they don't read as part of the course.
  leaderLayer.clearLayers();
  res.leaders.forEach(([ll, p]) => L.polyline([ll, map.containerPointToLatLng(L.point(p.x, p.y))], {color: '#5b6b78', weight: 2, opacity: 0.8, dashArray: '0.1 5', lineCap: 'round', interactive: false}).addTo(leaderLayer));

  drawn.legs.forEach(leg => {
    const el = leg.tag.getElement(), lt = el.firstChild, P = leg.path.map(pt);
    const lens = P.slice(1).map((b, i) => Math.hypot(b.x - P[i].x, b.y - P[i].y)), L = lens.reduce((s, x) => s + x, 0);
    el.style.display = L < 70 ? 'none' : '';
    if (L < 70) return;
    const w = lt.offsetWidth, h = lt.offsetHeight;
    let best;
    [0.5, 0.38, 0.62, 0.28, 0.72].forEach(t => {
      let d = t * L, i = 0;
      while (i < lens.length - 1 && d > lens[i]) d -= lens[i++];
      const a = P[i], b = P[i + 1], f = d / (lens[i] || 1), x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f;
      const ux = (b.x - a.x) / (lens[i] || 1), uy = (b.y - a.y) / (lens[i] || 1);
      [1, -1].forEach(side => {
        const off = (Math.abs(ux) * h + Math.abs(uy) * w) / 2 + 5;  // clear the line whatever its angle
        const cx = x - uy * off * side, cy = y + ux * off * side;
        const bx = {x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2}, s = score(grow(bx, 2), 4) + Math.abs(t - 0.5) * 4;
        if (!best || s < best.s) best = {s, bx};
      });
    });
    if (best.s >= 100) { el.style.display = 'none'; return; }
    const anchor = pt(leg.path[0]);
    lt.style.transform = `translate(${best.bx.x0 - anchor.x}px,${best.bx.y0 - anchor.y}px)`;
    taken.push(best.bx);
  });
  return res.worst < 100;
}
// Lanes: each leg direction is drawn on its own line. Where two lines would run within a few
// pixels of each other, each moves off to its right (the later of two same-way legs further),
// easing back in near the marks so every line still ends at its dot. Arrows on the line show
// which way each one is sailed. Screen space, so redone after every zoom.
const GAP = 11, NEAR_PX = 12, EASE = 24, STEP = 5;
function layLanes(pt) {
  arrowLayer.clearLayers();
  const lanes = drawn.legs.flatMap(l => l.lanes);
  lanes.forEach(n => {  // resample every STEP px, with the local direction
    const P = n.path.map(pt), S = [];
    for (let i = 0; i + 1 < P.length; i++) {
      const dx = P[i + 1].x - P[i].x, dy = P[i + 1].y - P[i].y, len = Math.hypot(dx, dy), k = Math.max(1, Math.ceil(len / STEP));
      for (let j = 0; j < k; j++) S.push({x: P[i].x + dx * j / k, y: P[i].y + dy * j / k, ux: dx / (len || 1), uy: dy / (len || 1)});
    }
    const e = P[P.length - 1], last = S[S.length - 1] || {ux: 0, uy: 0};
    S.push({x: e.x, y: e.y, ux: last.ux, uy: last.uy});
    n.S = S; n.P0 = P;
  });
  const dSeg = (p, a, b) => {
    const vx = b.x - a.x, vy = b.y - a.y, t = Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / (vx * vx + vy * vy || 1)));
    const cx = a.x + vx * t, cy = a.y + vy * t;
    return {d: Math.hypot(p.x - cx, p.y - cy), ux: vx, uy: vy, side: (p.x - cx) * -p.uy + (p.y - cy) * p.ux};  // side > 0: p is right of it
  };
  // Lanes near each other spread out GAP apart, centered on the route, keeping the order they
  // already have across it, so no two swap sides and cross. Which of two lanes is on the right is
  // settled once for the pair (from where they run near each other), not point by point, so it
  // can't flip where they converge on a mark. Lanes on the very same line keep right (two-way
  // traffic), or go by sailing order if headed the same way.
  lanes.forEach(n => {
    n.hits = n.S.map(p => {
      const out = [];
      for (const o of lanes) {
        if (o === n) continue;
        for (let i = 0; i + 1 < o.P0.length; i++) {
          const h = dSeg(p, o.P0[i], o.P0[i + 1]);
          if (h.d < NEAR_PX) { out.push({o, side: h.side, same: h.ux * p.ux + h.uy * p.uy > 0}); break; }
        }
      }
      return out;
    });
    const sum = new Map();
    n.hits.flat().forEach(h => { const t = sum.get(h.o) || {s: 0, k: 0, same: h.same}; t.s += Math.max(-NEAR_PX, Math.min(NEAR_PX, h.side)); t.k++; sum.set(h.o, t); });
    n.right = new Map([...sum].map(([o, t]) => [o, Math.abs(t.s) > 0.5 * t.k ? t.s > 0 : !t.same || o.order < n.order]));
  });
  // Make each pair agree (same way: exactly one is right of the other; opposite ways: each is right
  // of the other in its own direction, or neither), the earlier-sailed lane's view winning.
  lanes.forEach(n => n.right.forEach((r, o) => {
    if (!o.right.has(n) || o.order < n.order) return;
    const same = n.hits.flat().find(h => h.o === o).same;
    o.right.set(n, same ? !r : r);
  }));
  lanes.forEach(n => {
    const raw = n.hits.map(hs => hs.length ? GAP * (hs.filter(h => n.right.get(h.o)).length - hs.length / 2) : 0);  // along this lane's own right
    const W = 4, len = n.S.length;
    const shift = raw => {  // widen then smooth the offsets so lanes part and rejoin gradually
      const wide = raw.map((_, i) => raw.slice(Math.max(0, i - W), i + W + 1).reduce((m, v) => Math.abs(v) > Math.abs(m) ? v : m, 0));  // strongest nearby, either side
      return n.S.map((p, i) => {
        const win = wide.slice(Math.max(0, i - W), i + W + 1), off = win.reduce((a, b) => a + b, 0) / win.length * Math.min(1, i * STEP / EASE, (len - 1 - i) * STEP / EASE);
        return L.point(p.x - p.uy * off, p.y + p.ux * off);  // right of travel (screen y points down)
      });
    };
    // The routed leg is clear of land; a lane moved off it near a shore may not be. Where a lane
    // would cross the coast, keep it on the route line there, and give up on the lane if needed.
    let lls;
    for (let tries = 0; ; tries++) {
      n.P = shift(raw);
      lls = n.P.map(q => map.containerPointToLatLng(q));
      const bad = lls.slice(1).map((b, i) => land.crossesLand(lls[i], b) ? i : -1).filter(i => i >= 0);
      if (!bad.length) break;
      if (tries === 3) { n.P = n.S.map(p => L.point(p.x, p.y)); lls = n.P.map(q => map.containerPointToLatLng(q)); break; }
      bad.forEach(i => { for (let j = Math.max(0, i - 2 * W - 2); j <= Math.min(len - 1, i + 2 * W + 3); j++) raw[j] = 0; });
    }
    n.line.setLatLngs(lls);
    // arrows: one mid-lane, more on long lanes
    const total = (len - 1) * STEP;
    if (total < 60) return;
    const at = total > 320 ? [0.25, 0.5, 0.75] : [0.5];
    at.forEach(f => {
      const i = Math.round(f * (len - 1)), p = n.P[i], q = n.P[Math.min(len - 1, i + 1)], r = n.P[Math.max(0, i - 1)];
      const ang = Math.atan2(q.y - r.y, q.x - r.x) * 180 / Math.PI;
      L.marker(map.containerPointToLatLng(p), {interactive: false, keyboard: false, icon: L.divIcon({className: 'chev', iconSize: [0, 0],
        html: `<svg viewBox="-6 -6 12 12" style="transform:rotate(${ang}deg)"><path d="M-4,-4.5 L4,0 L-4,4.5 L-1.5,0 Z"/></svg>`})}).addTo(arrowLayer);
    });
  });
}
// After zooms and pans (including fitBounds' own animation). If labels still collide once a new
// course is fitted, zoom out a notch, at most twice; never after that, so the user's zoom stands.
map.on('moveend', () => { if (!placeLabels() && drawn && drawn.refit-- > 0) map.zoomOut(0.25); else if (drawn) drawn.refit = 0; });
map.on('dragstart', () => drawn && (drawn.refit = 0));
window.addEventListener('resize', () => setTimeout(placeLabels, 100));

// ---- Play: a boat sails the course in order, leaving a trail, pausing at each mark ----
const playBtn = document.getElementById('play'), playLayer = L.layerGroup().addTo(map);
const PAUSE = 0.6;  // s at each mark
let playing = null;
function stopPlay() {
  if (!playing) return;
  cancelAnimationFrame(playing.raf);
  playLayer.clearLayers();
  summary.querySelectorAll('.now').forEach(e => e.classList.remove('now'));
  playing = null;
  playBtn.textContent = '▶'; playBtn.setAttribute('aria-label', 'Sail the course');
}
function play() {
  if (playing) return stopPlay();
  if (!drawn || !drawn.seq.length) return;
  const Z = 17, P = ll => map.project(ll, Z), U = p => map.unproject(p, Z);  // fixed-zoom pixels: unaffected by pan/zoom while playing
  const legs = drawn.seq.map(({leg, d, to}) => {
    const pts = leg.lanes.find(n => n.d === d).line.getLatLngs().map(P), lens = pts.slice(1).map((b, i) => b.distanceTo(pts[i]));
    return {pts, lens, len: lens.reduce((a, b) => a + b, 0), to};
  });
  const total = legs.reduce((a, l) => a + l.len, 0), speed = total / Math.min(20, Math.max(8, 2.5 * legs.length));  // px/s
  const trail = L.polyline([], {color: '#eb6834', weight: 4, opacity: 0.9, interactive: false}).addTo(playLayer);
  const boat = L.marker(U(legs[0].pts[0]), {interactive: false, keyboard: false, zIndexOffset: 2000, icon: L.divIcon({className: 'boat', iconSize: [0, 0],
    html: '<svg viewBox="-10 -14 20 28"><path class="hull" d="M0,-13 C6,-6 6,6 4,12 L-4,12 C-6,6 -6,-6 0,-13 Z"/><path class="sail" d="M0,-9 L0,8 C5,3 5,-4 0,-9 Z"/></svg>'})}).addTo(playLayer);
  const svg = () => boat.getElement() && boat.getElement().firstChild;
  const at = (l, dist) => {  // point and heading `dist` px along leg l
    let i = 0;
    while (i < l.lens.length - 1 && dist > l.lens[i]) dist -= l.lens[i++];
    const a = l.pts[i], b = l.pts[i + 1], f = Math.min(1, dist / (l.lens[i] || 1));
    return {p: L.point(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f), ang: Math.atan2(b.x - a.x, a.y - b.y) * 180 / Math.PI, i};
  };
  const t0 = performance.now();
  playing = {};
  playBtn.textContent = '■'; playBtn.setAttribute('aria-label', 'Stop');
  const frame = now => {
    let t = (now - t0) / 1000, k = 0;
    while (k < legs.length && t > legs[k].len / speed + PAUSE) t -= legs[k++].len / speed + PAUSE;
    if (k >= legs.length) { playing.raf = requestAnimationFrame(() => setTimeout(stopPlay, 800)); return; }
    const l = legs[k], {p, ang, i} = at(l, Math.min(l.len, t * speed));
    boat.setLatLng(U(p));
    if (svg()) svg().style.transform = `rotate(${ang}deg)`;
    trail.setLatLngs([...legs.slice(0, k).flatMap(m => m.pts), ...l.pts.slice(0, i + 1), p].map(U));
    summary.querySelectorAll('[data-i]').forEach(e => e.classList.toggle('now', +e.dataset.i === l.to));
    playing.raf = requestAnimationFrame(frame);
  };
  playing.raf = requestAnimationFrame(frame);
}
playBtn.onclick = play;

function popup(id, side, order) {
  const em = event.marks[id] || {}, isPlaced = placed(id);
  const el = document.createElement('div');
  const nth = n => n + ({1: 'st', 2: 'nd', 3: 'rd'}[n] || 'th');
  el.innerHTML = markCard(info(id),
    `<div class="cr"><span>Rounding</span><b class="${SIDE[side]}">Leave to ${side === 'P' ? 'port' : 'starboard'}</b> · ${order.map(nth).join(' & ')} mark</div>`
    + (em.approx ? `<div class="cr warn"><span>Position</span>${isPlaced ? 'Placed by you on this device' : 'Approximate'} — drag the dot to move it</div>` : ''))
    + (isPlaced ? '<button type="button" class="btn alt">Reset position</button>' : '');
  const btn = el.querySelector('button');
  if (btn) btn.onclick = () => { store.set(`pos:${event.id}:${id}`, null); map.closePopup(); draw(current.no); };
  return el;
}

// Switch to an event: fill the course list and show its first course.
function useEvent(ev) {
  event = ev;
  store.set('event', ev.id);
  eventSel.value = ev.id;
  const sections = [...new Set(ev.courses.map(c => c.section))];
  select.innerHTML = sections.map(s =>
    `<optgroup label="${s}">${ev.courses.filter(c => c.section === s).map(c => `<option value="${c.no}">Course ${c.no}</option>`).join('')}</optgroup>`).join('');
  select.value = ev.courses[0].no;
  select.dispatchEvent(new Event('change'));  // draws it; conditions.js follows along
}

Promise.all([marksReady, Promise.all(EVENT_URLS.map(u => fetch(u).then(r => r.json()))), land.ready]).then(([byId, evs]) => {
  marksById = byId; events = evs;
  eventSel.innerHTML = '<option value="explore">Conditions</option><optgroup label="Racing">'
    + evs.map(e => `<option value="${e.id}">${e.short}</option>`).join('') + '</optgroup>';
  // Conditions (explore.js) is where the app opens; picking an event switches to its courses.
  eventSel.onchange = () => { if (eventSel.value === 'explore') return explore.show(); explore.hide(); useEvent(evs.find(e => e.id === eventSel.value)); };
  select.onchange = () => draw(select.value);
  bar.hidden = false;  // before drawing: the fit leaves room for the bar
  explore.show();
  race.offerResume();
}).catch(() => showStatus('Could not load courses', 5000));
