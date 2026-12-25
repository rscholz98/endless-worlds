// Events: something happens on the player's main world and asks for a decision. Pure data and rules, no DOM.
// An event waits in s.event until it is decided; s.past keeps the decided ones.
// shortcut: rivals get no events; give them some if the player's feel like a handicap
import { PLAYER, YEAR, addPeople, income, note, pay } from './game.js';
import { makeSpecies } from './species.js';
import { roll } from './universe.js';

const NEWCOMERS = 0.1; // share of the world's people that arriving refugees make up
const me = (s) => s.empires[PLAYER];
/** The player's most populous world, where events happen. */
export const seat = (s) => s.stars.flatMap((st) => st.bodies).filter((b) => b.owner === PLAYER && b.pop > 0).sort((a, b) => b.pop - a.pop)[0];
const calm = (s, n) => { const w = seat(s); if (w) w.stab = Math.max(0, Math.min(100, w.stab + n)); };
/** Hunger: for a while the empire uses more food than it makes, whatever it makes now. */
const hunger = (s, time) => { me(s).crisis = { until: s.day + time, food: Math.max(0, income(s, PLAYER).food) + 2 }; };
const hungry = (s) => me(s).crisis?.until > s.day;
const shorten = (s) => { if (hungry(s)) me(s).crisis.until = s.day + Math.ceil((me(s).crisis.until - s.day) / 2); };

// start: what happens at once. choices: cost is paid, then run. does: said before the choice is made.
export const EVENTS = {
  refugees: {
    title: (s, ev) => `The ${s.species[ev.sp].name} arrive`,
    text: (s, ev) => `Their homeworld ${s.species[ev.sp].fate}. The survivors have landed on ${ev.world} and are now ${NEWCOMERS * 100}% of its people. There is not enough food for everyone.`,
    when: (s) => s.species.length < 9 && !hungry(s),
    start(s, ev) {
      const w = seat(s);
      ev.sp = s.species.push(makeSpecies(Math.floor(roll(s) * 2 ** 31))) - 1;
      addPeople(w, (w.pop * NEWCOMERS) / (1 - NEWCOMERS), { [ev.sp]: 1 });
      me(s).food = Math.min(me(s).food, 20);
      hunger(s, 5 * YEAR);
    },
    choices: [
      { label: 'Share what we have', does: 'The food crisis lasts 5 years. +10% stability', run: (s) => calm(s, 10) },
      { label: 'Buy food from traders', does: '+60 food', cost: { credits: 80 }, run: (s) => { me(s).food += 60; } },
      { label: 'Ration everything', does: 'The crisis is half as long. −20% stability', run: (s) => { shorten(s); calm(s, -20); } },
    ],
  },
  blight: {
    title: () => 'Crop blight',
    text: (s, ev) => `A fungus is spreading through the fields of ${ev.world}. For the next 3 years more food is eaten than grown.`,
    when: (s) => !hungry(s),
    start: (s) => hunger(s, 3 * YEAR),
    choices: [
      { label: 'Burn the sick fields', does: 'The crisis is half as long. −10% stability', run: (s) => { shorten(s); calm(s, -10); } },
      { label: 'Buy new seed', does: 'Ends the crisis', cost: { credits: 90 }, run: (s) => { me(s).crisis = null; } },
      { label: 'Wait it out', does: 'Costs nothing now', run() {} },
    ],
  },
  vein: {
    title: () => 'A rich vein',
    text: (s, ev) => `Miners on ${ev.world} have opened a cavern full of ore. There is time to work only one part of it.`,
    choices: [
      { label: 'Dig for bulk', does: '+90 resources', run: (s) => { me(s).ore += 90; } },
      { label: 'Dig for rare metals', does: '+12 rare resources', run: (s) => { me(s).rare += 12; } },
    ],
  },
  scholars: {
    title: () => 'Wandering scholars',
    text: (s, ev) => `A ship of scholars asks to settle on ${ev.world}. They bring a library, and want it housed.`,
    choices: [
      { label: 'Build them an academy', does: '+30 technology', cost: { credits: 70 }, run: (s) => { me(s).tech += 30; } },
      { label: 'Let them teach in the squares', does: '+15 influence', run: (s) => { me(s).influence += 15; } },
    ],
  },
  strike: {
    title: () => 'General strike',
    text: (s, ev) => `The yards and offices of ${ev.world} stand empty. The workers want a share of what they build.`,
    choices: [
      { label: 'Pay them', does: '+10% stability', cost: { credits: 60 }, run: (s) => calm(s, 10) },
      { label: 'Talk to them', does: 'Work goes on', cost: { influence: 10 }, run() {} },
      { label: 'Refuse', does: '−25% stability', run: (s) => calm(s, -25) },
    ],
  },
  fever: {
    title: () => 'A new fever',
    text: (s, ev) => `An unknown illness moves from city to city on ${ev.world}.`,
    choices: [
      { label: 'Pay for a cure', does: 'Nobody dies. +5 technology', cost: { credits: 80 }, run: (s) => { me(s).tech += 5; } },
      { label: 'Close the cities', does: '3% of the people die. −10% stability', run: (s) => { const w = seat(s); if (w) w.pop *= 0.97; calm(s, -10); } },
      { label: 'Let it pass', does: '10% of the people die', run: (s) => { const w = seat(s); if (w) w.pop *= 0.9; } },
    ],
  },
  caravan: {
    title: () => 'A trading fleet',
    text: (s, ev) => `Merchants from beyond the map have stopped over ${ev.world} for a few days.`,
    choices: [
      { label: 'Sell them resources', does: '+90 credits', cost: { ore: 50 }, run: (s) => { me(s).credits += 90; } },
      { label: 'Buy energy', does: '+60 energy', cost: { credits: 50 }, run: (s) => { me(s).fuel += 60; } },
      { label: 'Wish them a good journey', does: '+5 influence', run: (s) => { me(s).influence += 5; } },
    ],
  },
};

/** Called every step: starts the next event when its time has come. The first is always the arrival of a new species. */
export function turn(s) {
  if (s.event || s.day < s.nextEvent || !seat(s)) return;
  const fit = Object.keys(EVENTS).filter((k) => k !== s.past[0]?.kind && (EVENTS[k].when?.(s) ?? true));
  const kind = s.past.length ? fit[Math.floor(roll(s) * fit.length)] : 'refugees';
  const ev = { kind, day: s.day, world: seat(s).name };
  EVENTS[kind].start?.(s, ev);
  s.event = ev;
  note(s, s.stars.find((st) => st.bodies.includes(seat(s))), EVENTS[kind].title(s, ev));
}

/** Decide the waiting event. Returns null, or why the choice is refused. */
export function choose(s, i) {
  const ev = s.event, choice = ev && EVENTS[ev.kind].choices[i];
  if (!choice) return 'Nothing to decide';
  const no = pay(s, PLAYER, choice.cost ?? {});
  if (no) return no;
  choice.run(s);
  s.past.unshift({ kind: ev.kind, day: ev.day, title: EVENTS[ev.kind].title(s, ev), choice: choice.label });
  s.event = null;
  s.nextEvent = s.day + Math.round(YEAR * (10 + 10 * roll(s)));
  return null;
}
