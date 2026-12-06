'use strict';
// Conditions map (where the app opens): forecast wind over the Central Bay and Gate, or tidal
// current at the NOAA stations, for one hour of today (of tomorrow once today's sailing hours are over).
// Wind: HRRR 3 km model (GFS beyond its range) via Open-Meteo, one request for every point in
// data/water.json (a ~0.45 nm grid, so narrow water like the Gate gets arrows too).
// Current: NOAA predictions, fetched and cached like Tides & Wind (conditions.js).
const explore = (() => {
  const BOX = L.latLngBounds([37.775, -122.535], [37.93, -122.33]);  // what's covered
  const VIEW = L.latLngBounds([37.795, -122.49], [37.895, -122.37]);  // what opens on screen: the Gate to Treasure Island
  const H0 = 6, H1 = 21;  // slider: 6 AM to 9 PM
  // [NOAA id, name, lat, lon], most useful first: when the map is zoomed out and arrows would
  // overlap, the ones further down the list are left off.
  const STATIONS = [
    ['SFB1203', 'Golden Gate', 37.8201, -122.473], ['SFB1204', 'Cityfront', 37.8143, -122.432], ['PCT0556', 'Harding Rock', 37.8317, -122.4433],
    ['SFB1212', 'Raccoon Strait', 37.8719, -122.442], ['SFB1211', 'Alcatraz N', 37.8351, -122.4201], ['PCT0546', 'Yellow Bluff', 37.8455, -122.4572],
    ['SFB1220', 'Pt Bonita', 37.8011, -122.5184], ['SFB1205', 'Pier 35', 37.8142, -122.407], ['SFB1209', 'Yerba Buena W', 37.81, -122.3831],
    ['PCT0586', 'Angel Island E', 37.8633, -122.4017], ['PCT0626', 'Bluff Pt', 37.8872, -122.413], ['SFB1210', 'Treasure Island NW', 37.8373, -122.3872],
    ['PCT0606', 'Pt Stuart', 37.8612, -122.452], ['PCT0641', 'Pt Chauncey', 37.903, -122.4588], ['SFB1207', 'Bay Bridge', 37.8009, -122.3739],
    ['SFB1202', 'Golden Gate NE', 37.8292, -122.462], ['PCT0561', 'Pt Blunt SW', 37.8455, -122.423], ['PCT0576', 'Pt Blunt E', 37.8528, -122.4122],
    ['PCT0631', 'Southampton Shoal', 37.8825, -122.3958], ['SFB1201', 'Bay Entrance', 37.8106, -122.502], ['PCT0286', 'Fort Point', 37.8117, -122.4663],
    ['PCT0291', 'Alcatraz W', 37.8278, -122.4303], ['PCT0231', 'Pt Bonita NE', 37.8208, -122.5162], ['PCT0346', 'Treasure Island N', 37.8405, -122.3683],
    ['PCT0321', 'Treasure Island W', 37.8217, -122.3917], ['SFB1217', 'Rincon Pt', 37.7903, -122.3734]];
  // Wind speed (kt) → color, light to strong.
  const RAMP = [[0, '#b9dcf2'], [5, '#62b6d9'], [9, '#4cbf8a'], [13, '#a8d435'], [17, '#f4c62b'], [22, '#f2842c'], [27, '#d9374a'], [34, '#9b2a8f']];
  const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const rgb = s => {
    let i = 0;
    while (i < RAMP.length - 2 && s > RAMP[i + 1][0]) i++;
    const [s0, c0] = RAMP[i], [s1, c1] = RAMP[i + 1], f = Math.max(0, Math.min(1, (s - s0) / (s1 - s0))), a = hex(c0), b = hex(c1);
    return a.map((v, k) => Math.round(v + (b[k] - v) * f));
  };
  const color = s => `rgb(${rgb(s)})`;

  const dock = document.getElementById('dock'), xbar = document.getElementById('xbar'), slider = document.getElementById('xhour');
  const timeEl = document.getElementById('xtime'), legend = document.getElementById('xlegend'), modeEl = document.getElementById('xmode');
  const arrows = L.layerGroup();
  map.createPane('wash').style.zIndex = 350;  // above the chart, below course lines and markers
  const wash = L.DomUtil.create('canvas', 'xwash', map.getPane('wash'));
  let on = false, layersOn = {wind: true, current: false, ...store.get('xshow')}, day, hour, water, wind, windTried = false, cur = new Map(), curTried = 0, hidMarks = [];

  const waterReady = fetch('data/water.json').then(r => r.json()).then(w => water = w).catch(() => showStatus('Could not load the conditions map', 5000));
  const h12 = h => new Date(2000, 0, 1, h).toLocaleTimeString([], {hour: 'numeric'});
  const dayName = () => day.toDateString() === new Date().toDateString() ? 'Today' : day.toLocaleDateString([], {weekday: 'short'});

  // ---- data ----
  async function loadWind() {
    const d = conditions.ymd(day), date = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`, P = water.points;
    const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + P.map(p => p[0]).join(',') + '&longitude=' + P.map(p => p[1]).join(',')
      + `&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m&wind_speed_unit=kn&timezone=America%2FLos_Angeles&start_date=${date}&end_date=${date}&models=gfs_seamless`;  // just the day shown
    // Keep just this day's 24 hours per point: {s: speed, d: direction from, g: gust}.
    const pick = res => [].concat(res).map(r => {
      const i = r.hourly.time.findIndex(t => t.startsWith(date)), cut = a => i < 0 ? [] : a.slice(i, i + 24).map(v => v == null ? null : Math.round(v));
      return {s: cut(r.hourly.wind_speed_10m), d: cut(r.hourly.wind_direction_10m), g: cut(r.hourly.wind_gusts_10m)};
    });
    wind = await conditions.cached(url, `omwind2:${d}`, 30 * 60e3, pick);  // 2: the finer grid
    windTried = true;
    if (on) render();
  }
  function loadCurrents() {
    const d = conditions.ymd(day);
    curTried = 0;
    STATIONS.forEach(([id]) => conditions.currentAt(id, d).then(c => {
      curTried++;
      const cp = c.res[0] && c.res[0].data.current_predictions, p = cp && cp.cp[0];
      if (p) cur.set(id, {pts: c.pts, flood: p.meanFloodDir, ebb: p.meanEbbDir});
      if (on && layersOn.current) render();
    }));
  }
  // Wind at point i for the slider hour, or null.
  const windAt = i => { const w = wind && wind.data[i]; return w && w.s[hour] != null ? {s: w.s[hour], d: w.d[hour], g: w.g[hour]} : null; };
  // Current at a station for the slider hour (+ flood, - ebb), or null.
  const curAt = id => {
    const c = cur.get(id), p = c && c.pts;
    if (!p) return null;
    for (let i = 0; i + 1 < p.length; i++) if (p[i].h <= hour && hour <= p[i + 1].h) return p[i].v + (p[i + 1].v - p[i].v) * (hour - p[i].h) / (p[i + 1].h - p[i].h);
    return null;
  };

  // ---- drawing ----
  // An arrow that would come closer than this (px, plus the other's reach) to one already drawn is
  // left off, so arrows and labels never collide. A current arrow reaches further (its tag, and a fast one is drawn longer).
  const GAP = 19;
  // An arrow's number sits beside it, square to the shaft (toward the bottom or right), far enough
  // out that the two can't touch whichever way the arrow points. half: the arrow's half-width;
  // w, h: the number's size. Returns the offset and how far the pair reaches from the point.
  const beside = (deg, half, w, h) => {
    const r = deg * Math.PI / 180;
    let px = Math.cos(r), py = Math.sin(r);  // square to the arrow, in screen x/y
    if (py < -1e-6 || (Math.abs(py) <= 1e-6 && px < 0)) { px = -px; py = -py; }
    const R = half + 3 + Math.abs(px) * w / 2 + Math.abs(py) * h / 2;
    return {x: px * R, y: py * R, reach: R + Math.max(w, h) / 2};
  };
  function render() {
    arrows.clearLayers();
    const shown = [], room = (ll, r = GAP) => { const q = map.latLngToContainerPoint(ll); if (shown.some(p => p.q.distanceTo(q) < p.r + r)) return false; shown.push({q, r}); return true; };
    timeEl.textContent = `${dayName()} ${h12(hour)}`;
    modeEl.querySelectorAll('button').forEach(b => { const v = layersOn[b.dataset.m]; b.classList.toggle('alt', !v); b.setAttribute('aria-pressed', v); });
    // Current first: there are few stations and each is one spot; a wind arrow that would crowd one
    // is left off (the wash still shows the wind there).
    if (layersOn.current) STATIONS.forEach(([id, , lat, lon]) => {
      const v = curAt(id), c = cur.get(id), sp = Math.abs(v), k = 0.75 + Math.min(sp, 4) / 4;  // longer arrow, faster water
      if (v == null) return;
      const t = sp < 0.1 ? 'slack' : sp.toFixed(1), dir = v > 0 ? c.flood : c.ebb, at = beside(dir, 6 * k, t.length * 6.6 + 8, 15);
      if (!room([lat, lon], Math.max(13 * k, at.reach))) return;
      const shape = sp < 0.1 ? '<circle r="4"/>' : '<path d="M0,-12 L6,-2 L2,-2 L2,11 L-2,11 L-2,-2 L-6,-2 Z"/>';
      L.marker([lat, lon], {interactive: false, keyboard: false, zIndexOffset: 500, icon: L.divIcon({className: 'xc', iconSize: [0, 0],
        html: `<svg viewBox="-13 -13 26 26" style="transform:rotate(${dir}deg) scale(${k})">${shape}</svg><b style="left:${at.x.toFixed(1)}px;top:${at.y.toFixed(1)}px">${t}</b>`})}).addTo(arrows);
    });
    if (layersOn.wind && water && wind) water.points.forEach((p, i) => {
      const w = windAt(i);
      if (!w) return;
      const dir = (w.d + 180) % 360, at = beside(dir, 7, String(w.s).length * 7.5 + 2, 15);
      if (!room(p, Math.max(12, at.reach))) return;
      const shape = w.s < 1 ? '<circle r="4"/>' : '<path d="M0,-10 L6.5,7 L0,3.5 L-6.5,7 Z"/>';
      L.marker(p, {interactive: false, keyboard: false, icon: L.divIcon({className: 'xw', iconSize: [0, 0],
        html: `<svg viewBox="-12 -12 24 24" style="transform:rotate(${dir}deg);fill:${color(w.s)}">${shape}</svg><b style="left:${at.x.toFixed(1)}px;top:${at.y.toFixed(1)}px">${w.s}</b>`})}).addTo(arrows);
    });
    const age = wind && (wind.stale ? `Offline — forecast from ${ago(wind.t)}` : `Updated ${ago(wind.t)}`);
    legend.innerHTML = (layersOn.wind ? `<div class="xscale" style="background:linear-gradient(to right,${RAMP.map(([s, c]) => `${c} ${s / 34 * 100}%`).join(',')})"></div>`
        + `<div class="xticks">${[0, 10, 20, 30].map(s => `<span style="left:${s / 34 * 100}%">${s}</span>`).join('')}<span class="u">kt</span></div>`
        + `<div class="xnote"><span class="kw"></span>Wind, kt · ${wind ? `HRRR model · ${age}` : !water ? '' : windTried ? 'unavailable: no connection, and none saved on this phone yet' : 'loading…'}</div>` : '')
      + (layersOn.current ? `<div class="xnote"><span class="kc">1.2</span>Current, kt · NOAA${curTried < STATIONS.length ? ` · loading ${STATIONS.length - curTried} more…` : cur.size < STATIONS.length ? ` · ${STATIONS.length - cur.size} stations unavailable (no connection?)` : ''}</div>` : '')
      + (!layersOn.wind && !layersOn.current ? '<div class="xnote">Turn on Wind or Current to see the forecast</div>' : '');
    drawWash();
  }
  const ago = t => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };

  // Soft color wash of wind speed, drawn low-res (inverse-distance blend of the points), clipped to the water.
  function drawWash() {
    const size = map.getSize(), dpr = window.devicePixelRatio || 1, ctx = wash.getContext('2d');
    wash.width = size.x * dpr; wash.height = size.y * dpr; wash.style.width = size.x + 'px'; wash.style.height = size.y + 'px';
    L.DomUtil.setPosition(wash, map.containerPointToLayerPoint([0, 0]));
    wash.style.opacity = 1;
    if (!on || !layersOn.wind || !wind || !water) return;
    const P = water.points.map((p, i) => ({q: map.latLngToContainerPoint(p), w: windAt(i)})).filter(p => p.w);
    if (!P.length) return;
    const S = 8, w = Math.ceil(size.x / S) + 1, h = Math.ceil(size.y / S) + 1, off = document.createElement('canvas');
    off.width = w; off.height = h;
    const o = off.getContext('2d'), img = o.createImageData(w, h);
    // Fade out toward the edges of the covered box instead of stopping in a straight line.
    const nw = map.latLngToContainerPoint(BOX.getNorthWest()), se = map.latLngToContainerPoint(BOX.getSouthEast()), FADE = 50;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let sw = 0, sv = 0;
      for (const p of P) { const dx = p.q.x - x * S, dy = p.q.y - y * S, k = 1 / (dx * dx + dy * dy + 1); sw += k; sv += k * p.w.s; }
      const edge = Math.min(x * S - nw.x, se.x - x * S, y * S - nw.y, se.y - y * S) / FADE;
      const c = rgb(sv / sw), j = (y * w + x) * 4;
      img.data[j] = c[0]; img.data[j + 1] = c[1]; img.data[j + 2] = c[2]; img.data[j + 3] = 255 * Math.max(0, Math.min(1, edge));
    }
    o.putImageData(img, 0, 0);
    ctx.scale(dpr, dpr);
    ctx.beginPath();
    for (const poly of water.water) for (const ring of poly) ring.forEach((ll, i) => { const q = map.latLngToContainerPoint(ll); i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y); });
    ctx.clip('evenodd');
    ctx.globalAlpha = layersOn.current ? 0.4 : 0.55;  // lighter under the current arrows
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(off, 0, 0, w * S, h * S);
  }
  map.on('zoomstart', () => wash.style.opacity = 0);
  map.on('zoomend', () => on && render());
  map.on('moveend', () => on && drawWash());
  window.addEventListener('resize', () => on && setTimeout(drawWash, 100));

  // Tap anywhere: wind and gusts there (blend of the nearest points) and the nearest current station.
  map.on('click', e => {
    if (!on) return;
    const here = e.latlng, rows = [];
    const near = water ? water.points.map((p, i) => ({d: nm(here, L.latLng(p)), w: windAt(i)})).filter(p => p.w && p.d < 1.5).sort((a, b) => a.d - b.d).slice(0, 4) : [];
    if (near.length) {
      let sw = 0, s = 0, g = 0, u = 0, v = 0;
      near.forEach(({d, w}) => { const k = 1 / (d * d + 0.01), r = w.d * Math.PI / 180; sw += k; s += k * w.s; g += k * w.g; u += k * Math.sin(r); v += k * Math.cos(r); });
      const from = (Math.atan2(u, v) * 180 / Math.PI + 360) % 360;
      rows.push(`<div class="cr"><span>Wind</span><b>${Math.round(s / sw)} kt</b> from ${conditions.compass(from)}</div>`,
        `<div class="cr"><span>Gusts</span>${Math.round(g / sw)} kt</div>`);
    } else rows.push(`<div class="cr"><span>Wind</span>${wind ? 'No forecast here' : 'Loading…'}</div>`);
    const st = STATIONS.map(([id, name, lat, lon]) => ({id, name, d: nm(here, L.latLng(lat, lon))})).sort((a, b) => a.d - b.d)[0];
    const v = st.d < 1.5 ? curAt(st.id) : null, c = cur.get(st.id);
    rows.push(`<div class="cr"><span>Current</span>${v == null ? (st.d < 1.5 ? 'Loading…' : 'No station nearby')
      : Math.abs(v) < 0.1 ? 'Slack' : `<b>${v > 0 ? 'Flood' : 'Ebb'} ${Math.abs(v).toFixed(1)} kt</b> toward ${conditions.compass(v > 0 ? c.flood : c.ebb)}`}</div>`
      + (v == null ? '' : `<div class="cd">At ${st.name}, ${st.d.toFixed(1)} nm away</div>`));
    L.popup({maxWidth: 260}).setLatLng(here).setContent(`<div class="card"><div class="ct">${dayName()} ${h12(hour)}</div>${rows.join('')}</div>`).openOn(map);
  });

  // ---- mode ----
  slider.oninput = () => { hour = +slider.value; map.closePopup(); render(); };
  modeEl.onclick = e => { const b = e.target.closest('button'); if (b) { layersOn[b.dataset.m] = !layersOn[b.dataset.m]; store.set('xshow', layersOn); render(); } };

  async function show() {
    if (on) return;
    on = true;
    document.body.classList.add('explore');
    eventSel.value = 'explore';
    if (event) draw('', false);  // courses.js: clear the course, keep it remembered
    document.getElementById('cond').hidden = true;
    hidMarks = [groups.yra, groups.other].filter(g => map.hasLayer(g)); hidMarks.forEach(g => map.removeLayer(g));  // Layers can bring them back
    xbar.hidden = false;
    const now = new Date();
    day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (now.getHours() >= H1 ? 1 : 0));
    hour = day.getDate() === now.getDate() ? Math.max(H0, Math.min(H1, now.getHours() + (now.getMinutes() >= 30))) : 12;
    slider.min = H0; slider.max = H1; slider.value = hour;
    arrows.addTo(map);
    map.fitBounds(VIEW, {paddingBottomRight: [0, dock.offsetHeight + 10], animate: false});
    render();
    await waterReady;
    if (!on) return;
    conditions.prune();
    loadWind(); loadCurrents();
    render();
  }
  function hide() {
    if (!on) return;
    on = false;
    document.body.classList.remove('explore');
    xbar.hidden = true;
    map.closePopup();
    map.removeLayer(arrows);
    drawWash();  // clears it
    hidMarks.forEach(g => map.addLayer(g)); hidMarks = [];
  }
  return {show, hide, get on() { return on; }};
})();
