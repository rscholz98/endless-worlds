// One star system in 3D: sun, corona, eruptions, planets, moons, rings, orbits, ships.
import * as THREE from 'three';
import { TYPES, orbitAngle } from './universe.js';
import { FLARE_HALF_ANGLE, SHIPS, anchorage } from './game.js';
import * as glsl from './shaders.js';

const SPHERE = new THREE.SphereGeometry(1, 192, 96);
const SMALL = new THREE.SphereGeometry(1, 64, 32);
const add = { transparent: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, depthWrite: false };

/** Linear RGB of a glowing body, scaled so the largest channel is 1. */
export function blackbody(kelvin) {
  const t = kelvin / 100, c = (x) => Math.min(1, Math.max(0, x / 255));
  const r = t <= 66 ? 255 : 329.7 * (t - 60) ** -0.1332;
  const g = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * (t - 60) ** -0.0755;
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  const col = new THREE.Color().setRGB(c(r), c(g), c(b), THREE.SRGBColorSpace);
  return col.multiplyScalar(1 / Math.max(col.r, col.g, col.b));
}

// [A, B, C] surface colours; several per type so no two gas giants need look alike.
const PALETTES = {
  terran: [['#000', '#000', '#000']],
  ocean: [['#000', '#000', '#000']],
  desert: [['#7a4326', '#b98052', '#5a2f1f'], ['#8a6a45', '#c9a878', '#6b4a33']],
  barren: [['#5d5955', '#8d8780', '#33302e'], ['#6b5a4c', '#94806c', '#3d322b']],
  lava: [['#0f0c0b', '#2c2522', '#000']],
  ice: [['#a9bccb', '#e3e9ec', '#7a4a33'], ['#8fa9bd', '#d3e0e6', '#4c6474']],
  toxic: [['#a87c3c', '#dcc48c', '#efe2b8'], ['#8c8440', '#c9c27d', '#e8e4b0']],
  gas: [['#94633f', '#d9c3a0', '#efe6d4'], ['#a98a5c', '#e0cda0', '#c49a62'], ['#2f5688', '#6f9fc4', '#b9d6e2'], ['#6a4a56', '#b58d86', '#e0c4ae']],
};
// Air: scattering colour x strength, scale height, top of the shell.
const AIR = {
  terran: { beta: [3.4, 8, 19], h: 0.011, top: 1.07 },
  ocean: { beta: [3.4, 8.5, 19], h: 0.012, top: 1.075 },
  desert: { beta: [5, 3.6, 2.4], h: 0.009, top: 1.05 },
  toxic: { beta: [15, 11, 5], h: 0.012, top: 1.07 },
  gas: { beta: [4, 5, 7], h: 0.008, top: 1.045 },
};

const COLLAPSE = 7; // seconds a nova takes on screen

/** Resolution of the 3D picture, 1 = full. Shared by every point of light, so they keep their size on screen. */
export const uScale = { value: 1 };

const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

export class SystemView {
  constructor(star) {
    this.turn = 0; // extra spin in radians, driven by the world menu
    this.star = star;
    this.group = new THREE.Group();
    this.dead = star.died !== null;
    this.radius = star.radius * (this.dead ? 0.07 : 1); // a nova leaves a white dwarf
    this.color = new THREE.Color();
    this.shared = {
      uTime: { value: 0 }, uFlare: { value: 0 }, uSun: { value: 1 }, uPx: { value: 1 }, uStress: { value: 0 }, uR: { value: this.radius }, uGlow: { value: 1 },
      uCol: { value: this.color }, uSunCol: { value: new THREE.Color() },
      uFlareDir: { value: new THREE.Vector3(1, 0, 0) },
    };
    this.positions = star.bodies.map(() => new THREE.Vector3());
    this.loops = [];
    this.nextFlare = 6;
    this.#tint();
    this.#sun();
    this.worlds = star.bodies.map((b, i) => this.#world(b, i));
    this.#ships();
  }

  /** Star colour from its health: a drained star cools toward red. */
  #tint() {
    const stress = this.dead ? 0 : 1 - this.star.stability / 100;
    if (stress === this.stress) return;
    this.stress = stress;
    this.shared.uStress.value = stress;
    // Shown cooler than it is, as through a solar filter: a truly white disc would hide its own surface.
    this.color.copy(blackbody((this.dead ? 16000 : this.star.temp) * 0.58 * (1 - 0.32 * stress)));
    this.shared.uSunCol.value.copy(blackbody(this.star.temp * (1 - 0.4 * stress))).lerp(new THREE.Color(1, 1, 1), 0.3);
  }

  #mat(vertexShader, fragmentShader, uniforms, extra = {}) {
    return new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms, ...extra });
  }

  #sun() {
    const { uTime, uFlare, uCol, uFlareDir, uStress, uR, uGlow } = this.shared, R = this.radius, seed = { value: this.star.id * 7.3 };
    this.sun = new THREE.Mesh(SPHERE, this.#mat(glsl.sunVert, glsl.sunFrag, { uTime, uFlare, uCol, uFlareDir, uStress, uSeed: seed }));
    const corona = new THREE.Mesh(new THREE.PlaneGeometry(18, 18), this.#mat(glsl.coronaVert, glsl.coronaFrag, { uTime, uFlare, uCol, uFlareDir, uSeed: seed, uR, uGlow }, add));
    this.corona = corona;
    corona.frustumCulled = false;
    this.group.add(this.sun, corona);
    if (!this.dead) for (let i = 0; i < 7; i++) this.#prominence(randomDir(0.6), 0.1 + Math.random() * 0.12, { rest: true });

    const n = 420, dir = new Float32Array(n * 3), rnd = new Float32Array(n * 2).map(Math.random);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute('aDir', new THREE.BufferAttribute(dir, 3));
    geo.setAttribute('aRnd', new THREE.BufferAttribute(rnd, 2));
    this.ejecta = new THREE.Points(geo, this.#mat(glsl.ejectaVert, glsl.ejectaFrag, { uCol, uTime, uAge: { value: 0 }, uR: { value: R }, uPx: this.shared.uPx }, add));
    this.ejecta.frustumCulled = false;
    this.ejecta.visible = false;
    this.group.add(this.ejecta);

    // The sector an announced eruption will sweep, drawn on the orbital plane.
    const reach = Math.max(...this.star.bodies.map((b) => (b.parent === null ? b.orbit : 0))) * 1.12;
    this.danger = new THREE.Mesh(new THREE.RingGeometry(R * 1.6, reach, 48, 1, -FLARE_HALF_ANGLE, FLARE_HALF_ANGLE * 2),
      new THREE.MeshBasicMaterial({ color: '#ff3b1a', transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    this.danger.rotation.order = 'YXZ';
    this.group.add(this.danger);
  }

  /** A bundle of magnetic loops standing on the surface at `dir`. */
  #prominence(dir, size, { rest = false } = {}) {
    const R = this.radius, group = new THREE.Group();
    const side = new THREE.Vector3().crossVectors(dir, randomDir(1)).normalize(), across = new THREE.Vector3().crossVectors(dir, side);
    const life = { value: 0 };
    for (let k = 0; k < (rest ? 6 : 14); k++) {
      const wide = size * (0.6 + Math.random() * 0.7), high = size * (0.5 + Math.random() * 1.1), lean = (Math.random() - 0.5) * size * 1.3;
      const points = [];
      for (let j = 0; j <= 10; j++) {
        const a = (j / 10) * Math.PI;
        points.push(dir.clone().addScaledVector(side, -Math.cos(a) * wide * 0.6).addScaledVector(across, lean * Math.sin(a) + (k % 5) * size * 0.07)
          .normalize().multiplyScalar(R * (0.99 + Math.sin(a) * high)));
      }
      const tube = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 48, R * (0.002 + 0.014 * Math.random() ** 2), 8);
      group.add(new THREE.Mesh(tube, this.#mat(glsl.loopVert, glsl.loopFrag, { uTime: this.shared.uTime, uCol: this.shared.uCol, uLife: life, uSeed: { value: Math.random() * 99 } }, add)));
    }
    this.group.add(group);
    this.loops.push({ group, life, dir, rest, age: 0, span: rest ? 25 + Math.random() * 40 : 11 });
  }

  /** Throw a flare: flash, loops tearing off, a cloud of matter, a brighter system. wide: matter goes everywhere. */
  erupt(dir = randomDir(0.7), wide = false) {
    this.shared.uFlareDir.value.copy(dir);
    this.flareAge = 0;
    for (let i = 0; i < 3; i++) this.#prominence(dir.clone().addScaledVector(randomDir(1), 0.09).normalize(), 0.16 + i * 0.07);
    const attr = this.ejecta.geometry.attributes.aDir;
    for (let i = 0; i < attr.count; i++) {
      const spread = wide ? 50 : 0.06 + 0.4 * Math.random() ** 1.5, d = randomDir(1);
      attr.setXYZ(i, dir.x + d.x * spread, dir.y + d.y * spread, dir.z + d.z * spread);
    }
    attr.needsUpdate = true;
  }

  #world(b, i) {
    const { uTime, uSun, uSunCol } = this.shared, giant = b.type === 'gas';
    const spot = new THREE.Group(), tilt = new THREE.Group();
    tilt.rotation.z = b.tilt;
    const pal = PALETTES[b.type][b.seed % PALETTES[b.type].length].map((c) => new THREE.Color(c));
    const light = { value: 1 }, center = { value: this.positions[i] }, air = b.parent === null && AIR[b.type];
    const ring = b.ring ? new THREE.Vector2(1.35 + (b.seed % 7) * 0.03, 2.25 + (b.seed % 5) * 0.08) : new THREE.Vector2();
    const uniforms = {
      uTime, uSunCol, uSun: light, uSeed: { value: (b.seed % 97) * 1.37 }, uSea: { value: b.type === 'ocean' ? 0.13 : 0.0 },
      uCity: { value: 0 }, uBands: { value: 5 + (b.seed % 6) }, uA: { value: pal[0] }, uB: { value: pal[1] }, uC: { value: pal[2] },
      uAir: { value: new THREE.Vector3(...(air ? air.beta : [0, 0, 0])).multiplyScalar(air ? air.h : 0) },
      uRing: { value: ring }, uOcc: { value: [0, 1, 2].map(() => new THREE.Vector4(0, 0, 0, 0)) },
    };
    const define = b.type === 'ocean' ? 'TERRAN' : b.type.toUpperCase();
    const mesh = new THREE.Mesh(b.parent === null ? SPHERE : SMALL, this.#mat(glsl.planetVert, glsl.planetFrag, uniforms, { defines: { [define]: '' } }));
    mesh.scale.setScalar(b.radius);
    mesh.userData.body = i;
    tilt.add(mesh);
    if (b.ring) {
      const axis = new THREE.Vector3(0, 1, 0).applyEuler(tilt.rotation);
      const disc = new THREE.Mesh(new THREE.RingGeometry(ring.x, ring.y, 256, 1), this.#mat(glsl.ringVert, glsl.ringFrag, {
        uSunCol, uSun: light, uSeed: uniforms.uSeed, uRing: uniforms.uRing, uA: uniforms.uA, uB: uniforms.uC, uCenter: center, uR: { value: b.radius }, uAxis: { value: axis },
      }, { transparent: true, depthWrite: false, side: THREE.DoubleSide }));
      disc.rotation.x = -Math.PI / 2;
      disc.scale.setScalar(b.radius);
      tilt.add(disc);
    }
    if (air) {
      const shell = new THREE.Mesh(SPHERE, this.#mat(glsl.airVert, glsl.airFrag, {
        uCenter: center, uR: { value: b.radius }, uTop: { value: air.top }, uH: { value: air.h }, uBeta: { value: new THREE.Vector3(...air.beta) }, uSun: light, uSunCol,
      }, add));
      shell.scale.setScalar(b.radius * air.top);
      shell.renderOrder = 2;
      spot.add(shell);
    }
    spot.add(tilt);

    const path = Array.from({ length: 257 }, (_, k) => orbitPoint(b, (k / 256) * Math.PI * 2, new THREE.Vector3()));
    const orbit = new THREE.Line(new THREE.BufferGeometry().setFromPoints(path), new THREE.LineBasicMaterial({ transparent: true, depthWrite: false }));
    this.group.add(spot, orbit);
    // Shadows can only come from the parent, its moons, or own moons.
    const kin = this.star.bodies.map((o, k) => k).filter((k) => k !== i && (k === b.parent || this.star.bodies[k].parent === (b.parent ?? i))).slice(0, 3);
    return { b, spot, mesh, orbit, uniforms, light, kin, spin: (giant ? 0.05 : 0.02) * (b.seed % 2 ? 1 : 0.7) };
  }

  #ships() {
    // Each empire's fleet circles its anchorage as points of engine light; big ships shine brighter.
    // Buildings are warm station lights in low orbit around their world.
    this.shipDots = new THREE.Points(new THREE.BufferGeometry(), this.#mat(glsl.starVert, glsl.starFrag, { uPx: { value: 2 }, uScale }, add));
    this.shipDots.frustumCulled = false;
    this.group.add(this.shipDots);
    this.shipKey = '';
  }

  #updateShips(empires, t) {
    const list = this.star.ships.flatMap((ships, e) => Object.keys(SHIPS).flatMap((type) => Array(Math.min(ships[type], 40)).fill(type)).map((type, k) => ({ e, k, type })));
    this.star.bodies.forEach((b, port) => b.buildings.forEach((_, k) => list.push({ port, k })));
    const key = list.map((d) => `${d.e}${d.type}${d.port}`).join();
    const geo = this.shipDots.geometry;
    if (key !== this.shipKey) {
      this.shipKey = key;
      geo.dispose();
      const col = list.flatMap((d) => new THREE.Color(d.type ? empires[d.e].color : '#ffd9a0').toArray());
      geo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(list.length * 3), 3));
      geo.setAttribute('aCol', new THREE.Float32BufferAttribute(col, 3));
      geo.setAttribute('aMag', new THREE.Float32BufferAttribute(list.map((d) => ({ war: 1.3, siege: 1.9, colony: 2.5, scout: 0.9 })[d.type] ?? 1), 1));
    }
    this.shipDots.visible = list.length > 0;
    list.forEach(({ e, k, port }, i) => {
      if (port !== undefined) {
        const p = this.positions[port], r = this.star.bodies[port].radius * 1.22, a = t * 0.1 + k * 2.1 + port;
        geo.attributes.position.setXYZ(i, p.x + Math.cos(a) * r, p.y + Math.sin(a) * r * 0.3, p.z + Math.sin(a) * r);
        return;
      }
      port = anchorage(this.star, e);
      const p = this.positions[port], r = this.star.bodies[port].radius * (1.5 + (k % 5) * 0.09), a = t * 0.16 + k * 0.23 + e * 2;
      geo.attributes.position.setXYZ(i, p.x + Math.cos(a) * r, p.y + Math.sin(a * 0.7 + k) * r * 0.25, p.z + Math.sin(a) * r);
    });
    if (list.length) geo.attributes.position.needsUpdate = true;
  }

  /** day: game clock (stops on pause). dt: real seconds (sun and eruptions keep going). */
  update(day, dt, empires, camera, selected, pixels) {
    const s = this.shared;
    s.uTime.value += dt;
    s.uPx.value = pixels * camera.projectionMatrix.elements[5] * 0.5;
    this.#tint();
    // Eruptions that do harm come from the rules; the rest are for show and hold off while one is due.
    const due = this.star.flare;
    if (this.due && !due && this.star.died === null) this.erupt(flat(this.due.angle));
    this.due = due;
    this.danger.visible = !!due;
    if (due) {
      s.uFlareDir.value.copy(flat(due.angle));
      this.danger.rotation.set(-Math.PI / 2, -due.angle, 0);
      this.danger.material.opacity = 0.1 + (calm ? 0 : 0.04 * Math.sin(s.uTime.value * 3));
    } else if (this.star.died === null) this.nextFlare -= dt;
    if (this.nextFlare < 0) {
      this.erupt();
      this.nextFlare = (28 + Math.random() * 45) * (1 - 0.7 * this.stress);
    }
    if (this.star.died !== null && !this.dead) {
      if (this.collapse === undefined) { this.collapse = 0; this.erupt(undefined, true); }
      this.collapse += dt;
    }
    const c = this.collapse ?? -1, after = Math.max(0, c - 1.2);
    // Swells for a breath, then falls in on itself while its shell flies off.
    const size = this.dead ? 1 : c < 0 ? 1 + 0.35 * this.stress : after ? Math.max(0.07, 1.9 * Math.exp(-after * 2)) : 1.35 + 0.55 * (c / 1.2);
    this.sun.scale.setScalar(this.radius * size);
    this.sun.visible = after === 0 || after > 3; // lost in the glare
    // The corona doubles as the fireball: white-hot, spreading while it fades.
    s.uR.value = this.radius * (after ? 1.9 + after * 1.3 : size);
    s.uGlow.value = Math.exp(-after * 0.9);
    if (after) this.color.lerp(new THREE.Color(0.75, 0.86, 1), 1 - Math.exp(-dt * 6));
    this.corona.scale.setScalar(s.uR.value);
    if (this.flareAge !== undefined) this.flareAge += dt;
    const a = this.flareAge ?? 99;
    const flare = Math.min(1, a / 0.5) * Math.exp(-Math.max(0, a - 0.5) * 0.42) * (calm ? 0.3 : 1) * (after ? 6 * Math.exp(-after * 0.7) : 1);
    s.uFlare.value = Math.max(flare, due ? 0.2 : 0);
    const lit = this.dead ? 0.035 : Math.max(0.035, Math.exp(-after * 0.8));
    this.ejecta.visible = a < 14;
    this.ejecta.material.uniforms.uAge.value = a;

    this.loops = this.loops.filter((l) => {
      l.age += dt;
      l.group.scale.setScalar(size);
      l.group.visible = !after;
      const f = l.age / l.span;
      if (f >= 1) {
        this.group.remove(l.group);
        dispose(l.group);
        if (l.rest) this.#prominence(randomDir(0.6), 0.1 + Math.random() * 0.12, { rest: true });
        return false;
      }
      l.life.value = l.rest ? Math.sin(f * Math.PI) * 0.55 : Math.min(1, l.age * 2) * (1 - f) ** 1.6 * 1.6;
      // Torn-off loops rise from their footprint; resting ones only breathe.
      if (!l.rest) l.group.position.copy(l.dir).multiplyScalar(this.radius * 0.5 * f * f);
      return true;
    });

    this.worlds.forEach((w, i) => {
      const p = orbitPoint(w.b, orbitAngle(w.b, day), this.positions[i]);
      if (w.b.parent !== null) {
        p.add(this.positions[w.b.parent]);
        w.orbit.position.copy(this.positions[w.b.parent]);
      }
      w.spot.position.copy(p);
      w.mesh.rotation.y = day * w.spin + this.turn;
      // Softer than inverse-square, or outer worlds would be invisible.
      w.light.value = 2.5 * lit * (45 / p.length()) ** 0.55 * (1 + flare * 1.1);
      const live = w.b.owner !== null && TYPES[w.b.type].habitable;
      w.uniforms.uCity.value = live ? Math.min(1, 0.15 + w.b.pop / 10) : 0;
      const line = w.orbit.material, mine = i === selected;
      line.color.set(w.b.owner === null ? '#8d93a0' : empires[w.b.owner].color);
      const near = w.b.parent === null ? 1 : THREE.MathUtils.smoothstep(w.b.radius * 260, 0, camera.position.distanceTo(p));
      line.opacity = selected !== null ? 0 : 0.09 * near * THREE.MathUtils.smoothstep(camera.position.distanceTo(p), w.b.radius * 5, w.b.radius * 25);
    });
    for (const w of this.worlds) w.kin.forEach((k, i) => {
      const p = this.positions[k];
      w.uniforms.uOcc.value[i].set(p.x, p.y, p.z, this.star.bodies[k].radius);
    });
    this.#updateShips(empires, s.uTime.value);
  }

  /** Small pictures of every world as it looks now, for the menus. Call while the group is in no scene. */
  portraits(renderer, size = 128) {
    const target = new THREE.WebGLRenderTarget(size, size, { type: THREE.HalfFloatType });
    const scene = new THREE.Scene(), eye = new THREE.PerspectiveCamera(30, 1, 0.01, 4000);
    const half = new Uint16Array(size * size * 4), canvas = document.createElement('canvas'), px = this.shared.uPx.value;
    const hide = [this.corona, this.danger, this.shipDots, this.ejecta, ...this.worlds.map((w) => w.orbit), ...this.loops.map((l) => l.group)], was = hide.map((o) => o.visible);
    for (const o of hide) o.visible = false;
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d'), image = ctx.createImageData(size, size), before = renderer.getRenderTarget();
    scene.add(this.group);
    this.shared.uPx.value = size * eye.projectionMatrix.elements[5] * 0.5;
    const urls = this.worlds.map((w, i) => {
      // From the day side, a little off the sun line, close enough to fill the frame.
      const p = this.positions[i], dir = p.clone().negate().normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.9).add(new THREE.Vector3(0, 0.2, 0)).normalize();
      eye.position.copy(p).addScaledVector(dir, w.b.radius * (w.b.ring ? 10.5 : 4.9));
      eye.lookAt(p);
      renderer.setRenderTarget(target);
      renderer.render(scene, eye);
      renderer.readRenderTargetPixels(target, 0, 0, size, size, half);
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) for (let c = 0; c < 4; c++) {
        // Same filmic curve as the main view, then display gamma; rows come bottom-up.
        const l = THREE.DataUtils.fromHalfFloat(half[(y * size + x) * 4 + c]);
        image.data[((size - 1 - y) * size + x) * 4 + c] = c === 3 ? 255 : 255 * Math.min(1, Math.max(0, (l * (2.51 * l + 0.03)) / (l * (2.43 * l + 0.59) + 0.14))) ** (1 / 2.2);
      }
      ctx.putImageData(image, 0, 0);
      return canvas.toDataURL('image/jpeg', 0.85);
    });
    renderer.setRenderTarget(before);
    scene.remove(this.group);
    target.dispose();
    this.shared.uPx.value = px;
    hide.forEach((o, k) => { o.visible = was[k]; });
    return urls;
  }

  /** The nova has played out; rebuild to show what is left. */
  get finished() { return this.collapse > COLLAPSE; }

  dispose() { dispose(this.group); }
}

const flat = (angle) => new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));

function orbitPoint(b, a, out) {
  return out.set(Math.cos(a) * b.orbit, Math.sin(a + b.seed) * b.orbit * (b.parent === null ? 0.015 : 0.12), Math.sin(a) * b.orbit);
}

/** Random unit vector; `flat` < 1 keeps it near the equator. */
export function randomDir(flat) {
  const a = Math.random() * Math.PI * 2, y = (Math.random() * 2 - 1) * flat, r = Math.sqrt(1 - y * y);
  return new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
}

// One material per shader stays alive: three.js drops a compiled shader with its last material, and the next system would compile it again.
const kept = new Map();

export function dispose(root) {
  root.traverse((o) => {
    if (o.geometry && o.geometry !== SPHERE && o.geometry !== SMALL) o.geometry.dispose();
    const m = o.material;
    if (!m) return;
    const key = m.type + m.fragmentShader + JSON.stringify(m.defines);
    if (!kept.has(key)) kept.set(key, m);
    if (kept.get(key) !== m) m.dispose();
  });
}
