// Keeps slow computers playable: draws the 3D picture at a lower resolution while frames take too long.
const STEPS = [1, 0.7, 0.5]; // each step halves the pixels

/**
 * The scale to draw at next, from the last frame times in ms.
 * Down below about 28 fps, up only near 60. The gap between keeps it from flickering: twice the pixels
 * of a 16.7 ms frame is at most 33 ms, which is not slow enough to go down again.
 */
export function nextScale(scale, times) {
  const most = times.length * 0.8, at = STEPS.indexOf(scale);
  if (times.filter((t) => t > 36).length > most) return STEPS[at + 1] ?? scale;
  if (times.filter((t) => t < 20).length > most) return STEPS[at - 1] ?? scale;
  return scale;
}
