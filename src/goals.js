// Goals: one at a time, in this order. Each says what to do, how, and what it pays. Pure rules, no DOM.
import { PLAYER, NAMES, count, happiness, holds, income, note } from './game.js';

const mine = (s) => s.stars.flatMap((st) => st.bodies).filter((b) => b.owner === PLAYER);
const systems = (s) => s.stars.filter((st) => holds(st, PLAYER)).length;
const warships = (s) => s.stars.reduce((n, st) => n + st.ships[PLAYER].war, 0) + s.fleets.reduce((n, f) => n + (f.owner === PLAYER ? f.ships.war : 0), 0);
const landed = (s) => s.species.length > s.empires.length; // the first newcomers are here

// have, want: how far it is; reached when have >= want.
export const GOALS = [
  { title: 'Build something new', how: 'Open your home world and choose a building under the slots', have: (s) => mine(s).reduce((n, b) => n + b.buildings.length, 0) - 3, want: 1, pays: { credits: 30 } },
  { title: 'Tap your star', how: 'Further down in the star panel, set the tap to Low. It pays every year and slowly wears the star down', have: (s) => s.stars.filter((st) => st.tapper === PLAYER).length, want: 1, pays: { ore: 40 } },
  { title: 'Feed the newcomers', how: 'Survivors land in year 5. Then grow more food than your people eat', have: (s) => (landed(s) && income(s, PLAYER).food > 0 ? 1 : 0), want: 1, pays: { credits: 40 } },
  { title: 'Settle a second system', how: 'Send your colony ship to another star and land it there', have: systems, want: 2, pays: { ore: 60, credits: 30 } },
  { title: 'Reach 70% happiness', how: 'Gardens entertain, barracks protect. The Population tab shows what is missing', have: (s) => Math.floor(happiness(s, PLAYER).now), want: 70, unit: '%', pays: { credits: 60 } },
  { title: 'Hold five worlds', how: 'Settle the free worlds in your systems. Dead ones make good outposts', have: (s) => mine(s).length, want: 5, pays: { fuel: 60, credits: 30 } },
  { title: 'Have ten warships', how: 'Your rivals keep the peace until year 60. Build ships in a shipyard', have: warships, want: 10, pays: { fuel: 40, rare: 10 } },
  { title: 'Beat off an attack', how: 'Gather your fleet where the enemy will arrive. A defence grid helps', have: (s) => s.repelled, want: 1, pays: { credits: 100, ore: 100 } },
  { title: 'Take an enemy world', how: 'Warships fight its fleet, siege ships break its defences', have: (s) => s.taken, want: 1, pays: { credits: 100, influence: 40 } },
  { title: 'Wipe out a rival', how: 'Take every world of one rival', have: (s) => s.empires.filter((_, e) => e !== PLAYER && !s.stars.some((st) => holds(st, e))).length, want: 1, pays: { credits: 200, ore: 200 } },
  { title: 'Wipe out both rivals', how: 'Then the stars are yours', have: (s) => s.empires.filter((_, e) => e !== PLAYER && !s.stars.some((st) => holds(st, e))).length, want: 2, pays: {} },
];

const reached = (s) => { const g = GOALS[s.goal]; return s.goal < GOALS.length - 1 && g.have(s) >= g.want; };

/** Called every step: pays for the goal that was reached and moves to the next. */
export function advance(s) {
  if (!reached(s)) return;
  const { title, pays } = GOALS[s.goal++];
  for (const k in pays) s.empires[PLAYER][k] += pays[k];
  note(s, s.stars[s.homes[PLAYER]], `Goal reached: ${title}. ${Object.entries(pays).map(([k, v]) => `+${v} ${NAMES[k]}`).join(', ')}`);
}

/** A save from before goals starts at the first one it has not reached, without pay for the others. */
export function catchUp(s) {
  s.goal = 0;
  while (s.day && reached(s)) s.goal++;
}

/** Enemy fleets on their way to the player's worlds, the next to arrive first. */
export const incoming = (s) => s.fleets.filter((f) => f.owner !== PLAYER && f.ships.war + f.ships.siege > 0 && holds(s.stars[f.to], PLAYER))
  .sort((a, b) => a.arrives - b.arrives).map((f) => ({ ...f, n: count(f.ships) }));
