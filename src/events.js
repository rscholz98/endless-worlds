// Events: something happens on the player's main world. Pure data and rules, no DOM.
// An event takes effect at once and waits in s.event until the player has read it; s.past keeps the read ones.
// shortcut: rivals get no events; give them some if the player's feel like a handicap
import { PLAYER, TRUCE_DAYS, YEAR, addPeople, note } from './game.js';
import { makeSpecies } from './species.js';
import { roll } from './universe.js';

const me = (s) => s.empires[PLAYER];
/** The player's most populous world, where events happen. */
export const seat = (s) => s.stars.flatMap((st) => st.bodies).filter((b) => b.owner === PLAYER && b.pop > 0).sort((a, b) => b.pop - a.pop)[0];
const add = (s, stock, n) => { me(s)[stock] = Math.max(0, me(s)[stock] + n); };
const calm = (s, n) => { const w = seat(s); w.stab = Math.max(0, Math.min(100, w.stab + n)); };

// start: what happens. effect: the same in words.
export const EVENTS = {
  refugees: {
    title: (s, ev) => `The ${s.species[ev.sp].name} arrive`,
    text: (s, ev) => `Their homeworld ${s.species[ev.sp].fate}. The survivors have landed on ${ev.world}, and they are hungry.`,
    effect: (s, ev) => `They are now ${Math.round((ev.share ?? 0.1) * 100)}% of its people. More food is needed every year`,
    when: (s) => s.species.length < 9,
    start(s, ev) {
      const w = seat(s);
      ev.share = s.past.length ? 0.1 : 0.4; // the first arrival is the one that upsets the food supply
      ev.sp = s.species.push(makeSpecies(Math.floor(roll(s) * 2 ** 31))) - 1;
      addPeople(w, (w.pop * ev.share) / (1 - ev.share), { [ev.sp]: 1 });
    },
  },
  blight: { title: () => 'Crop blight', text: (s, ev) => `A fungus has spread through the stores and fields of ${ev.world}.`, effect: () => '−30 food', start: (s) => add(s, 'food', -30) },
  vein: { title: () => 'A rich vein', text: (s, ev) => `Miners on ${ev.world} have opened a cavern full of ore.`, effect: () => '+80 resources', start: (s) => add(s, 'ore', 80) },
  scholars: { title: () => 'Wandering scholars', text: (s, ev) => `A ship of scholars has settled on ${ev.world} and brought its library.`, effect: () => '+15 technology', start: (s) => add(s, 'tech', 15) },
  strike: { title: () => 'General strike', text: (s, ev) => `The yards and offices of ${ev.world} stand empty. The workers want a share of what they build.`, effect: () => '−20% happiness on this world', start: (s) => calm(s, -20) },
  fever: { title: () => 'A new fever', text: (s, ev) => `An unknown illness moves from city to city on ${ev.world}.`, effect: () => '5% of its people die', start: (s) => { seat(s).pop *= 0.95; } },
  caravan: { title: () => 'A trading fleet', text: (s, ev) => `Merchants from beyond the map have stopped over ${ev.world} for a few days.`, effect: () => '+60 credits', start: (s) => add(s, 'credits', 60) },
  arming: { title: () => 'The rivals are arming', text: () => `Traders report full shipyards on enemy worlds. The peace will hold until year ${TRUCE_DAYS / YEAR}, and then they will come.`, effect: () => '+60 resources to arm your own worlds', when: () => false, start: (s) => add(s, 'ore', 60) },
};

/** Called every step: starts the next event when its time has come. The first is always the arrival of a new species. */
export function turn(s) {
  const warn = !s.warned && s.past.length > 0 && s.day >= TRUCE_DAYS - 10 * YEAR;
  if (s.event || !(warn || s.day >= s.nextEvent) || !seat(s)) return;
  s.warned ||= warn;
  const fit = Object.keys(EVENTS).filter((k) => k !== s.past[0]?.kind && (EVENTS[k].when?.(s) ?? true));
  const kind = warn ? 'arming' : s.past.length ? fit[Math.floor(roll(s) * fit.length)] : 'refugees';
  const ev = { kind, day: s.day, world: seat(s).name };
  EVENTS[kind].start(s, ev);
  s.event = ev;
  note(s, s.stars.find((st) => st.bodies.includes(seat(s))), EVENTS[kind].title(s, ev));
}

/** The player has read the waiting event. */
export function accept(s) {
  const ev = s.event;
  if (!ev) return;
  s.past.unshift({ kind: ev.kind, day: ev.day, title: EVENTS[ev.kind].title(s, ev), effect: EVENTS[ev.kind].effect(s, ev) });
  s.event = null;
  s.nextEvent = s.day + Math.round(YEAR * (10 + 10 * roll(s)));
}
