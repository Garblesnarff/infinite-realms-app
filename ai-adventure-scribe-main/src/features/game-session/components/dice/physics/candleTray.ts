import * as THREE from 'three';

import type { DieType } from './diceShapes';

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
        : 1 + noise * 0.24 + 0.06 * Math.sin(x * 2 + y);
      const i = (y * width + x) * 4;
      pixels[i] = (wood ? 122 : 112) * f;
      pixels[i + 1] = (wood ? 60 : 27) * f;
      pixels[i + 2] = (wood ? 30 : 38) * f;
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

export const DIE_R = 0.95;
/** Most dice that always get lanes and the large frame. More is a crowded throw. */
export const SMALL_THROW = 3;

// These solids have the narrowest resting outlines. For one or two dice, this
// keeps the short side of each at 44 px or more in the desktop tray (#2107).
const READABLE_SCALE: Partial<Record<DieType, number>> = { d6: 1.3, d8: 1.15, d10: 1.05 };
/** Circumradius of the largest solid (the scaled d6) over DIE_R. */
const LARGEST_SOLID = 1.3;

/** Radius of a die in a throw. A crowded throw keeps the nominal size, so it still settles flat. */
export function dieRadius(type: DieType, count: number): number {
  return DIE_R * (count > SMALL_THROW ? 1 : (READABLE_SCALE[type] ?? 1));
}

const railWidth = 0.4;
const railInset = 0.19;
const innerEdge = railInset + railWidth / 2;

/** Narrowest lane that holds any die resting flat, whatever its yaw. */
export const LANE_WIDTH = 2.2;

export function trayHalfHeight(aspect: number, count: number): number {
  const span = Math.min(4, 2.15 * Math.sqrt(Math.max(1, count / 3)));
  // Two or three dice each need a lane, so a narrow tray shows a wider frame.
  const lanes = count > SMALL_THROW ? 0 : (count * LANE_WIDTH) / 2 + innerEdge;
  return Math.max(span, Math.max(span, lanes) / aspect);
}

// Orthographic projection shifts a point at height h toward the far rail
// by h * z/y on the felt. Bound every orientation by the largest solid.
export function farWallInset(camera: THREE.Vector3): number {
  return 2 * DIE_R * LARGEST_SOLID * (camera.z / camera.y);
}

export interface TrayBounds {
  halfWidth: number;
  halfDepth: number;
  farInset?: number;
}

export class DiceTray {
  readonly group = new THREE.Group();
  readonly candle = new THREE.PointLight(0xffc079, 60);
  private readonly felt = surface(false);
  private readonly wood = surface(true);
  private readonly cloth = new THREE.MeshLambertMaterial({ map: this.felt });
  private readonly walnut = new THREE.MeshLambertMaterial({ map: this.wood });
  private readonly trim = new THREE.MeshStandardMaterial({
    color: 0xc79a54,
    roughness: 0.4,
    metalness: 0.24,
  });
  // Split at both axes so the absolute edge distances interpolate linearly.
  private readonly floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 2, 2), this.cloth);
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
    // A diffuse nap should not reflect the dice studio. Fade the cloth
    // into the rail recess, in world units independent of the slot aspect.
    this.cloth.onBeforeCompile = (shader) => {
      shader.vertexShader =
        'varying vec2 edgeDistance;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `
        #include <begin_vertex>
        edgeDistance=(.5-abs(position.xy))*vec2(length(modelMatrix[0].xyz),length(modelMatrix[1].xyz));
      `,
        );
      shader.fragmentShader =
        'varying vec2 edgeDistance;\n' +
        shader.fragmentShader.replace(
          '#include <map_fragment>',
          `
        #include <map_fragment>
        float edge=min(edgeDistance.x,edgeDistance.y);
        diffuseColor.rgb *= mix(.27,1.,smoothstep(.4,1.22,edge));
        float along=max(edgeDistance.x,edgeDistance.y);
        float stitch=(1.-smoothstep(.012,.04,abs(edge-.67)))*step(.36,fract(along*4.));
        diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.49,.235,.082),stitch*.67);
      `,
        );
    };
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

  resize(width: number, depth: number, farInset = 0): TrayBounds {
    this.floor.scale.set(width, depth, 1);
    this.felt.repeat.set(width / 6, depth / 3);
    this.rails.forEach((mesh, i) => {
      const side = i % 4 >= 2;
      const sign = i % 2 === 0 ? 1 : -1;
      const inset = i < 4 ? railInset : 0.405;
      const offset = sign * ((side ? width : depth) / 2 - inset);
      mesh.rotation.y = side ? Math.PI / 2 : 0;
      mesh.scale.set(side ? depth : width, i < 4 ? 0.36 : 0.08, i < 4 ? railWidth : 0.036);
      mesh.position.set(side ? offset : 0, 0, side ? 0 : offset);
    });
    return { halfWidth: width / 2 - innerEdge, halfDepth: depth / 2 - innerEdge, farInset };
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
