/**
 * PhysicsDiceBox — one real shared physics throw, then a symmetry rotation.
 *
 * The DiceEngine result is authoritative. We give cannon-es every engine face
 * before the throw, record the shared world, and rotate each finished die by a
 * symmetry of its solid so the recorded tumble lands on that face without a
 * snap or a second per-die simulation.
 */
import * as CANNON from 'cannon-es';
import { Howl } from 'howler';
import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';

import {
  DiceTray,
  dieRadius,
  LANE_WIDTH,
  SMALL_THROW,
  trayHalfHeight,
  farWallInset,
  type TrayBounds,
} from './candleTray';
import { makeDie, symmetry, topIndex, type DieType, type Die } from './diceShapes';
import { applySkin, tableReflection, type DiceSkin } from './diceSkins';

import type { DiceRollResult } from '@/services/dice/DiceEngine';

import { naturalDie } from '@/features/game-session/components/dice/naturalDie';
import { RollMoment } from '@/features/game-session/components/dice/physics/rollMoment';
import logger from '@/lib/logger';

interface Props {
  result: DiceRollResult | null;
  showNaturalMark?: boolean;
  isRolling: boolean;
  showAnimation: boolean;
  height?: number;
  skin?: DiceSkin;
  /** Table setting "Dice sound". When false the box stays silent and hides its mute button. */
  soundOn?: boolean;
  /** Test seam for proving the text fallback when a tray never settles flat. */
  simulate?: (specs: RollSpec[]) => Promise<Simulation>;
  onSettled?: () => void;
}

const SIDES_TO_TYPE: Record<number, DieType> = {
  4: 'd4',
  6: 'd6',
  8: 'd8',
  10: 'd10',
  12: 'd12',
  20: 'd20',
};

const DEFAULT_BOUNDS: TrayBounds = { halfWidth: 3.4, halfDepth: 3.4 };
const STEP = 1 / 60;
const MAX_STEPS = 720;
const MAX_FLAT_ATTEMPTS = 8;
/** A small throw simulates in a few ms, so it can retry until every die lies flat. */
const MAX_SMALL_THROW_ATTEMPTS = 32;
/** Clear felt kept on each side of a lane edge, so neighbours never touch. */
const LANE_GAP = 0.04;

interface Frame {
  p: [number, number, number];
  q: [number, number, number, number];
}

interface RollSpec {
  die: Die;
  target: number;
  itemIndex: number;
  useInTotal: boolean;
}

interface Simulation {
  frames: Frame[][];
  flat: boolean;
}

type SliceObserver = (durationMs: number) => void;

interface Track {
  die: Die;
  frames: Frame[];
  rotation: THREE.Quaternion;
  itemIndex: number;
  useInTotal: boolean;
  t: number;
  done: boolean;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined') return false;
  const override = document.documentElement.dataset.reduceMotion;
  if (override === 'on') return true;
  if (override === 'off') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

interface SimWorld {
  world: CANNON.World;
  dieMaterial: CANNON.Material;
  wall: (x: number, z: number, rotationY: number) => CANNON.Body;
}

export function makeSimWorld({ halfWidth, halfDepth, farInset = 0 }: TrayBounds): SimWorld {
  const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -40, 0) });
  world.allowSleep = true;

  const dieMaterial = new CANNON.Material('dice');
  const feltMaterial = new CANNON.Material('felt');
  const wallMaterial = new CANNON.Material('wood');
  world.addContactMaterial(
    new CANNON.ContactMaterial(dieMaterial, feltMaterial, { friction: 0.32, restitution: 0.3 }),
  );
  world.addContactMaterial(
    new CANNON.ContactMaterial(dieMaterial, wallMaterial, { friction: 0.05, restitution: 0.55 }),
  );
  world.addContactMaterial(
    new CANNON.ContactMaterial(dieMaterial, dieMaterial, { friction: 0.08, restitution: 0.42 }),
  );

  const floor = new CANNON.Body({ mass: 0, material: feltMaterial, shape: new CANNON.Plane() });
  floor.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  world.addBody(floor);

  const wall = (x: number, z: number, rotationY: number): CANNON.Body => {
    const body = new CANNON.Body({ mass: 0, material: wallMaterial, shape: new CANNON.Plane() });
    body.position.set(x, 0, z);
    body.quaternion.setFromEuler(0, rotationY, 0);
    world.addBody(body);
    return body;
  };
  wall(-halfWidth, 0, Math.PI / 2);
  wall(halfWidth, 0, -Math.PI / 2);
  wall(0, -halfDepth + farInset, 0);
  wall(0, halfDepth, Math.PI);
  return { world, dieMaterial, wall };
}

const randomBetween = (min: number, max: number) => min + Math.random() * (max - min);

function makeBodies(
  specs: RollSpec[],
  { world, dieMaterial, wall }: SimWorld,
  { halfWidth, halfDepth }: TrayBounds,
): CANNON.Body[] {
  // The camera is orthographic and level, so screen x is world x. Dice that
  // stay in separate x lanes cannot overlap on screen, at any depth or yaw.
  const count = specs.length;
  const laneWidth = (halfWidth * 2) / count;
  // The camera frames exact lanes, so allow for rounding.
  const laned = count > 1 && laneWidth > LANE_WIDTH - 1e-6;
  return specs.map((spec, index) => {
    const body = new CANNON.Body({
      mass: 1,
      material: dieMaterial,
      shape: spec.die.shape,
      linearDamping: 0.18,
      angularDamping: 0.18,
    });
    const columns = laned
      ? count
      : Math.max(1, Math.min(count, Math.floor((halfWidth * 2 - 1) / 2.4)));
    const column = index % columns;
    const row = Math.floor(index / columns);
    body.allowSleep = true;
    body.sleepSpeedLimit = 0.25;
    body.sleepTimeLimit = 0.08;
    const fromCenter = column - (columns - 1) / 2;
    body.position.set(
      laned ? fromCenter * laneWidth : fromCenter * 2.4 + randomBetween(-0.3, 0.3),
      3.4 + row * 2.8,
      halfDepth - 1.1 - randomBetween(0, 0.4),
    );
    body.quaternion.setFromEuler(
      randomBetween(0, Math.PI * 2),
      randomBetween(0, Math.PI * 2),
      randomBetween(0, Math.PI * 2),
    );
    body.velocity.set(randomBetween(-3.5, 3.5), randomBetween(1, 4), -randomBetween(5, 10));
    body.angularVelocity.set(
      randomBetween(-24, 24),
      randomBetween(-24, 24),
      randomBetween(-24, 24),
    );
    if (laned) {
      // Throw the dice apart, so they seldom reach the unseen lane edges.
      body.velocity.x = Math.abs(body.velocity.x) * Math.sign(fromCenter);
      // Only this die collides with the edges of its own lane.
      body.collisionFilterGroup = 2 << index;
      for (const side of [-1, 1]) {
        if (index + side < 0 || index + side >= count) continue;
        const x = body.position.x + side * (laneWidth / 2 - LANE_GAP);
        wall(x, 0, (-side * Math.PI) / 2).collisionFilterMask = body.collisionFilterGroup;
      }
    }
    world.addBody(body);
    return body;
  });
}

function simulationResult(specs: RollSpec[], frames: Frame[][]): Simulation {
  const last = frames[frames.length - 1] ?? [];
  const flat = specs.every((spec, index) => {
    const { p, q } = last[index];
    // A flat die on top of another, or wedged above the felt, is not at rest:
    // it hides a neighbour and can rise past the top edge of the tray. A crowded
    // throw may stack: refusing that would show text instead of dice too often.
    const onFelt = specs.length > SMALL_THROW || p[1] < spec.die.rest + 0.1;
    return onFelt && topIndex(spec.die, new THREE.Quaternion(...q)).dot > 0.985;
  });
  return { frames, flat };
}

function bodyFrame(body: CANNON.Body): Frame {
  return {
    p: [body.position.x, body.position.y, body.position.z],
    q: [body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w],
  };
}

/**
 * Browser version of the pre-sim. Cannon steps are yielded in short slices so
 * a twelve-die roll never monopolizes the main thread while React and input
 * remain responsive. The physics world and the recorded result are unchanged.
 */
function simulateOnceAsync(
  specs: RollSpec[],
  observeSlice?: SliceObserver,
  bounds = DEFAULT_BOUNDS,
): Promise<Simulation> {
  const sim = makeSimWorld(bounds);
  const { world } = sim;
  const bodies = makeBodies(specs, sim, bounds);
  const frames: Frame[][] = [];
  let step = 0;
  let still = 0;

  return new Promise((resolve) => {
    const runSlice = () => {
      const started = performance.now();
      while (step < MAX_STEPS && performance.now() - started < 6) {
        world.step(STEP);
        frames.push(bodies.map(bodyFrame));
        const calm = bodies.every(
          (body) =>
            body.sleepState === CANNON.Body.SLEEPING ||
            (body.velocity.length() < 0.15 && body.angularVelocity.length() < 0.15),
        );
        still = calm ? still + 1 : 0;
        step += 1;
        if (step > 20 && still > 4) break;
      }
      observeSlice?.(performance.now() - started);
      if (step >= MAX_STEPS || (step > 20 && still > 4)) {
        resolve(simulationResult(specs, frames));
      } else {
        window.setTimeout(runSlice, 0);
      }
    };
    runSlice();
  });
}

export async function simulateTrayAsync(
  specs: RollSpec[],
  observeSlice?: SliceObserver,
  bounds = DEFAULT_BOUNDS,
): Promise<Simulation> {
  let simulation = await simulateOnceAsync(specs, observeSlice, bounds);
  const attempts = specs.length > SMALL_THROW ? MAX_FLAT_ATTEMPTS : MAX_SMALL_THROW_ATTEMPTS;
  for (let attempt = 1; attempt < attempts && !simulation.flat; attempt += 1) {
    simulation = await simulateOnceAsync(specs, observeSlice, bounds);
  }
  return simulation;
}

function expandRolls(result: DiceRollResult): RollSpec[] {
  // Reuse the atlas and geometry within this roll. Materials must stay
  // independent because a discarded die fades separately.
  const templates = new Map<string, Die>();
  // Count only the dice that are drawn: a d100 is two, and a d3 has no solid.
  const count = result.rolls.reduce(
    (sum, roll) => sum + (roll.dice === 100 ? 2 : SIDES_TO_TYPE[roll.dice] ? 1 : 0),
    0,
  );
  function build(type: DieType, tens = false): Die {
    const key = type + String(tens);
    const template = templates.get(key);
    if (!template) {
      const die = makeDie(type, dieRadius(type, count), tens);
      templates.set(key, die);
      return die;
    }
    const mesh = template.mesh.clone();
    mesh.material = (template.mesh.material as THREE.MeshStandardMaterial).clone();
    return {
      ...template,
      mesh,
      shape: new CANNON.ConvexPolyhedron({
        vertices: template.shape.vertices.map((v) => v.clone()),
        faces: template.shape.faces.map((f) => f.slice()),
      }),
    };
  }
  return result.rolls.flatMap((roll, itemIndex) => {
    if (roll.dice === 100) {
      const percentile = roll.value === 100 ? 0 : roll.value % 100;
      return [
        {
          die: build('d10', true),
          target: Math.floor(percentile / 10) * 10,
          itemIndex,
          useInTotal: roll.useInTotal !== false,
        },
        {
          die: build('d10', false),
          target: percentile % 10,
          itemIndex,
          useInTotal: roll.useInTotal !== false,
        },
      ];
    }
    const type = SIDES_TO_TYPE[roll.dice];
    if (!type) return [];
    return [
      {
        die: build(type),
        target: type === 'd10' && roll.value === 10 ? 0 : roll.value,
        itemIndex,
        useInTotal: roll.useInTotal !== false,
      },
    ];
  });
}

/** Text for the polite live region, announced only once the dice have stopped. */
function diceResultAnnouncement(result: DiceRollResult): string {
  return `Dice result ${result.total}: ${result.rolls.map((roll) => roll.value).join(', ')}`;
}

function placeTrack(track: Track, frame: Frame, next: Frame, fraction: number) {
  track.die.mesh.position.set(
    frame.p[0] + (next.p[0] - frame.p[0]) * fraction,
    frame.p[1] + (next.p[1] - frame.p[1]) * fraction,
    frame.p[2] + (next.p[2] - frame.p[2]) * fraction,
  );
  const qa = new THREE.Quaternion(...frame.q);
  const qb = new THREE.Quaternion(...next.q);
  qa.slerp(qb, fraction).multiply(track.rotation);
  track.die.mesh.quaternion.copy(qa);
}

export function settleTrack(
  track: Pick<Track, 'die' | 'frames' | 'rotation' | 't' | 'done'>,
): void {
  const last = track.frames[track.frames.length - 1];
  placeTrack(track as Track, last, last, 0);
  track.done = true;
}

export const PhysicsDiceBox: React.FC<Props> = ({
  result,
  showNaturalMark = true,
  isRolling,
  showAnimation,
  height = 220,
  skin = 'brass',
  soundOn = false,
  simulate,
  onSettled,
}) => {
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  const skinRef = useRef(skin);
  useEffect(() => {
    skinRef.current = skin;
    tracksRef.current.forEach(({ die }) => applySkin(die.mesh, skin));
  }, [skin]);
  const mountRef = useRef<HTMLDivElement>(null);
  const frameThrow = useRef<((count: number) => void) | undefined>(undefined);
  const boundsRef = useRef(DEFAULT_BOUNDS);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const tracksRef = useRef<Track[]>([]);
  const waiting = useRef(false);
  useEffect(() => {
    waiting.current = isRolling && !result;
  }, [isRolling, result]);
  const moment = useRef<RollMoment | null>(null);
  const [natural, setNatural] = useState<DiceRollResult | null>(null);
  const rafRef = useRef<number>(0);
  const lastResult = useRef<DiceRollResult | null>(null);
  const pendingResult = useRef<DiceRollResult | null>(null);
  const soundRef = useRef<Howl | null>(null);
  const [reducedMotion, setReducedMotion] = useState(prefersReducedMotion);
  const [webglAvailable, setWebglAvailable] = useState(true);
  const [mutedByUser, setMutedByUser] = useState(false);
  const muted = !soundOn || mutedByUser;
  const [announcement, setAnnouncement] = useState('');
  const [physicsFallback, setPhysicsFallback] = useState('');
  const reducedMotionRef = useRef(reducedMotion);
  const mutedRef = useRef(muted);
  reducedMotionRef.current = reducedMotion;
  mutedRef.current = muted;

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(prefersReducedMotion());
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-reduce-motion'],
    });
    update();
    query.addEventListener?.('change', update);
    return () => {
      query.removeEventListener?.('change', update);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch (error) {
      logger.warn('[dice] WebGL unavailable, using text result', error);
      setWebglAvailable(false);
      return;
    }

    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    mount.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const reflection = tableReflection();
    scene.environment = reflection;
    sceneRef.current = scene;
    const camera = new THREE.OrthographicCamera(-4, 4, 4, -4, 0.1, 100);
    camera.position.set(0, 24, 9);
    camera.lookAt(0, 0, 0);
    scene.add(new THREE.HemisphereLight(0xfff6df, 0xb69884, 1.4));
    const key = new THREE.DirectionalLight(0xffe7bb, 2.35);
    key.position.set(-4, 10, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(512, 512);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 30;
    Object.assign(key.shadow.camera, { left: -8, right: 8, top: 8, bottom: -8 });
    scene.add(key);
    const effects = new RollMoment(scene);
    moment.current = effects;
    const rim = new THREE.DirectionalLight(0x5fa1dd, 0.45);
    rim.position.set(6, 5, -5);
    scene.add(rim);
    const tray = new DiceTray();
    scene.add(tray.group);
    soundRef.current = new Howl({
      src: ['/sounds/dice-roll.mp3', '/sounds/dice-roll.ogg'],
      volume: 0.45,
    });

    let diceCount = 1;
    // Recorded positions are fixed. A narrower viewport must still fit
    // the original throw, including a throw begun in a hidden slot.
    let recordedWidth = 0;
    let recordedHeight = 0;
    const onResize = () => {
      const nextWidth = mount.clientWidth || 320;
      // Bound fragment work on high-density phones during large throws.
      const ratio = Math.min(window.devicePixelRatio, nextWidth <= 480 ? 1.5 : 2);
      if (
        renderer.domElement.width !== Math.floor(nextWidth * ratio) ||
        renderer.domElement.height !== Math.floor(height * ratio) ||
        renderer.getPixelRatio() !== ratio
      ) {
        renderer.setPixelRatio(ratio);
        renderer.setSize(nextWidth, height);
      }
      const aspect = nextWidth / height;
      // Keep a single die or percentile pair large. Leave room for more
      // rows on crowded throws without changing the canvas or the solids.
      const halfHeight = Math.max(
        trayHalfHeight(aspect, diceCount),
        recordedWidth / aspect,
        recordedHeight,
      );
      camera.left = -halfHeight * aspect;
      camera.right = -camera.left;
      camera.top = halfHeight;
      camera.bottom = -halfHeight;
      key.shadow.camera.left = -camera.right - 2;
      key.shadow.camera.right = camera.right + 2;
      key.shadow.camera.updateProjectionMatrix();
      const measured = tray.resize(
        camera.right * 2,
        (halfHeight * 2 * camera.position.length()) / camera.position.y,
        farWallInset(camera.position),
      );
      // A hidden mount has no measured rails yet. Use the same default
      // simulation as a caller without a viewport until layout is available.
      boundsRef.current = mount.clientWidth ? measured : DEFAULT_BOUNDS;
      camera.updateProjectionMatrix();
    };
    frameThrow.current = (count) => {
      diceCount = count;
      recordedWidth = 0;
      // Default walls are at ±3.4. Fit them plus the rail and projected
      // height of the largest die even before layout supplies a width.
      recordedHeight = mount.clientWidth ? 0 : 4.4;
      onResize();
      recordedWidth = camera.right;
      recordedHeight = camera.top;
    };
    onResize();
    window.addEventListener('resize', onResize);
    // The tray can narrow without a window resize: a scrollbar appears in the
    // roll column when the result text arrives. Resizing clears the canvas
    // after this frame's loop, so draw again before the browser paints.
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            onResize();
            renderer.render(scene, camera);
          });
    observer?.observe(mount);
    let previousTime: number | null = null;
    const loop = (now: number) => {
      rafRef.current = requestAnimationFrame(loop);
      if (previousTime === null) previousTime = now;
      const dt = Math.min((now - previousTime) / 1000, 0.05);
      previousTime = now;
      effects.update(now, reducedMotionRef.current, waiting.current, renderer.domElement);
      tracksRef.current.forEach((track) => {
        if (track.done) return;
        track.t += dt / STEP;
        const index = Math.min(Math.floor(track.t), track.frames.length - 1);
        const frame = track.frames[index];
        const next = track.frames[Math.min(index + 1, track.frames.length - 1)];
        placeTrack(track, frame, next, track.t - index);
        if (index >= track.frames.length - 1) track.done = true;
      });
      tray.update(now, reducedMotionRef.current, tracksRef.current);
      renderer.render(scene, camera);
    };
    rafRef.current = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(rafRef.current);
      frameThrow.current = undefined;
      tray.dispose();
      key.shadow.dispose();
      window.removeEventListener('resize', onResize);
      observer?.disconnect();
      disposeTracks(tracksRef.current, scene);
      effects.dispose();
      moment.current = null;
      sceneRef.current = null;
      lastResult.current = null;
      pendingResult.current = null;
      reflection.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode)
        renderer.domElement.parentNode.removeChild(renderer.domElement);
    };
  }, [height, showAnimation]);

  useEffect(() => {
    if (!reducedMotion || tracksRef.current.length === 0) return;
    tracksRef.current.forEach(settleTrack);
  }, [reducedMotion]);

  useEffect(() => {
    if (!webglAvailable && result && showAnimation) onSettledRef.current?.();
  }, [webglAvailable, result, showAnimation]);

  // Without animation there is no tumble to wait for, but the live region
  // must still announce the result.
  useEffect(() => {
    if (showAnimation || !result) return;
    setAnnouncement(diceResultAnnouncement(result));
    onSettledRef.current?.();
  }, [result, showAnimation]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!result || !showAnimation || !scene) return;
    if (result === lastResult.current) return;
    if (result === pendingResult.current) return;
    moment.current?.reset();
    const specs = expandRolls(result);
    const announcementText = diceResultAnnouncement(result);
    setPhysicsFallback('');
    if (specs.length === 0) {
      // No dice to animate; the result is final as soon as it arrives.
      setAnnouncement(announcementText);
      onSettledRef.current?.();
      return;
    }
    frameThrow.current?.(specs.length);
    pendingResult.current = result;

    disposeTracks(tracksRef.current, scene);
    tracksRef.current = [];
    let cancelled = false;
    let watcher: number | undefined;

    void (simulate ? simulate(specs) : simulateTrayAsync(specs, undefined, boundsRef.current))
      .then((simulation) => {
        if (cancelled) return;
        pendingResult.current = null;
        lastResult.current = result;
        if (!simulation.flat) {
          setAnnouncement(announcementText);
          onSettledRef.current?.();
          setPhysicsFallback(
            `Physics preview unavailable; the rules-engine result is ${result.total}.`,
          );
          return;
        }
        const finalFrames = simulation.frames[simulation.frames.length - 1] ?? [];
        let tracks: Track[];
        try {
          tracks = specs.map((spec, index) => {
            const physicsQuaternion = new THREE.Quaternion(...finalFrames[index].q);
            const observedIndex = topIndex(spec.die, physicsQuaternion).idx;
            const targetIndex = spec.die.faceIndexForValue(spec.target);
            const rotation = symmetry(spec.die, targetIndex, observedIndex);
            return {
              die: spec.die,
              frames: simulation.frames.map((frame) => frame[index]),
              rotation,
              itemIndex: spec.itemIndex,
              useInTotal: spec.useInTotal,
              t: 0,
              done: false,
            };
          });
        } catch (error) {
          // A symmetry failure must never blank the tray: show the same text
          // result the non-flat fallback uses, and log the failure.
          logger.warn('[dice] symmetry failed, showing text result', error);
          setAnnouncement(announcementText);
          onSettledRef.current?.();
          setPhysicsFallback(
            `Physics preview unavailable; the rules-engine result is ${result.total}.`,
          );
          return;
        }
        // Add meshes only after every track built: a throw above must not
        // leave earlier dice visible under the text fallback.
        tracks.forEach((track) => {
          applySkin(track.die.mesh, skinRef.current);
          scene.add(track.die.mesh);
        });
        tracksRef.current = tracks;

        const finish = () => {
          const item = naturalDie(result);
          const counted = tracks.find((track) => track.itemIndex === item);
          if (counted) {
            setNatural(result);
            if (!reducedMotionRef.current)
              moment.current?.play(counted.die.mesh, result.rolls[item].value === 20);
          }
          tracks.forEach((track) => {
            if (track.useInTotal) return;
            track.die.mesh.traverse((object) => {
              const mesh = object as THREE.Mesh;
              const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
              materials.forEach((material) => {
                material.transparent = true;
                material.opacity = 0.38;
                material.needsUpdate = true;
              });
            });
          });
        };
        if (reducedMotionRef.current) {
          tracks.forEach(settleTrack);
          finish();
          setAnnouncement(announcementText);
          onSettledRef.current?.();
          return;
        }
        if (!mutedRef.current) {
          try {
            soundRef.current?.play();
          } catch {
            // Sound is optional and must never block the result.
          }
        }
        watcher = window.setInterval(() => {
          if (tracks.every((track) => track.done)) {
            if (watcher !== undefined) window.clearInterval(watcher);
            finish();
            setAnnouncement(announcementText);
            onSettledRef.current?.();
          }
        }, 50);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        pendingResult.current = null;
        lastResult.current = result;
        logger.warn('[dice] simulation failed, showing text result', error);
        setAnnouncement(announcementText);
        setPhysicsFallback(
          `Physics preview unavailable; the rules-engine result is ${result.total}.`,
        );
        onSettledRef.current?.();
      });

    return () => {
      cancelled = true;
      if (pendingResult.current === result) pendingResult.current = null;
      if (watcher !== undefined) window.clearInterval(watcher);
    };
  }, [height, result, showAnimation, simulate]);

  const ribbon =
    showNaturalMark && natural && result === natural && !isRolling
      ? natural.rolls[naturalDie(natural)]?.value
      : null;
  if (!showAnimation) {
    return (
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
    );
  }
  return (
    <div ref={mountRef} style={{ width: '100%', height, position: 'relative' }}>
      {ribbon && (
        <span
          data-testid="natural-ribbon"
          style={{
            position: 'absolute',
            top: 6,
            left: 8,
            zIndex: 1,
            padding: '2px 9px',
            borderRadius: 3,
            background: ribbon === 20 ? '#f3ce79' : '#35141a',
            color: ribbon === 20 ? '#321c09' : '#ffe6cc',
          }}
        >
          Natural {ribbon}
        </span>
      )}
      {webglAvailable && soundOn && (
        <button
          type="button"
          onClick={() => setMutedByUser((value) => !value)}
          aria-label={muted ? 'Unmute dice sounds' : 'Mute dice sounds'}
          style={{ position: 'absolute', right: 8, top: 8, minWidth: 44, minHeight: 44, zIndex: 2 }}
        >
          {muted ? '🔇' : '🔊'}
        </button>
      )}
      {!webglAvailable && result && (
        <p role="status" className="p-4 text-sm text-gray-300">
          This browser cannot draw 3D here. The rules-engine result is {result.total}.
        </p>
      )}
      {physicsFallback && (
        <p role="status" className="p-4 text-sm text-gray-300">
          {physicsFallback}
        </p>
      )}
      <div className="sr-only" role="status" aria-live="polite">
        {announcement}
      </div>
    </div>
  );
};

function disposeTracks(tracks: Track[], scene: THREE.Scene) {
  tracks.forEach((track) => {
    scene.remove(track.die.mesh);
    track.die.mesh.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const material = mesh.material as THREE.Material | THREE.Material[];
      if (Array.isArray(material)) material.forEach(disposeMaterial);
      else if (material) disposeMaterial(material);
    });
  });
}

function disposeMaterial(material: THREE.Material) {
  const withMap = material as THREE.Material & { map?: THREE.Texture };
  withMap.map?.dispose();
  material.dispose();
}

export { expandRolls };
export default PhysicsDiceBox;
