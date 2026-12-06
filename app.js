'use strict';
// Basemap tile URLs. NOAA retired its raster charts in 2025 (the old NOAACharts tile URL 404s and
// its export returns blank images), so the chart comes from NOAA's ENC-based chart display WMS.
// Layers 1 = land/coast features, 2 = depths; DisplayCategory 1 = ECDIS "base" display (least clutter).
// NOAA labels every tile separately, so 512px tiles mean fewer repeated place names. On retina,
// Leaflet requests 2x-pixel images; DPI=192 makes NOAA draw text and symbols at 2x to match.
const NOAA_WMS = 'https://gis.charttools.noaa.gov/arcgis/rest/services/MCS/NOAAChartDisplay/MapServer/exts/MaritimeChartService/WMSServer';
const noaa = (layers, extra) => L.tileLayer.wms(NOAA_WMS,
  {layers, format: 'image/png', tileSize: 512, detectRetina: true, dpi: L.Browser.retina ? 192 : 96, maxZoom: 18, attribution: 'NOAA Office of Coast Survey — not for navigation', ...extra});
const ecdis = params => ({display_params: JSON.stringify({ECDISParameters: {version: '10.9', DynamicParameters: {Parameter: Object.entries(params).map(([name, value]) => ({name, value}))}}})});
const BASEMAPS = {
  'Chart': noaa('1,2', ecdis({DisplayCategory: '1'})),
  // Depths: every display category, so soundings (feet) show, plus four blue shades split at
  // 6, 12 and 30 ft (the service takes contours in meters). HonorScamin 1 keeps soundings that
  // the chart would hide at this scale (retina tiles otherwise lose nearly all of them).
  'Depths': noaa('1,2', ecdis({DisplayCategory: '1,2,4', HonorScamin: 1, TwoDepthShades: 2, ShallowContour: 1.8, SafetyContour: 3.6, DeepContour: 9.1})),
  'Plain': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',
    {maxZoom: 16, attribution: 'Esri, HERE, Garmin, © OpenStreetMap contributors'}),
  'Satellite': L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    {maxZoom: 19, attribution: 'Esri, Maxar, Earthstar Geographics'})
};

// The map last picked on this device (same storage format as courses.js `store`).
let base = (() => { try { return JSON.parse(localStorage.getItem('bayrace:base')); } catch { return null; } })();
if (!BASEMAPS[base]) base = 'Chart';
// zoomSnap 0.25 lets a course fill the screen instead of snapping to the next whole zoom level out.
// minZoom: NOAA draws from its detailed harbor charts from 12.5 in; further out it switches to
// overview charts that look different (no soundings), so the map stops there. Every course fits.
const map = L.map('map', {center: [37.83, -122.43], zoom: 12.5, minZoom: 12.5, zoomSnap: 0.25, zoomControl: false, layers: [BASEMAPS[base]]});
if (!L.Browser.mobile) L.control.zoom({position: 'topleft'}).addTo(map);  // phones pinch; keep the map clear
map.attributionControl.setPrefix(false);  // keep the credit line to one row on a phone

// Surface tile failures so a blank map isn't a mystery.
const status = document.getElementById('status');
let errTimer;
Object.entries(BASEMAPS).forEach(([name, layer]) => layer.on('tileerror', () => {
  status.textContent = navigator.onLine ? `${name}: some tiles failed to load` : 'Offline — showing cached tiles only';
  status.hidden = false; clearTimeout(errTimer); errTimer = setTimeout(() => status.hidden = true, 4000);
}));

const groups = {yra: L.layerGroup().addTo(map), other: L.layerGroup()};
const fmtDM = (v, pos, neg) => { const a = Math.abs(v), d = Math.floor(a), m = ((a - d) * 60).toFixed(3); return `${d}°${m}′ ${v >= 0 ? pos : neg}`; };

// Mark colors: a swatch that looks like the real thing, and words for it.
const HEX = {Red: '#d32f2f', Green: '#2e7d32', Yellow: '#fbc02d', White: '#ffffff', Orange: '#fb8c00', Blue: '#1565c0', Pink: '#ec407a'};
const swatch = colors => !colors || !colors.length ? '#fff'
  : colors.length === 1 ? HEX[colors[0]] : `linear-gradient(${colors.length === 2 ? 'to right,' : ''}${colors.map((c, i) => `${HEX[c]} ${i / colors.length * 100}% ${(i + 1) / colors.length * 100}%`).join(',')})`;
const BUOYISH = /buoy|inflatable|ball|sphere|column/i;
const titleCase = s => (s || '').replace(/(^|[\s\-&/])([a-z])/g, (m, p, c) => p + c.toUpperCase());
// e.g. "Green Buoy", "Red-Green-Red Banded Buoy", "Red & White Whistle Buoy".
function looksLike(colors, type, short) {
  if (!colors || !colors.length) return titleCase(short ? type : BUOYISH.test(type || '') ? `${type} — color not given` : type || 'Color not given');
  const c = colors.length === 3 && colors[0] === colors[2] ? `${colors.join('-')} Banded` : colors.join(' & ');
  return titleCase(type ? `${c} ${type}` : c);
}
// Popup card for a mark. info: {id, nick, place, colors, type, light, desc, lat, lng, org}; rows: extra HTML rows.
function markCard(info, rows = '') {
  const title = info.nick || info.place || info.id, sub = [info.org ? `${info.org} ${info.id}` : info.id, info.nick && info.place].filter(Boolean).join(' · ');
  return `<div class="card"><div class="ch"><span class="sw" style="background:${swatch(info.colors)}"></span><div><div class="ct">${title}</div><div class="cs">${sub}</div></div></div>`
    + `<div class="cr"><span>Color</span>${looksLike(info.colors, info.type)}</div>`
    + (info.light ? `<div class="cr"><span>Light</span>${info.light}</div>` : '') + rows
    + `<div class="cd">${info.desc}</div><div class="cp">${fmtDM(info.lat, 'N', 'S')} · ${fmtDM(info.lng, 'E', 'W')}</div></div>`;
}
const markInfo = m => ({id: m.id, nick: m.nick, place: m.place, colors: m.colors, type: m.type, light: m.light, desc: m.desc, lat: m.lat, lng: m.lon,
  org: m.group === 'yra' ? 'YRA' : ''});

// Resolves to {id: mark} once marks are on the map; courses.js looks marks up by id here.
const marksReady = fetch('data/marks.json').then(r => r.json()).then(marks => {
  marks.forEach(m => {
    const label = m.group === 'yra' ? m.id : m.name;
    const icon = L.divIcon({className: `mk ${m.group}`, iconSize: [0, 0],
      html: `<span class="dot" style="background:${swatch(m.colors)}"></span><span class="lbl">${label}</span>`});
    L.marker([m.lat, m.lon], {icon, keyboard: false}).addTo(groups[m.group]).bindPopup(markCard(markInfo(m)), {maxWidth: 280});
  });
  return Object.fromEntries(marks.map(m => [m.id, m]));
}).catch(() => { status.textContent = 'Could not load marks'; status.hidden = false; return {}; });
const showStatus = (msg, ms = 3000) => { status.textContent = msg; status.hidden = false; clearTimeout(errTimer); errTimer = setTimeout(() => status.hidden = true, ms); };

// Layer picker, inside the bottom card (Leaflet's own control sat under other buttons on phones).
// Chosen = filled button, not chosen = outlined.
const OVERLAYS = {'YRA Marks': groups.yra, 'Club Marks': groups.other};
const layersEl = document.getElementById('layers'), layerBtn = document.getElementById('layerbtn');
function drawLayers() {
  layersEl.innerHTML = `<div class="lrow"><span>Map</span>${Object.keys(BASEMAPS).map(n => `<button type="button" class="btn${n === base ? '' : ' alt'}" data-base="${n}">${n}</button>`).join('')}</div>`
    + `<div class="lrow"><span>Marks</span>${Object.entries(OVERLAYS).map(([n, g]) => `<button type="button" class="btn${map.hasLayer(g) ? '' : ' alt'}" aria-pressed="${map.hasLayer(g)}" data-ov="${n}">${n}</button>`).join('')}</div>`;
}
const showLayers = on => {
  if (layersEl.hidden === !on) return;
  layersEl.hidden = !on; layerBtn.setAttribute('aria-expanded', on);
  if (on) drawLayers();
  placeLabels();  // courses.js: the card changed height, keep labels clear of it
};
layerBtn.onclick = () => showLayers(layersEl.hidden);
map.on('click', () => showLayers(false));
layersEl.onclick = e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.base) { map.removeLayer(BASEMAPS[base]); base = b.dataset.base; map.addLayer(BASEMAPS[base]); try { localStorage.setItem('bayrace:base', JSON.stringify(base)); } catch {} }
  if (b.dataset.ov) { const g = OVERLAYS[b.dataset.ov]; map.hasLayer(g) ? map.removeLayer(g) : map.addLayer(g); }
  drawLayers();
};

// Hide labels when zoomed far out so the Bay isn't a wall of text.
const setLabels = () => document.getElementById('map').classList.toggle('nolabels', map.getZoom() < 11);
map.on('zoomend', setLabels); setLabels();

let me;
document.getElementById('locate').onclick = () => map.locate({setView: true, maxZoom: 14, enableHighAccuracy: true});
map.on('locationfound', e => { me && me.remove(); me = L.circleMarker(e.latlng, {radius: 8, color: '#fff', weight: 3, fillColor: '#2a7fff', fillOpacity: 1}).addTo(map); });
map.on('locationerror', () => { status.textContent = 'Location unavailable'; status.hidden = false; setTimeout(() => status.hidden = true, 3000); });

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
