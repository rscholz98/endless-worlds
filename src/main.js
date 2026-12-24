import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import * as G from './game.js';
import { TYPES } from './universe.js';
import { SystemView } from './system_view.js';
import { GalaxyView } from './galaxy_view.js';
import { Sky } from './sky.js';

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
  composer.setPixelRatio(renderer.getPixelRatio());
  composer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

// ---- session -------------------------------------------------------------
let state, system, galaxy;
let inGalaxy = false, starId = 0, selected = null; // selected: body index, or null for the star itself
let speed = 1, partial = 0, sending = null, hintUntil = 0, playing = false;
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
  state = G.addTapping(next);
  partial = 0;
  sending = null;
  galaxy?.dispose();
  if (galaxy) scene.remove(galaxy.group);
  galaxy = new GalaxyView(state);
  scene.add(galaxy.group);
  openStar(state.homes[ME]);
}

function openStar(id) {
  starId = id;
  buildSystem();
  setView(false);
}

function buildSystem() {
  if (system) { scene.remove(system.group); system.dispose(); }
  system = new SystemView(star());
  scene.add(system.group);
  system.update(state.day + partial, 0, state.empires, camera, null, innerHeight);
}

function setView(map) {
  inGalaxy = map;
  galaxy.group.visible = map;
  system.group.visible = !map;
  selected = null;
  flight = null;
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

const targetPos = () => (inGalaxy ? galaxy.positions[starId] : selected === null ? new THREE.Vector3() : system.positions[selected]);

function focus(index) {
  selected = index;
  const r = index === null ? state.stars[starId].radius : state.stars[starId].bodies[index].radius;
  controls.minDistance = 0.01;
  // Come in from the side so the line between day and night is in view.
  const p = targetPos(), dir = index === null ? new THREE.Vector3(0.4, 0.22, 0.9) : p.clone().negate().normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.95).add(new THREE.Vector3(0, 0.22, 0));
  const ringed = index !== null && state.stars[starId].bodies[index].ring;
  flight = { t: 0, from: camera.position.clone().sub(p), look: controls.target.clone().sub(p), to: dir.normalize().multiplyScalar(r * (ringed ? 8.5 : 5)), min: r * 1.25 };
  draw();
}

// ---- actions ---------------------------------------------------------------
function hint(text, ms = 2600) {
  $('hint').textContent = text;
  $('hint').hidden = false;
  hintUntil = performance.now() + ms;
}
const attempt = (problem) => { if (problem) hint(problem); draw(); };

function chooseStar(id) {
  if (sending) {
    const from = state.stars[sending.from], to = state.stars[id], ships = Math.min(sending.ships, from.ships[ME]);
    const problem = G.sendFleet(state, from, to, ships, ME);
    if (!problem) { hint(`Fleet of ${ships} left for ${to.name}, ${G.jumpDays(from, to)} days`); sending = null; }
    else hint(problem);
  }
  starId = id;
  draw();
}

const actions = {
  new: () => { begin(G.newGame(Math.floor(Math.random() * 2 ** 31))); play(); },
  continue: () => play(),
  view: () => { sending = null; $('hint').hidden = true; if (inGalaxy) openStar(starId); else setView(true); },
  speed: (d) => { speed = Number(d.n); draw(); },
  star: (d) => chooseStar(Number(d.n)),
  body: (d) => focus(d.n === '' ? null : Number(d.n)),
  settle: (d) => attempt(G.settle(state, star(), star().bodies[d.n], ME)),
  upgrade: (d) => attempt(G.upgrade(state, star().bodies[d.n], ME)),
  tap: (d) => attempt(G.setTap(star(), Number(d.n), ME)),
  build: (d) => attempt(G.buildShips(state, star(), ME, Number(d.n))),
  send: (d) => {
    sending = { from: starId, ships: Number(d.n) };
    if (!inGalaxy) setView(true);
    hint(`Choose a destination for ${d.n} ship${d.n === '1' ? '' : 's'}. Esc cancels.`, 1e9);
    draw();
  },
};
const star = () => state.stars[starId];

function play() {
  playing = true;
  document.body.classList.remove('titled');
  speed = 1;
  save();
  draw();
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  held = false; // the click has landed, so the panel may redraw
  if (b) actions[b.dataset.act](b.dataset);
});
addEventListener('keydown', (e) => {
  if (!playing) return;
  if (e.key === 'Escape') {
    if (sending) { sending = null; $('hint').hidden = true; draw(); } else if (!inGalaxy) focus(null);
  }
  if (e.key === ' ' && !e.target.closest('button')) { e.preventDefault(); actions.speed({ n: speed ? 0 : 1 }); }
  if (e.key === 'm') actions.view();
});

// Click a world directly. A drag that turns the camera is not a click.
let down = null;
const canvas = renderer.domElement, ray = new THREE.Raycaster();
canvas.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; flight = null; });
canvas.addEventListener('pointerup', (e) => {
  if (!playing || inGalaxy || !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
  ray.setFromCamera(new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2), camera);
  const hit = ray.intersectObjects([system.sun, ...system.worlds.map((w) => w.mesh)], false)[0];
  if (hit) focus(hit.object.userData.body ?? null);
});

// ---- interface -------------------------------------------------------------
const num = (n) => Math.floor(n).toLocaleString('en');
const rate = (n) => `+${n.toFixed(1)}`;
const cost = (c) => Object.entries(c).map(([k, v]) => `${v} ${k}`).join(', ');
const owner = (e) => (e === null ? 'Unclaimed' : state.empires[e].name);
const list = (names) => new Intl.ListFormat('en').format(names);
const act = (name, n, title, sub, problem) =>
  `<button class="act" type="button" data-act="${name}" data-n="${n}" ${problem ? 'disabled' : ''}>${title}<small>${problem ?? sub}</small></button>`;

function bodyPanel(b, i) {
  const t = TYPES[b.type], y = G.yieldOf(b.owner === null ? { ...b, level: 1, pop: 0 } : b);
  const facts = [['Held by', owner(b.owner)]];
  if (b.owner !== null) {
    facts.push(['Development', `${b.level} of ${G.MAX_LEVEL}`], ['Defence', `${num(b.def)} of ${G.maxDef(b)}`]);
    if (t.habitable) facts.push(['Population', `${b.pop.toFixed(1)} million`]);
  }
  for (const k of ['credits', 'ore', 'fuel']) if (y[k] > 0) facts.push([`${k[0].toUpperCase()}${k.slice(1)} a day`, rate(y[k])]);
  let html = `<h2>${b.name}</h2><p>${t.label}${b.parent === null ? '' : ', moon'}. ${t.habitable ? 'Habitable.' : 'Not habitable: outpost only.'}</p>
    <dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>`;
  if (b.owner === null) {
    const c = G.settleCost(b);
    html += act('settle', i, t.habitable ? 'Found a colony' : 'Build an outpost', cost(c), G.canSettle(star(), b, ME) ?? G.shortfall(state, ME, c));
  } else if (b.owner === ME) {
    const c = G.upgradeCost(b), full = b.level >= G.MAX_LEVEL;
    html += act('upgrade', i, 'Develop', cost(c), full ? 'Fully developed' : G.shortfall(state, ME, c));
  }
  return html;
}

function tapPanel(s) {
  if (s.died !== null) return `<p class="alarm">Went nova on day ${s.died}. It no longer counts toward victory.</p>`;
  let html = '';
  if (s.flare) {
    const hit = G.inPath(s).map((i) => s.bodies[i].name), days = s.flare.at - state.day;
    const ships = s.ships[ME] && G.inPath(s).includes(G.anchorage(s, ME)) ? ' Your fleet is in its path: send it away.' : '';
    html += `<p class="alarm">Eruption in ${days} day${days === 1 ? '' : 's'}. ${hit.length ? `It will strike ${list(hit)}.` : 'It will miss every world.'}${ships}</p>`;
  }
  const no = G.canTap(s, ME);
  html += '<h3>Tap the star</h3><div class="row">' + G.TAPS.map((t, i) => {
    const y = G.tapYield(s, i).ore;
    return `<button type="button" data-act="tap" data-n="${i}" aria-pressed="${!no && s.tap === i}" ${no ? 'disabled' : ''}>${t.name}<small>${i ? rate(y) : 'Rest'}</small></button>`;
  }).join('') + '</div>';
  return html + `<p class="${s.tap && s.stability < 40 ? 'alarm' : ''}">${no ?? (s.tap ? `Nova in ${G.daysToNova(s)} days at this rate.` : 'Pays credits, ore and fuel each day, and wears the star down.')}</p>`;
}

function starPanel() {
  const s = star(), n = s.ships[ME];
  let html = `<h2>${s.name}</h2><p>${s.died === null ? `${s.label}, ${num(s.temp)} K` : 'Dead star'}</p><dl class="facts"><dt>Worlds held</dt><dd>${s.bodies.filter((b) => b.owner === ME).length} of ${s.bodies.length}</dd>`;
  state.empires.forEach((e, i) => { if (s.ships[i]) html += `<dt>${i === ME ? 'Your ships' : `${e.name} ships`}</dt><dd>${s.ships[i]}</dd>`; });
  if (s.died === null) html += `<dt>Stability</dt><dd>${Math.ceil(s.stability)}%</dd>`;
  html += '</dl>' + tapPanel(s);
  if (!G.canBuild(s, ME)) html += [1, 5].map((k) => act('build', k, `Build ${k} ship${k > 1 ? 's' : ''}`, cost(G.shipCost(k)), G.shortfall(state, ME, G.shipCost(k)))).join('');
  if (n) {
    const sizes = [...new Set([1, Math.ceil(n / 2), n])];
    html += `<h3>Send a fleet</h3><div class="row">${sizes.map((k) => `<button type="button" data-act="send" data-n="${k}" aria-label="Send ${k} ships">${k}</button>`).join('')}</div>`;
  }
  if (sending && sending.from !== s.id) html += `<p>${G.jumpDays(state.stars[sending.from], s)} days away</p>`;
  if (inGalaxy) html += act('view', '', 'Go to this system', `${s.bodies.length} worlds and moons`);
  return html;
}

let panelHtml = '', held = false;
$('panel').addEventListener('pointerdown', () => { held = true; });
addEventListener('pointerup', () => setTimeout(() => { held = false; }));

function draw() {
  if (!playing) return;
  const me = state.empires[ME], inc = G.income(state, ME);
  $('stock').innerHTML = ['credits', 'ore', 'fuel'].map((k) => `<div><dt>${k[0].toUpperCase()}${k.slice(1)}</dt><dd>${num(me[k])} <small>${rate(inc[k])}</small></dd></div>`).join('')
    + `<div><dt>Systems</dt><dd>${G.ruled(state, ME)} <small>of ${Math.ceil(state.stars.length * G.WIN_SHARE)} to win</small></dd></div>`;
  $('day').textContent = `Day ${state.day}`;
  for (const b of $('clock').querySelectorAll('button')) b.setAttribute('aria-pressed', Number(b.dataset.n) === speed);
  $('log').innerHTML = state.log.slice(0, 5).map((l) => `<li>Day ${l.day}: ${l.text}</li>`).join('');

  let html = selected === null || inGalaxy ? starPanel() : bodyPanel(star().bodies[selected], selected);
  if (state.over) html = `<h2>${state.over === 'won' ? 'The stars are yours' : 'Your light has gone out'}</h2><p>Day ${state.day}</p>${act('new', '', 'New universe', 'Start again')}`;
  // Replacing a button between press and release would swallow the click.
  if (html === panelHtml || (held && $('panel').contains(document.activeElement))) return;
  const f = document.activeElement?.closest?.('#panel [data-act]')?.dataset;
  const key = f && `#panel [data-act="${f.act}"][data-n="${f.n}"]`;
  $('panel').innerHTML = panelHtml = html;
  if (key) $('panel').querySelector(key)?.focus();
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
      const r = G.ruler(s), ships = s.ships[ME] ? ` · ${s.ships[ME]}` : '';
      label(s.id, galaxy.positions[s.id], s.name + ships + (s.died === null && s.stability < 70 ? ` · ${Math.ceil(s.stability)}% stable` : '') + (s.flare && r === ME ? ', erupting' : ''), r === null ? null : state.empires[r].color, s.id === starId, 'star', s.id);
    }
    for (const [key, el] of labels) if (typeof key === 'object' && !state.fleets.includes(key)) { el.remove(); labels.delete(key); }
    for (const f of state.fleets) label(f, galaxy.fleetAt.get(f), `▲ ${f.ships}`, state.empires[f.owner].color, false, null, null, -9);
    return;
  }
  const bodies = star().bodies, px = innerHeight * camera.projectionMatrix.elements[5] * 0.5;
  bodies.forEach((b, i) => {
    const p = system.positions[i], far = camera.position.distanceTo(p);
    // A moon's name shows once there is room between it and its planet.
    const room = b.parent === null || (b.orbit * px) / far > 60;
    label(i, p, room && !hidden(p, i) ? b.name : '', b.owner === null ? null : state.empires[b.owner].color, i === selected, 'body', i, Math.min((b.radius * px) / far, innerHeight / 2.6) + 6);
  });
}

// ---- loop --------------------------------------------------------------------
let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  if (!playing && now - last < 30) return; // the title screen barely moves: 30 fps is plenty
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  const before = state.day;
  const anchor = targetPos().clone();
  if (playing && !state.over) {
    partial += dt * speed;
    while (partial >= 1) {
      partial--;
      G.tick(state);
      // A star dying elsewhere shows in this system's sky, in its true direction.
      for (const s of state.stars) if (s.died === state.day && s !== star() && !inGalaxy) sky.explode(galaxy.positions[s.id].clone().sub(galaxy.positions[starId]).normalize());
    }
  } else if (!playing) partial += dt; // the title screen's planets drift, but no days pass
  const day = state.day + partial;
  if (state.day !== before) {
    draw();
    if (Math.floor(state.day / 10) !== Math.floor(before / 10)) save();
  }

  system.update(day, inGalaxy ? 0 : dt, state.empires, camera, selected, innerHeight * renderer.getPixelRatio());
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

const saved = load();
$('continue').hidden = !saved || !!saved.over;
begin(saved && !saved.over ? saved : G.newGame(Math.floor(Math.random() * 2 ** 31)));
// Title: low over the sun, the rest is dark.
{
  const r = star().radius;
  controls.target.set(-r * 1.1, r * 0.2, 0);
  camera.position.set(-r * 1.4, r * 0.7, r * 4.6);
}
requestAnimationFrame(frame);

// For the browser console and screenshots.
window.worlds = { get state() { return state; }, get system() { return system; }, sky, focus, openStar, camera, controls };
