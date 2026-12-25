// Rules. State is plain JSON; the player and the rivals go through the same actions.
// Every action returns null when done, or the reason it was refused.
import { STAR_CLASSES, TYPES, dist, makeUniverse, orbitAngle, roll } from './universe.js';
import { HUMANS, STATS, blend, makeSpecies, modsOf } from './species.js';
import { turn } from './events.js';
import { advance, catchUp } from './goals.js';

export const PLAYER = 0;
export const MAX_LEVEL = 3;
// The rules count in steps, called days throughout the code; the player reads them as quarters of a year.
export const YEAR = 4;
/** A length of time in words. */
export function span(n) {
  if (n < YEAR) return `${n * (12 / YEAR)} months`;
  return n === YEAR ? '1 year' : `${Math.round((n / YEAR) * 10) / 10} years`;
}
const FLEET_SPEED = 2; // map units per day
export const TRUCE_DAYS = 240; // rivals leave the player alone this long
const RAID_PAUSE = 12 * YEAR; // longest quiet time between two attacks, when a rival has the ships
/** Most warships a rival sends against the player at once: few at first, more every year. */
const waveSize = (s) => Math.floor(4 + (s.day - TRUCE_DAYS) / 8);
export const TAPS = [ // yield and wear, as multiples of the star's own
  { name: 'Off', pay: 0, wear: 0 },
  { name: 'Low', pay: 1, wear: 1 },
  { name: 'High', pay: 2.5, wear: 4 },
];
const RECOVERY = 0.02; // stability regained per day at rest
const UNSTABLE = 70; // below this a star throws dangerous eruptions
const WARNING_DAYS = 6;
export const FLARE_HALF_ANGLE = 0.6; // radians either side of the eruption's direction
const QUEUE_MAX = 30;

// guns: fire in battle. siege: damage to a world's defences per day. days: time in the shipyard.
export const SHIPS = {
  war: { name: 'Warship', does: 'Fights, and shields the rest of the fleet', cost: { credits: 12, ore: 15, fuel: 5 }, days: 1, guns: 1, siege: 0.15 },
  siege: { name: 'Siege ship', does: 'Breaks a world\'s defences fast', cost: { credits: 20, ore: 40, fuel: 10, rare: 5 }, days: 3, guns: 0.25, siege: 0.7, tech: 1 },
  colony: { name: 'Colony ship', does: 'Founds the first world in a new system', cost: { credits: 40, ore: 60, fuel: 10 }, days: 8, guns: 0, siege: 0 },
  scout: { name: 'Scout', does: 'Charts unknown stars. Alone, it flies twice as fast', cost: { credits: 8, ore: 5, fuel: 2 }, days: 1, guns: 0, siege: 0 },
};
const SCOUT_SPEED = 2;
const SCAN_RANGE = 25; // map units around a held system that are charted without a visit
const UNREST_DAYS = 20; // an occupied world pays nothing this long
// What the first fleet to reach a star may find there.
export const FINDS = {
  ruins: { name: 'Ancient ruins', gain: '+80 credits' },
  ore: { name: 'Ore field', gain: '+80 resources' },
  fuel: { name: 'Fuel cloud', gain: '+40 energy' },
  derelicts: { name: 'Derelict warships', gain: '+2 warships' },
  rich: { name: 'Rich world', gain: 'one more building slot on its largest free world' },
};
export const CATEGORIES = { production: 'Production', food: 'Food', fun: 'Entertainment', military: 'Military', defence: 'Defence', ideology: 'Ideology', research: 'Research' };
export const BUILDING_MAX = 3; // levels of a building
const CONTENT = 80; // happiness of a world with nothing to praise or to complain about
const CROWD = 6; // billions of people who need neither entertainment nor protection
const BOREDOM = 2.5; // % of happiness lost for every billion above that
// people: only on worlds that can hold them. Level 1 costs `cost`, level n costs n times that.
// gives, per level: stocks a year; happy: % happiness on this world; joy: % happiness on every world of the empire;
// guard: billion people protected; def: defence; guns: % better gunnery. note: what no number says; from: the level before, when upgrading.
export const BUILDINGS = {
  yard: { cat: 'production', name: 'Shipyard', note: (n) => (n > 1 ? `Ships ${n}× as fast` : 'Builds ships'), cost: { credits: 60, ore: 80 }, days: 12, people: true },
  mine: { cat: 'production', name: 'Extractor', gives: { ore: 3, fuel: 1, rare: 0.5, happy: -2 }, cost: { credits: 30, ore: 40 }, days: 8 },
  trade: { cat: 'production', name: 'Trade port', gives: { credits: 6 }, cost: { credits: 40, ore: 50 }, days: 10, people: true, tech: 1 },
  drill: { cat: 'production', name: 'Deep drill', gives: { ore: 4, fuel: 2, happy: -3 }, cost: { credits: 40, ore: 40 }, days: 10, people: true },
  reactor: { cat: 'production', name: 'Fusion reactor', gives: { fuel: 6, happy: -3 }, cost: { credits: 40, ore: 50 }, days: 8 },
  refinery: { cat: 'production', name: 'Refinery', gives: { rare: 2, happy: -4 }, cost: { credits: 50, ore: 50 }, days: 10, tech: 1 },
  farm: { cat: 'food', name: 'Farm', gives: { food: 8 }, cost: { credits: 25, ore: 30 }, days: 6, people: true },
  hydro: { cat: 'food', name: 'Hydroponics', gives: { food: 12, happy: -2 }, cost: { credits: 40, ore: 40 }, days: 6, people: true },
  gardens: { cat: 'fun', name: 'Gardens', gives: { happy: 10 }, cost: { credits: 30, ore: 20 }, days: 6, people: true },
  arena: { cat: 'fun', name: 'Arena', gives: { happy: 15, joy: 1 }, cost: { credits: 60, ore: 50 }, days: 10, people: true, tech: 1 },
  barracks: { cat: 'military', name: 'Barracks', gives: { guard: 5 }, cost: { credits: 30, ore: 40 }, days: 6, people: true },
  academy: { cat: 'military', name: 'War academy', gives: { guard: 4, guns: 10 }, cost: { credits: 60, ore: 60 }, days: 10, people: true, tech: 1 },
  lab: { cat: 'research', name: 'Laboratory', gives: { tech: 2.4 }, cost: { credits: 50, ore: 40 }, days: 10, people: true },
  institute: { cat: 'research', name: 'Institute', gives: { tech: 4 }, cost: { credits: 80, ore: 70 }, days: 10, people: true, tech: 1 },
  temple: { cat: 'ideology', name: 'Monument', gives: { influence: 1.2, joy: 1 }, cost: { credits: 40, ore: 30 }, days: 8, people: true },
  assembly: { cat: 'ideology', name: 'Assembly', gives: { joy: 3 }, cost: { credits: 50, ore: 40, influence: 10 }, days: 10, people: true, tech: 1 },
  grid: { cat: 'defence', name: 'Defence grid', gives: { def: 12, happy: -2 }, cost: { credits: 40, ore: 60 }, days: 8, tech: 1 },
  shield: { cat: 'defence', name: 'Star shield', note: (n, from = 0) => (from ? '+6 defence' : `Stops eruptions${n > 1 ? `, +${6 * (n - 1)} defence` : ''}`), cost: { credits: 50, ore: 70, rare: 10 }, days: 10, tech: 2 },
};
// What every empire's home world starts with, and the free slots it has besides.
const START = { pop: 5, level: 2, buildings: ['yard', 'drill', 'farm'] };
const START_SLOTS = 5;
// What is stocked, and what the player calls it. ore and fuel keep their old keys so saves still load.
export const NAMES = { credits: 'credits', ore: 'resources', fuel: 'energy', food: 'food', influence: 'influence', rare: 'rare resources', tech: 'technology' };
const TECH_STEPS = [40, 120, 260, 480]; // technology needed for level 1, 2, 3, 4
const EATS = 0.45; // food a billion people eat in a day
/** Technology level of an empire: it only rises, and unlocks buildings and ships. */
export const techLevel = (s, e) => TECH_STEPS.filter((n) => s.empires[e].tech >= n).length;
/** Technology still missing for the next level, or null at the top. */
export const techNext = (s, e) => TECH_STEPS[techLevel(s, e)] ?? null;
const needsTech = (s, e, it, extra = 0) => ((it.tech ?? 0) + extra > techLevel(s, e) ? `Needs technology level ${(it.tech ?? 0) + extra}` : null);
export const DEVELOP_DAYS = 10;
// Settlements from the largest down: people each holds in billions, and the development level that allows it.
const SETTLEMENTS = [['Hive city', 0.5, 3], ['Metropolis', 0.1, 2], ['City', 0.02, 1], ['Small city', 0.005, 1]];

export const noShips = () => Object.fromEntries(Object.keys(SHIPS).map((k) => [k, 0]));
export const count = (ships) => Object.keys(SHIPS).reduce((n, k) => n + (ships[k] ?? 0), 0);
const sum = (ships, stat) => Object.keys(SHIPS).reduce((n, k) => n + ships[k] * SHIPS[k][stat], 0);
export const armed = (ships) => ships.war + ships.siege > 0;
/** Remove n ships, the fighting ones first: they shield the rest. */
function lose(ships, n) {
  for (const k in SHIPS) { const gone = Math.min(ships[k], n); ships[k] -= gone; n -= gone; }
}

export function newGame(seed) {
  const s = { seed, rng: seed | 0, day: 0, over: null, log: [], fleets: [], nextFleet: 1 };
  s.empires = [
    { name: 'Your people', color: '#7fd6c2' },
    { name: 'The Karsk', color: '#ff6a4d' },
    { name: 'Oru Concord', color: '#c49bff' },
  ].map((e) => ({ ...e, credits: 120, ore: 120, fuel: 60 }));
  const { stars, homes } = makeUniverse(s, 24, s.empires.length);
  s.stars = stars;
  s.homes = homes;
  migrate(s);
  for (const star of stars) star.seen = false;
  homes.forEach((id, e) => {
    const world = stars[id].bodies.find((b) => b.type === 'terran');
    claim(world, e);
    Object.assign(world, structuredClone(START), { slots: world.slots + START_SLOTS, stab: 75, folk: { [e]: 1 } });
    Object.assign(stars[id].ships[e], { war: 3, colony: 1 });
  });
  chart(s);
  return s;
}

/** Gives stars, worlds and fleets every field the rules need, also in saves from before tapping, buildings or ship types. */
export function migrate(s) {
  s.nextFleet ??= 1;
  for (const emp of s.empires) for (const [k, v] of Object.entries({ food: 40, influence: 20, rare: 0, tech: 0 })) emp[k] ??= v;
  // The player is human; every rival is a species of its own, the same one for the same game.
  s.empires.forEach((emp, e) => { emp.species ??= e === PLAYER ? HUMANS : makeSpecies(s.seed * 31 + e); });
  s.species ??= s.empires.map((emp) => emp.species); // the first ones are the empires' own; newcomers follow
  for (const sp of [...s.species, ...s.empires.map((emp) => emp.species)]) sp.traits = sp.traits.filter((t) => STATS[t.stat]); // building speed was a trait once
  s.event ??= null; // waiting for a decision
  s.nextEvent ??= s.day + 5 * YEAR;
  s.past ??= []; // decided events, newest first
  s.warned ??= s.day > TRUCE_DAYS; // told that the rivals are arming
  s.nextRaid ??= Math.max(s.day, TRUCE_DAYS); // from then on a rival attacks the player even against the odds
  s.repelled ??= 0; // attacks beaten off
  s.taken ??= 0; // enemy worlds taken by the player
  for (const star of s.stars) {
    // tapper: who set the tap. flare: coming eruption { at, angle }. died: day of the nova. rally: where new ships go.
    // seen: charted by the player (saves from before fog stay fully charted). find: what was discovered here. plunder: the player's stance toward worlds taken here.
    for (const [k, v] of Object.entries({ stability: 100, tap: 0, tapper: null, flare: null, died: null, rally: null, seen: true, find: null, plunder: false })) star[k] ??= v;
    star.ships = star.ships.map((n) => (typeof n === 'number' ? { ...noShips(), war: n } : { ...noShips(), ...n }));
    for (const b of star.bodies) {
      // Ships used to be built by any world with 2 billion people.
      b.buildings ??= b.owner !== null && b.pop >= 2 ? ['yard'] : [];
      b.queue ??= []; // ships under construction: { type, left }
      b.work ??= null; // { what: building or 'level', at }
      b.slots ??= (TYPES[b.type].habitable ? 4 : 2) + (b.seed % 3); // building slots: fixed for each world
      b.buildings = b.buildings.filter((id) => BUILDINGS[id]); // production facilities are gone
      if (b.work && b.work.what !== 'level' && !BUILDINGS[b.work.what]) b.work = null;
      b.lv ??= {}; // level of each building here; a missing entry is level 1
      b.stab ??= 75; // happiness of a settled world, 0 to 100; it keeps its old key so saves still load
      b.folk ??= b.pop ? { [b.owner]: 1 } : {}; // who lives here: { index in s.species: share }, shares add up to 1
    }
  }
  for (const f of s.fleets) {
    f.ships = typeof f.ships === 'number' ? { ...noShips(), war: f.ships } : { ...noShips(), ...f.ships };
    f.id ??= s.nextFleet++;
    f.start ??= place(s.stars[f.from]);
  }
  if (s.goal === undefined) catchUp(s);
  return s;
}
const place = ({ x, y, z }) => ({ x, y, z });
const has = (b, building) => b.buildings.includes(building);
/** Level of a building on a world; 0 where it is not built. */
export const levelOf = (b, id) => (has(b, id) ? b.lv?.[id] ?? 1 : 0);

/** What the buildings of a world give together of one kind. */
const given = (b, k) => b.buildings.reduce((n, id) => n + (BUILDINGS[id].gives?.[k] ?? 0) * levelOf(b, id), 0);

export const maxDef = (b) => b.level * 4 + (TYPES[b.type].habitable ? 6 : 0) + given(b, 'def') + 6 * Math.max(0, levelOf(b, 'shield') - 1);
export const settleCost = (b) => (TYPES[b.type].habitable ? { credits: 40, ore: 60, influence: 10 } : { credits: 20, ore: 30, influence: 5 });
export const upgradeCost = (b) => ({ credits: 30 * b.level, ore: 40 * b.level });
export const shipCost = (type, n = 1) => Object.fromEntries(Object.entries(SHIPS[type].cost).map(([k, v]) => [k, v * n]));
export const jumpFuel = (from, to, ships) => Math.ceil((count(ships) * dist(from, to)) / 25);
/** Days between two places. A fleet of scouts alone flies faster. */
export const jumpDays = (from, to, ships) => Math.ceil(dist(from, to) / (FLEET_SPEED * (ships?.scout && ships.scout === count(ships) ? SCOUT_SPEED : 1)));

/** The multipliers of the people on a world. Outposts are crewed by the empire's own species. */
export const mods = (s, b) => (b.pop ? blend(s.species, b.folk) : modsOf(s.species[b.owner]));
/** Gunnery of an empire: every world crews the ships by its number of people. */
function gunnery(s, e) {
  const worlds = s.stars.flatMap((st) => st.bodies).filter((b) => b.owner === e && b.pop), all = worlds.reduce((n, b) => n + b.pop, 0);
  return all ? worlds.reduce((n, b) => n + mods(s, b).guns * (1 + given(b, 'guns') / 100) * b.pop, 0) / all : 1;
}
/** Add n billion people of a given mix to a world. */
export function addPeople(b, n, folk) {
  const all = b.pop + n, now = {};
  for (const id in b.folk) now[id] = (b.folk[id] * b.pop) / all;
  for (const id in folk) now[id] = (now[id] ?? 0) + (folk[id] * n) / all;
  Object.assign(b, { pop: all, folk: now });
}

/** What a world pays each day. m: the multipliers of its people. */
export function yieldOf(b, m = modsOf()) {
  // Happy people work well: 100% at 75% happiness, 120% at most, 40% at none.
  const t = TYPES[b.type], pay = 0.4 + 0.008 * b.stab, plus = (k) => given(b, k) / YEAR, dig = (k) => (t[k] ?? 0) * b.level + plus(k);
  return {
    credits: (b.pop * 0.2 * (0.75 + b.level * 0.25) + plus('credits')) * pay * m.credits, ore: dig('ore') * pay * m.ore, fuel: dig('fuel') * pay * m.fuel,
    food: dig('food') * pay * m.food, rare: dig('rare') * pay,
    influence: (b.pop * 0.05 + plus('influence')) * m.influence, tech: (b.pop * 0.1 + plus('tech')) * pay * m.tech,
  };
}
/** Food the people of a world eat in a day. */
export const eatenOn = (s, b) => (b.pop ? b.pop * EATS * mods(s, b).eats : 0);
/** What the people of a world want besides food, and what they have: entertainment in % happiness, protection in billions of people. */
export const needsOf = (b) => ({
  fun: { have: b.buildings.reduce((n, id) => n + (BUILDINGS[id].cat === 'fun' ? BUILDINGS[id].gives.happy * levelOf(b, id) : 0), 0), want: BOREDOM * Math.max(0, b.pop - CROWD) },
  military: { have: CROWD + given(b, 'guard'), want: b.pop },
});
/** Happiness, in %, that an empire's buildings give to every one of its worlds. */
export const joyOf = (s, e) => s.stars.reduce((n, st) => n + st.bodies.reduce((m, b) => (b.owner === e ? m + given(b, 'joy') : m), 0), 0);
/** Where the happiness of a settled world is heading. Noise and smoke, boredom, fear, hunger and occupation pull it down. */
export function happinessGoal(s, b, joy = joyOf(s, b.owner)) {
  const { fun, military } = needsOf(b);
  const folk = b.pop ? given(b, 'happy') - fun.want - 30 * Math.max(0, 1 - military.have / b.pop) : 0; // an outpost has nobody to please
  return Math.max(0, Math.min(100, CONTENT + joy + folk - (popCap(b) && s.empires[b.owner].food <= 0 ? 30 : 0) - (unrest(s, b) ? 35 : 0)));
}
/** Happiness of an empire: that of its worlds, each counted by its people. goal: where it is heading. */
export function happiness(s, e) {
  const joy = joyOf(s, e);
  let all = 0, now = 0, goal = 0;
  for (const st of s.stars) for (const b of st.bodies) if (b.owner === e) { all += b.pop; now += b.pop * b.stab; goal += b.pop * happinessGoal(s, b, joy); }
  return all ? { now: now / all, goal: goal / all } : { now: 0, goal: 0 };
}

/** Most people a world can hold, in billions; 0 where nobody can live. */
export const popCap = (b) => (TYPES[b.type].cap ?? 0) * (0.7 + 0.3 * b.level);
/** People gained in a day, in billions. */
export const growthOf = (s, b) => (b.owner === null || !popCap(b) || s.empires[b.owner].food <= 0 ? 0 : b.pop * 0.02 * mods(s, b).growth * (1 - b.pop / popCap(b)));

/** The towns a world's people live in, largest first: [{ name, n }]. A reading of population and development, not a thing to build. */
export function settlements(b) {
  if (b.owner === null) return [];
  if (!TYPES[b.type].habitable) return [{ name: 'Outpost', n: b.level }];
  let rest = b.pop;
  return SETTLEMENTS.filter(([, , level]) => b.level >= level).map(([name, size], i, all) => {
    // Half of whoever is left moves into each larger kind; everyone else lives in small cities.
    const n = i < all.length - 1 ? Math.floor((rest * 0.5) / size) : Math.max(1, Math.round(rest / size));
    rest -= n * size;
    return { name, n };
  }).filter((x) => x.n > 0);
}

export function income(s, e) {
  const total = Object.fromEntries(Object.keys(NAMES).map((k) => [k, 0]));
  for (const star of s.stars) {
    for (const b of star.bodies) if (b.owner === e && !unrest(s, b)) {
      const y = yieldOf(b, mods(s, b));
      for (const k in total) total[k] += y[k];
    }
    for (const b of star.bodies) if (b.owner === e) total.food -= eatenOn(s, b); // people eat, restless or not
    if (star.tapper === e && ruler(star) === e) {
      const y = tapYield(star);
      for (const k in y) total[k] += y[k];
    }
  }
  return total;
}

/** Days an occupied world still pays nothing. */
export const unrest = (s, b) => Math.max(0, (b.unrest ?? 0) - s.day);

/** Chart what the player can see: stars with their worlds or ships, and those close to a system they hold. */
// shortcut: rivals ignore fog and get no finds; give them both if they feel unfair
function chart(s) {
  const held = s.stars.filter((st) => holds(st, PLAYER));
  for (const st of s.stars) if (!st.seen && (count(st.ships[PLAYER]) || held.some((h) => dist(h, st) <= SCAN_RANGE))) st.seen = true;
}
/** The first player fleet to reach a star finds something there. Home stars and dead stars hold nothing. */
function discover(s, star) {
  if (star.find || star.died !== null || s.homes.includes(star.id)) return;
  let kind = Object.keys(FINDS)[Math.floor(roll(s) * Object.keys(FINDS).length)];
  const me = s.empires[PLAYER], world = star.bodies.filter((b) => b.owner === null).sort((a, b) => b.radius - a.radius)[0];
  if (kind === 'rich' && !world) kind = 'ruins';
  if (kind === 'ruins') me.credits += 80;
  if (kind === 'ore') me.ore += 80;
  if (kind === 'fuel') me.fuel += 40;
  if (kind === 'derelicts') star.ships[PLAYER].war += 2;
  if (kind === 'rich') world.slots++;
  star.find = { kind, day: s.day };
  note(s, star, `${FINDS[kind].name} found at ${star.name}: ${FINDS[kind].gain}`);
}

/** How the taking of a system stands for an empire with warships there: null when there is nothing to take. days is null while enemy ships still fight. */
export function conquest(s, star, e) {
  const foes = enemyWorlds(star, e);
  if (!foes.length || !armed(star.ships[e])) return null;
  const target = foes.sort((a, b) => a.def - b.def)[0], held = star.bodies.filter((b) => b.owner === e).length;
  const blocked = s.empires.some((_, o) => o !== e && armed(star.ships[o]));
  const siege = sum(star.ships[e], 'siege') / mods(s, target).defence;
  return { held, total: held + foes.length, target, days: blocked || !siege ? null : Math.max(1, Math.ceil(target.def / siege)) };
}
export function setStance(star, plunder) {
  star.plunder = Boolean(plunder);
  return null;
}

export const holds = (star, e) => star.bodies.some((b) => b.owner === e);
const hostileGuns = (star, e) => star.ships.reduce((n, c, i) => (i === e ? n : n + sum(c, 'guns')), 0);
const enemyWorlds = (star, e) => star.bodies.filter((b) => b.owner !== null && b.owner !== e);
/** What a fleet arriving here would face. */
export const opposition = (star, e) => ({ guns: hostileGuns(star, e), defence: enemyWorlds(star, e).reduce((n, b) => n + b.def, 0) });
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

/** Index of the world an empire's ships orbit: a shielded one if there is any. */
export function anchorage(star, e) {
  const safe = star.bodies.findIndex((b) => b.owner === e && has(b, 'shield'));
  return Math.max(0, safe >= 0 ? safe : star.bodies.findIndex((b) => b.owner === e));
}

/** Indexes of the worlds the coming eruption will hit; shielded ones are spared. Exact: orbits are known in advance. */
export function inPath(star) {
  if (!star.flare) return [];
  const { at, angle } = star.flare;
  return star.bodies.flatMap((b, i) => {
    const off = orbitAngle(b.parent === null ? b : star.bodies[b.parent], at) - angle;
    return !has(b, 'shield') && Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < FLARE_HALF_ANGLE ? [i] : [];
  });
}

const concerns = (star, e) => holds(star, e) || count(star.ships[e]) > 0;

function strike(s, star) {
  const hit = inPath(star), lost = [];
  // The sicker the star, the harder it hits: a quarter to a half.
  const force = 0.5 - 0.25 * (star.stability / UNSTABLE);
  for (const i of hit) {
    star.bodies[i].pop *= 1 - force;
    star.bodies[i].def *= 1 - force;
  }
  star.ships.forEach((ships, e) => {
    lost[e] = hit.includes(anchorage(star, e)) ? Math.ceil(count(ships) * force) : 0;
    lose(ships, lost[e]);
  });
  star.flare = null;
  const mine = hit.filter((i) => star.bodies[i].owner === PLAYER).map((i) => star.bodies[i].name);
  if (lost[PLAYER]) mine.push(`${lost[PLAYER]} of your ships`);
  if (mine.length) note(s, star, `Eruption at ${star.name} struck ${mine.join(', ')}`);
}

function nova(s, star) {
  Object.assign(star, { died: s.day, stability: 0, tap: 0, tapper: null, flare: null, rally: null, ships: star.ships.map(noShips) });
  const planets = star.bodies.filter((b) => b.parent === null);
  const burnt = new Set(planets.slice(0, Math.ceil(planets.length / 2)));
  for (const b of star.bodies) {
    if (b.type !== 'gas') {
      if (burnt.has(b) || burnt.has(star.bodies[b.parent])) b.type = 'lava';
      else if (TYPES[b.type].habitable) b.type = 'ice';
    }
    Object.assign(b, { owner: null, level: 0, pop: 0, def: 0, buildings: [], lv: {}, queue: [], work: null, folk: {} });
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
    if (concerns(star, PLAYER)) note(s, star, `${star.name} will erupt in ${span(WARNING_DAYS)}`);
  }
}

export function shortfall(s, e, cost) {
  const missing = Object.keys(cost).filter((k) => s.empires[e][k] < cost[k]);
  return missing.length ? `Not enough ${new Intl.ListFormat('en').format(missing.map((k) => NAMES[k]))}` : null;
}
export function pay(s, e, cost) {
  const no = shortfall(s, e, cost);
  if (!no) for (const k in cost) s.empires[e][k] -= cost[k];
  return no;
}
function claim(b, e) {
  b.owner = e;
  b.level = Math.max(1, b.level);
  b.def = maxDef(b) / 2;
  b.stab = 60;
  b.queue = [];
  b.work = null;
}
export function note(s, star, text) {
  s.log.unshift({ day: s.day, star: star.id, text });
  s.log.length = Math.min(s.log.length, 40);
}

/** byShip: land a colony ship. Otherwise pay and expand from a world already held in this system. */
export function canSettle(star, b, e, byShip) {
  if (b.owner !== null) return 'Already settled';
  if (byShip ? !star.ships[e].colony : !holds(star, e)) return 'Send a colony ship here first';
  if (hostileGuns(star, e)) return 'Enemy ships block the landing';
  if (byShip && enemyWorlds(star, e).length && !armed(star.ships[e])) return 'Enemy worlds are near: bring an escort';
  return null;
}
export function settle(s, star, b, e, byShip = false) {
  const no = canSettle(star, b, e, byShip) ?? (byShip ? null : pay(s, e, settleCost(b)));
  if (no) return no;
  if (byShip) star.ships[e].colony--;
  claim(b, e);
  if (TYPES[b.type].habitable) {
    // Settlers from next door are of the same mix; a colony ship is crewed by the empire's own species.
    const from = byShip ? null : star.bodies.filter((o) => o.owner === e && o.pop).sort((x, y) => y.pop - x.pop)[0];
    addPeople(b, 1, from?.folk ?? { [e]: 1 });
  }
  if (e === PLAYER) note(s, star, `${b.name} settled`);
  return null;
}

// ---- building ----------------------------------------------------------------
function begin(s, b, e, no, cost, what, days) {
  if (b.owner !== e) return 'Not your world';
  no ??= (b.work && 'Builders are busy') || pay(s, e, cost);
  if (!no) b.work = { what, at: s.day + days };
  return no;
}
/** Develop a world: more output, more room for people, larger cities. */
export const upgrade = (s, b, e) => begin(s, b, e, b.level >= MAX_LEVEL ? 'Fully developed' : null, upgradeCost(b), 'level', DEVELOP_DAYS);

export function canRaise(s, b, id) {
  const n = levelOf(b, id);
  if (n >= BUILDING_MAX) return 'Fully upgraded';
  // Each level above the first needs one technology level more.
  if (b.owner !== null && needsTech(s, b.owner, BUILDINGS[id], n)) return needsTech(s, b.owner, BUILDINGS[id], n);
  if (BUILDINGS[id].people && !TYPES[b.type].habitable) return 'Needs a habitable world';
  if (!n && b.buildings.length >= b.slots) return 'No free slot';
  return null;
}
/** What the next level of a building costs here. */
export const raiseCost = (b, id) => Object.fromEntries(Object.entries(BUILDINGS[id].cost).map(([k, v]) => [k, v * (levelOf(b, id) + 1)]));
/** Build a building, or upgrade it where it already stands. */
export const raise = (s, b, id, e) => begin(s, b, e, canRaise(s, b, id), raiseCost(b, id), id, BUILDINGS[id].days);

export function canBuild(s, b, e, type = 'war', n = 1) {
  if (b.owner !== e || !has(b, 'yard')) return 'Needs a shipyard';
  if (needsTech(s, e, SHIPS[type])) return needsTech(s, e, SHIPS[type]);
  if (b.queue.length + n > QUEUE_MAX) return 'The queue is full';
  if (type === 'colony' && b.pop < n + 1) return `Needs ${n + 1} billion people`;
  return null;
}
/** Order ships. They leave the yard one after another; a colony ship takes a billion people aboard. */
export function buildShips(s, b, e, type = 'war', n = 1) {
  const no = canBuild(s, b, e, type, n) ?? pay(s, e, shipCost(type, n));
  if (no) return no;
  if (type === 'colony') b.pop -= n;
  for (let i = 0; i < n; i++) b.queue.push({ type, left: SHIPS[type].days });
  return null;
}

function construct(s, star) {
  for (const b of star.bodies) {
    if (b.work && b.work.at <= s.day) {
      const { what } = b.work;
      b.work = null;
      if (what === 'level') b.level++; else if (has(b, what)) b.lv[what] = levelOf(b, what) + 1; else b.buildings.push(what);
      if (b.owner === PLAYER) note(s, star, what === 'level' ? `${b.name} developed to level ${b.level}` : `${BUILDINGS[what].name} ${levelOf(b, what) > 1 ? `level ${levelOf(b, what)} ` : ''}ready on ${b.name}`);
    }
    if (!b.queue.length || (b.queue[0].left -= Math.max(1, levelOf(b, 'yard'))) > 0) continue;
    const { type } = b.queue.shift(), made = { ...noShips(), [type]: 1 };
    star.ships[b.owner][type]++;
    if (b.owner !== PLAYER) continue;
    if (type === 'colony') note(s, star, `Colony ship ready at ${star.name}`);
    // Without fuel for the jump the ship simply stays.
    if (star.rally !== null && sendFleet(s, star, s.stars[star.rally], made, PLAYER) === null) s.fleets.at(-1).quiet = true;
  }
}

// ---- fleets --------------------------------------------------------------------
export function sendFleet(s, from, to, ships, e) {
  ships = { ...noShips(), ...ships };
  if (from === to) return 'Already there';
  if (!count(ships) || Object.keys(SHIPS).some((k) => ships[k] < 0 || ships[k] > from.ships[e][k])) return 'No ships to send';
  const no = pay(s, e, { fuel: jumpFuel(from, to, ships) });
  if (no) return no;
  for (const k in SHIPS) from.ships[e][k] -= ships[k];
  s.fleets.push({ id: s.nextFleet++, owner: e, ships: { ...ships }, from: from.id, to: to.id, start: place(from), departed: s.day, arrives: s.day + jumpDays(from, to, ships) });
  return null;
}

/** Where a fleet is between the stars; day may be fractional. */
export function fleetPos(s, f, day = s.day) {
  const to = s.stars[f.to], k = Math.min(1, (day - f.departed) / (f.arrives - f.departed)), mix = (a) => f.start[a] + (to[a] - f.start[a]) * k;
  return { x: mix('x'), y: mix('y'), z: mix('z') };
}

/** Turn a fleet in flight toward another star. Costs fuel from where it is now. */
export function redirect(s, f, to, e) {
  if (f.owner !== e) return 'Not your fleet';
  if (f.to === to.id) return 'Already heading there';
  const start = fleetPos(s, f), no = pay(s, e, { fuel: jumpFuel(start, to, f.ships) });
  if (no) return no;
  Object.assign(f, { start, to: to.id, departed: s.day, arrives: s.day + Math.max(1, jumpDays(start, to, f.ships)) });
  return null;
}

export function setRally(star, to, e) {
  if (!holds(star, e)) return 'Hold a world here first';
  star.rally = to && to !== star ? to.id : null;
  return null;
}

function fight(s, star, aim) {
  const sides = s.empires.map((_, e) => e).filter((e) => count(star.ships[e]) > 0);
  if (!sides.length) {
    for (const b of star.bodies) if (b.owner !== null) b.def = Math.min(maxDef(b), b.def + 0.2);
    return;
  }
  // shortcut: opposition() and the rivals' estimates ignore gun and defence traits; fold them in if traits grow past ±30%
  const guns = (e) => sum(star.ships[e], 'guns') * aim[e] + star.bodies.reduce((n, b) => (b.owner === e ? n + b.def * 0.5 : n), 0);
  // All sides shoot before anyone takes losses.
  const losses = sides.map((e) => {
    const fire = s.empires.reduce((n, _, o) => (o === e ? n : n + guns(o)), 0);
    return fire ? Math.floor(fire * 0.1 * (0.5 + roll(s)) + roll(s)) : 0;
  });
  if (sides.length > 1 && !star.battle && sides.includes(PLAYER)) note(s, star, `Battle at ${star.name}`);
  star.battle = sides.length > 1;
  sides.forEach((e, i) => { lose(star.ships[e], losses[i]); });

  const alive = sides.filter((e) => armed(star.ships[e]));
  for (const b of star.bodies) if (b.owner !== null && !alive.some((e) => e !== b.owner)) b.def = Math.min(maxDef(b), b.def + 0.2);
  if (alive.length !== 1) return;
  const e = alive[0];
  const target = star.bodies.filter((b) => b.owner !== null && b.owner !== e).sort((a, b) => a.def - b.def)[0];
  if (!target) return;
  target.def -= sum(star.ships[e], 'siege') / mods(s, target).defence;
  if (target.def > 0) return;
  const loser = target.owner, loot = Math.round(20 * target.level + 10 * target.buildings.length + 5 * target.pop);
  claim(target, e);
  if (e === PLAYER) s.taken++;
  if (e === PLAYER && star.plunder) {
    // Plunder: a lump now, and a stripped world.
    Object.assign(target, { pop: target.pop * 0.5, buildings: [], lv: {} });
    s.empires[e].credits += loot;
    s.empires[e].ore += loot;
    note(s, star, `${target.name} plundered: +${loot} credits and resources`);
    return;
  }
  // Occupy: the world is kept whole, and pays nothing while it settles.
  target.pop *= 0.6;
  target.stab = 20;
  target.unrest = s.day + UNREST_DAYS;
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

/** A rival sends warships. Attacks on the player are limited in size and seen from afar. */
function attack(s, from, to, ships, e) {
  const onPlayer = holds(to, PLAYER);
  if (onPlayer) ships = { war: Math.min(ships.war, waveSize(s)), siege: Math.min(ships.siege ?? 0, Math.floor(waveSize(s) / 4)) };
  if (sendFleet(s, from, to, ships, e) || !onPlayer) return;
  s.nextRaid = s.day + RAID_PAUSE;
  note(s, to, `${s.empires[e].name} send ${count({ ...noShips(), ...ships })} warships to ${to.name}. They arrive in ${span(s.fleets.at(-1).arrives - s.day)}`);
}

function rivalTurn(s, e) {
  const me = s.empires[e], calm = s.day <= TRUCE_DAYS;
  const mine = s.stars.flatMap((st) => st.bodies.filter((b) => b.owner === e));
  const random = (list) => list[Math.floor(roll(s) * list.length)];
  rivalTaps(s, e);

  for (const star of s.stars) {
    const byShip = star.ships[e].colony > 0;
    const free = star.bodies.filter((b) => !canSettle(star, b, e, byShip));
    free.sort((a, b) => (TYPES[b.type].cap ?? 0) - (TYPES[a.type].cap ?? 0));
    if (free[0] && settle(s, star, free[0], e, byShip) === null) break;
  }

  // Builders: a shipyard on every fair-sized world, shields under failing stars, then whatever pays.
  const idle = random(mine.filter((b) => !b.work && (b.level < MAX_LEVEL || b.buildings.length < b.slots || b.buildings.some((id) => levelOf(b, id) < BUILDING_MAX))));
  if (idle) {
    const star = s.stars.find((st) => st.bodies.includes(idle)), needs = needsOf(idle);
    const wish = [me.food < 30 && 'farm', me.food < 30 && 'hydro', needs.fun.want > needs.fun.have && 'gardens', needs.military.want > needs.military.have && 'barracks', idle.pop > 3 && 'yard', idle.pop > 3 && 'lab', star.stability < UNSTABLE && 'shield', TYPES[idle.type].habitable ? 'trade' : 'mine', 'farm', 'drill', 'temple', 'grid'].find((id) => id && !has(idle, id) && !canRaise(s, idle, id));
    const better = idle.buildings.find((id) => !canRaise(s, idle, id));
    if (wish) raise(s, idle, wish, e);
    else if (me.ore > 150) { if (better && (idle.level >= MAX_LEVEL || roll(s) < 0.5)) raise(s, idle, better, e); else upgrade(s, idle, e); }
  }

  // New systems need a colony ship; keep one on the way while there is somewhere to go.
  const open = (st) => st.died === null && st.bodies.every((b) => b.owner === null) && !hostileGuns(st, e) && !(calm && armed(st.ships[PLAYER])) && !s.fleets.some((f) => f.owner === e && f.to === st.id);
  const goals = s.stars.filter(open), yards = mine.filter((b) => !canBuild(s, b, e));
  const nearest = (from, list) => list.sort((a, b) => dist(from, a) - dist(from, b))[0];
  for (const from of s.stars) if (from.ships[e].colony) {
    const to = nearest(from, goals);
    if (to) sendFleet(s, from, to, { war: Math.min(1, from.ships[e].war), siege: 0, colony: 1 }, e);
  }
  const waiting = s.stars.some((st) => st.ships[e].colony) || mine.some((b) => b.queue.some((q) => q.type === 'colony'));
  const cradle = random(yards.filter((b) => !canBuild(s, b, e, 'colony')));
  const saving = goals.length > 0 && !waiting && cradle;
  if (saving) buildShips(s, cradle, e, 'colony');
  // A quarter of what they can afford, so a rich rival arms faster than a poor one.
  const afford = Math.floor(Math.min(...Object.entries(SHIPS.war.cost).map(([k, v]) => me[k] / v)) / 4);
  if (yards.length && afford) {
    const yard = random(yards);
    if (roll(s) < 0.25) buildShips(s, yard, e, 'siege');
    buildShips(s, yard, e, 'war', Math.min(afford, QUEUE_MAX - yard.queue.length));
  }

  // Attacks on the player never stop for long once the peace is over; the first ones are small.
  if (s.day >= s.nextRaid && !calm) {
    const from = [...s.stars].sort((a, b) => b.ships[e].war - a.ships[e].war)[0], to = nearest(from, s.stars.filter((st) => holds(st, PLAYER)));
    if (from.ships[e].war > 3 && to) return attack(s, from, to, { war: from.ships[e].war - 1 }, e);
  }
  for (const from of s.stars) {
    const { war, siege } = from.ships[e];
    if (war < 3) continue;
    const strength = (st) => { const o = opposition(st, e); return o.guns + o.defence * 0.7; };
    const target = nearest(from, s.stars.filter((st) => st.died === null && strength(st) > 0 && st !== from
      && !s.fleets.some((f) => f.owner === e && f.to === st.id) && !(calm && concerns(st, PLAYER)) && war - 1 > strength(st) * 1.4));
    // Empty systems close by come first; those are the colony ships' work.
    if (target && !goals.some((st) => dist(from, st) < dist(from, target))) {
      const need = Math.max(2, Math.ceil(strength(target) * 1.8));
      attack(s, from, target, { war: Math.min(war - 1, need), siege }, e);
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
    emp.food = Math.max(0, emp.food); // an empty store: growth stops and people grow unhappy
  });
  const joy = s.empires.map((_, e) => joyOf(s, e));
  for (const star of s.stars) for (const b of star.bodies) {
    b.pop += growthOf(s, b);
    if (b.owner !== null) b.stab += Math.max(-1, Math.min(1, happinessGoal(s, b, joy[b.owner]) - b.stab));
  }
  s.fleets = s.fleets.filter((f) => {
    if (f.arrives > s.day) return true;
    for (const k in SHIPS) s.stars[f.to].ships[f.owner][k] += f.ships[k];
    if (f.owner !== PLAYER && armed(f.ships) && holds(s.stars[f.to], PLAYER)) s.stars[f.to].raid = true;
    if (f.owner === PLAYER) { if (!f.quiet) note(s, s.stars[f.to], `Fleet of ${count(f.ships)} reached ${s.stars[f.to].name}`); discover(s, s.stars[f.to]); }
    else if (holds(s.stars[f.to], PLAYER)) note(s, s.stars[f.to], `${s.empires[f.owner].name} fleet of ${count(f.ships)} at ${s.stars[f.to].name}`);
    return false;
  });
  const aim = s.empires.map((_, e) => gunnery(s, e));
  for (const star of s.stars) {
    construct(s, star);
    fight(s, star, aim);
    if (star.raid && (!holds(star, PLAYER) || !star.ships.some((ships, e) => e !== PLAYER && armed(ships)))) {
      star.raid = false;
      if (holds(star, PLAYER)) { s.repelled++; note(s, star, `The attack on ${star.name} was beaten off`); }
    }
    age(s, star);
  }
  for (let e = 1; e < s.empires.length; e++) if ((s.day + e * 4) % 10 === 0) rivalTurn(s, e);

  turn(s);
  advance(s);
  chart(s);
  const alive = s.empires.map((_, e) => s.stars.some((st) => holds(st, e)));
  if (!alive[PLAYER]) s.over = 'lost';
  else if (!alive.some((a, e) => a && e !== PLAYER)) s.over = 'won';
}
