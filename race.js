'use strict';
// Race mode: GPS position, course and speed over ground, and the magnetic bearing and distance to
// the next mark of the course on screen, with how far to turn to point at it. The next mark moves
// on by itself within ARRIVE of a mark; ◀ ▶ override. The screen is kept awake (a web app gets no
// GPS while the phone is locked), and the track is saved on the device so a reload can resume it.
const race = (() => {
  const VAR = 12.8;        // magnetic variation, ° east (San Francisco Bay, 2026)
  const ARRIVE = 50;       // m: this close to a mark counts as there
  const MIN_KT = 1;        // below this, course over ground is mostly noise
  const KT = 1.943844;     // per m/s
  const panel = document.getElementById('race'), btn = document.getElementById('racebtn');
  const layer = L.layerGroup().addTo(map);
  let on = null;           // {event, course, idx, t0, track: [[s, lat, lon]], fixes, cog, sog, follow, lock}

  const pad = n => String(n).padStart(2, '0');
  const deg = d => `${pad(Math.round(((d % 360) + 360) % 360) || 360).padStart(3, '0')}°`;
  const mag = t => t - VAR;
  const meters = (a, b) => nm(a, b) * 1852;
  const bearing = (a, b) => (Math.atan2((b.lng - a.lng) * Math.cos(a.lat * Math.PI / 180), b.lat - a.lat) * 180 / Math.PI + 360) % 360;
  const clock = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`; };

  // The marks to sail to, in order, then the finish.
  const targets = () => [...current.marks.map(t => { const [id, side] = t.split('-'); return {id, side, pos: markPos(id), island: !!(event.marks[id] || {}).island}; }).filter(t => t.pos),
    {id: 'Finish', pos: L.latLng(event.finish.lat, event.finish.lon)}];

  // ---- GPS ----
  function fix(p) {
    if (!on || p.coords.accuracy > 60) return;  // a wild fix is worse than none
    const here = L.latLng(p.coords.latitude, p.coords.longitude), t = p.timestamp || Date.now();
    on.acc = p.coords.accuracy;
    on.fixes.push({here, t});
    while (on.fixes.length > 2 && t - on.fixes[1].t > 15000) on.fixes.shift();
    // Course and speed over ground over the last few seconds: steadier than fix-to-fix.
    const old = on.fixes.find(f => t - f.t <= 8000 && t - f.t >= 3000 && meters(f.here, here) > 6);
    const sog = p.coords.speed != null && p.coords.speed >= 0 ? p.coords.speed * KT : old ? meters(old.here, here) / 1852 / ((t - old.t) / 3600e3) : null;
    const cog = p.coords.heading != null && !isNaN(p.coords.heading) && sog > MIN_KT ? p.coords.heading : old ? bearing(old.here, here) : null;
    on.sog = sog;
    if (cog != null && sog >= MIN_KT) {  // smooth on the circle
      const r = cog * Math.PI / 180, k = 0.5;
      on.cv = on.cv ? [on.cv[0] * (1 - k) + Math.sin(r) * k, on.cv[1] * (1 - k) + Math.cos(r) * k] : [Math.sin(r), Math.cos(r)];
      on.cog = (Math.atan2(on.cv[0], on.cv[1]) * 180 / Math.PI + 360) % 360;
    } else { on.cog = null; on.cv = null; }
    on.here = here;
    const last = on.track[on.track.length - 1];
    if (!last || (t / 1000 - on.t0) - last[0] >= 5 || meters(L.latLng(last[1], last[2]), here) > 15)
      on.track.push([Math.round(t / 1000 - on.t0), +here.lat.toFixed(5), +here.lng.toFixed(5)]);
    // Arrived: move on to the next mark (not an island: you go round it, not to it).
    const T = targets(), tg = T[on.idx];
    if (tg && !tg.island && on.idx < T.length - 1 && meters(here, tg.pos) < ARRIVE) {
      on.idx++;
      showStatus(`At ${tg.id} · next: ${T[on.idx].id}`, 4000);
      if (navigator.vibrate) navigator.vibrate(200);
      on.follow = true;
    }
    if (tg && tg.id === 'Finish' && !on.done && meters(here, tg.pos) < ARRIVE) on.done = Date.now();
    save();
    show();
  }
  const fail = e => { on && (on.err = e.code === 1 ? 'Location is off for this site: allow it in Settings › Safari' : 'Waiting for GPS…'); show(); };

  // ---- screen ----
  function show() {
    if (!on) return;
    const T = targets(), tg = T[Math.min(on.idx, T.length - 1)], here = on.here;
    const brg = here && bearing(here, tg.pos), dist = here && meters(here, tg.pos);
    const diff = brg != null && on.cog != null ? ((brg - on.cog + 540) % 360) - 180 : null;
    const vmg = diff != null ? on.sog * Math.cos(diff * Math.PI / 180) : null;
    const w = conditions.span(), start = w && (() => { const [H, M] = w.start.split(':'), d = new Date(); d.setHours(+H, +M, 0, 0); return d; })();
    const tl = on.done ? `Finished in ${clock((on.done - start) / 1000)}` : !start ? '' : Date.now() < start ? `Start in ${clock((start - Date.now()) / 1000)}` : `Racing ${clock((Date.now() - start) / 1000)}`;
    const side = tg.side ? `<span class="side ${tg.side === 'P' ? 'port' : 'stbd'}">${tg.side === 'P' ? 'PORT' : 'STBD'}</span>` : '';
    const nick = tg.id === 'Finish' ? '' : info(tg.id).nick || info(tg.id).place || '';
    panel.querySelector('.rto').innerHTML = `<small>${on.idx + 1} of ${T.length}</small><b>${tg.id === 'Finish' ? 'Finish' : `To ${tg.id}`}</b> ${nick ? `<span>${nick}</span>` : ''} ${side}`;
    panel.querySelector('.rbrg').textContent = brg == null ? '---°' : deg(mag(brg));
    panel.querySelector('.rdist').innerHTML = dist == null ? '--' : dist < 185 ? `${Math.round(dist)}<i>m</i>` : `${(dist / 1852).toFixed(2)}<i>nm</i>`;
    const st = panel.querySelector('.rsteer');
    st.className = 'rsteer' + (diff == null ? ' idle' : Math.abs(diff) <= 5 ? ' ok' : Math.abs(diff) > 20 ? ' far' : '');
    st.innerHTML = !here ? (on.err || 'Waiting for GPS…') : diff == null ? `Moving too slowly for a course reading (under ${MIN_KT} kt)`
      : Math.abs(diff) <= 5 ? 'On course ✓' : diff > 0 ? `Steer <b>${Math.round(diff)}°</b> right ▶` : `◀ Steer <b>${Math.round(-diff)}°</b> left`;
    if (tg.island && here) st.innerHTML += ' · round the island, then ▶';
    panel.querySelector('.rstats').innerHTML = [
      `COG <b>${on.cog == null ? '---°' : deg(mag(on.cog))}</b>`, `SOG <b>${on.sog == null ? '--' : on.sog.toFixed(1)}</b> kt`,
      `VMG <b>${vmg == null ? '--' : vmg.toFixed(1)}</b> kt`, `ETA <b>${vmg > 0.3 ? clock(dist / 1852 / vmg * 3600) : '--'}</b>`].map(s => `<span>${s}</span>`).join('');
    panel.querySelector('.rtime').textContent = tl;
    panel.querySelector('.rgps').textContent = (on.acc != null ? `GPS ±${Math.round(on.acc)} m` : '') + (on.lock ? '' : ' · screen may lock: set Auto-Lock to Never');
    panel.querySelector('[data-a=center]').hidden = on.follow;

    // map: trail, boat, line to the mark, the arrival ring
    layer.clearLayers();
    L.polyline(on.track.map(p => [p[1], p[2]]), {color: '#eb6834', weight: 3, opacity: 0.8, interactive: false}).addTo(layer);
    if (!tg.island) L.circle(tg.pos, {radius: ARRIVE, color: '#eb6834', weight: 2, fill: false, dashArray: '4 4', interactive: false}).addTo(layer);
    if (here) {
      L.polyline([here, tg.pos], {color: '#eb6834', weight: 2.5, dashArray: '8 6', interactive: false}).addTo(layer);
      const boat = L.marker(here, {interactive: false, keyboard: false, zIndexOffset: 2000, icon: L.divIcon({className: 'boat', iconSize: [0, 0],
        html: `<svg viewBox="-10 -14 20 28" style="transform:rotate(${on.cog || 0}deg)"><path class="hull" d="M0,-13 C6,-6 6,6 4,12 L-4,12 C-6,6 -6,-6 0,-13 Z"/><path class="sail" d="M0,-9 L0,8 C5,3 5,-4 0,-9 Z"/></svg>`})});
      boat.addTo(layer);
      if (on.follow) {  // keep the boat and the mark both in view, clear of the panel
        const pad = {paddingTopLeft: [40, 60], paddingBottomRight: [40, dock.offsetHeight + 30]};
        const inner = L.latLngBounds(map.containerPointToLatLng([40, 60]), map.containerPointToLatLng([map.getSize().x - 40, map.getSize().y - dock.offsetHeight - 30]));
        if (!inner.contains(here) || !inner.contains(tg.pos) || map.getZoom() < 12) map.fitBounds(L.latLngBounds([here, tg.pos]), {...pad, maxZoom: 16});
      }
    }
  }

  // ---- keeping state ----
  const save = () => store.set('race', {event: on.event, course: on.course, idx: on.idx, t0: on.t0, track: on.track, done: on.done || null});
  async function wake() {
    try { on.lock = await navigator.wakeLock.request('screen'); on.lock.addEventListener('release', () => { if (on) { on.lock = null; show(); } }); } catch { on && (on.lock = null); }
    show();
  }
  document.addEventListener('visibilitychange', () => on && document.visibilityState === 'visible' && !on.lock && wake());
  map.on('dragstart', () => { if (on) { on.follow = false; show(); } });

  function start(saved) {
    if (on || !current) return;
    stopPlay();
    on = {event: event.id, course: current.no, idx: saved ? saved.idx : 0, t0: saved ? saved.t0 : Math.round(Date.now() / 1000),
      track: saved ? saved.track : [], done: saved && saved.done, fixes: [], follow: true, lock: null};
    document.body.classList.add('racing');
    document.getElementById('cond').hidden = true; showLayers(false);
    panel.innerHTML = `<div class="rtop"><button type="button" class="btn alt icon" data-a="prev" aria-label="Previous mark">◀</button><div class="rto"></div>`
      + `<button type="button" class="btn alt icon" data-a="next" aria-label="Next mark">▶</button></div>`
      + '<div class="rbig"><div><b class="rbrg"></b><small>To the mark (magnetic)</small></div><div><b class="rdist"></b><small>Distance</small></div></div>'
      + '<div class="rsteer"></div><div class="rstats"></div>'
      + '<div class="rfoot"><div><div class="rtime"></div><div class="rgps"></div></div><button type="button" class="btn alt" data-a="center">Center</button><button type="button" class="btn" data-a="stop">Stop</button></div>';
    panel.hidden = false;
    on.watch = navigator.geolocation.watchPosition(fix, fail, {enableHighAccuracy: true, maximumAge: 0, timeout: 20000});
    on.tick = setInterval(show, 1000);  // clocks keep moving between fixes
    wake();
    save();
    placeLabels();
  }
  function stop() {
    if (!on || !confirm('Stop race mode? Your track is kept.')) return;
    navigator.geolocation.clearWatch(on.watch);
    clearInterval(on.tick);
    if (on.lock) on.lock.release();
    const done = {event: on.event, course: on.course, t0: on.t0, track: on.track};
    on = null;
    store.set('race', null);
    if (done.track.length > 1) store.set('lastTrack', done);
    panel.hidden = true;
    document.body.classList.remove('racing');
    layer.clearLayers();
    if (done.track.length > 1) L.polyline(done.track.map(p => [p[1], p[2]]), {color: '#eb6834', weight: 3, opacity: 0.6, interactive: false}).addTo(layer);
    sync();
    placeLabels();
  }

  // GPX of the last race, for any track or sailing app.
  function gpx() {
    const r = store.get('lastTrack');
    if (!r) return;
    const iso = s => new Date((r.t0 + s) * 1000).toISOString();
    const body = r.track.map(([s, lat, lon]) => `<trkpt lat="${lat}" lon="${lon}"><time>${iso(s)}</time></trkpt>`).join('\n');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="BayRace" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${r.event} course ${r.course}</name><trkseg>\n${body}\n</trkseg></trk></gpx>`;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([xml], {type: 'application/gpx+xml'}));
    a.download = `bayrace-${r.event}-c${r.course}-${iso(0).slice(0, 10)}.gpx`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  panel.addEventListener('click', e => {
    const a = e.target.closest('[data-a]');
    if (!a || !on) return;
    const n = targets().length;
    if (a.dataset.a === 'prev') on.idx = Math.max(0, on.idx - 1);
    if (a.dataset.a === 'next') on.idx = Math.min(n - 1, on.idx + 1);
    if (a.dataset.a === 'center') on.follow = true;
    if (a.dataset.a === 'stop') return stop();
    if (a.dataset.a !== 'center') { on.follow = true; save(); }
    show();
  });
  btn.onclick = () => start();

  // The Race button shows with a course; the saved track of the last race is offered as GPX.
  const gpxBtn = document.getElementById('gpxbtn');
  function sync() {
    btn.hidden = !current;
    const last = store.get('lastTrack');
    gpxBtn.hidden = !(current && last && last.event === event.id && last.course === current.no);
  }
  gpxBtn.onclick = gpx;
  select.addEventListener('change', () => setTimeout(() => { if (!on) layer.clearLayers(); sync(); }));

  // A race cut short (the page reloaded, iOS dropped the app) can carry on where it was.
  function offerResume() {
    const r = store.get('race');
    if (!r || Date.now() / 1000 - r.t0 > 8 * 3600) return store.set('race', null);
    const ev = events.find(e => e.id === r.event);
    if (!ev || !ev.courses.some(c => c.no === r.course)) return;
    const box = document.getElementById('resume');
    box.innerHTML = `<span>Race on ${ev.short} course ${r.course} was cut off</span><button type="button" class="btn">Resume</button><button type="button" class="btn alt icon" aria-label="Discard">×</button>`;
    box.hidden = false;
    box.querySelector('.btn:not(.icon)').onclick = () => {
      box.hidden = true;
      eventSel.value = r.event; eventSel.dispatchEvent(new Event('change'));
      select.value = r.course; select.dispatchEvent(new Event('change'));
      start(r);
    };
    box.querySelector('.icon').onclick = () => { box.hidden = true; if (r.track.length > 1) store.set('lastTrack', r); store.set('race', null); };
  }
  return {offerResume, fix, get on() { return on; }};
})();
