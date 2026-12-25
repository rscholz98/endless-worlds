// Species. Pure data: every world has a mix of them, and each trait counts by its species' share of the people.

// What a trait can change, with the name of its strong and of its weak form.
export const STATS = {
  growth: { label: 'population growth', good: ['Prolific', 1.4], bad: ['Slow breeders', 0.6] },
  credits: { label: 'credits', good: ['Merchants', 1.25], bad: ['Poor traders', 0.8] },
  ore: { label: 'resources', good: ['Deep miners', 1.3], bad: ['Clumsy miners', 0.75] },
  fuel: { label: 'energy', good: ['Energy savers', 1.3], bad: ['Wasteful engines', 0.75] },
  food: { label: 'food grown', good: ['Green thumbs', 1.3], bad: ['Poor farmers', 0.75] },
  eats: { label: 'food eaten', good: ['Light eaters', 0.75], bad: ['Big eaters', 1.3] },
  tech: { label: 'technology', good: ['Born scholars', 1.3], bad: ['Set in their ways', 0.75] },
  influence: { label: 'influence', good: ['Silver tongues', 1.4], bad: ['Loners', 0.7] },
  defence: { label: 'world defences', good: ['Fortress builders', 1.3], bad: ['Thin walls', 0.75] },
  guns: { label: 'ship guns', good: ['Born gunners', 1.2], bad: ['Timid crews', 0.85] },
  build: { label: 'building speed', good: ['Good builders', 1.25], bad: ['Slow builders', 0.8] },
};

/** The default: no strengths, no weaknesses. */
export const HUMANS = { name: 'Humans', look: 'Two-legged generalists from a blue world', traits: [] };

const HEAD = ['Vor', 'Ka', 'Zel', 'Thu', 'Ix', 'Mor', 'Sha', 'Qua', 'Ny', 'Dre', 'Ul', 'Ess', 'Bra', 'Ce', 'Ghi', 'Hol', 'Jun', 'Lae', 'Pel', 'Ry', 'Tev', 'Xo'];
const TAIL = ['ani', 'ok', 'ethi', 'ar', 'umi', 'ax', 'ori', 'enn', 'ith', 'ua', 'andi', 'esh', 'ilo', 'ossi', 'urr', 'yn', 'ebra', 'oth'];
const BODY = ['Six-limbed burrowers', 'Winged gliders', 'Armoured crawlers', 'Slender tree-climbers', 'Many-eyed swimmers', 'Hive-minded swarmers', 'Cold-blooded giants', 'Crystal-shelled drifters', 'Feathered runners', 'Soft-spoken amphibians', 'Four-armed climbers', 'Moss-covered wanderers', 'Glowing deep-sea dwellers', 'Long-necked grazers'];
const ORIGIN = ['a heavy world', 'a dim red sun', 'a drowned moon', 'a frozen rim world', 'a storm giant\'s moon', 'a scorched desert', 'a world of endless rain', 'a hollow asteroid', 'a twilight world', 'a jungle moon'];
const FATE = ['was swallowed by its dying sun', 'was broken apart by a rogue moon', 'burned in a nova', 'froze when its star went dark', 'was laid waste by a long war', 'lost its air to a stellar storm'];

/** A random species from a seed: two strengths and one weakness, each on a different stat. The same seed gives the same species. */
export function makeSpecies(seed) {
  let a = seed | 0;
  const roll = () => { // mulberry32, apart from the game's own generator so old saves replay the same
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (list) => list[Math.floor(roll() * list.length)];
  const stats = Object.keys(STATS);
  const take = () => stats.splice(Math.floor(roll() * stats.length), 1)[0];
  return {
    name: pick(HEAD) + pick(TAIL),
    look: `${pick(BODY)} from ${pick(ORIGIN)}`,
    traits: [{ stat: take(), good: true }, { stat: take(), good: true }, { stat: take(), good: false }],
    fate: pick(FATE), // of its homeworld, for those who arrive as refugees
  };
}

/** Name and effect of one trait, for the menus. share: how much of a world's people have it. */
export function describe({ stat, good }, share = 1) {
  const [name, factor] = STATS[stat][good ? 'good' : 'bad'], pct = Math.round((factor - 1) * share * 1000) / 10;
  return { name, text: `${pct > 0 ? '+' : '−'}${Math.abs(pct)}% ${STATS[stat].label}`, good };
}

/** The multiplier on every stat for a species; 1 where it has no trait. */
export function modsOf(species) {
  const m = Object.fromEntries(Object.keys(STATS).map((k) => [k, 1]));
  for (const t of species?.traits ?? []) m[t.stat] = STATS[t.stat][t.good ? 'good' : 'bad'][1];
  return m;
}

/** The multipliers of a mixed people. folk: { index in species: share }; every trait counts by its species' share. */
export function blend(species, folk) {
  const m = modsOf();
  for (const id in folk) { const own = modsOf(species[id]); for (const k in m) m[k] += folk[id] * (own[k] - 1); }
  return m;
}
