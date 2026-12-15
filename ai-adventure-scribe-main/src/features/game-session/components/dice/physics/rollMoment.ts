import * as THREE from 'three';

export class RollMoment {
  private readonly ring = new THREE.Mesh(
    new THREE.RingGeometry(1.06, 1.14, 64),
    new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }),
  );
  private readonly particles = new THREE.BufferGeometry();
  private readonly sparks = new THREE.Points(
    this.particles,
    new THREE.PointsMaterial({
      size: 2,
      sizeAttenuation: false,
      color: 0xffde79,
      transparent: true,
      depthWrite: false,
    }),
  );
  private readonly vertices = new THREE.BufferAttribute(new Float32Array(24 * 3), 3);
  private readonly blank = new THREE.Mesh(
    new THREE.IcosahedronGeometry(0.8),
    new THREE.MeshStandardMaterial({
      color: 0xd8b579,
      roughness: 0.37,
      metalness: 0.35,
      flatShading: true,
    }),
  );
  private die?: THREE.Mesh;
  private start = 0;
  private win = false;
  constructor(scene: THREE.Scene) {
    this.ring.rotation.x = -Math.PI / 2;
    this.particles.setAttribute('position', this.vertices);
    this.sparks.frustumCulled = false;
    this.blank.visible = this.ring.visible = this.sparks.visible = false;
    scene.add(new THREE.Group().add(this.blank, this.ring, this.sparks));
  }

  reset(): void {
    this.die = undefined;
    this.ring.visible = this.sparks.visible = false;
  }

  play(die: THREE.Mesh, win: boolean): void {
    this.die = die;
    this.start = performance.now();
    this.win = win;
    this.ring.material.color.set(win ? 0xffce51 : 0xe04235);
    this.ring.position.set(die.position.x, 0.028, die.position.z);
    this.sparks.position.copy(this.ring.position);
  }

  update(now: number, reduced: boolean, waiting: boolean, canvas: HTMLCanvasElement): void {
    this.blank.visible = waiting && !reduced;
    if (this.blank.visible) {
      this.blank.position.set(0.14 * Math.sin(now * 0.032), 1.2 + 0.08 * Math.sin(now * 0.025), 0);
      this.blank.rotation.set(now * 0.004, 0.16 * Math.sin(now * 0.04), 0.25);
    }
    const t = Math.max(0, (now - this.start) / 1000);
    const active = !!this.die && !reduced && !waiting && t < 1.2;
    this.ring.visible = active;
    this.sparks.visible = active && this.win;
    canvas.style.transform =
      active && !this.win && t < 0.35
        ? 'translateX(' + 3 * Math.sin(t * 78) * (1 - t / 0.35) + 'px)'
        : '';
    if (!this.die) return;
    const material = this.die.material as THREE.MeshStandardMaterial;
    const fade = active ? Math.max(0, 1 - t / 1.2) : 0;
    material.emissive.setHex(this.win && active ? 0xffa51e : 0);
    material.emissiveIntensity = fade * 0.75;
    if (!active) {
      this.die = undefined;
      return;
    }
    this.ring.material.opacity = fade;
    this.ring.scale.setScalar(1 + t * 0.65);
    if (!this.win) return;
    this.sparks.material.opacity = fade;
    for (let i = 0; i < this.vertices.count; i++) {
      const angle = i * 2.4;
      const r = 0.55 + t * (0.7 + (i % 5) * 0.42);
      this.vertices.setXYZ(
        i,
        r * Math.cos(angle),
        0.42 + t * (3 + (i % 7) * 0.6) - 6 * t * t,
        r * Math.sin(angle),
      );
    }
    this.vertices.needsUpdate = true;
  }

  dispose(): void {
    for (const mesh of [this.ring, this.sparks, this.blank]) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }
}
