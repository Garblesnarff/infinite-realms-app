import * as THREE from 'three';

const finishes = {
  brass: { color: 0xcfa862, ink: 0x2a1a0c, metalness: 0.82, roughness: 0.26, clearcoat: 0 },
  navy: { color: 0x1d2e55, ink: 0xf3deb0, metalness: 0.12, roughness: 0.3, clearcoat: 1 },
  bone: { color: 0xe6d8b8, ink: 0x3a2410, metalness: 0, roughness: 0.6, clearcoat: 0.2 },
  foe: { color: 0x1f6f7a, ink: 0xeffcff, metalness: 0.05, roughness: 0.18, clearcoat: 1 },
};
export type DiceSkin = keyof typeof finishes;

/** Linear radiance, including values above white, for Three's roughness filter.
 * A warm window and cool narrow rim sit above a dark walnut horizon. */
export function tableReflection(): THREE.DataTexture {
  const width = 128;
  const height = 64;
  const pixels = new Uint16Array(width * height * 4);
  const half = THREE.DataUtils.toHalfFloat;
  for (let y = 0; y < height; y++) {
    const elevation = Math.PI * ((y + 0.5) / height - 0.5);
    const sky = Math.max(0, Math.sin(elevation));
    const ground = Math.max(0, -Math.sin(elevation));
    const band = Math.exp(-(((elevation - 0.55) / 0.34) ** 2));
    for (let x = 0; x < width; x++) {
      const azimuth = 2 * Math.PI * ((x + 0.5) / width - 0.5);
      // Cosine distance keeps the panorama continuous across the seam.
      const windowLight = band * Math.exp(9 * (Math.cos(azimuth + 1.25) - 1));
      const rimLight = band * Math.exp(45 * (Math.cos(azimuth - 1.5) - 1));
      const offset = 4 * (y * width + x);
      pixels[offset] = half(
        0.045 + 0.87 * sky + 0.23 * ground + 5.5 * windowLight + 1.6 * rimLight,
      );
      pixels[offset + 1] = half(
        0.026 + 0.74 * sky + 0.07 * ground + 3.7 * windowLight + 2.4 * rimLight,
      );
      pixels[offset + 2] = half(
        0.018 + 0.62 * sky + 0.03 * ground + 1.8 * windowLight + 4.2 * rimLight,
      );
      pixels[offset + 3] = half(1);
    }
  }
  const texture = new THREE.DataTexture(
    pixels,
    width,
    height,
    THREE.RGBAFormat,
    THREE.HalfFloatType,
  );
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.needsUpdate = true;
  return texture;
}

export function applySkin(mesh: THREE.Mesh, skin: DiceSkin): void {
  const { ink, ...surface } = finishes[skin];
  const old = mesh.material as THREE.MeshStandardMaterial;
  const material = new THREE.MeshPhysicalMaterial({
    ...surface,
    clearcoatRoughness: 0.11,
    envMapIntensity: 1.05,
    map: old.map,
    bumpMap: old.bumpMap,
    bumpScale: old.bumpScale,
    transparent: old.transparent,
    opacity: old.opacity,
    flatShading: old.flatShading,
  });
  // The atlas encodes coverage (white field, dark cuts). Mix the matte ink
  // after the metal and clear coat are lit. Mixing metalness before lighting
  // turns small, mip-filtered numerals into reflective brass at tray scale.
  material.onBeforeCompile = (shader) => {
    shader.uniforms.ink = { value: new THREE.Color(ink) };
    shader.fragmentShader =
      'uniform vec3 ink;\n' +
      shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          `
        #ifdef USE_MAP
          float field = smoothstep(0.22, 0.92, texture2D(map, vMapUv).r);
        #endif
      `,
        )
        .replace(
          '#include <opaque_fragment>',
          `
        #ifdef USE_MAP
          float facing = saturate(dot(normal, geometryViewDir));
          outgoingLight = mix(ink * (0.62 + 0.38 * facing), outgoingLight, field);
        #endif
        #include <opaque_fragment>
      `,
        );
  };
  mesh.material = material;
  old.dispose();
}
