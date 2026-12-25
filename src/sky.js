// The dark around everything: few faint stars, a barely visible dust band, now and then a distant nova.
import * as THREE from 'three';
import * as glsl from './shaders.js';
import { blackbody, randomDir, uScale } from './system_view.js';

export class Sky {
  constructor(renderer) {
    this.group = new THREE.Group();
    this.uniforms = { uFlare: { value: 0 }, uNova: { value: 0 }, uCol: { value: new THREE.Color(1, 1, 1) }, uNovaDir: { value: new THREE.Vector3(0, 1, 0) }, uDust: { value: bakeDust(renderer) } };
    // Not 'transparent': that would draw the sky after, and so on top of, the planets.
    const back = { transparent: false, depthTest: false, depthWrite: false };
    const dark = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), new THREE.ShaderMaterial({ vertexShader: glsl.voidVert, fragmentShader: glsl.voidFrag, uniforms: this.uniforms, side: THREE.BackSide, ...back }));
    dark.renderOrder = -3;

    const n = 3200, pos = [], col = [], mag = [];
    const axis = new THREE.Vector3(0.35, 0.85, 0.4).normalize();
    for (let i = 0; i < n; i++) {
      const d = randomDir(1);
      if (i % 2) d.addScaledVector(axis, -d.dot(axis) * 0.85).normalize();
      pos.push(...d.multiplyScalar(90).toArray());
      col.push(...blackbody(3000 + Math.random() ** 2 * 14000).toArray());
      mag.push(0.05 + 1.5 * Math.random() ** 16);
    }
    this.stars = points(pos, col, mag, back);
    this.nova = points([0, 0, 0], [0.75, 0.86, 1], [0], back);
    this.stars.renderOrder = -2;
    this.nova.renderOrder = -1;
    this.nova.material.uniforms.uPx.value = 6;
    this.group.add(dark, this.stars, this.nova);
    this.nextNova = 40;
    this.novaAge = 99;
  }

  explode(dir = randomDir(0.7)) {
    this.novaAge = 0;
    const d = dir.clone();
    this.uniforms.uNovaDir.value.copy(d);
    this.nova.position.copy(d.multiplyScalar(88));
  }

  update(dt, camera, flare, color) {
    this.group.position.copy(camera.position);
    this.novaAge += dt;
    this.nextNova -= dt;
    if (this.nextNova < 0) {
      this.explode();
      this.nextNova = 80 + Math.random() * 100;
    }
    const n = Math.min(1, this.novaAge / 1.2) * Math.exp(-Math.max(0, this.novaAge - 1.2) * 0.2);
    this.uniforms.uNova.value = n;
    this.uniforms.uFlare.value = flare;
    this.uniforms.uCol.value.copy(color);
    const mag = this.nova.geometry.attributes.aMag;
    mag.setX(0, n * 1.6);
    mag.needsUpdate = true;
    this.nova.visible = n > 0.01;
  }
}

/** Draw the dust band once, in every direction. Redrawn if the browser drops and restores the graphics context. */
function bakeDust(renderer) {
  const target = new THREE.WebGLCubeRenderTarget(512, { type: THREE.HalfFloatType, format: THREE.RGFormat, depthBuffer: false });
  const scene = new THREE.Scene(), eye = new THREE.CubeCamera(0.1, 10, target);
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), new THREE.ShaderMaterial({ vertexShader: glsl.voidVert, fragmentShader: glsl.dustFrag, side: THREE.BackSide, depthTest: false, depthWrite: false })));
  const bake = () => eye.update(renderer, scene);
  bake();
  renderer.domElement.addEventListener('webglcontextrestored', bake);
  return target.texture;
}

export function points(pos, col, mag, extra = {}) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aCol', new THREE.Float32BufferAttribute(col, 3));
  geo.setAttribute('aMag', new THREE.Float32BufferAttribute(mag, 1));
  const p = new THREE.Points(geo, new THREE.ShaderMaterial({
    vertexShader: glsl.starVert, fragmentShader: glsl.starFrag, uniforms: { uPx: { value: Math.min(devicePixelRatio, 1.5) }, uScale },
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, ...extra,
  }));
  p.frustumCulled = false;
  return p;
}
