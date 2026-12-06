'use strict';
// Race mode: GPS position, course and speed over ground, and the magnetic bearing and distance to
// the next mark of the course on screen, with how far to turn to point at it. The next mark moves
// on by itself within ARRIVE of a mark; ◀ ▶ override. The screen is kept awake (a web app gets no
// GPS while the phone is locked), and the track is saved on the device so a reload can resume it.
// Before the start: a race watch (5 or 3 min, Sync to the minute) or a countdown to a set time, and
// pinging the two ends of the line for distance to it, time to burn and the favored end.
// ▾ shrinks the panel to one line so the rest of the app (Tides & Wind, Layers) can be used meanwhile.
const race = (() => {
  const VAR = 12.8;        // magnetic variation, ° east (San Francisco Bay, 2026)
  const ARRIVE = 50;       // m: this close to a mark counts as there
  const MIN_KT = 1;        // below this, course over ground is mostly noise
  const KT = 1.943844;     // per m/s
  const panel = document.getElementById('race'), btn = document.getElementById('racebtn');
  const layer = L.layerGroup().addTo(map);
  // {event, course, idx, t0, track: [[s, lat, lon]], line: {boat, pin}, startAt, min, fixes, cog, sog, follow, lock}
  let on = null;

  const pad = n => String(n).padStart(2, '0');
  const deg = d => `${pad(Math.round(((d % 360) + 360) % 360) || 360).padStart(3, '0')}°`;
  const mag = t => t - VAR;
  const meters = (a, b) => nm(a, b) * 1852;
  const bearing = (a, b) => (Math.atan2((b.lng - a.lng) * Math.cos(a.lat * Math.PI / 180), b.lat - a.lat) * 180 / Math.PI + 360) % 360;
  const clock = s => { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`; };
  const len = m => m < 185 ? `${Math.round(m)}<i>m</i>` : `${(m / 1852).toFixed(2)}<i>nm</i>`;
  const plain = h => h.replace(/<i>/g, ' ').replace(/<[^>]+>/g, '');

  // The marks to sail to, in order, then the finish.
  // The finish is the middle of today's line once it's set (courses.js; same line as the start in these SIs).
  const targets = () => [...current.marks.map(t => { const [id, side] = t.split('-'); return {id, side, pos: markPos(id), island: !!(event.marks[id] || {}).island}; }).filter(t => t.pos),
    {id: 'Finish', pos: finishPos()}];
  const endName = () => todaysLine().deck ? 'Deck' : 'Boat';
  // Did the boat cross the pinged line between two positions?
  const crossed = (a, b) => {
    const ln = todaysLine();
    if (!ln || !ln.boat || !ln.pin) return false;
    const k = Math.cos(a.lat * Math.PI / 180), P = q => ({x: (q.lng !== undefined ? q.lng : q[1]) * k, y: q.lat !== undefined ? q.lat : q[0]});
    const A = P(a), B = P(b), C = P(ln.boat), D = P(ln.pin), x = (o, p, q) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
    return (x(C, D, A) > 0) !== (x(C, D, B) > 0) && (x(A, B, C) > 0) !== (x(A, B, D) > 0);
  };
  // The gun: only once you set a timer (a race watch, or a countdown to a time you pick).
  const startTime = () => on.startAt || null;

  // ---- GPS ----
  function fix(p) {
    if (!on) return;
    on.acc = p.coords.accuracy; on.err = null;  // any fix: location is allowed
    if (p.coords.accuracy > 60) return show();  // a wild fix is worse than none
    const here = L.latLng(p.coords.latitude, p.coords.longitude), t = p.timestamp || Date.now();
    on.lastFix = Date.now();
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
    const prev = on.here;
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
    if (tg && tg.id === 'Finish' && !on.done && (meters(here, tg.pos) < ARRIVE || (prev && crossed(prev, here)))) {
      on.done = Date.now();
      showStatus('Finished!', 5000);
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
    }
    save();
    show();
  }
  const fail = e => { on && (on.err = e.code === 1 ? 'Location is blocked: allow it in Settings › Privacy & Security › Location Services › Safari Websites' : null); show(); };
  const waiting = () => on.err || (on.acc > 60 ? `Weak GPS signal (±${Math.round(on.acc)} m): waiting for a better fix…` : 'Waiting for GPS…');

  // ---- the start line ----
  // Flat x/y in meters from the boat end; the course side is the side the first mark is on.
  function lineInfo() {
    const ln = todaysLine();
    if (!ln.boat || !ln.pin) return null;
    const B = L.latLng(ln.boat), P = L.latLng(ln.pin), k = Math.cos(B.lat * Math.PI / 180);
    const xy = p => ({x: (p.lng - B.lng) * 111320 * k, y: (p.lat - B.lat) * 110540});
    const p = xy(P), L0 = Math.hypot(p.x, p.y);
    if (L0 < 10) return null;
    const u = {x: p.x / L0, y: p.y / L0}, f = xy(targets()[0].pos);
    let n = {x: -u.y, y: u.x};
    if (f.x * n.x + f.y * n.y < 0) n = {x: -n.x, y: -n.y};
    const out = {B, P, length: L0, brg: bearing(B, P)};
    if (on.here) {
      const h = xy(on.here), along = h.x * u.x + h.y * u.y, d = h.x * n.x + h.y * n.y;
      const beyond = along < 0 ? -along : along > L0 ? along - L0 : 0;
      out.over = d > 0;  // on the course side
      out.dist = Math.hypot(d, beyond);
      out.toLine = on.sog >= MIN_KT ? out.dist / (on.sog / KT) : null;  // s, straight at the line at this speed
    }
    // Favored end (forecast wind for the start hour): the one further upwind, or further downwind
    // when the first mark is downwind; by how far.
    if (on.wind != null && on.windKt >= 3) {  // lighter than that, the forecast direction means little
      const r = on.wind * Math.PI / 180, w = {x: Math.sin(r), y: Math.cos(r)}, upStart = w.x * n.x + w.y * n.y > 0;
      const up = (p.x * w.x + p.y * w.y) * (upStart ? 1 : -1);
      out.fav = Math.abs(up) < 3 ? 'Square line' : `${up > 0 ? 'Pin' : endName()} end favored by ${Math.round(Math.abs(up))} m`;
    }
    return out;
  }
  async function loadWind() {
    const s = startTime(), ln = todaysLine();
    if (!s || !ln.boat) return;
    const d = new Date(s), at = L.latLng(ln.boat), day = conditions.ymd(d);
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${at.lat.toFixed(3)}&longitude=${at.lng.toFixed(3)}&hourly=wind_direction_10m,wind_speed_10m&wind_speed_unit=kn&timezone=America%2FLos_Angeles&forecast_days=2&models=gfs_seamless`;
    const date = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}`;
    const r = await conditions.cached(url, `omline:${day}`, 30 * 60e3, res => {
      const i = res.hourly.time.findIndex(t => t.startsWith(date));
      return {d: res.hourly.wind_direction_10m.slice(i, i + 24), s: res.hourly.wind_speed_10m.slice(i, i + 24)};
    });
    if (!on || !r) return;
    const h = d.getHours() + (d.getMinutes() >= 30);
    on.wind = r.data.d[Math.min(h, 23)]; on.windKt = r.data.s[Math.min(h, 23)];
    show();
  }

  // ---- screen ----
  function show() {
    if (!on) return;
    const T = targets(), tg = T[Math.min(on.idx, T.length - 1)], here = on.here, start = startTime(), now = Date.now();
    const pre = start && now < start && !on.done && on.idx === 0;  // the timer is counting down
    const before = !on.done && on.idx === 0 && !(start && now >= start);  // timer and line tools still useful
    const lost = on.lastFix && now - on.lastFix > 15000, lostMsg = lost && `GPS signal lost ${clock((now - on.lastFix) / 1000)} ago: numbers are from then`;
    const brg = here && bearing(here, tg.pos), dist = here && meters(here, tg.pos);
    const diff = brg != null && on.cog != null ? ((brg - on.cog + 540) % 360) - 180 : null;
    const vmg = diff != null ? on.sog * Math.cos(diff * Math.PI / 180) : null;
    const li = lineInfo(), line = todaysLine(), q = s => panel.querySelector(s);
    const side = tg.side ? `<span class="side ${tg.side === 'P' ? 'port' : 'stbd'}">${tg.side === 'P' ? 'PORT' : 'STBD'}</span>` : '';
    const nick = tg.id === 'Finish' ? '' : info(tg.id).nick || info(tg.id).place || '';
    const steerWords = diff == null ? '' : Math.abs(diff) <= 5 ? 'on course' : diff > 0 ? `steer ${Math.round(diff)}° R` : `steer ${Math.round(-diff)}° L`;
    q('.rto').innerHTML = `<small>${on.idx + 1} of ${T.length}</small><b>${tg.id === 'Finish' ? 'Finish' : `To ${tg.id}`}</b> ${nick ? `<span>${nick}</span>` : ''} ${side}`;

    let big, mini;
    const [b1, b2] = panel.querySelectorAll('.rbig>div'), st = q('.rsteer');
    if (pre) {
      // Before the gun: the line, when both ends are pinged; else the countdown and the first mark.
      // Countdown and the line (or the first mark until the line is pinged); burn and the line's facts below.
      const left = (start - now) / 1000, burn = li && li.toLine != null && !li.over ? left - li.toLine : null;
      big = [[clock(left), 'Start in', left <= 60 ? ' soon' : ''],
        li && li.dist != null ? [li.over ? `OCS ${len(li.dist)}` : len(li.dist), li.over ? 'Over the line!' : 'To the line', li.over ? ' bad' : '']
          : [brg == null ? '---°' : deg(mag(brg)), 'First mark (magnetic)', '']];
      const facts = li ? `${li.fav ? `${li.fav} · ` : ''}Line ${deg(mag(li.brg))}M, ${Math.round(li.length)} m${on.wind != null ? ` · wind ${deg(mag(on.wind))}M ${Math.round(on.windKt)} kt (forecast)` : ''}` : '';
      st.className = 'rsteer' + (!li || li.dist == null ? ' idle' : li.over || (burn != null && burn < 0) ? ' far' : burn != null ? ' ok' : ' idle');
      st.innerHTML = !here ? waiting()
        : !line.boat ? 'Sail past the committee boat and tap <b>Ping boat</b>, or drag its end on the map'
        : !line.pin ? `${line.deck ? 'The race deck end is set. Sail' : 'Now sail'} past the pin and tap <b>Ping pin</b>, or drag it on the map`
        : !li ? 'The two ends are too close: ping them again'
        : (li.over ? 'Over the line: get back behind it' : burn == null ? `Time to burn shows once you're moving (over ${MIN_KT} kt)`
          : burn >= 0 ? `Time to burn <b>${clock(burn)}</b>` : `Late by <b>${clock(-burn)}</b>: go now`) + `<small>${facts}</small>`;
      mini = `Start ${clock(left)}${li && li.dist != null ? ` · ${li.over ? 'OCS ' : 'line '}${plain(len(li.dist))}` : ''}${burn != null && !li.over ? ` · burn ${burn >= 0 ? clock(burn) : '-' + clock(-burn)}` : ''}`;
    } else {
      big = [[brg == null ? '---°' : deg(mag(brg)), 'To the mark (magnetic)', ''], [dist == null ? '--' : len(dist), 'Distance', '']];
      st.className = 'rsteer' + (diff == null ? ' idle' : Math.abs(diff) <= 5 ? ' ok' : Math.abs(diff) > 20 ? ' far' : '');
      st.innerHTML = !here ? waiting() : diff == null ? `Moving too slowly for a course reading (under ${MIN_KT} kt)`
        : Math.abs(diff) <= 5 ? 'On course ✓' : diff > 0 ? `Steer <b>${Math.round(diff)}°</b> right ▶` : `◀ Steer <b>${Math.round(-diff)}°</b> left`;
      if (tg.island && here) st.innerHTML += ' · round the island, then ▶';
      mini = `${tg.id === 'Finish' ? 'Finish' : `To ${tg.id}`} · ${plain(big[0][0])}M · ${plain(big[1][0])}${steerWords ? ` · ${steerWords}` : ''}`;
    }
    [b1, b2].forEach((b, i) => { b.className = big[i][2].trim(); b.querySelector('b').innerHTML = big[i][0]; b.querySelector('small').textContent = big[i][1]; });
    q('.rline').hidden = !before;
    q('.rtimer').hidden = !before;
    q('.rt-off').hidden = !!pre; q('.rt-on').hidden = !pre;
    q('[data-a=boat]').classList.toggle('alt', !line.boat);
    q('[data-a=boat]').hidden = line.deck;  // a race deck can't be sailed past: its end comes from the SI
    q('[data-a=pin]').classList.toggle('alt', !line.pin);
    q('.rstats').innerHTML = [
      `COG <b>${on.cog == null ? '---°' : deg(mag(on.cog))}</b>`, `SOG <b>${on.sog == null ? '--' : on.sog.toFixed(1)}</b> kt`,
      ...(pre ? [] : [`VMG <b>${vmg == null ? '--' : vmg.toFixed(1)}</b> kt`, `ETA <b>${vmg > 0.3 ? clock(dist / 1852 / vmg * 3600) : '--'}</b>`])].map(s => `<span>${s}</span>`).join('');
    q('.rtime').textContent = on.done ? (start ? `Finished in ${clock((on.done - start) / 1000)}` : 'Finished') : !start ? 'No start timer' : now < start ? `Start in ${clock((start - now) / 1000)}` : `Racing ${clock((now - start) / 1000)}`;
    const rg = q('.rgps');
    rg.textContent = lost ? 'GPS lost' : on.acc == null ? '' : on.acc > 60 ? `GPS weak ±${Math.round(on.acc)} m` : `GPS ±${Math.round(on.acc)} m`;
    rg.classList.toggle('warn', !!lost || on.acc > 60);
    if (lost) { st.className = 'rsteer far'; st.textContent = lostMsg; }
    q('[data-a=center]').hidden = on.follow;
    const sb = q('[data-a=stop]'), armed = on.stopArm > now - 4000;
    sb.textContent = armed ? 'Tap again' : 'Stop'; sb.classList.toggle('arm', armed);
    q('.rmini span').textContent = lost ? 'GPS lost' + (here ? ` · ${mini}` : '') : here ? mini : waiting();
    document.body.classList.toggle('racemin', !!on.min);

    // map: trail, the line, boat, line to the mark, the arrival ring
    layer.clearLayers();
    L.polyline(on.track.map(p => [p[1], p[2]]), {color: '#eb6834', weight: 3, opacity: 0.8, interactive: false}).addTo(layer);
    ['boat', 'pin'].forEach(k => {  // the line's ends: drag one to where it really is
      const m = ends[k];
      if (!line[k]) { m.remove(); return; }
      if (!m.dragging || !m.dragging.moved()) m.setLatLng(line[k]);
      m.setIcon(L.divIcon({className: 'rend', iconSize: [0, 0], html: `<span>${k === 'boat' ? endName() : 'Pin'}</span>`}));
      m.addTo(map);
    });
    if (!tg.island && !pre) L.circle(tg.pos, {radius: ARRIVE, color: '#eb6834', weight: 2, fill: false, dashArray: '4 4', interactive: false}).addTo(layer);
    if (here) {
      if (!pre) L.polyline([here, tg.pos], {color: '#eb6834', weight: 2.5, dashArray: '8 6', interactive: false}).addTo(layer);
      L.marker(here, {interactive: false, keyboard: false, zIndexOffset: 2000, icon: L.divIcon({className: 'boat', iconSize: [0, 0],
        html: `<svg viewBox="-10 -14 20 28" style="transform:rotate(${on.cog || 0}deg)"><path class="hull" d="M0,-13 C6,-6 6,6 4,12 L-4,12 C-6,6 -6,-6 0,-13 Z"/><path class="sail" d="M0,-9 L0,8 C5,3 5,-4 0,-9 Z"/></svg>`})}).addTo(layer);
      if (on.follow) {  // keep the boat and what matters now (the line, or the mark) in view, clear of the panel
        const want = pre ? (li ? [here, li.B, li.P] : [here]) : [here, tg.pos];
        // Refit when something is off screen, or when it would all fit much closer in (closing on a mark).
        const inner = L.latLngBounds(map.containerPointToLatLng([40, 60]), map.containerPointToLatLng([map.getSize().x - 40, map.getSize().y - dock.offsetHeight - 30]));
        const fit = {paddingTopLeft: [40, 60], paddingBottomRight: [40, dock.offsetHeight + 30], maxZoom: 16}, b = L.latLngBounds(want);
        if (want.some(p => !inner.contains(p)) || Math.min(16, map.getBoundsZoom(b, false, L.point(80, dock.offsetHeight + 90))) - map.getZoom() >= 1) map.fitBounds(b, fit);
      }
    }
  }

  // ---- keeping state ----
  const save = () => store.set('race', {event: on.event, course: on.course, idx: on.idx, t0: on.t0, track: on.track, done: on.done || null,
    startAt: on.startAt || null});
  // Line ends on the map, draggable (an end you can't sail close to: a race deck, a pin you passed wide).
  const ends = Object.fromEntries(['boat', 'pin'].map(k => {
    const m = L.marker([0, 0], {draggable: true, keyboard: false, zIndexOffset: 1500, icon: L.divIcon({className: 'rend', iconSize: [0, 0]})});
    m.on('dragend', () => { const p = m.getLatLng(); lineMoved(k, [+p.lat.toFixed(6), +p.lng.toFixed(6)], `${k === 'boat' ? endName() + ' end' : 'Pin'} moved`); });
    return [k, m];
  }));
  function lineMoved(k, ll, msg) {  // a new end: the course's start/finish follows the line
    setLine(k, ll);
    showStatus(msg, 2500);
    draw(current.no, false, false);
    loadWind();
    show();
  }
  async function wake() {
    try { on.lock = await navigator.wakeLock.request('screen'); on.lock.addEventListener('release', () => { if (on) { on.lock = null; show(); } }); }
    catch { if (on) { on.lock = null; showStatus('The screen may lock and stop GPS: set Auto-Lock to Never in Settings › Display', 7000); } }
    show();
  }
  document.addEventListener('visibilitychange', () => on && document.visibilityState === 'visible' && !on.lock && wake());
  map.on('dragstart', () => { if (on) { on.follow = false; show(); } });

  function start(saved) {
    if (on || !current) return;
    stopPlay();
    on = {event: event.id, course: current.no, idx: saved ? saved.idx : 0, t0: saved ? saved.t0 : Math.round(Date.now() / 1000),
      track: saved ? saved.track : [], done: saved && saved.done, startAt: saved && saved.startAt,
      fixes: [], follow: true, lock: null};
    document.body.classList.add('racing');
    document.getElementById('cond').hidden = true; showLayers(false);
    panel.innerHTML = '<button type="button" class="rmini" data-a="max" aria-label="Show the race panel"><span></span><b aria-hidden="true">▴</b></button><div class="rfull">'
      + `<div class="rtop"><button type="button" class="btn alt icon" data-a="prev" aria-label="Previous mark">◀</button><div class="rto"></div>`
      + `<button type="button" class="btn alt icon" data-a="next" aria-label="Next mark">▶</button><button type="button" class="btn alt icon" data-a="min" aria-label="Shrink the race panel">▾</button></div>`
      + '<div class="rbig"><div><b></b><small></small></div><div><b></b><small></small></div></div>'
      + '<div class="rsteer"></div>'
      + '<div class="rtimer"><div class="rt-off"><button type="button" class="btn" data-a="w5">5 min</button><button type="button" class="btn" data-a="w3">3 min</button>'
      + '<label><small>Or start at</small><input type="time" step="60" aria-label="Count down to this start time"></label></div>'
      + '<div class="rt-on"><button type="button" class="btn alt" data-a="sync" aria-label="Round the countdown to the nearest minute">Sync</button>'
      + '<button type="button" class="btn alt" data-a="cancel">Cancel timer</button></div></div>'
      + '<div class="rline"><button type="button" class="btn alt" data-a="boat">Ping boat</button><button type="button" class="btn alt" data-a="pin">Ping pin</button></div>'
      + '<div class="rstats"></div>'
      + '<div class="rfoot"><div><div class="rtime"></div><div class="rgps"></div></div>'
      + '<button type="button" class="btn alt" data-a="center">Center</button><button type="button" class="btn" data-a="stop">Stop</button></div></div>';
    panel.querySelector('.rt-off input').onchange = e => {  // count down to a start time you pick (today)
      const [H, M] = (e.target.value || '').split(':');
      if (M == null) return;
      const d = new Date(); d.setHours(+H, +M, 0, 0);
      if (+d <= Date.now()) return showStatus('That time has already passed', 3000);
      on.startAt = +d; e.target.value = ''; loadWind(); save(); show();
    };
    panel.hidden = false;
    on.watch = navigator.geolocation.watchPosition(fix, fail, {enableHighAccuracy: true, maximumAge: 0, timeout: 20000});
    on.tick = setInterval(show, 1000);  // clocks keep moving between fixes
    wake();
    loadWind();
    save();
    placeLabels();
  }
  // Stop takes two taps (a confirm() pop-up can be blocked, and does nothing then).
  function stop() {
    if (!on) return;
    if (!(on.stopArm > Date.now() - 4000)) { on.stopArm = Date.now(); return show(); }
    navigator.geolocation.clearWatch(on.watch);
    clearInterval(on.tick);
    if (on.lock) on.lock.release();
    const done = {event: on.event, course: on.course, t0: on.t0, track: on.track};
    on = null;
    store.set('race', null);
    if (done.track.length > 1) store.set('lastTrack', done);
    panel.hidden = true;
    document.body.classList.remove('racing', 'racemin');
    layer.clearLayers(); ends.boat.remove(); ends.pin.remove();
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
    const n = targets().length, act = a.dataset.a;
    if (act === 'stop') return stop();
    if (act === 'prev') on.idx = Math.max(0, on.idx - 1);
    if (act === 'next') on.idx = Math.min(n - 1, on.idx + 1);
    if (act === 'min' || act === 'max') { on.min = act === 'min'; if (!on.min) { showLayers(false); document.getElementById('cond').hidden = true; } }
    if (act === 'boat' || act === 'pin') {
      if (!on.here) return showStatus('No GPS position yet', 3000);
      lineMoved(act, [+on.here.lat.toFixed(6), +on.here.lng.toFixed(6)], `${act === 'boat' ? 'Boat end' : 'Pin'} set here`);
    }
    if (act === 'w5' || act === 'w3') { on.startAt = Date.now() + (act === 'w5' ? 5 : 3) * 60000; loadWind(); }  // race watch: tap at the gun
    if (act === 'cancel') on.startAt = null;
    if (act === 'sync') {  // at a gun: round what's left to the whole minute
      const s = startTime();
      if (s) on.startAt = Date.now() + Math.round((s - Date.now()) / 60000) * 60000;
      showStatus('Countdown synced to the minute', 2500);
    }
    on.follow = true;
    save();
    show();
    placeLabels();  // the panel changed height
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
