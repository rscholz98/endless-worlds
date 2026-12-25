import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import * as G from './game.js';
import { TYPES } from './universe.js';
import { describe } from './species.js';
import { SystemView, uScale } from './system_view.js';
import { GalaxyView } from './galaxy_view.js';
import { Sky } from './sky.js';
import { nextScale } from './pace.js';
import { EVENTS, accept, seat } from './events.js';
import { GOALS, incoming } from './goals.js';

const $ = (id) => document.getElementById(id);
const SAVE = 'worlds.save.1';
const ME = G.PLAYER;
const instant = matchMedia('(prefers-reduced-motion: reduce)').matches;

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas: $('view'), powerPreference: 'high-performance' });
} catch (err) {
  $('fatal').hidden = false;
  $('fatal').textContent = 'Worlds needs WebGL 2. Turn on hardware acceleration in your browser and reload.';
  throw err;
}
renderer.toneMapping = THREE.ACESFilmicToneMapping;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 4000);
const controls = new OrbitControls(camera, renderer.domElement);
Object.assign(controls, { enableDamping: true, enablePan: false, rotateSpeed: 0.5 });
const composer = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 }));
composer.addPass(new RenderPass(scene, camera));
composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.42, 0.7, 1.0));
const output = new OutputPass();
output.needsSwap = false; // it draws to the screen; swapping would make the composer fill a second multisampled buffer
composer.addPass(output);
const sky = new Sky(renderer);
scene.add(sky.group);

function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.setSize(w, h, false);
  composer.setPixelRatio(renderer.getPixelRatio() * uScale.value);
  composer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
new ResizeObserver(() => document.documentElement.style.setProperty('--bar', `${$('bar').offsetHeight}px`)).observe($('bar'));
resize();

// ---- session -------------------------------------------------------------
let state, system, galaxy;
let portraits = []; // a small picture of each world in the open system
let inGalaxy = false, starId = 0, selected = null; // selected: body index, or null for the star itself
let cluster = null; // the planet whose moons are zoomed in on, between the system and a single world
let speed = 1, partial = 0, hintUntil = 0, playing = false;
let order = null; // waiting for a star on the map: { mode: 'send', from, ships } | { mode: 'rally', from } | { mode: 'redirect', fleet }
let listing = false; // the panel shows all fleets
let tab = 'overview', cat = 'production'; // what the world menu shows: tab of the first column, building category
let picked = {}; // ships chosen for the next fleet; types not listed go in full
let flight = null; // camera move in progress

function load() {
  try {
    return JSON.parse(localStorage.getItem(SAVE));
  } catch {
    return null; // unreadable save or storage blocked: behave as if there is none
  }
}
function save() {
  if (!playing) return;
  try { localStorage.setItem(SAVE, JSON.stringify(state)); } catch { /* storage blocked or full: play on unsaved */ }
}
addEventListener('pagehide', save);

function begin(next) {
  state = G.migrate(next);
  partial = 0;
  order = null;
  listing = false;
  galaxy?.dispose();
  if (galaxy) scene.remove(galaxy.group);
  galaxy = new GalaxyView(state);
  scene.add(galaxy.group);
  openStar(state.homes[ME]);
}

function openStar(id) {
  starId = id;
  picked = {};
  buildSystem();
  setView(false);
}

function buildSystem() {
  if (system) { scene.remove(system.group); system.dispose(); }
  system = new SystemView(star());
  system.update(state.day + partial, 0, state.empires, camera, null, innerHeight);
  portraits = system.portraits(renderer);
  scene.add(system.group);
}

function setView(map) {
  inGalaxy = map;
  galaxy.group.visible = map;
  system.group.visible = !map;
  selected = null;
  cluster = null;
  flight = null;
  $('panel').scrollTop = 0;
  $('view-button').textContent = map ? 'Back to system' : 'Star map';
  $('labels').replaceChildren();
  labels.clear();
  if (map) {
    controls.target.copy(galaxy.positions[starId]);
    camera.position.copy(controls.target).add(new THREE.Vector3(0, 125, 120));
    Object.assign(controls, { minDistance: 20, maxDistance: 320 });
  } else {
    const r = state.stars[starId].radius;
    controls.target.set(0, 0, 0);
    camera.position.set(r * 4, r * 2.2, r * 9);
    Object.assign(controls, { minDistance: r * 1.5, maxDistance: 700 });
  }
  draw();
}

const targetPos = () => (inGalaxy ? galaxy.positions[starId] : (selected ?? cluster) === null ? new THREE.Vector3() : system.positions[selected ?? cluster]);

const managing = () => playing && !inGalaxy && selected !== null && !order && !listing && !state.over;

function focus(index) {
  selected = index;
  listing = false;
  $('panel').scrollTop = 0;
  draw(); // first, so the menu's picture window exists to be measured
  const r = index === null ? state.stars[starId].radius : state.stars[starId].bodies[index].radius;
  controls.minDistance = 0.01;
  // Come in from the side so the line between day and night is in view.
  const p = targetPos(), dir = index === null ? new THREE.Vector3(0.4, 0.22, 0.9) : p.clone().negate().normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.95).add(new THREE.Vector3(0, 0.22, 0));
  const ringed = index !== null && state.stars[starId].bodies[index].ring;
  // A managed world is sized to its picture window: `fill` is its diameter as a share of the screen height.
  const win = index !== null && $('manage').querySelector('.portrait')?.getBoundingClientRect();
  const fill = win ? (Math.min(win.width, win.height) * (ringed ? 0.34 : 0.62)) / innerHeight : 0;
  const far = win ? r / Math.sin(Math.atan(fill * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)))) : r * 5;
  flight = { t: 0, from: camera.position.clone().sub(p), look: controls.target.clone().sub(p), to: dir.normalize().multiplyScalar(far), min: r * 1.25 };
}

// A planet with moons is a cluster: one name on the system map, and a level of its own to zoom into.
const moonsOf = (p) => star().bodies.flatMap((b, i) => (b.parent === p ? [i] : []));
const clusterOf = (i) => { const top = star().bodies[i].parent ?? i; return moonsOf(top).length ? top : null; };

function openCluster(p) {
  cluster = p;
  selected = null;
  listing = false;
  $('panel').scrollTop = 0;
  draw();
  const bodies = star().bodies, reach = Math.max(...moonsOf(p).map((i) => bodies[i].orbit));
  const at = targetPos(), dir = at.clone().negate().normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.95).add(new THREE.Vector3(0, 0.5, 0)).normalize();
  controls.minDistance = 0.01;
  flight = { t: 0, from: camera.position.clone().sub(at), look: controls.target.clone().sub(at), to: dir.multiplyScalar(reach * 3.6), min: bodies[p].radius * 1.25 };
}
/** Choose a world: from the system a cluster is entered first, anywhere else the world's menu opens. */
function pick(i) {
  const c = clusterOf(i);
  if (c !== null && c !== cluster && selected === null) return openCluster(c);
  cluster = c;
  focus(i);
}
/** One level up: world to its cluster, cluster or lone world to the system. */
function back() {
  if (selected !== null && cluster !== null) return openCluster(cluster);
  cluster = null;
  focus(null);
}

// ---- actions ---------------------------------------------------------------
function hint(text, ms = 2600) {
  $('hint').textContent = text;
  $('hint').hidden = false;
  hintUntil = performance.now() + ms;
}
const attempt = (problem) => { if (problem) hint(problem); draw(); };

function chooseStar(id) {
  if (id !== starId) picked = {};
  starId = id;
  listing = false;
  draw();
}

/** Ask for a destination on the star map. */
function ask(next) {
  order = next;
  listing = false;
  if (!inGalaxy) setView(true);
  hint('Choose a star. Esc cancels.', 1e9);
  draw();
}
function endOrder() { order = null; $('hint').hidden = true; }

function confirmOrder() {
  const to = star(), from = state.stars[order.from], fleet = state.fleets.find((f) => f.id === order.fleet);
  const problem = order.mode === 'send' ? G.sendFleet(state, from, to, order.ships, ME)
    : order.mode === 'rally' ? G.setRally(from, to, ME)
      : fleet ? G.redirect(state, fleet, to, ME) : 'That fleet has arrived';
  if (problem && (fleet || order.mode !== 'redirect')) return attempt(problem);
  const text = problem ?? (order.mode === 'rally' ? `New ships from ${from.name} will go to ${to.name}` : `Fleet on its way to ${to.name}`);
  endOrder();
  hint(text);
  draw();
}

const chosenShips = () => Object.fromEntries(Object.entries(star().ships[ME]).map(([k, n]) => [k, Math.min(n, picked[k] ?? n)]));

const actions = {
  new: () => { if ($('continue').hidden || state.over) actions.start(); else { $('sure-text').textContent = `Your saved game, now in ${when(state.day).toLowerCase()}, will be replaced.`; $('sure').showModal(); } },
  start: () => { $('sure').close(); begin(G.newGame(Math.floor(Math.random() * 2 ** 31))); play(); },
  continue: () => play(),
  keep: () => $('sure').close(),
  menu: () => pause('menu'),
  events: () => pause('events'),
  resume: () => document.querySelector('dialog[open]')?.close(),
  quit: () => { $('menu').close(); save(); showTitle(); },
  view: () => { endOrder(); listing = false; if (!inGalaxy) setView(true); else if (star().seen) openStar(starId); else hint(UNCHARTED); },
  fleets: () => { endOrder(); listing = !listing; $('panel').scrollTop = 0; draw(); },
  speed: (d) => { speed = Number(d.n); draw(); },
  star: (d) => chooseStar(Number(d.n)),
  goto: (d) => { endOrder(); listing = false; openStar(Number(d.n)); },
  body: (d) => (d.n === '' ? back() : pick(Number(d.n))),
  settle: (d) => attempt(G.settle(state, star(), star().bodies[d.n], ME)),
  land: (d) => attempt(G.settle(state, star(), star().bodies[d.n], ME, true)),
  upgrade: (d) => attempt(G.upgrade(state, star().bodies[d.n], ME)),
  tab: (d) => { tab = d.n; draw(); $('manage').querySelector('.about').scrollTop = 0; },
  cat: (d) => { cat = d.n; draw(); },
  raise: (d) => attempt(G.raise(state, star().bodies[selected], d.n, ME)),
  stance: (d) => attempt(G.setStance(star(), d.n === '1')),
  tap: (d) => attempt(G.setTap(star(), Number(d.n), ME)),
  build: (d) => { const [type, n] = d.n.split(' '); attempt(G.buildShips(state, star().bodies[selected], ME, type, Number(n))); },
  send: () => ask({ mode: 'send', from: starId, ships: chosenShips() }),
  rally: () => ask({ mode: 'rally', from: starId }),
  unrally: () => attempt(G.setRally(star(), null, ME)),
  redirect: (d) => ask({ mode: 'redirect', fleet: Number(d.n) }),
  back: (d) => { const f = state.fleets.find((x) => x.id === Number(d.n)); attempt(f ? G.redirect(state, f, state.stars[f.from], ME) : 'That fleet has arrived'); },
  confirm: confirmOrder,
  cancel: () => { endOrder(); draw(); },
};
let resumed = 1; // the speed to go back to when the menu or an event closes, by button or by Esc
function pause(id) {
  resumed = speed;
  speed = 0;
  draw();
  if (id === 'events') $(id).innerHTML = eventsView();
  $(id).showModal();
}
// Closing an event, by its button or by Esc, accepts it.
for (const id of ['menu', 'events']) $(id).addEventListener('close', () => { if (id === 'events' && state.event) { accept(state); save(); } speed = resumed; draw(); });
$('panel').addEventListener('input', (e) => {
  const { n } = e.target.dataset;
  picked[n] = Number(e.target.value);
  e.target.nextElementSibling.textContent = `${picked[n]} of ${e.target.max}`;
});
$('panel').addEventListener('change', () => draw());
const star = () => state.stars[starId];
const UNCHARTED = 'Send a fleet or a scout to chart it';
const nameOf = (s) => (s.seen ? s.name : 'an uncharted star');

function play() {
  playing = true;
  partial = 0; // the title's drift is not game time, or Continue would play it all at once
  document.body.classList.remove('titled');
  speed = 1;
  for (const k of Object.keys(G.SHIPS)) new Image().src = `art/${k}.webp`; // warm the menu pictures
  save();
  draw();
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  held = false; // the click has landed, so the panel may redraw
  if (b && b.tagName === 'BUTTON') actions[b.dataset.act](b.dataset);
});
addEventListener('keydown', (e) => {
  if (!playing || document.querySelector('dialog[open]')) return; // an open dialog closes itself on Esc
  if (e.key === 'Escape' && !e.repeat) {
    e.preventDefault(); // or the same key press would close the menu it opens
    if (order) actions.cancel(); else if (listing) actions.fleets(); else if (inGalaxy) openStar(system.star.id);
    else if (selected !== null || cluster !== null) back(); else actions.menu();
  }
  if (e.key === ' ' && !e.target.closest('button')) { e.preventDefault(); actions.speed({ n: speed ? 0 : 1 }); }
  if (e.key === 'm') actions.view();
  if (e.key === 'f') actions.fleets();
  if (e.key === 'e') actions.events();
});

// Click a world directly. A drag that turns the camera is not a click.
let down = null;
const canvas = renderer.domElement, ray = new THREE.Raycaster();
canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; flight = null; });
canvas.addEventListener('pointerup', (e) => {
  if (!playing || inGalaxy || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
  ray.setFromCamera(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2), camera);
  const hit = ray.intersectObjects([system.sun, ...system.worlds.map((w) => w.mesh)], false)[0];
  const body = hit && (hit.object.userData.body ?? null);
  if (hit && body !== selected) { if (body === null) { cluster = null; focus(null); } else pick(body); }
});

// ---- interface -------------------------------------------------------------
const num = (n) => Math.floor(n).toLocaleString('en');
/** What a step brings, told as a year's worth. */
const rate = (n) => { const y = n * G.YEAR; return `${y < 0 ? '−' : '+'}${Math.abs(y).toFixed(Math.abs(y) < 0.95 && y ? 2 : 1)}`; };
const cap = (t) => t[0].toUpperCase() + t.slice(1);
const svg = (path) => `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
// One icon per stock, in its own colour (style.css), wherever it is counted or spent.
const STOCKS = {
  credits: '<circle cx="12" cy="12" r="8.5"/><path d="M15 9.2a4 4 0 1 0 0 5.600"/>',
  ore: '<path d="M12 3l8 4.500v9L12 21l-8-4.500v-9z"/><path d="M4 7.500l8 4.500 8-4.500M12 12v9"/>',
  fuel: '<path d="M13.500 2.500L5 13.500h6l-1 8 8.500-11h-6z"/>',
  food: '<path d="M12 21V9m0 4c-4 0-6-2-6-5.500 4 0 6 2 6 5.500zm0-3c0-4 2-6.500 6-7 0 4-2 7-6 7zm0 8c0-3 2-5 6-5 0 3-2 5-6 5z"/>',
  influence: '<path d="M3 18h18M4 14.500L3 6.500l5 3.500 4-6 4 6 5-3.500-1 8z"/>',
  rare: '<path d="M7 4h10l4 5.500L12 21 3 9.500z"/><path d="M3 9.500h18M9 9.500L12 21l3-11.500"/>',
  tech: '<path d="M9.500 3h5M10.500 3v6.500L5 19a1.500 1.500 0 0 0 1.300 2h11.400a1.500 1.500 0 0 0 1.300-2l-5.500-9.500V3M8 15h8"/>',
  happy: '<circle cx="12" cy="12" r="9"/><path d="M8 14c1 1.900 2.400 2.800 4 2.800s3-.9 4-2.800M9 9.300v.4M15 9.300v.4"/>',
};
const stock = (k) => `<i class="res ${k}">${svg(STOCKS[k])}</i>`;
/** A price. With a purse, what that purse cannot pay is marked. */
const cost = (c, purse) => Object.entries(c).map(([k, v]) => { const lack = purse && purse[k] < v; return `<span class="cost${lack ? ' lack' : ''}">${stock(k)}${v}<span class="sr"> ${G.NAMES[k]}${lack ? ', not enough' : ''}</span></span>`; }).join(' ');
// How the effects of a building read: [before the number, after it].
const GIVES = { happy: ['', '%'], joy: ['', '% all worlds'], guard: ['Guards ', ' bn'], def: ['+', ' defence'], guns: ['+', '% guns'] };
/** What n levels of a building bring, gains in green and losses in red. from: the level it stands at, when this shows only the next one. */
function effects(id, n, from = 0) {
  const o = G.BUILDINGS[id], parts = Object.entries(o.gives ?? {}).map(([k, per]) => {
    const v = Math.round(per * n * 10) / 10, mood = k === 'happy' || k === 'joy', sign = v < 0 ? '−' : mood || !GIVES[k] ? '+' : '', [pre, post] = GIVES[k] ?? ['', ''];
    return `<span class="gain ${v < 0 ? 'no' : 'yes'}">${mood ? stock('happy') : GIVES[k] ? '' : stock(k)}${sign}${pre}${Math.abs(v)}${post}<span class="sr"> ${mood ? 'happiness' : GIVES[k] ? '' : `${G.NAMES[k]} a year`}</span></span>`;
  });
  if (o.note) parts.push(`<span class="gain yes">${o.note(from + n, from)}</span>`);
  return `<small class="gains">${parts.join(' ')}</small>`;
}
const owner = (e) => (e === null ? 'Unclaimed' : state.empires[e].name);
const list = (names) => new Intl.ListFormat('en').format(names);
const { span } = G;
const when = (day) => `Year ${Math.floor(day / G.YEAR)}`;
const fleetText = (ships) => list(Object.entries(ships).filter(([, n]) => n).map(([k, n]) => `${n} ${G.SHIPS[k].name.toLowerCase()}${n === 1 ? '' : 's'}`));
const art = (name) => `<img src="art/${name}.webp" alt="" width="960" height="540" decoding="sync">`;
// Every building has its own line drawing in its category's colour; class "t" is the fainter detail.
const DRAWN = {
  yard: '<path d="M12 37V12h24v25M9 37h6M33 37h6M15 27l5-3.500h9l5 3.500-5 3.500h-9z"/><path class="t" d="M12 17h24M12 12l5 5 5-5 5 5 4-5 5 5M20 17v6.500M29 17v6.500M19 27h11"/>',
  mine: '<circle cx="32.500" cy="27" r="6.500"/><path d="M29 23.500L18 18M10 18h10v7H10zM11 29h9a2 2 0 0 1 0 4h-9a2 2 0 0 1 0-4zM14 18v-6"/><path class="t" d="M14 12l17 9M15 25v4M32.500 20.500v13M26 27h13M28 22.500l9 9M37 22.500l-9 9M8 37h32"/>',
  trade: '<ellipse cx="24" cy="23" rx="16" ry="5.500"/><path d="M24 8v7M21.500 15h5v16h-5zM24 31v8"/><path class="t" d="M14 23c0-1.700 4.500-3 10-3s10 1.300 10 3-4.500 3-10 3-10-1.300-10-3zM12.500 27l-2.500 6 3 1 2.500-6M35.500 27l2.500 6-3 1-2.500-6"/>',
  drill: '<path d="M18 26l5-17h2l5 17M13 26h22v3.500H13zM21.500 29.500V36l2.500 4 2.500-4v-6.500"/><path class="t" d="M21.800 13.500h4.400M20.500 18h7M19.200 22.500h9.600M21.800 13.500l5.700 4.500-8.300 4.500M21.500 33h5M9 29.500h4M35 29.500h4M10 34h7M31 34h7M13 38h6M29 38h6"/>',
  works: '<path d="M10 36V24.500l6.500-4v4l6.500-4v4h15V36zM27 24.500V11h3.500v13.500M33 24.500V15h3v9.500"/><path class="t" d="M27 14.500h3.500M33 18h3M10 28.500h28M14 32h3M20 32h3M26 32h3M32 32h3"/>',
  farm: '<g transform="translate(0 -2.500)"><path d="M9 32a15 15 0 0 1 30 0zM9 32h30v4H9zM24 32v-7.500M24 28c0-3.300 2-5 5.500-5 0 3.300-2 5-5.500 5zM24 30.500c0-2.800-1.800-4.300-5-4.300 0 2.800 1.800 4.300 5 4.300z"/><path class="t" d="M24 17v5M24 17c-6 3-9 8-9 15M24 17c6 3 9 8 9 15M12 23h7M29.500 23H36"/></g>',
  reactor: '<circle cx="24" cy="24" r="13.500"/><circle cx="24" cy="24" r="5"/><path d="M24 7v3.500M24 37.500V41M7 24h3.500M37.500 24H41"/><path class="t" d="M24 15.500v3.500M24 29v3.500M15.500 24H19M29 24h3.500M18 18l2.500 2.500M30 18l-2.500 2.500M18 30l2.500-2.500M30 30l-2.500-2.500"/>',
  refinery: '<path d="M11 36V19a4 4 0 0 1 8 0v17M22 36V14a3 3 0 0 1 6 0v22M31 36V25h7v11M8 36h32"/><path class="t" d="M11 22h8M11 28h8M22 18h6M22 24h6M19 32h3M28 29h3M34.500 25v-5h-6.500M31 30h7"/>',
  hydro: '<path d="M11 10v28M37 10v28M11 18h26M11 27h26M11 36h26"/><path class="t" d="M17 18v-4M17 15c0-2 1.300-3 3.500-3 0 2-1.300 3-3.500 3zM30 18v-4M30 15c0-2-1.300-3-3.500-3 0 2 1.300 3 3.500 3zM17 27v-4M17 24c0-2 1.300-3 3.500-3 0 2-1.300 3-3.500 3zM30 27v-4M30 24c0-2-1.300-3-3.500-3 0 2 1.300 3 3.500 3zM17 36v-4M17 33c0-2 1.300-3 3.500-3 0 2-1.300 3-3.500 3zM30 36v-4M30 33c0-2-1.300-3-3.500-3 0 2 1.300 3 3.500 3z"/>',
  gardens: '<path d="M24 36V22M24 22c-6 0-9-3-9-7.500 0-4 4-7 9-7 5 0 9 3 9 7 0 4.500-3 7.500-9 7.500zM8 36h32M12 36v-6M36 36v-6"/><circle cx="12" cy="27" r="3"/><circle cx="36" cy="27" r="3"/><path class="t" d="M24 19l-4-3.500M24 16l4-3.500M17 40h14M24 30l3-2.500"/>',
  arena: '<ellipse cx="24" cy="20" rx="16" ry="6.500"/><path d="M8 20v9c0 3.600 7.200 6.500 16 6.500S40 32.600 40 29v-9"/><ellipse cx="24" cy="21" rx="9" ry="3"/><path class="t" d="M13 25v8M18.500 26.500v8M24 26.800v8.700M29.500 26.500v8M35 25v8M12 14V8M36 14V8M12 8l4 2-4 2M36 8l4 2-4 2"/>',
  barracks: '<path d="M9 36V22l15-9 15 9v14zM20 36v-8h8v8M24 13V6l6 2.500-6 2.500"/><path class="t" d="M9 25h30M13 29h3.500v3.500H13zM31.500 29H35v3.500h-3.500zM6 36h36"/>',
  academy: '<path d="M24 8l13 4.500v10C37 31 31.500 36.500 24 40c-7.500-3.500-13-9-13-17.500v-10zM17 19.500l7-4 7 4M17 25.500l7-4 7 4M17 31.500l7-4 7 4"/><path class="t" d="M24 11.500l10 3.500v7.500c0 6.500-4 10.500-10 13.500-6-3-10-7-10-13.500V15z"/>',
  institute: '<circle cx="24" cy="24" r="3"/><ellipse cx="24" cy="24" rx="16" ry="6"/><ellipse cx="24" cy="24" rx="16" ry="6" transform="rotate(60 24 24)"/><ellipse cx="24" cy="24" rx="16" ry="6" transform="rotate(120 24 24)"/><path class="t" d="M9 9l3 3M39 9l-3 3M9 39l3-3M39 39l-3-3"/>',
  assembly: '<path d="M12 20a12 12 0 0 1 24 0zM10 20h28v3.500H10zM9 34h30v4H9zM14 23.500V34M20.700 23.500V34M27.300 23.500V34M34 23.500V34M24 8V5"/><path class="t" d="M24 8v12M18 10c-2 2.500-3 6-3 10M30 10c2 2.500 3 6 3 10M9 36h30"/>',
  lab: '<path d="M12 14.500a13 13 0 0 0 19 16zM21.500 32.500L17 39h13l-4.500-6.500"/><circle cx="30" cy="15" r="1.800"/><path class="t" d="M21.500 22.500l7.300-6.200M15.500 17.500l13.300-3.200M28 29l2.500-12.300M33 10a7 7 0 0 1 3 7M35 6.500a11.500 11.500 0 0 1 4.500 11"/>',
  temple: '<path d="M24 7l4 7.500L26.500 32h-5L20 14.500zM12 32V22.500l2-3.500 2 3.500V32M32 32V22.500l2-3.500 2 3.500V32M10 32h28M8 36.500h32"/><path class="t" d="M20 14.500l4 2.500 4-2.500M24 17v15M12 22.500h4M32 22.500h4M21.500 32l-2 4.500M26.500 32l2 4.500"/>',
  grid: '<path d="M10 37l4-8h20l4 8zM17 29l2-7h9l3 7zM26.500 22l11-8.500-1.300-1.800L23.500 21"/><path class="t" d="M21 21l11.500-9M16 33h16M21 25.500h7M34 22.500l5-4M12 25V18M9.500 20.500L12 18l2.500 2.500"/>',
  shield: '<path d="M24 7.500l14 8.200v16.600l-14 8.200-14-8.200V15.700z"/><circle cx="24" cy="24" r="6"/><path class="t" d="M24 13l9.500 5.500v11L24 35l-9.500-5.500v-11zM24 7.500V13M38 15.700l-4.500 2.800M38 32.300l-4.500-2.800M24 40.500V35M10 32.300l4.500-2.800M10 15.700l4.500 2.800"/>',
};
// A category shows its best-known building; production has a picture of its own.
const FACE = { defence: 'shield', production: 'works', food: 'farm', fun: 'arena', military: 'academy', ideology: 'temple', research: 'lab' };
const icon = (cat, id = FACE[cat]) => `<i class="ico ${cat}"><svg viewBox="0 0 48 48" aria-hidden="true">${DRAWN[id]}</svg></i>`;
const chip = (e) => (e === null ? '' : `<i class="chip" style="background:${state.empires[e].color}"></i>`);
/** A picture row that is one button: title, what it does, the terms, and why not if it is refused. */
const opt = (name, n, picture, title, does, terms, problem) =>
  `<button class="opt" type="button" data-act="${name}" data-n="${n}" ${problem ? 'disabled' : ''}>${picture}<span><b>${title}</b><small>${does}</small><small>${terms}</small>${problem ? `<small class="no">${problem}</small>` : ''}</span></button>`;
const act = (name, n, title, sub, problem) =>
  `<button class="act" type="button" data-act="${name}" data-n="${n}" ${problem ? 'disabled' : ''}>${title}<small>${problem ?? sub}</small></button>`;

/** Whether a happiness is on the move. */
const trend = (now, goal, before = '') => (Math.abs(goal - now) < 0.5 ? '' : `${before}${goal > now ? 'rising' : 'falling'}`);

function worldFacts(b) {
  const y = G.yieldOf(b.owner === null ? { ...b, level: 1, pop: 0 } : b, b.owner === null ? undefined : G.mods(state, b));
  const facts = [['Held by', chip(b.owner) + owner(b.owner)]], idle = G.unrest(state, b);
  let meter = '';
  if (b.owner !== null) {
    if (b.pop) facts.push(['People', billions(b.pop)]);
    facts.push(['Defence', `${num(b.def)} of ${G.maxDef(b)}`]);
    const now = Math.round(b.stab);
    facts.push(['Happiness', `${now}%${trend(b.stab, G.happinessGoal(state, b), ', ')}`]);
    meter = `<meter min="0" max="100" low="40" high="70" optimum="100" value="${now}" aria-label="Happiness"></meter>`;
  }
  const gains = Object.keys(G.NAMES).filter((k) => y[k] > 0).map((k) => `<li>${stock(k)}<b>${rate(y[k])}</b><small>${cap(G.NAMES[k])}</small></li>`).join('');
  return `<dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>${meter}
    <h2>Output a year${b.owner === null ? '<small>Once settled</small>' : ''}</h2>${idle ? `<p class="alarm">Unrest: no output for ${span(idle)}.</p>` : `<ul class="yields">${gains}</ul>`}`;
}

/** The tabs of the first column: name, and what it shows for a settled world. New ones only need a line here. */
const TABS = {
  overview: ['Overview', (b) => worldFacts(b) + (b.owner === null ? '' : `<h2>Settlements</h2><dl class="facts">${G.settlements(b).map((t) => `<dt>${many(t.name, t.n)}</dt><dd>${t.n}</dd>`).join('')}</dl>`)],
  people: ['Population', (b) => (b.owner === null ? '<p>Nobody lives here yet.</p>' : peopleTab(b))],
};
const tabs = (name, list, open) => `<div class="tabs ${name}">${Object.entries(list).map(([id, html]) => `<button type="button" data-act="${name}" data-n="${id}" aria-pressed="${id === open}">${html}</button>`).join('')}</div>`;

/** The full menu of one world: the live planet and its figures, its building slots, its shipyard. */
function manageView(b, i) {
  const s = star(), t = TYPES[b.type], n = s.bodies.length;
  const step = (to, path, word) => `<button type="button" data-act="body" data-n="${to}" aria-label="${word}" title="${word}">${svg(path)}</button>`;
  return `<div class="first"><div class="portrait"><nav>${step('', '<path d="M6 6l12 12M18 6L6 18"/>', `Back to ${cluster === null ? s.name : `${s.bodies[cluster].name} and its moons`}`)}${step((i + n - 1) % n, '<path d="M15 5l-7 7 7 7"/>', `Previous world: ${s.bodies[(i + n - 1) % n].name}`)}${step((i + 1) % n, '<path d="M9 5l7 7-7 7"/>', `Next world: ${s.bodies[(i + 1) % n].name}`)}</nav>${state.log[0] ? `<small>${when(state.log[0].day)}: ${state.log[0].text}</small>` : ''}</div><div class="about">
      ${flareText(s)}<h1>${b.name}</h1><p>${t.label}${b.parent === null ? '' : ', moon'}. ${t.habitable ? 'Habitable.' : 'Not habitable: outpost only.'}</p>
      ${tabs('tab', Object.fromEntries(Object.entries(TABS).map(([id, [name]]) => [id, name])), tab)}${TABS[tab][1](b)}</div></div>
    <div class="col">${b.owner === null ? settleColumn(b, i) : slotColumn(b, i)}</div>
    <div class="col">${yardColumn(b)}</div>`;
}

const progress = (left, total, label) => `<progress max="${total}" value="${total - left}" aria-label="${label}"></progress>`;

const many = (name, n) => (n === 1 ? name : name.endsWith('y') ? `${name.slice(0, -1)}ies` : name.endsWith('s') ? `${name}es` : `${name}s`);

/** The next step of a world's development, as one slim row. */
function developRow(b, i) {
  const { work } = b, now = `World level ${b.level} of ${G.MAX_LEVEL}`;
  if (work?.what === 'level') return `<div class="card develop"><b>Developing to level ${b.level + 1}</b><small>${span(work.at - state.day)} left</small>${progress(work.at - state.day, G.DEVELOP_DAYS, 'Development')}</div>`;
  if (b.owner !== ME || b.level >= G.MAX_LEVEL) return `<div class="card develop"><b>${now}</b></div>`;
  const c = G.upgradeCost(b), no = work || G.shortfall(state, ME, c);
  return `<div class="card develop"><b>${now}</b><small>${cost(c, state.empires[ME])} in ${span(G.DEVELOP_DAYS)}</small><button type="button" data-act="upgrade" data-n="${i}" ${no ? 'disabled' : ''}>Develop</button></div>`;
}

// One colour per species: the empires' own first, then those who arrived.
const KIN = ['#ffd27a', '#ff9ecb', '#8fb8ff', '#b7e36a', '#ff9a5c', '#7de0ff'];
const kin = (id) => state.empires[id]?.color ?? KIN[(id - state.empires.length) % KIN.length];
const percent = (x) => `${Math.round(x * 1000) / 10}%`;
const billions = (n) => (n < 1 ? `${Math.round(n * 1000)} million` : `${n.toFixed(1)} billion`);
/** One species on a world: its share, and what its traits do here at that share. */
function speciesCard(id, share, pop, look = '') {
  const sp = state.species[id];
  return `<div class="card species" style="--c:${kin(id)}"><b>${sp.name}</b><strong>${percent(share)}</strong><small>${billions(pop * share)}${look && `. ${look}`}</small>
    ${sp.traits.length ? `<ul>${sp.traits.map((t) => { const d = describe(t, share); return `<li class="${t.good ? 'yes' : 'no'}">${d.name}<span>${d.text}</span></li>`; }).join('')}</ul>` : '<small>No strengths, no weaknesses</small>'}</div>`;
}

/** Who lives here, and how well their needs are met. */
function peopleTab(b) {
  if (!TYPES[b.type].habitable) return `<p>Nobody lives here. ${state.species[b.owner].name} work the outpost in shifts.</p>`;
  const g = G.growthOf(state, b), folk = Object.entries(b.folk).sort((x, y) => y[1] - x[1]), { fun, military } = G.needsOf(b), eats = G.eatenOn(state, b), grown = G.yieldOf(b, G.mods(state, b)).food;
  const need = (cat, name, have, want, text) => `<li>${icon(cat)}<b>${name}</b><small class="${have < want ? 'no' : ''}">${text}</small><meter min="0" max="1" low="0.7" high="0.99" optimum="1" value="${want ? Math.min(1, have / want) : 1}" aria-label="${name}"></meter></li>`;
  return `<dl class="facts"><dt>People</dt><dd>${billions(b.pop)}</dd><dt>Room for</dt><dd>${billions(G.popCap(b))}</dd><dt>Growth a year</dt><dd>${g > 0 ? `+${billions(g * G.YEAR)}` : 'None'}</dd></dl>
    <h2>Needs</h2><ul class="needs">${need('food', 'Food', grown, eats, `${(grown * G.YEAR).toFixed(1)} of ${(eats * G.YEAR).toFixed(1)} a year`)}${need('fun', 'Entertainment', fun.have, fun.want, fun.want ? `+${fun.have}% of ${fun.want.toFixed(1)}% happiness` : 'Not needed yet')}${need('military', 'Military', military.have, military.want, `for ${military.have} of ${billions(b.pop)}`)}</ul>
    <h2>Species</h2><div class="mix" aria-hidden="true">${folk.map(([id, x]) => `<i style="flex:${x};background:${kin(id)}"></i>`).join('')}</div>${folk.map(([id, x]) => speciesCard(id, x, b.pop)).join('')}`;
}

// Whether a building would take a free slot or raise one that stands.
const MARKS = {
  slot: ['New slot', '<rect x="3.5" y="3.5" width="17" height="17" stroke-dasharray="3.5 2.6"/><path d="M12 8v8M8 12h8"/>'],
  level: ['Upgrade', '<path d="M5 13l7-7 7 7M5 19l7-7 7 7"/>'],
};
/** One button that builds a building or raises it a level, with what that requires. Always three rows, so every card is equally tall. */
function raiseButton(b, id) {
  const o = G.BUILDINGS[id], n = G.levelOf(b, id), c = G.raiseCost(b, id), full = n >= G.BUILDING_MAX, [mark, path] = MARKS[n ? 'level' : 'slot'];
  const no = G.canRaise(state, b, id), purse = state.empires[ME];
  return `<button class="act pick" type="button" data-act="raise" data-n="${id}" ${no || b.work || G.shortfall(state, ME, c) ? 'disabled' : ''}>${icon(o.cat, id)}<span><b>${o.name}</b>${n ? `<small class="level">Level ${n}</small>` : ''}${full ? effects(id, n) : effects(id, 1, n)}<small>${no ?? `${cost(c, purse)} in ${span(o.days)}`}</small></span>${full ? '' : `<span class="mark">${svg(path)}<small>${mark}</small></span>`}</button>`;
}

/** The building slots of a world, and under them what can be built or upgraded, one category at a time. */
function slotColumn(b, i) {
  const mine = b.owner === ME, work = b.work, built = b.buildings, job = work && work.what !== 'level' ? work.what : null;
  const left = work ? work.at - state.day : 0, coming = job && !G.levelOf(b, job) ? [job] : [], used = built.length + coming.length;
  let html = `<h2>Buildings<small>${Math.max(0, b.slots - used)} of ${b.slots} slots free</small></h2><div class="slots">`;
  for (const id of [...built, ...coming]) {
    const it = G.BUILDINGS[id], n = G.levelOf(b, id);
    html += `<button class="tile" type="button" data-act="cat" data-n="${it.cat}" >${icon(it.cat, id)}<span><b>${it.name}</b>${n ? `<small class="level">Level ${n}</small>` : ''}${job === id ? `<small><span class="hot">${n ? 'Upgrading' : 'Building'}</span> ${span(left)} left</small>` : effects(id, n)}</span>${job === id ? progress(left, it.days, it.name) : ''}</button>`;
  }
  html += '<i class="tile free"></i>'.repeat(Math.max(0, b.slots - used)) + `</div>${developRow(b, i)}`;
  html += tabs('cat', Object.fromEntries(Object.entries(G.CATEGORIES).map(([id, name]) => [id, `${icon(id)}<small>${name}</small>`])), cat);
  const ids = Object.keys(G.BUILDINGS).filter((id) => G.BUILDINGS[id].cat === cat && (built.includes(id) || (mine && (!G.BUILDINGS[id].people || TYPES[b.type].habitable))));
  html += `<div class="picks ${cat}">`;
  if (mine) html += ids.map((id) => raiseButton(b, id)).join('');
  else for (const id of ids) html += `<div class="card mini">${icon(cat, id)}<div><b>${G.BUILDINGS[id].name}</b><small class="level">Level ${G.levelOf(b, id)}</small>${effects(id, G.levelOf(b, id))}</div></div>`;
  if (!ids.length) html += `<p>${mine ? 'Nothing of this kind can stand here: it needs a habitable world.' : 'No building of this kind here.'}</p>`;
  return `${html}</div>`;
}

function settleColumn(b, i) {
  const s = star(), t = TYPES[b.type], c = G.settleCost(b);
  let html = '<h2>Settle this world</h2>';
  if (s.ships[ME].colony) html += opt('land', i, art('colony'), 'Land a colony ship', 'Its people found the first settlement', 'Uses up the ship', G.canSettle(s, b, ME, true));
  if (G.holds(s, ME)) html += opt('settle', i, `<img class="sq" src="${portraits[i]}" alt="" width="128" height="128">`, t.habitable ? 'Found a colony' : 'Build an outpost', 'Settlers come from your worlds in this system', cost(c), G.canSettle(s, b, ME) ?? G.shortfall(state, ME, c));
  if (!s.ships[ME].colony && !G.holds(s, ME)) html += `<div class="card slot">${art('colony')}<div><b>Out of reach</b><small>You hold no world in this system. Build a colony ship in a shipyard and send it here.</small></div></div>`;
  return html + `<p>${t.habitable ? 'People live here, pay credits and can crew a shipyard.' : 'Nobody can live here. An outpost digs resources, energy and rare resources.'} It has room for ${b.slots} buildings.</p>`;
}

/** The warning of a coming eruption, the same sentence wherever the star is shown. */
function flareText(s) {
  if (!s.flare) return '';
  const hit = G.inPath(s).map((i) => s.bodies[i].name), left = s.flare.at - state.day;
  const ships = G.count(s.ships[ME]) && G.inPath(s).includes(G.anchorage(s, ME)) ? ' Your fleet is in its path: send it away or shield its world.' : '';
  return `<p class="alarm">Eruption in ${span(left)}. ${hit.length ? `It will strike ${list(hit)}.` : 'It will miss every world.'}${ships}</p>`;
}

function yardColumn(b) {
  const s = star(), t = TYPES[b.type], here = G.count(s.ships[ME]);
  const orbit = `<h2>In orbit at ${s.name}</h2><p>${here ? fleetText(s.ships[ME]) : 'None of your ships'}</p>${here ? act('body', '', 'Command the fleet', 'Split it and send it from the star view') : ''}`;
  if (b.owner !== ME && b.owner !== null) {
    const foe = G.opposition(s, ME);
    return `<h2>Held by ${owner(b.owner)}</h2><dl class="facts"><dt>Enemy guns in this system</dt><dd>${num(foe.guns)}</dd><dt>Enemy defences</dt><dd>${num(foe.defence)}</dd></dl>
      <p>Warships fight its fleet, siege ships break its defences. Send them here from the star view.</p>${conquestBlock(s, 'h2')}${orbit}${here ? '' : act('body', '', `Back to ${s.name}`, 'Send ships here from another system')}`;
  }
  if (b.owner !== ME) return `<h2>Shipyard</h2><div class="card slot mini">${icon('production', 'yard')}<div><b>Nobody builds here yet</b><small>Ships are built in a shipyard on one of your own habitable worlds.</small></div></div>${orbit}`;
  if (!b.buildings.includes('yard')) return `<h2>Shipyard</h2><div class="card slot mini">${icon('production', 'yard')}<div><b>No shipyard here</b><small>${t.habitable ? 'Build one in a free building slot to make ships on this world.' : 'Shipyards need a habitable world.'}</small></div></div>${orbit}`;
  const fast = G.levelOf(b, 'yard');
  let html = `<h2>Shipyard<small>Level ${fast} of ${G.BUILDING_MAX}</small></h2>`;
  for (const [type, o] of Object.entries(G.SHIPS)) {
    const sizes = type === 'war' ? [1, 5] : [1], no = (k) => G.canBuild(state, b, ME, type, k) ?? G.shortfall(state, ME, G.shipCost(type, k));
    html += `<div class="ship">${art(type)}<span><b>${o.name}</b><small>${o.does}</small><small>${cost(o.cost)} in ${span(Math.ceil(o.days / fast))}</small>${no(1) ? `<small class="no">${no(1)}</small>` : ''}</span>
      <span class="buy">${sizes.map((k) => `<button type="button" data-act="build" data-n="${type} ${k}" ${no(k) ? 'disabled' : ''} aria-label="Build ${k} ${o.name.toLowerCase()}${k > 1 ? 's' : ''}">Build${k > 1 ? ` ${k}` : ''}</button>`).join('')}</span></div>`;
  }
  const q = b.queue, shown = q.slice(0, 10);
  html += `<h2>In the yard<small>${q.length ? `${q.length} ordered, all done in ${span(q.reduce((sum, x) => sum + Math.ceil(x.left / fast), 0))}` : 'Idle'}</small></h2>`;
  html += q.length ? `<ol class="queue">${shown.map((x, k) => `<li>${art(x.type)}<small>${k ? G.SHIPS[x.type].name : `${span(Math.ceil(x.left / fast))} left`}</small></li>`).join('')}${q.length > shown.length ? `<li class="more">and ${q.length - shown.length} more</li>` : ''}</ol>`
    : '<p>Ordered ships leave the yard one after another and join the fleet in orbit.</p>';
  return html + orbit;
}

function tapPanel(s) {
  if (s.died !== null) return `<p class="alarm">Went nova in ${when(s.died).toLowerCase()}.</p>`;
  let html = flareText(s);
  const no = G.canTap(s, ME);
  html += '<h3>Tap the star</h3><div class="row">' + G.TAPS.map((t, i) => {
    const y = G.tapYield(s, i).ore;
    return `<button type="button" data-act="tap" data-n="${i}" aria-pressed="${!no && s.tap === i}" ${no ? 'disabled' : ''}>${t.name}<small>${i ? rate(y) : 'Rest'}</small></button>`;
  }).join('') + '</div>';
  return html + `<p class="${s.tap && s.stability < 40 ? 'alarm' : ''}">${no ?? (s.tap ? `Nova in ${span(G.daysToNova(s))} at this rate.` : 'Pays credits, resources and energy each year, and wears the star down.')}</p>`;
}

const worldRow = (b, i) => {
  const status = b.owner !== ME ? (b.owner === null ? 'Free' : owner(b.owner))
    : b.work ? `${b.work.what === 'level' ? 'Developing' : `Building ${G.BUILDINGS[b.work.what].name.toLowerCase()}`}, ${span(b.work.at - state.day)}`
      : b.queue.length ? `Shipyard: ${b.queue.length} ordered` : `${b.buildings.length} of ${b.slots} slots used`;
  return `<button class="opt world" type="button" data-act="body" data-n="${i}"><img src="${portraits[i]}" alt="" width="128" height="128"><span><b>${b.name}</b><small>${chip(b.owner)}${status} · ${TYPES[b.type].label}${b.parent === null ? '' : ', moon'}</small></span></button>`;
};
const moonText = (n) => `${n} moon${n === 1 ? '' : 's'}`;
/** One row for a planet and its moons: who holds how many of them. */
function clusterRow(p) {
  const s = star(), all = [p, ...moonsOf(p)].map((i) => s.bodies[i]);
  const tally = [...new Set(all.map((b) => b.owner))].sort((a, b) => (a ?? 9) - (b ?? 9))
    .map((e) => `${chip(e)}${all.filter((b) => b.owner === e).length} ${e === null ? 'free' : e === ME ? 'yours' : owner(e)}`).join(' · ');
  return `<button class="opt world" type="button" data-act="body" data-n="${p}"><img src="${portraits[p]}" alt="" width="128" height="128"><span><b>${s.bodies[p].name} and ${moonText(all.length - 1)}</b><small>${tally}</small></span></button>`;
}
/** The side panel while zoomed in on a planet and its moons. */
function clusterPanel() {
  const s = star(), b = s.bodies[cluster], moons = moonsOf(cluster);
  return `<h2>${b.name}</h2><p>${TYPES[b.type].label} with ${moonText(moons.length)}</p><h3>Worlds here</h3>${[cluster, ...moons].map((i) => worldRow(s.bodies[i], i)).join('')}${act('body', '', `Back to ${s.name}`, 'Esc')}`;
}

/** How the taking of this system stands, and what happens to worlds that fall. */
function conquestBlock(s, tag) {
  const c = G.conquest(state, s, ME);
  if (!c) return '';
  return `<${tag}>Conquest</${tag}><progress max="${c.total}" value="${c.held}" aria-label="Settled worlds you hold"></progress>
    <p>You hold ${c.held} of ${c.total} settled worlds. ${c.days === null ? 'Enemy ships still fight' : `${c.target.name} falls in about ${span(c.days)}`}.</p>
    <div class="row"><button type="button" data-act="stance" data-n="0" aria-pressed="${!s.plunder}">Occupy<small>Keeps people and buildings. No output for 5 years</small></button>
    <button type="button" data-act="stance" data-n="1" aria-pressed="${s.plunder}">Plunder<small>Credits and ore at once. Buildings and half the people are lost</small></button></div>`;
}

function starPanel() {
  const s = star(), mine = s.ships[ME], n = G.count(mine);
  if (!s.seen) return `<h2>Uncharted star</h2><p>${s.label}. Nothing else is known about it yet.</p>${act('view', '', 'Go to this system', '', UNCHARTED)}`;
  let html = `<h2>${s.name}</h2><p>${s.died === null ? `${s.label}, ${num(s.temp)} K` : 'Dead star'}</p><dl class="facts"><dt>Worlds held</dt><dd>${s.bodies.filter((b) => b.owner === ME).length} of ${s.bodies.length}</dd>`;
  state.empires.forEach((e, i) => { if (i !== ME && G.count(s.ships[i])) html += `<dt>${e.name}</dt><dd>${fleetText(s.ships[i])}</dd>`; });
  if (s.died === null) html += `<dt>Stability</dt><dd>${Math.ceil(s.stability)}%</dd>`;
  html += '</dl>';
  if (s.find) html += `<p>Found here: ${G.FINDS[s.find.kind].name.toLowerCase()}, ${G.FINDS[s.find.kind].gain}.</p>`;
  html += conquestBlock(s, 'h3');
  // Planets with their live pictures; a planet with moons is one row that leads into its cluster.
  if (!inGalaxy) html += `<h3>Worlds</h3>${s.bodies.map((b, i) => (b.parent !== null ? '' : moonsOf(i).length ? clusterRow(i) : worldRow(b, i))).join('')}`;
  if (n) {
    // Sliders, so that fifty ships are as quick to split as five.
    html += `<h3>Your fleet here</h3>${Object.entries(mine).filter(([, k]) => k).map(([k, have]) => {
      const take = Math.min(have, picked[k] ?? have);
      return `<label class="pick">${art(k)}<span>${G.SHIPS[k].name}s</span><input type="range" min="0" max="${have}" value="${take}" data-act="pick" data-n="${k}"><output>${take} of ${have}</output></label>`;
    }).join('')}`;
    html += act('send', '', 'Send these ships', 'Choose a destination', G.count(chosenShips()) ? null : 'Choose at least one ship');
  }
  if (s.bodies.some((b) => b.owner === ME && b.buildings.includes('yard'))) html += s.rally === null ? act('rally', '', 'Set a rally point', 'New ships fly there by themselves') : act('unrally', '', `Rally point: ${state.stars[s.rally].name}`, 'Select to clear');
  html += tapPanel(s);
  if (inGalaxy) return html + act('view', '', 'Go to this system', `${s.bodies.length} worlds and moons`);
  return html;
}

/** The order being given, against the star now selected. */
function orderPanel() {
  const to = star(), fleet = state.fleets.find((f) => f.id === order.fleet), from = state.stars[order.from];
  if (order.mode === 'redirect' && !fleet) return `<h2>Fleet arrived</h2>${act('cancel', '', 'Close', '')}`;
  const title = order.mode === 'rally' ? `Rally point for ${from.name}` : order.mode === 'send' ? `Send ${fleetText(order.ships)}` : `Redirect ${fleetText(fleet.ships)}`;
  const same = order.mode === 'redirect' ? to.id === fleet.to : to === from;
  if (same) return `<h2>${title}</h2><p>Choose a star on the map.</p>${act('cancel', '', 'Cancel', 'Esc')}`;
  const start = fleet ? G.fleetPos(state, fleet) : from, ships = fleet?.ships ?? order.ships;
  const foe = G.opposition(to, ME), free = to.bodies.filter((b) => b.owner === null).length, r = G.ruler(to);
  let html = `<h2>${title}</h2><p>To ${nameOf(to)}</p><dl class="facts"><dt>Arrives in</dt><dd>${span(Math.max(1, G.jumpDays(start, to, ships)))}</dd>`;
  let problem = null;
  if (ships) { const fuel = G.jumpFuel(start, to, ships); html += `<dt>Energy</dt><dd>${fuel}</dd>`; problem = G.shortfall(state, ME, { fuel }); }
  if (!to.seen) return `${html}</dl><p>Nothing is known about this star. The first fleet to arrive charts it.</p>${act('confirm', '', order.mode === 'rally' ? 'Set rally point' : 'Go', order.mode === 'rally' ? 'Each jump costs energy' : 'Give the order', problem)}${act('cancel', '', 'Cancel', 'Esc')}`;
  html += `<dt>Held by</dt><dd>${r === null ? (to.bodies.some((b) => b.owner !== null) ? 'Contested' : 'Nobody') : owner(r)}</dd><dt>Free worlds</dt><dd>${free}</dd>`;
  if (foe.guns) html += `<dt>Enemy ships</dt><dd>${num(foe.guns)} guns</dd>`;
  if (foe.defence) html += `<dt>Enemy defences</dt><dd>${num(foe.defence)}</dd>`;
  if (ships && (foe.guns || foe.defence)) html += `<dt>Your ships</dt><dd>${num(ships.war * G.SHIPS.war.guns + ships.siege * G.SHIPS.siege.guns)} guns</dd>`;
  html += '</dl>';
  if (to.flare) html += `<p class="alarm">Eruption there in ${span(to.flare.at - state.day)}</p>`;
  return html + act('confirm', '', order.mode === 'rally' ? 'Set rally point' : 'Go', order.mode === 'rally' ? 'Each jump costs energy' : 'Give the order', problem) + act('cancel', '', 'Cancel', 'Esc');
}

function fleetsPanel() {
  const moving = state.fleets.filter((f) => f.owner === ME).sort((a, b) => a.arrives - b.arrives), based = state.stars.filter((s) => G.count(s.ships[ME]));
  let html = '<h2>Fleets</h2>';
  if (!moving.length && !based.length) html += '<p>No ships yet. Build them on a world with a shipyard.</p>';
  if (moving.length) html += '<h3>Under way</h3>' + moving.map((f) => `<div class="fleet">${art(['colony', 'siege', 'war', 'scout'].find((k) => f.ships[k]))}<p>${fleetText(f.ships)} to ${nameOf(state.stars[f.to])}, ${span(f.arrives - state.day)}</p><div class="row">
    <button type="button" data-act="redirect" data-n="${f.id}">Redirect</button>${f.to === f.from ? '' : `<button type="button" data-act="back" data-n="${f.id}">Turn back<small>${G.jumpFuel(G.fleetPos(state, f), state.stars[f.from], f.ships)} energy</small></button>`}</div></div>`).join('');
  if (based.length) html += '<h3>In orbit</h3>' + based.map((s) => opt('goto', s.id, art(['colony', 'siege', 'war', 'scout'].find((k) => s.ships[ME][k])), s.name, fleetText(s.ships[ME]), s.flare ? 'Eruption coming' : 'In orbit')).join('');
  return html;
}

/** The waiting event, or what has happened so far. */
function eventsView() {
  const ev = state.event;
  if (!ev) return `<h2 id="events-title">Events</h2>${state.past.length ? `<ul>${state.past.slice(0, 8).map((p) => `<li>${when(p.day)}: ${p.title}<small>${p.effect ?? p.choice}</small></li>`).join('')}</ul>` : '<p>Nothing has happened yet.</p>'}<button data-act="resume" type="button">Close<small>Esc</small></button>`;
  const e = EVENTS[ev.kind], w = seat(state);
  return `<h2 id="events-title">${e.title(state, ev)}</h2><small>${when(ev.day)}, ${ev.world}</small><p>${e.text(state, ev)}</p><p class="effect">${e.effect(state, ev)}</p>${ev.sp !== undefined && w ? speciesCard(ev.sp, w.folk[ev.sp] ?? 0, w.pop, state.species[ev.sp].look) : ''}
    <button class="go" data-act="resume" type="button">Accept<small>Esc</small></button>`;
}

let held = false;
const shown = new Map(); // what each menu last drew
for (const id of ['panel', 'manage']) $(id).addEventListener('pointerdown', () => { held = true; });
addEventListener('pointerup', () => setTimeout(() => { held = false; }));

/** Put html into a menu, keeping keyboard focus and scroll where they were. */
function fill(el, html) {
  // Replacing a button between press and release would swallow the click.
  if (html === shown.get(el) || (held && el.contains(document.activeElement))) return;
  const f = document.activeElement?.closest?.(`#${el.id} [data-act]`)?.dataset;
  const next = document.createElement('template'), parts = '.portrait, .about, .col';
  next.innerHTML = html;
  const now = el.querySelectorAll(parts), then = next.content.querySelectorAll(parts);
  // What scrolls stays in place and only its contents change, so nobody loses their position.
  if (now.length && now.length === then.length) then.forEach((p, k) => { if (!p.isEqualNode(now[k])) now[k].replaceChildren(...p.childNodes); });
  else el.replaceChildren(next.content);
  shown.set(el, html);
  // Without preventScroll the browser would jump to the button that was clicked last.
  if (f) el.querySelector(`[data-act="${f.act}"][data-n="${f.n}"]`)?.focus({ preventScroll: true });
}

/** The line under the top bar: what to do next, and who is on the way to do harm. */
function goalLine() {
  if (state.over) return '';
  const g = GOALS[state.goal], [f, ...more] = incoming(state), done = Math.max(0, g.have(state));
  return `<p><b>Goal: ${g.title}</b>${g.want > 1 ? `<span>${done}${g.unit ?? ''} of ${g.want}${g.unit ?? ''}</span>` : ''}<small>${g.how}</small>${Object.entries(g.pays).map(([k, v]) => `<span class="gain yes">${stock(k)}+${v}<span class="sr"> ${G.NAMES[k]}</span></span>`).join('')}</p>`
    + (f ? `<button class="attack" type="button" data-act="goto" data-n="${f.to}">${f.n} enemy ship${f.n === 1 ? '' : 's'} at ${state.stars[f.to].name} in ${span(f.arrives - state.day)}${more.length ? `, ${more.length} more fleet${more.length === 1 ? '' : 's'}` : ''}</button>` : '');
}

function draw() {
  if (!playing) return;
  const me = state.empires[ME], inc = G.income(state, ME);
  const next = G.techNext(state, ME), mood = G.happiness(state, ME);
  $('stock').innerHTML = Object.keys(G.NAMES).filter((k) => k !== 'tech').map((k) => `<div><dt>${stock(k)}${cap(G.NAMES[k])}</dt><dd>${num(me[k])} <small class="${inc[k] < 0 ? 'no' : ''}">${rate(inc[k])}</small></dd></div>`).join('')
    + `<div><dt>${stock('happy')}Happiness</dt><dd class="${mood.now < 50 ? 'no' : ''}">${Math.round(mood.now)}% <small>${trend(mood.now, mood.goal)}</small></dd></div>`
    + `<div><dt>${stock('tech')}Technology</dt><dd>Level ${G.techLevel(state, ME)} <small>${next === null ? 'highest' : `${num(me.tech)} of ${next}`}</small></dd></div>`;
  $('goal').innerHTML = goalLine();
  $('fleets-button').setAttribute('aria-pressed', listing);
  $('day').textContent = `${when(state.day)}, month ${(state.day % G.YEAR) * (12 / G.YEAR) + 1}`;
  $('events-button').textContent = state.event ? 'Events (1)' : 'Events';
  $('events-button').classList.toggle('waiting', !!state.event);
  for (const b of $('clock').querySelectorAll('button')) b.setAttribute('aria-pressed', Number(b.dataset.n) === speed);
  $('log').innerHTML = state.log.slice(0, 5).map((l) => `<li>${when(l.day)}: ${l.text}</li>`).join('');

  const open = managing(), was = !$('manage').hidden;
  document.body.classList.toggle('managing', open);
  $('manage').hidden = !open;
  if (open) {
    if (!was) { shown.delete($('manage')); $('manage').replaceChildren(); } // a fresh menu starts at the top
    return fill($('manage'), manageView(star().bodies[selected], selected));
  }
  fill($('panel'), state.over ? `<h2>${state.over === 'won' ? 'The stars are yours' : 'Your light has gone out'}</h2><p>${when(state.day)}</p>${act('new', '', 'New universe', 'Start again')}`
    : order ? orderPanel() : listing ? fleetsPanel() : cluster !== null && !inGalaxy ? clusterPanel() : starPanel());
}

const labels = new Map(), v = new THREE.Vector3();
function label(key, pos, text, color, on, act, n, drop = 12) {
  let el = labels.get(key);
  if (!el) {
    el = document.createElement('button');
    el.type = 'button';
    if (act) Object.assign(el.dataset, { act, n }); else { el.className = 'fleet'; el.tabIndex = -1; }
    $('labels').append(el);
    labels.set(key, el);
  }
  v.copy(pos).project(camera);
  const show = text && v.z < 1 && Math.abs(v.x) < 1.1 && Math.abs(v.y) < 1.1;
  el.hidden = !show;
  if (!show) return;
  if (el.textContent !== text) el.textContent = text;
  el.style.setProperty('--c', color ?? '');
  el.classList.toggle('on', on);
  el.style.transform = `translate(${((v.x + 1) / 2) * innerWidth}px, ${((1 - v.y) / 2) * innerHeight + drop}px) translateX(-50%)`;
}

/** Is something solid between the camera and body `i`? */
function hidden(p, i) {
  const o = camera.position, dir = p.clone().sub(o), far = dir.length();
  dir.divideScalar(far);
  const blocks = (c, r) => {
    const along = v.copy(c).sub(o).dot(dir);
    return along > 0 && along < far - r * 0.5 && v.addScaledVector(dir, -along).length() < r;
  };
  return blocks(system.sun.position, system.radius) || star().bodies.some((b, k) => k !== i && blocks(system.positions[k], b.radius));
}

function drawLabels() {
  if (inGalaxy) {
    for (const s of state.stars) {
      const r = G.ruler(s), ships = G.count(s.ships[ME]) ? ` · ${G.count(s.ships[ME])}` : '';
      if (!s.seen) { label(s.id, galaxy.positions[s.id], 'Uncharted', null, s.id === starId, 'star', s.id); continue; }
      label(s.id, galaxy.positions[s.id], s.name + ships + (s.died === null && s.stability < 70 ? ` · ${Math.ceil(s.stability)}% stable` : '') + (s.flare && r === ME ? ', erupting' : ''), r === null ? null : state.empires[r].color, s.id === starId, 'star', s.id);
    }
    for (const [key, el] of labels) if (typeof key === 'object' && !state.fleets.includes(key)) { el.remove(); labels.delete(key); }
    for (const f of state.fleets) label(f, galaxy.fleetAt.get(f), `▲ ${G.count(f.ships)}`, state.empires[f.owner].color, false, null, null, -9);
    return;
  }
  const bodies = star().bodies, px = innerHeight * camera.projectionMatrix.elements[5] * 0.5;
  bodies.forEach((b, i) => {
    const p = system.positions[i], far = camera.position.distanceTo(p);
    // A moon is named only inside its cluster; from the system the planet speaks for all of them.
    const moons = b.parent === null && cluster !== i ? moonsOf(i).length : 0, room = b.parent === null || b.parent === cluster;
    label(i, p, room && !hidden(p, i) ? b.name + (moons ? ` · ${moonText(moons)}` : '') : '', b.owner === null ? null : state.empires[b.owner].color, i === selected, 'body', i, Math.min((b.radius * px) / far, innerHeight / 2.6) + 6);
  });
}

// ---- loop --------------------------------------------------------------------
let last = performance.now();
const times = []; // recent frame times, to notice a slow computer
const shift = [0, 0]; // how far the view is pushed off centre, in pixels
function frame(now) {
  requestAnimationFrame(frame);
  if (!playing && now - last < 30) return; // the title screen barely moves: 30 fps is plenty
  if (playing && times.push(now - last) === 30) {
    const scale = nextScale(uScale.value, times.splice(0));
    if (scale !== uScale.value) { uScale.value = scale; resize(); }
  }
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const before = state.day, target = state.goal, threats = incoming(state).length;
  const anchor = targetPos().clone();
  if (playing && !state.over) {
    partial += dt * speed;
    while (partial >= 1 && !(state.event?.day > before)) {
      partial--;
      G.tick(state);
      // A star dying elsewhere shows in this system's sky, in its true direction.
      for (const s of state.stars) if (s.died === state.day && s !== star() && !inGalaxy) sky.explode(galaxy.positions[s.id].clone().sub(galaxy.positions[starId]).normalize());
    }
  } else if (!playing) partial += dt; // the title screen's planets drift, but no days pass
  const day = state.day + partial;
  if (state.day !== before) {
    if (incoming(state).length > threats) { speed = Math.min(speed, 1); if (!order) hint('An enemy fleet is on its way', 5000); } // time to react
    else if (state.goal > target && !order) hint(state.log.find((l) => l.text.startsWith('Goal'))?.text ?? '', 5000);
    draw();
    if (state.event?.day > before && !document.querySelector('dialog[open]')) pause('events');
    if (Math.floor(state.day / 10) !== Math.floor(before / 10)) save();
  }

  system.update(day, inGalaxy ? 0 : dt, state.empires, camera, selected, innerHeight * renderer.getPixelRatio() * uScale.value);
  if (system.finished) { buildSystem(); draw(); }
  if (inGalaxy) galaxy.update(state, day);
  const to = targetPos();
  if (flight) {
    flight.t = instant ? 1 : Math.min(1, flight.t + dt / 1.6);
    const k = flight.t * flight.t * (3 - 2 * flight.t);
    controls.target.copy(to).addScaledVector(flight.look, 1 - k);
    // Ease distance and direction apart, so the approach neither crosses the sun nor slams in.
    const a = flight.from.length(), b = flight.to.length();
    camera.position.copy(to).add(flight.from.clone().normalize().lerp(flight.to.clone().normalize(), k).normalize().multiplyScalar(a * (b / a) ** k));
    if (flight.t === 1) { controls.minDistance = flight.min; flight = null; }
  } else {
    if (inGalaxy) { v.copy(to).sub(controls.target).multiplyScalar(1 - Math.exp(-dt * 5)); } else v.copy(to).sub(anchor);
    controls.target.add(v);
    camera.position.add(v);
  }
  // A managed world sits in the menu's picture window, not at the centre of the screen.
  const win = managing() && $('manage').querySelector('.portrait')?.getBoundingClientRect();
  const goal = win ? [innerWidth / 2 - (win.left + win.width / 2), innerHeight / 2 - (win.top + win.height / 2)] : [0, 0];
  const ease = instant ? 1 : 1 - Math.exp(-dt * 7);
  shift[0] += (goal[0] - shift[0]) * ease;
  shift[1] += (goal[1] - shift[1]) * ease;
  if (Math.abs(shift[0]) + Math.abs(shift[1]) > 0.5) camera.setViewOffset(innerWidth, innerHeight, shift[0], shift[1], innerWidth, innerHeight); else camera.clearViewOffset();
  // A managed world is a fixed picture that turns slowly by itself: no dragging, no zooming.
  controls.enabled = !managing();
  if (managing()) system.turn += dt * 0.06;
  controls.update();
  const gap = camera.position.distanceTo(controls.target);
  camera.near = inGalaxy ? 1 : Math.max(0.005, gap * 0.03);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  sky.update(dt, camera, inGalaxy ? 0 : system.shared.uFlare.value, system.color);
  if (playing) drawLabels();
  if (hintUntil < now) $('hint').hidden = true;
  composer.render(dt);
}

/** The title screen: low over the home sun, the rest is dark. */
function showTitle() {
  endOrder();
  listing = false;
  if (playing) openStar(state.homes[ME]); // at start-up it is open already
  playing = false;
  document.body.classList.add('titled');
  $('continue').hidden = !!state.over;
  const r = star().radius;
  controls.target.set(-r * 1.1, r * 0.2, 0);
  camera.position.set(-r * 1.4, r * 0.7, r * 4.6);
}
const saved = load(), resumable = saved && !saved.over;
begin(resumable ? saved : G.newGame(Math.floor(Math.random() * 2 ** 31)));
showTitle();
$('continue').hidden = !resumable;
requestAnimationFrame(frame);

// For the browser console and screenshots.
window.worlds = { get state() { return state; }, get system() { return system; }, sky, focus, openStar, camera, controls };
