import * as THREE from 'three';

const finishes = {
  brass: { color: 0xcfa862, ink: 0x2a1a0c, metalness: 0.82, roughness: 0.34, clearcoat: 0 },
  navy: { color: 0x1d2e55, ink: 0xf3deb0, metalness: 0.12, roughness: 0.3, clearcoat: 1 },
  bone: { color: 0xe6d8b8, ink: 0x3a2410, metalness: 0, roughness: 0.6, clearcoat: 0.2 },
  foe: { color: 0x1f6f7a, ink: 0xeffcff, metalness: 0.05, roughness: 0.18, clearcoat: 1 },
};
export type DiceSkin = keyof typeof finishes;

/** Low resolution equirectangular studio reflection. Three filters it for each roughness. */
export function tableReflection(): THREE.DataTexture {
  const width = 128,
    height = 64;
  const pixels = new Uint8Array(width * height * 4);
  const shade = new THREE.Color();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const u = x / width,
        v = y / height;
      shade.set(v < 0.47 ? 0x522c22 : 0x44506b);
      if (v > 0.53 && u > 0.12 && u < 0.42) shade.set(0xffdfab);
      if (v > 0.58 && u > 0.69 && u < 0.76) shade.set(0xc4deff);
      if (v > 0.8) shade.set(0xffeed9);
      pixels.set([shade.r * 255, shade.g * 255, shade.b * 255, 255], 4 * (y * width + x));
    }
  }
  const texture = new THREE.DataTexture(pixels, width, height);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.needsUpdate = true;
  return texture;
}

export function applySkin(mesh: THREE.Mesh, skin: DiceSkin): void {
  const { ink, ...surface } = finishes[skin];
  const old = mesh.material as THREE.MeshStandardMaterial;
  const material = new THREE.MeshPhysicalMaterial({
    ...surface,
    clearcoatRoughness: 0.18,
    envMapIntensity: 1.15,
    map: old.map,
    bumpMap: old.bumpMap,
    bumpScale: old.bumpScale,
    transparent: old.transparent,
    opacity: old.opacity,
    flatShading: old.flatShading,
  });
  // The engraved atlas uses white for the field and near-black for the cut.
  // Keep the height channel independent of the chosen pigment.
  material.onBeforeCompile = (shader) => {
    shader.uniforms.ink = { value: new THREE.Color(ink) };
    shader.fragmentShader =
      'uniform vec3 ink;\n' +
      shader.fragmentShader.replace(
        '#include <map_fragment>',
        `
 #ifdef USE_MAP
 float field=texture2D(map,vMapUv).r;
 diffuseColor.rgb=mix(ink,diffuseColor.rgb,field);
 #endif
 `,
      );
  };
  mesh.material = material;
  old.dispose();
  // Separate printed labels on the pre-engraving mesh use their alpha as a mask.
  for (const child of mesh.children) {
    if (child instanceof THREE.Mesh && child.material instanceof THREE.MeshBasicMaterial) {
      child.material.color.set(ink);
      child.material.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <map_fragment>',
          'diffuseColor.a *= texture2D(map,vMapUv).a;',
        );
      };
      child.material.needsUpdate = true;
    }
  }
}
