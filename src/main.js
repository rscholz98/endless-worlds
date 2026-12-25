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
import { EVENTS, choose, seat } from './events.js';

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
  choose: (d) => { const no = choose(state, Number(d.n)); if (no) return attempt(no); $('events').close(); save(); },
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
  address: () => attempt(G.address(state, star().bodies[selected], ME)),
  stance: (d) => attempt(G.setStance(star(), d.n === '1')),
  policy: (d) => attempt(G.setPolicy(star().bodies[selected], d.n, ME)),
  resettle: (d) => attempt(G.resettle(state, star(), star().bodies[selected], star().bodies[d.n], ME)),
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
for (const id of ['menu', 'events']) $(id).addEventListener('close', () => { speed = resumed; draw(); });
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
};
const stock = (k) => `<i class="res ${k}">${svg(STOCKS[k])}</i>`;
const cost = (c) => Object.entries(c).map(([k, v]) => `<span class="cost">${stock(k)}${v}<span class="sr"> ${G.NAMES[k]}</span></span>`).join(' ');
const owner = (e) => (e === null ? 'Unclaimed' : state.empires[e].name);
const list = (names) => new Intl.ListFormat('en').format(names);
const { span } = G;
const when = (day) => `Year ${Math.floor(day / G.YEAR)}`;
const fleetText = (ships) => list(Object.entries(ships).filter(([, n]) => n).map(([k, n]) => `${n} ${G.SHIPS[k].name.toLowerCase()}${n === 1 ? '' : 's'}`));
const art = (name) => `<img src="art/${name}.webp" alt="" width="960" height="540" decoding="sync">`;
// One two-colour drawing per building: outline and tint in its own colour, class "a" in the second (style.css).
const DRAWN = {
  yard: '<path d="M7.500 11.500L4 15.500V20l4-2.500M16.500 11.500l3.500 4V20l-4-2.500"/><path d="M12 2c3.500 3 4.500 7 4.500 12v3.500h-9V14c0-5 1-9 4.500-12z"/><circle class="a" cx="12" cy="9.500" r="1.700"/><path class="a" d="M10 19.500h4L12 23z"/>',
  mine: '<path d="M11 8.500h2.400V21.500H11z"/><path class="a" d="M2.500 10.500C6 4 18 4 21.500 10.500 17 7.800 7 7.800 2.500 10.500z"/>',
  trade: '<path d="M3 10.500h18V20H3z"/><path d="M9 10.500V20M15 10.500V20"/><path class="a" d="M4 6h12.500V3.500L21 7l-4.500 1.500H4z"/>',
  drill: '<path d="M5.500 3h13v5h-13z"/><path d="M7.500 8h9L12 22z"/><path class="a" d="M8.500 11h7l-.8 2.500H9.300zM10 15.700h4l-.7 2.300h-2.600z"/>',
  factory: '<path d="M2.500 21V11l5.500 3.500V11l5.500 3.500V4h4.500l1.500 17z"/><path class="a" d="M5.500 17h2v1.800h-2zM10 17h2v1.800h-2zM14.500 17h2v1.800h-2z"/>',
  farm: '<path d="M12 13.500c0-5 3.500-8.500 9-8.500 0 5.500-3.500 8.500-9 8.500z"/><path d="M12 16.500c0-3.800-3-6.500-8-6.500 0 4 3 6.500 8 6.500z"/><path d="M12 21V12"/><path class="a" d="M4.500 20.500h15v1.500h-15z"/>',
  lab: '<path d="M9 3h6M10 3v6.500L4.500 19a1.500 1.500 0 0 0 1.300 2.500h12.400a1.500 1.500 0 0 0 1.300-2.500L14 9.500V3"/><path class="a" d="M8 15.500h8l2.200 4H5.800z"/>',
  temple: '<path d="M12 2l4 7-1.500 10.500h-5L8 9z"/><path d="M4.500 19.500h15V22h-15z"/><path class="a" d="M12 6l1.700 3.200L12 14l-1.700-4.800z"/>',
  grid: '<circle cx="12" cy="12" r="8"/><path d="M12 1.500V7m0 10v5.500M1.500 12H7m10 0h5.500"/><circle class="a" cx="12" cy="12" r="2.600"/>',
  shield: '<path d="M12 2.500l8 3v6c0 5-3.500 8.500-8 10.500-4.500-2-8-5.500-8-10.500v-6z"/><path class="a" d="M12 7l1.400 3.200 3.400.3-2.600 2.200.8 3.400-3-1.800-3 1.800.8-3.400-2.600-2.200 3.400-.3z"/>',
};
// A category is shown by its best-known building.
const FACE = { defence: 'shield', production: 'factory', food: 'farm', ideology: 'temple', research: 'lab' };
const icon = (cat, id = FACE[cat]) => `<i class="ico ${id}">${svg(DRAWN[id])}</i>`;
const chip = (e) => (e === null ? '' : `<i class="chip" style="background:${state.empires[e].color}"></i>`);
/** A picture row that is one button: title, what it does, the terms, and why not if it is refused. */
const opt = (name, n, picture, title, does, terms, problem) =>
  `<button class="opt" type="button" data-act="${name}" data-n="${n}" ${problem ? 'disabled' : ''}>${picture}<span><b>${title}</b><small>${does}</small><small>${terms}</small>${problem ? `<small class="no">${problem}</small>` : ''}</span></button>`;
const act = (name, n, title, sub, problem) =>
  `<button class="act" type="button" data-act="${name}" data-n="${n}" ${problem ? 'disabled' : ''}>${title}<small>${problem ?? sub}</small></button>`;

function worldFacts(b) {
  const y = G.yieldOf(b.owner === null ? { ...b, level: 1, pop: 0 } : b, b.owner === null ? undefined : G.mods(state, b));
  const facts = [['Held by', chip(b.owner) + owner(b.owner)]], idle = G.unrest(state, b), food = b.owner === ME && state.empires[ME].crisis?.until - state.day;
  let meter = '';
  if (b.owner !== null) {
    if (b.pop) facts.push(['People', billions(b.pop)]);
    facts.push(['Defence', `${num(b.def)} of ${G.maxDef(b)}`]);
    const goal = G.stabilityGoal(state, b), now = Math.round(b.stab);
    facts.push(['Stability', `${now}%${goal > now ? ', rising' : goal < now ? ', falling' : ''}`]);
    meter = `<meter min="0" max="100" low="40" high="70" optimum="100" value="${now}" aria-label="Stability"></meter>`;
  }
  const gains = Object.keys(G.NAMES).filter((k) => y[k] > 0).map((k) => `<li>${stock(k)}<b>${rate(y[k])}</b><small>${cap(G.NAMES[k])}</small></li>`).join('');
  return `${food > 0 ? `<p class="alarm">Food crisis for another ${span(food)}.</p>` : ''}<dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>${meter}
    <h2>Output a year${b.owner === null ? '<small>Once settled</small>' : ''}</h2>${idle ? `<p class="alarm">Unrest: no output for ${span(idle)}.</p>` : `<ul class="yields">${gains}</ul>`}`;
}

/** The tabs of the first column: name, and what it shows for a settled world. New ones only need a line here. */
const TABS = {
  overview: ['Overview', (b, i) => worldFacts(b) + (b.owner === null ? '' : townsBlock(b, i))],
  people: ['Population', (b) => (b.owner === null ? '<p>Nobody lives here yet.</p>' : peopleTab(b))],
};
const tabs = (name, list, open) => `<div class="tabs ${name}">${Object.entries(list).map(([id, html]) => `<button type="button" data-act="${name}" data-n="${id}" aria-pressed="${id === open}">${html}</button>`).join('')}</div>`;

/** The full menu of one world: the live planet and its figures, its building slots, its shipyard. */
function manageView(b, i) {
  const s = star(), t = TYPES[b.type], n = s.bodies.length, prev = s.bodies[(i + n - 1) % n], next = s.bodies[(i + 1) % n];
  return `<div class="first"><div class="portrait">${state.log[0] ? `<small>${when(state.log[0].day)}: ${state.log[0].text}</small>` : ''}</div><div class="about">
      ${flareText(s)}<h1>${b.name}</h1><p>${t.label}${b.parent === null ? '' : ', moon'}. ${t.habitable ? 'Habitable.' : 'Not habitable: outpost only.'}</p>
      ${tabs('tab', Object.fromEntries(Object.entries(TABS).map(([id, [name]]) => [id, name])), tab)}${TABS[tab][1](b, i)}
      <div class="row"><button type="button" data-act="body" data-n="${(i + n - 1) % n}">Previous world<small>${prev.name}</small></button><button type="button" data-act="body" data-n="${(i + 1) % n}">Next world<small>${next.name}</small></button></div>
      <button class="act" type="button" data-act="body" data-n="">Back to ${cluster === null ? s.name : `${s.bodies[cluster].name} and its moons`}<small>Esc</small></button></div></div>
    <div class="col">${b.owner === null ? settleColumn(b, i) : slotColumn(b)}</div>
    <div class="col">${yardColumn(b)}</div>`;
}

const progress = (left, total, label) => `<progress max="${total}" value="${total - left}" aria-label="${label}"></progress>`;

const mini = (picture, title, line, extra = '') => `<div class="card mini">${picture}<div><b>${title}</b><small>${line}</small>${extra}</div></div>`;
const many = (name, n) => (n === 1 ? name : name.endsWith('y') ? `${name.slice(0, -1)}ies` : name.endsWith('s') ? `${name}es` : `${name}s`);

/** The towns a world has grown, and the next step of development. */
function townsBlock(b, i) {
  const mine = b.owner === ME, live = TYPES[b.type].habitable, work = b.work;
  let html = `<h2>Settlements<small>Development ${b.level} of ${G.MAX_LEVEL}</small></h2>
    <dl class="facts">${G.settlements(b).map((t) => `<dt>${many(t.name, t.n)}</dt><dd>${t.n}</dd>`).join('')}</dl>`;
  if (work?.what === 'level') {
    const left = work.at - state.day;
    html += `<div class="card slot mini"><div><b>Developing to level ${b.level + 1}</b><small><span class="hot">Working</span> ${span(left)} left</small>${progress(left, G.workDays(state, b, G.DEVELOP_DAYS), 'Development')}</div></div>`;
  } else if (mine && b.level < G.MAX_LEVEL) {
    const c = G.upgradeCost(b);
    html += act('upgrade', i, `Develop to level ${b.level + 1}`, `More output${live ? ', room for more people and larger cities' : ''}. ${cost(c)} in ${span(G.workDays(state, b, G.DEVELOP_DAYS))}`, work ? 'Builders are busy' : G.shortfall(state, ME, c));
  } else if (mine) html += '<p>Fully developed.</p>';
  return html;
}

// One colour per species: the empires' own first, then those who arrived.
const KIN = ['#ffd27a', '#ff9ecb', '#8fb8ff', '#b7e36a', '#ff9a5c', '#7de0ff'];
const kin = (id) => state.empires[id]?.color ?? KIN[(id - state.empires.length) % KIN.length];
const percent = (x) => `${Math.round(x * 1000) / 10}%`;
const billions = (n) => (n < 1 ? `${Math.round(n * 1000)} million` : `${n.toFixed(1)} billion`);
/** One species on a world: its share, and what its traits do here at that share. */
function speciesCard(id, share, pop) {
  const sp = state.species[id];
  return `<div class="card species" style="--c:${kin(id)}"><b>${sp.name}</b><strong>${percent(share)}</strong><small>${billions(pop * share)}. ${sp.look}</small>
    ${sp.traits.length ? `<ul>${sp.traits.map((t) => { const d = describe(t, share); return `<li class="${t.good ? 'yes' : 'no'}">${d.name}<span>${d.text}</span></li>`; }).join('')}</ul>` : '<small>No strengths, no weaknesses</small>'}</div>`;
}

/** Who lives here and what they are told to do. */
function peopleTab(b) {
  const s = star(), mine = b.owner === ME;
  if (!TYPES[b.type].habitable) return `<p>Nobody lives here. ${state.species[b.owner].name} work the outpost in shifts.</p>${calmButton(b)}`;
  const g = G.growthOf(state, b), folk = Object.entries(b.folk).sort((x, y) => y[1] - x[1]);
  let html = `<dl class="facts"><dt>People</dt><dd>${billions(b.pop)}</dd><dt>Room for</dt><dd>${billions(G.popCap(b))}</dd><dt>Growth a year</dt><dd>${g > 0 ? `+${billions(g * G.YEAR)}` : 'None'}</dd></dl>
    <div class="mix" aria-hidden="true">${folk.map(([id, x]) => `<i style="flex:${x};background:${kin(id)}"></i>`).join('')}</div>${folk.map(([id, x]) => speciesCard(id, x, b.pop)).join('')}`;
  if (mine) {
    html += `<h2>Policy</h2><div class="row">${Object.entries(G.POLICIES).map(([id, p]) => `<button type="button" data-act="policy" data-n="${id}" aria-pressed="${b.policy === id}">${p.name}<small>${p.does}</small></button>`).join('')}</div>${calmButton(b)}`;
    s.bodies.forEach((o, j) => {
      if (o !== b && o.owner === ME && TYPES[o.type].habitable) html += act('resettle', j, `Move a billion people to ${o.name}`, `${cost(G.resettleCost)}. ${billions(o.pop)} of ${billions(G.popCap(o))} live there`, G.canResettle(s, b, o, ME) ?? G.shortfall(state, ME, G.resettleCost));
    });
  }
  return html;
}
const calmButton = (b) => (b.owner === ME && b.stab < 100 ? act('address', '', 'Address the people', `+20% stability. ${cost(G.addressCost)}`, G.shortfall(state, ME, G.addressCost)) : '');

// Whether a building would take a free slot or raise one that stands.
const MARKS = {
  slot: ['New slot', '<rect x="3.5" y="3.5" width="17" height="17" stroke-dasharray="3.5 2.6"/><path d="M12 8v8M8 12h8"/>'],
  level: ['Upgrade', '<path d="M5 13l7-7 7 7M5 19l7-7 7 7"/>'],
};
/** One button that builds a building or raises it a level, with what that gives and costs. */
function raiseButton(b, id) {
  const o = G.BUILDINGS[id], n = G.levelOf(b, id), c = G.raiseCost(b, id), full = n >= G.BUILDING_MAX, [mark, path] = MARKS[n ? 'level' : 'slot'];
  const no = full ? null : (b.work && 'Builders are busy') || G.canRaise(state, b, id) || G.shortfall(state, ME, c);
  return `<button class="act pick" type="button" data-act="raise" data-n="${id}" ${no || full ? 'disabled' : ''}>${icon(o.cat, id)}<span><b>${o.name}</b>${n ? `<small class="${o.cat}">Level ${n}</small>` : ''}<small>${full ? o.does(n) : n ? `Level ${n + 1}: ${o.does(n + 1)}` : o.does(1)}</small>${full ? '<small>Fully upgraded</small>' : `<small>${cost(c)} in ${span(G.workDays(state, b, o.days))}</small>`}${no ? `<small class="no">${no}</small>` : ''}</span>${full ? '' : `<span class="mark">${svg(path)}<small>${mark}</small></span>`}</button>`;
}

/** The building slots of a world, and under them what can be built or upgraded, one category at a time. */
function slotColumn(b) {
  const mine = b.owner === ME, work = b.work, built = b.buildings, job = work && work.what !== 'level' ? work.what : null;
  const left = work ? work.at - state.day : 0, coming = job && !G.levelOf(b, job) ? [job] : [], used = built.length + coming.length;
  let html = `<h2>Buildings<small>${Math.max(0, b.slots - used)} of ${b.slots} slots free</small></h2><div class="slots">`;
  for (const id of [...built, ...coming]) {
    const it = G.BUILDINGS[id], n = G.levelOf(b, id);
    html += `<button class="tile" type="button" data-act="cat" data-n="${it.cat}" aria-label="${it.name}, ${n ? `level ${n}` : 'under construction'}">${icon(it.cat, id)}<b>${it.name}</b><small>${job === id ? '<span class="hot">Building</span>' : `Level ${n}`}</small></button>`;
  }
  html += '<i class="tile free"></i>'.repeat(Math.max(0, b.slots - used)) + '</div>';
  if (job) {
    const w = G.BUILDINGS[job], n = G.levelOf(b, job);
    html += `<div class="card mini">${icon(w.cat, job)}<div><b>${n ? `Upgrading ${w.name.toLowerCase()} to level ${n + 1}` : `Building ${w.name.toLowerCase()}`}</b><small><span class="hot">Working</span> ${span(left)} left</small>${progress(left, G.workDays(state, b, w.days), w.name)}</div></div>`;
  }
  html += tabs('cat', Object.fromEntries(Object.entries(G.CATEGORIES).map(([id, name]) => [id, `${icon(id)}<small>${name}</small>`])), cat);
  const ids = Object.keys(G.BUILDINGS).filter((id) => G.BUILDINGS[id].cat === cat && (built.includes(id) || (mine && (!G.BUILDINGS[id].people || TYPES[b.type].habitable))));
  html += `<div class="picks ${cat}">`;
  if (mine) html += ids.map((id) => raiseButton(b, id)).join('');
  else for (const id of ids) html += `<div class="card mini">${icon(cat, id)}<div><b>${G.BUILDINGS[id].name}</b><small>Level ${G.levelOf(b, id)}: ${G.BUILDINGS[id].does(G.levelOf(b, id))}</small></div></div>`;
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
  if (s.died !== null) return `<p class="alarm">Went nova in ${when(s.died).toLowerCase()}. It no longer counts toward victory.</p>`;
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

/** The waiting event with its choices, or what has happened so far. */
function eventsView() {
  const ev = state.event, me = state.empires[ME], crisis = me.crisis?.until > state.day ? `<p class="alarm">Food crisis for another ${span(me.crisis.until - state.day)}.</p>` : '';
  const past = state.past.length ? `<h3>Decided</h3><ul>${state.past.slice(0, 8).map((p) => `<li>${when(p.day)}: ${p.title}<small>${p.choice}</small></li>`).join('')}</ul>` : '';
  if (!ev) return `<h2 id="events-title">Events</h2>${crisis || '<p>Nothing needs a decision.</p>'}${past}<button data-act="resume" type="button">Close<small>Esc</small></button>`;
  const e = EVENTS[ev.kind], w = seat(state);
  return `<h2 id="events-title">${e.title(state, ev)}</h2><small>${when(ev.day)}, ${ev.world}</small><p>${e.text(state, ev)}</p>${ev.sp !== undefined && w ? speciesCard(ev.sp, w.folk[ev.sp] ?? 0, w.pop) : ''}
    ${e.choices.map((c, i) => act('choose', i, c.label, `${c.does}${c.cost ? `. Costs&ensp;${cost(c.cost)}` : ''}`, c.cost && G.shortfall(state, ME, c.cost))).join('')}
    <button data-act="resume" type="button">Decide later<small>Esc</small></button>`;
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

function draw() {
  if (!playing) return;
  const me = state.empires[ME], inc = G.income(state, ME);
  const next = G.techNext(state, ME);
  $('stock').innerHTML = Object.keys(G.NAMES).filter((k) => k !== 'tech').map((k) => `<div><dt>${stock(k)}${cap(G.NAMES[k])}</dt><dd>${num(me[k])} <small class="${inc[k] < 0 ? 'no' : ''}">${rate(inc[k])}</small></dd></div>`).join('')
    + `<div><dt>${stock('tech')}Technology</dt><dd>Level ${G.techLevel(state, ME)} <small>${next === null ? 'highest' : `${num(me.tech)} of ${next}`}</small></dd></div>`
    + `<div><dt>Systems</dt><dd>${G.ruled(state, ME)} <small>of ${Math.ceil(state.stars.length * G.WIN_SHARE)} to win</small></dd></div>`;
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
  const before = state.day;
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
