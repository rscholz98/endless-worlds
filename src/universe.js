// Random universe. Pure data: no three.js, no DOM, so it runs under node --test.

/** Next random number in [0,1). The generator's position lives in `s.rng`, so it is saved with the game. */
export function roll(s) {
  s.rng = (s.rng + 0x6d2b79f5) | 0;
  let t = Math.imul(s.rng ^ (s.rng >>> 15), 1 | s.rng);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const range = (s, a, b) => a + (b - a) * roll(s);
const pick = (s, list) => list[Math.floor(roll(s) * list.length)];

// cap = population limit (habitable only); ore / fuel / food / rare = daily yield per level.
export const TYPES = {
  terran: { label: 'Terran world', habitable: true, cap: 12, ore: 0.3, fuel: 0, food: 1 },
  ocean: { label: 'Ocean world', habitable: true, cap: 9, ore: 0.1, fuel: 0.2, food: 1.4 },
  desert: { label: 'Desert world', habitable: true, cap: 6, ore: 0.5, fuel: 0, food: 0.4 },
  barren: { label: 'Barren rock', ore: 1, fuel: 0, rare: 0.05 },
  lava: { label: 'Lava world', ore: 1.6, fuel: 0, rare: 0.15 },
  ice: { label: 'Ice world', ore: 0.2, fuel: 0.9, rare: 0.1 },
  toxic: { label: 'Toxic world', ore: 0.4, fuel: 0.7, rare: 0.15 },
  gas: { label: 'Gas giant', ore: 0, fuel: 1.8 },
};

// wealth = what a tapped star pays; wear = how fast tapping breaks it. Dwarfs last, giants burn.
export const STAR_CLASSES = [
  { cls: 'M', label: 'Red dwarf', temp: [2900, 3600], radius: [5, 6.5], wealth: 1, wear: 0.06 },
  { cls: 'K', label: 'Orange dwarf', temp: [4000, 5000], radius: [6.5, 8], wealth: 1.3, wear: 0.08 },
  { cls: 'G', label: 'Yellow dwarf', temp: [5400, 5900], radius: [8, 9], wealth: 1.6, wear: 0.1 },
  { cls: 'F', label: 'White star', temp: [6300, 7200], radius: [9, 11], wealth: 2.2, wear: 0.16 },
  { cls: 'B', label: 'Blue giant', temp: [11000, 18000], radius: [13, 16], wealth: 3.5, wear: 0.3 },
];

const HEAD = ['Ar', 'Bel', 'Cor', 'Dra', 'Eri', 'Fom', 'Hal', 'Ix', 'Kep', 'Lyr', 'Mir', 'Nav', 'Or', 'Pro', 'Rig', 'Sal', 'Tau', 'Ul', 'Ve', 'Zan'];
const TAIL = ['ath', 'eon', 'ida', 'ara', 'ium', 'os', 'une', 'aris', 'eth', 'ollo', 'yx', 'ane'];
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'];

function body(s, type, name, orbit, parent, radius) {
  const moon = parent !== null;
  return {
    name, type, orbit, parent, radius,
    seed: Math.floor(roll(s) * 1000),
    phase: roll(s) * Math.PI * 2,
    period: moon ? 30 + orbit * 9 : 320 * (orbit / 40) ** 1.5,
    tilt: range(s, -0.5, 0.5),
    ring: type === 'gas' && roll(s) < 0.6,
    owner: null, level: 0, pop: 0, def: 0,
  };
}

const HOME = [['lava', 0], ['toxic', 0], ['terran', 1], ['desert', 2], ['gas', 3], ['ice', 1]];

function makeBodies(s, star, home) {
  const plan = home ? HOME : Array.from({ length: 3 + Math.floor(roll(s) * 5) }, (_, i) => {
    // Hot rocks inside, a temperate middle, giants and ice outside.
    const zone = i < 2 ? ['lava', 'barren', 'toxic', 'desert'] : i < 4 ? ['terran', 'ocean', 'desert', 'barren', 'toxic', 'gas'] : ['gas', 'gas', 'ice', 'ice', 'barren'];
    const type = pick(s, zone);
    return [type, Math.floor(roll(s) * (type === 'gas' ? 4 : 2))];
  });
  const bodies = [];
  let orbit = star.radius * 2.4 + 8;
  plan.forEach(([type, moons], i) => {
    const giant = type === 'gas';
    const radius = giant ? range(s, 2.8, 4.2) : range(s, 0.7, 1.35);
    const name = `${star.name} ${ROMAN[i]}`;
    orbit += giant ? 14 : 0;
    const planet = body(s, type, name, orbit, null, radius);
    if (home && giant) planet.ring = true;
    const index = bodies.push(planet) - 1;
    for (let m = 0; m < moons; m++) {
      const dist = radius * (planet.ring ? 3 : 2.2) + 0.8 + m * (giant ? 1.9 : 1.1);
      const moonType = pick(s, i > 3 ? ['ice', 'barren', 'ice', 'lava'] : ['barren']);
      bodies.push(body(s, moonType, name + 'abcd'[m], dist, index, range(s, 0.18, giant ? 0.5 : 0.3)));
    }
    orbit = orbit * 1.22 + range(s, 5, 10) + (giant ? 12 : 0);
  });
  return bodies;
}

/** Where a world stands on its orbit, in radians. Rules and picture share it, so an eruption hits what it seems to hit. */
export const orbitAngle = (b, day) => b.phase + (day / b.period) * Math.PI * 2;

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export { dist };

/** Stars on a loose spiral disc. The first `empires` entries of `homes` are far-apart starting stars. */
export function makeUniverse(s, count, empires) {
  const stars = [];
  const names = new Set();
  while (stars.length < count) {
    const arm = Math.floor(roll(s) * 2) * Math.PI;
    const r = 14 + 86 * Math.sqrt(roll(s));
    const a = arm + r * 0.035 + range(s, -0.75, 0.75);
    const pos = { x: Math.cos(a) * r, y: range(s, -7, 7), z: Math.sin(a) * r };
    const name = pick(s, HEAD) + pick(s, TAIL);
    // 20 x 12 names and an 9-unit gap leave ample room for a few dozen stars.
    if (names.has(name) || stars.some((o) => dist(o, pos) < 9)) continue;
    names.add(name);
    stars.push({ id: stars.length, name, ...pos });
  }
  const homes = [0];
  while (homes.length < empires) {
    const gap = (st) => Math.min(...homes.map((h) => dist(st, stars[h])));
    homes.push(stars.reduce((best, st) => (gap(st) > gap(best) ? st : best)).id);
  }
  for (const star of stars) {
    const home = homes.includes(star.id);
    const c = home ? STAR_CLASSES[2] : pick(s, STAR_CLASSES);
    star.cls = c.cls;
    star.label = c.label;
    star.temp = range(s, ...c.temp);
    star.radius = range(s, ...c.radius);
    star.ships = Array(empires).fill(0);
    star.bodies = makeBodies(s, star, home);
  }
  return { stars, homes };
}
