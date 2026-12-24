// Rules. State is plain JSON; the player and the rivals go through the same actions.
// Every action returns null when done, or the reason it was refused.
import { STAR_CLASSES, TYPES, dist, makeUniverse, orbitAngle, roll } from './universe.js';

export const PLAYER = 0;
export const MAX_LEVEL = 3;
export const WIN_SHARE = 0.6;
const FLEET_SPEED = 2; // map units per day
const TRUCE_DAYS = 240; // rivals leave the player alone this long
export const TAPS = [ // yield and wear, as multiples of the star's own
  { name: 'Off', pay: 0, wear: 0 },
  { name: 'Low', pay: 1, wear: 1 },
  { name: 'High', pay: 2.5, wear: 4 },
];
const RECOVERY = 0.02; // stability regained per day at rest
const UNSTABLE = 70; // below this a star throws dangerous eruptions
const WARNING_DAYS = 6;
export const FLARE_HALF_ANGLE = 0.6; // radians either side of the eruption's direction
const SHIP_COST = { credits: 12, ore: 15, fuel: 5 };

export function newGame(seed) {
  const s = { seed, rng: seed | 0, day: 0, over: null, log: [], fleets: [] };
  s.empires = [
    { name: 'Your people', color: '#7fd6c2' },
    { name: 'The Karsk', color: '#ff6a4d' },
    { name: 'Oru Concord', color: '#c49bff' },
  ].map((e) => ({ ...e, credits: 120, ore: 120, fuel: 60 }));
  const { stars, homes } = makeUniverse(s, 24, s.empires.length);
  s.stars = stars;
  s.homes = homes;
  addTapping(s);
  homes.forEach((id, e) => {
    const world = stars[id].bodies.find((b) => b.type === 'terran');
    claim(world, e);
    world.pop = 6;
    stars[id].ships[e] = 3;
  });
  return s;
}

/** Star tapping came later: gives stars their fields, also in saves from before it. */
export function addTapping(s) {
  // tapper: who set the tap. flare: coming eruption { at, angle }. died: day of the nova.
  for (const star of s.stars) for (const [k, v] of Object.entries({ stability: 100, tap: 0, tapper: null, flare: null, died: null })) star[k] ??= v;
  return s;
}

export const maxDef = (b) => b.level * 4 + (TYPES[b.type].habitable ? 6 : 0);
export const settleCost = (b) => (TYPES[b.type].habitable ? { credits: 40, ore: 60 } : { credits: 20, ore: 30 });
export const upgradeCost = (b) => ({ credits: 30 * b.level, ore: 40 * b.level });
export const shipCost = (n = 1) => Object.fromEntries(Object.entries(SHIP_COST).map(([k, v]) => [k, v * n]));
export const jumpFuel = (from, to, ships) => Math.ceil((ships * dist(from, to)) / 25);
export const jumpDays = (from, to) => Math.ceil(dist(from, to) / FLEET_SPEED);

export function yieldOf(b) {
  const t = TYPES[b.type];
  return { credits: b.pop * 0.2 * (0.75 + b.level * 0.25), ore: t.ore * b.level, fuel: t.fuel * b.level };
}

export function income(s, e) {
  const sum = { credits: 0, ore: 0, fuel: 0 };
  for (const star of s.stars) {
    for (const b of star.bodies) if (b.owner === e) {
      const y = yieldOf(b);
      for (const k in sum) sum[k] += y[k];
    }
    if (star.tapper === e && ruler(star) === e) {
      const y = tapYield(star);
      for (const k in y) sum[k] += y[k];
    }
  }
  return sum;
}

const holds = (star, e) => star.bodies.some((b) => b.owner === e);
const hostileShips = (star, e) => star.ships.reduce((n, c, i) => (i === e ? n : n + c), 0);
/** The one empire with worlds here, or null when empty or contested. */
export function ruler(star) {
  const owners = new Set(star.bodies.map((b) => b.owner).filter((o) => o !== null));
  return owners.size === 1 ? [...owners][0] : null;
}
export const ruled = (s, e) => s.stars.filter((st) => st.died === null && ruler(st) === e).length;

// ---- star tapping ----------------------------------------------------------
const starClass = (star) => STAR_CLASSES.find((c) => c.cls === star.cls);
export function tapYield(star, tap = star.tap) {
  const n = starClass(star).wealth * TAPS[tap].pay;
  return { credits: n, ore: n, fuel: n };
}
export const daysToNova = (star, tap = star.tap) => Math.ceil(star.stability / (starClass(star).wear * TAPS[tap].wear));

export const canTap = (star, e) =>
  star.died !== null ? 'This star is dead' : ruler(star) !== e ? 'Hold every settled world here first' : null;
export function setTap(star, tap, e) {
  const no = canTap(star, e);
  if (no) return no;
  star.tap = tap;
  star.tapper = tap ? e : null;
  return null;
}

/** Index of the world an empire's ships orbit. */
export const anchorage = (star, e) => Math.max(0, star.bodies.findIndex((b) => b.owner === e));

/** Indexes of the worlds the coming eruption will hit. Exact: orbits are known in advance. */
export function inPath(star) {
  if (!star.flare) return [];
  const { at, angle } = star.flare;
  return star.bodies.flatMap((b, i) => {
    const off = orbitAngle(b.parent === null ? b : star.bodies[b.parent], at) - angle;
    return Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < FLARE_HALF_ANGLE ? [i] : [];
  });
}

const concerns = (star, e) => holds(star, e) || star.ships[e] > 0;

function strike(s, star) {
  const hit = inPath(star), lost = [];
  // The sicker the star, the harder it hits: a quarter to a half.
  const force = 0.5 - 0.25 * (star.stability / UNSTABLE);
  for (const i of hit) {
    star.bodies[i].pop *= 1 - force;
    star.bodies[i].def *= 1 - force;
  }
  star.ships = star.ships.map((n, e) => {
    lost[e] = hit.includes(anchorage(star, e)) ? Math.ceil(n * force) : 0;
    return n - lost[e];
  });
  star.flare = null;
  const mine = hit.filter((i) => star.bodies[i].owner === PLAYER).map((i) => star.bodies[i].name);
  if (lost[PLAYER]) mine.push(`${lost[PLAYER]} of your ships`);
  if (mine.length) note(s, star, `Eruption at ${star.name} struck ${mine.join(', ')}`);
}

function nova(s, star) {
  Object.assign(star, { died: s.day, stability: 0, tap: 0, tapper: null, flare: null, ships: star.ships.map(() => 0) });
  const planets = star.bodies.filter((b) => b.parent === null);
  const burnt = new Set(planets.slice(0, Math.ceil(planets.length / 2)));
  for (const b of star.bodies) {
    if (b.type !== 'gas') {
      if (burnt.has(b) || burnt.has(star.bodies[b.parent])) b.type = 'lava';
      else if (TYPES[b.type].habitable) b.type = 'ice';
    }
    Object.assign(b, { owner: null, level: 0, pop: 0, def: 0 });
  }
  note(s, star, `${star.name} went nova. Nothing there survived`);
}

function age(s, star) {
  if (star.died !== null) return;
  if (star.tap && ruler(star) !== star.tapper) Object.assign(star, { tap: 0, tapper: null });
  const before = star.stability;
  star.stability = Math.min(100, star.tap ? before - starClass(star).wear * TAPS[star.tap].wear : before + RECOVERY);
  if (star.stability <= 0) return nova(s, star);
  if (concerns(star, PLAYER)) for (const mark of [UNSTABLE, 40, 15]) if (before >= mark && star.stability < mark) note(s, star, `${star.name} is down to ${mark}% stability`);
  if (star.flare) {
    if (star.flare.at <= s.day) strike(s, star);
  } else if (star.stability < UNSTABLE && roll(s) < 0.06 * (1 - star.stability / UNSTABLE)) {
    star.flare = { at: s.day + WARNING_DAYS, angle: roll(s) * Math.PI * 2 };
    if (concerns(star, PLAYER)) note(s, star, `${star.name} will erupt in ${WARNING_DAYS} days`);
  }
}

export function shortfall(s, e, cost) {
  const missing = Object.keys(cost).filter((k) => s.empires[e][k] < cost[k]);
  return missing.length ? `Not enough ${missing.join(' and ')}` : null;
}
function pay(s, e, cost) {
  const no = shortfall(s, e, cost);
  if (!no) for (const k in cost) s.empires[e][k] -= cost[k];
  return no;
}
function claim(b, e) {
  b.owner = e;
  b.level = Math.max(1, b.level);
  b.def = maxDef(b) / 2;
}
function note(s, star, text) {
  s.log.unshift({ day: s.day, star: star.id, text });
  s.log.length = Math.min(s.log.length, 40);
}

export function canSettle(star, b, e) {
  if (b.owner !== null) return 'Already settled';
  if (!star.ships[e] && !holds(star, e)) return 'Send a fleet here first';
  if (hostileShips(star, e)) return 'Enemy ships block the landing';
  return null;
}
export function settle(s, star, b, e) {
  const no = canSettle(star, b, e) ?? pay(s, e, settleCost(b));
  if (no) return no;
  claim(b, e);
  if (TYPES[b.type].habitable) b.pop = 1;
  if (e === PLAYER) note(s, star, `${b.name} settled`);
  return null;
}

export function upgrade(s, b, e) {
  if (b.owner !== e) return 'Not your world';
  if (b.level >= MAX_LEVEL) return 'Fully developed';
  const no = pay(s, e, upgradeCost(b));
  if (!no) b.level++;
  return no;
}

export const canBuild = (star, e) =>
  star.bodies.some((b) => b.owner === e && b.pop >= 2) ? null : 'Needs a world with 2 million people';
export function buildShips(s, star, e, n = 1) {
  const no = canBuild(star, e) ?? pay(s, e, shipCost(n));
  if (!no) star.ships[e] += n;
  return no;
}

export function sendFleet(s, from, to, ships, e) {
  if (from === to) return 'Already there';
  if (ships < 1 || ships > from.ships[e]) return 'No ships to send';
  const no = pay(s, e, { fuel: jumpFuel(from, to, ships) });
  if (no) return no;
  from.ships[e] -= ships;
  s.fleets.push({ owner: e, ships, from: from.id, to: to.id, departed: s.day, arrives: s.day + jumpDays(from, to) });
  return null;
}

function fight(s, star) {
  const sides = s.empires.map((_, e) => e).filter((e) => star.ships[e] > 0);
  if (!sides.length) {
    for (const b of star.bodies) if (b.owner !== null) b.def = Math.min(maxDef(b), b.def + 0.2);
    return;
  }
  const guns = (e) => star.ships[e] + star.bodies.reduce((n, b) => (b.owner === e ? n + b.def * 0.5 : n), 0);
  // All sides shoot before anyone takes losses.
  const losses = sides.map((e) => {
    const fire = s.empires.reduce((n, _, o) => (o === e ? n : n + guns(o)), 0);
    return fire ? Math.floor(fire * 0.1 * (0.5 + roll(s)) + roll(s)) : 0;
  });
  if (sides.length > 1 && !star.battle && sides.includes(PLAYER)) note(s, star, `Battle at ${star.name}`);
  star.battle = sides.length > 1;
  sides.forEach((e, i) => { star.ships[e] = Math.max(0, star.ships[e] - losses[i]); });

  const alive = sides.filter((e) => star.ships[e] > 0);
  for (const b of star.bodies) if (b.owner !== null && !alive.some((e) => e !== b.owner)) b.def = Math.min(maxDef(b), b.def + 0.2);
  if (alive.length !== 1) return;
  const e = alive[0];
  const target = star.bodies.filter((b) => b.owner !== null && b.owner !== e).sort((a, b) => a.def - b.def)[0];
  if (!target) return;
  target.def -= star.ships[e] * 0.15;
  if (target.def > 0) return;
  const loser = target.owner;
  claim(target, e);
  target.pop *= 0.6;
  if (e === PLAYER || loser === PLAYER) note(s, star, `${target.name} taken by ${s.empires[e].name}`);
}

/** Rivals sip from healthy stars, and burn them hard when short of fuel or falling behind. */
function rivalTaps(s, e) {
  const lead = Math.max(...s.empires.map((_, o) => ruled(s, o)));
  const desperate = s.empires[e].fuel < 20 || ruled(s, e) < lead * 0.6;
  for (const star of s.stars) if (!canTap(star, e)) {
    setTap(star, desperate && star.stability > 2 ? 2 : star.stability > 60 ? 1 : 0, e);
  }
}

function rivalTurn(s, e) {
  const me = s.empires[e];
  rivalTaps(s, e);
  for (const star of s.stars) {
    const free = star.bodies.filter((b) => !canSettle(star, b, e));
    free.sort((a, b) => (TYPES[b.type].cap ?? 0) - (TYPES[a.type].cap ?? 0));
    if (free[0] && settle(s, star, free[0], e) === null) return;
  }
  const mine = s.stars.flatMap((st) => st.bodies.filter((b) => b.owner === e && b.level < MAX_LEVEL));
  if (mine.length && me.ore > 150) upgrade(s, mine[Math.floor(roll(s) * mine.length)], e);
  const yard = s.stars.filter((st) => !canBuild(st, e));
  // A quarter of what they can afford, so a rich rival arms faster than a poor one.
  const ships = Math.floor(Math.min(...Object.entries(SHIP_COST).map(([k, v]) => me[k] / v)) / 4);
  if (yard.length && ships) buildShips(s, yard[Math.floor(roll(s) * yard.length)], e, ships);

  for (const from of s.stars) {
    if (from.ships[e] < 3) continue;
    const strength = (st) => hostileShips(st, e) + st.bodies.reduce((n, b) => (b.owner !== null && b.owner !== e ? n + b.def * 0.7 : n), 0);
    const target = s.stars
      .filter((st) => st.died === null && !holds(st, e) && !s.fleets.some((f) => f.owner === e && f.to === st.id))
      .filter((st) => s.day > TRUCE_DAYS || !(holds(st, PLAYER) || st.ships[PLAYER]))
      .filter((st) => from.ships[e] - 1 > strength(st) * 1.4)
      .sort((a, b) => dist(from, a) - dist(from, b))[0];
    if (target) {
      const need = Math.max(2, Math.ceil(strength(target) * 1.8));
      sendFleet(s, from, target, Math.min(from.ships[e] - 1, need), e);
      return;
    }
  }
}

/** One day. */
export function tick(s) {
  if (s.over) return;
  s.day++;
  s.empires.forEach((emp, e) => {
    const got = income(s, e);
    for (const k in got) emp[k] += got[k];
  });
  for (const star of s.stars) for (const b of star.bodies) {
    const cap = TYPES[b.type].cap;
    if (cap && b.owner !== null) b.pop += b.pop * 0.02 * (1 - b.pop / (cap * (0.7 + 0.3 * b.level)));
  }
  s.fleets = s.fleets.filter((f) => {
    if (f.arrives > s.day) return true;
    s.stars[f.to].ships[f.owner] += f.ships;
    if (f.owner === PLAYER) note(s, s.stars[f.to], `Fleet of ${f.ships} reached ${s.stars[f.to].name}`);
    else if (holds(s.stars[f.to], PLAYER)) note(s, s.stars[f.to], `${s.empires[f.owner].name} fleet of ${f.ships} at ${s.stars[f.to].name}`);
    return false;
  });
  for (const star of s.stars) {
    fight(s, star);
    age(s, star);
  }
  for (let e = 1; e < s.empires.length; e++) if ((s.day + e * 4) % 10 === 0) rivalTurn(s, e);

  const alive = s.empires.map((_, e) => s.stars.some((st) => holds(st, e)));
  if (!alive[PLAYER]) s.over = 'lost';
  else if (ruled(s, PLAYER) >= s.stars.length * WIN_SHARE || !alive.some((a, e) => a && e !== PLAYER)) s.over = 'won';
  else if (s.empires.some((_, e) => e !== PLAYER && ruled(s, e) >= s.stars.length * WIN_SHARE)) s.over = 'lost';
}
