// The star map: every star, and fleets crossing between them.
import * as THREE from 'three';
import { blackbody, dispose } from './system_view.js';
import { points } from './sky.js';
import { fleetPos } from './game.js';

export class GalaxyView {
  constructor(state) {
    this.group = new THREE.Group();
    this.positions = state.stars.map((s) => new THREE.Vector3(s.x, s.y, s.z));
    const flat = this.positions.flatMap((p) => p.toArray()), col = flat.map(() => 0);
    const halo = points(flat, col, state.stars.map(() => 1));
    halo.material.uniforms.uPx.value = 16;
    const core = points(flat, col, state.stars.map((s) => s.radius / 9));
    core.material.uniforms.uPx.value = 4.5;
    this.lanes = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.45 }));
    this.lanes.frustumCulled = false;
    this.glow = [[halo, 0.22], [core, 2.2]];
    this.group.add(halo, core, this.lanes);
  }

  update(state, day) {
    state.stars.forEach((s, i) => {
      // Drained stars redden; a nova outshines the map for some days and leaves almost nothing.
      const c = blackbody(s.temp * (1 - 0.6 * (1 - s.stability / 100)));
      if (s.died !== null) c.setRGB(0.12, 0.13, 0.16).addScalar(4 * Math.exp((s.died - day) * 0.25));
      if (!s.seen) c.multiplyScalar(0.25); // uncharted
      for (const [p, k] of this.glow) p.geometry.attributes.aCol.setXYZ(i, c.r * k, c.g * k, c.b * k);
    });
    for (const [p] of this.glow) p.geometry.attributes.aCol.needsUpdate = true;

    const pos = [], col = [];
    for (const f of state.fleets) {
      const b = this.positions[f.to], at = new THREE.Vector3().copy(fleetPos(state, f, day));
      const c = new THREE.Color(state.empires[f.owner].color);
      // Bright where the fleet is, fading toward its destination.
      pos.push(...at.toArray(), ...b.toArray());
      col.push(...c.toArray(), ...c.clone().multiplyScalar(0.15).toArray());
      this.fleetAt.set(f, at);
    }
    this.lanes.geometry.dispose();
    this.lanes.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.lanes.geometry.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  }

  fleetAt = new WeakMap();
  dispose() { dispose(this.group); }
}
