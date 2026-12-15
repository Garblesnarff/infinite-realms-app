import * as THREE from 'three';

function surface(wood: boolean): THREE.DataTexture {
  const width = 256,
    height = 128;
  const pixels = new Uint8Array(width * height * 4);
  let seed = 93;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const noise = seed / 4294967296 - 0.5;
      const grain = y + 3 * Math.sin((x * Math.PI) / 128 + y * 0.07) + Math.sin((x * Math.PI) / 32);
      const f = wood
        ? 1 + 0.23 * Math.sin(grain * 1.5) + 0.12 * Math.sin(grain * 0.31) + noise * 0.24
        : 1 + noise * 0.34 + 0.06 * Math.sin(x * 2 + y);
      const i = (y * width + x) * 4;
      pixels[i] = (wood ? 132 : 130) * f;
      pixels[i + 1] = (wood ? 68 : 32) * f;
      pixels[i + 2] = (wood ? 34 : 45) * f;
      pixels[i + 3] = 255;
    }
  }
  const map = new THREE.DataTexture(pixels, width, height);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

export function candleIntensity(time: number, reduced: boolean): number {
  return reduced ? 60 : 60 + 2.3 * Math.sin(time * 0.004) + 1.1 * Math.sin(time * 0.013);
}

export class DiceTray {
  readonly group = new THREE.Group();
  readonly candle = new THREE.PointLight(0xffc079, 60);
  private readonly felt = surface(false);
  private readonly wood = surface(true);
  private readonly cloth = new THREE.MeshStandardMaterial({ map: this.felt, roughness: 1 });
  private readonly walnut = new THREE.MeshStandardMaterial({ map: this.wood, roughness: 0.43 });
  private readonly trim = new THREE.MeshStandardMaterial({
    color: 0xc79a54,
    roughness: 0.4,
    metalness: 0.24,
  });
  private readonly floor = new THREE.Mesh(new THREE.PlaneGeometry(), this.cloth);
  private readonly rail = new THREE.BoxGeometry();
  private readonly rails: THREE.Mesh[] = [];
  private readonly contactGeometry = new THREE.PlaneGeometry(2.4, 2.4);
  private readonly contactMaterial = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    vertexShader:
      'varying vec2 v;void main(){v=uv-.5;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:
      'varying vec2 v;void main(){gl_FragColor=vec4(.025,.006,.002,.68*(1.-smoothstep(.07,.49,length(v))));}',
  });
  private readonly shadows: THREE.Mesh[] = [];

  constructor() {
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.receiveShadow = true;
    this.candle.position.set(-3, 5, 1);
    this.group.add(this.floor, this.candle);
    for (let i = 0; i < 8; i++) {
      const mesh = new THREE.Mesh(this.rail, i < 4 ? this.walnut : this.trim);
      this.rails.push(mesh);
      this.group.add(mesh);
    }
  }

  resize(width: number, depth: number): void {
    this.floor.scale.set(width, depth, 1);
    this.felt.repeat.set(width / 6, depth / 3);
    this.rails.forEach((mesh, i) => {
      const side = i % 4 >= 2;
      const sign = i % 2 === 0 ? 1 : -1;
      const inset = i < 4 ? 0.19 : 0.405;
      const offset = sign * ((side ? width : depth) / 2 - inset);
      mesh.rotation.y = side ? Math.PI / 2 : 0;
      mesh.scale.set(side ? depth : width, i < 4 ? 0.36 : 0.08, i < 4 ? 0.4 : 0.036);
      mesh.position.set(side ? offset : 0, 0, side ? 0 : offset);
    });
  }

  update(
    time: number,
    reduced: boolean,
    tracks: ReadonlyArray<{ die: { mesh: THREE.Mesh } }>,
  ): void {
    this.candle.intensity = candleIntensity(time, reduced);
    while (this.shadows.length < tracks.length) {
      const shadow = new THREE.Mesh(this.contactGeometry, this.contactMaterial);
      shadow.rotation.x = -Math.PI / 2;
      this.group.add(shadow);
      this.shadows.push(shadow);
    }
    this.shadows.forEach((shadow, i) => {
      const p = tracks[i]?.die.mesh.position;
      shadow.visible = !!p && p.y < 2;
      if (!p) return;
      shadow.position.set(p.x, 0.012, p.z);
      shadow.scale.setScalar(Math.max(0, Math.min(1, (2 - p.y) / 1.25)));
    });
  }

  dispose(): void {
    for (const resource of [
      this.floor.geometry,
      this.rail,
      this.contactGeometry,
      this.contactMaterial,
      this.cloth,
      this.walnut,
      this.trim,
      this.wood,
      this.felt,
    ])
      resource.dispose();
  }
}
