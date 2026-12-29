import { useEffect, useRef, useState } from "react";

export type SceneMode = "zones" | "respect" | "breakout";

declare global {
  interface Window {
    __EAGLE_SCENE_READY__?: boolean;
    __seekEagleScene?: (t: number) => void;
  }
}

/** Deterministic seeded PRNG — never bare Math.random so frames can be reproduced. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DURATION = 16;
const BAR_COUNT = 42;

function pricePath(i: number, mode: SceneMode): number {
  const u = i / (BAR_COUNT - 1);
  if (mode === "respect") {
    // Moves up into the mid rectangle, rejects, returns to lower support and bounces again.
    return 0.75 + 1.45 * Math.sin(u * Math.PI * 2.2 - 0.5) * (0.75 + 0.25 * Math.cos(u * Math.PI * 4)) + u * 0.55;
  }
  if (mode === "breakout") {
    // Range between zones then decisive break above the upper rectangle.
    const range = 1.15 + 0.52 * Math.sin(u * Math.PI * 5.2);
    if (u < 0.62) return range;
    return range + Math.pow((u - 0.62) / 0.38, 1.25) * 3.4;
  }
  return 0.6 + u * 2.6 + 0.75 * Math.sin(u * Math.PI * 3.4) - 0.25 * Math.cos(u * Math.PI * 7);
}

function StaticPoster() {
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[radial-gradient(circle_at_50%_40%,rgba(0,244,142,0.14),transparent_65%)]" aria-hidden="true">
      <svg viewBox="0 0 400 240" className="h-full w-full">
        <g stroke="rgba(0,244,142,0.18)" strokeWidth="1">
          {Array.from({ length: 11 }, (_, i) => <line key={`v${i}`} x1={20 + i * 36} y1="20" x2={-20 + i * 36} y2="220" />)}
          {Array.from({ length: 7 }, (_, i) => <line key={`h${i}`} x1="0" y1={40 + i * 30} x2="400" y2={40 + i * 30} />)}
        </g>
        <g fill="rgba(0,244,142,0.13)" stroke="rgba(0,244,142,0.65)" strokeWidth="1.2">
          <polygon points="30,165 340,150 385,168 75,185" />
          <polygon points="30,102 340,88 385,104 75,120" />
          <polygon points="30,42 340,30 385,44 75,58" opacity="0.6" />
        </g>
        <polyline points="45,175 80,130 110,112 145,160 180,118 220,96 255,70 295,55 350,36" fill="none" stroke="#00F48E" strokeWidth="2.5" />
        {[[45,175],[80,130],[110,112],[145,160],[180,118],[220,96],[255,70],[295,55],[350,36]].map(([x, y], i) => (
          <rect key={i} x={x - 3} y={y - 8} width="6" height="16" fill={i % 3 === 1 ? "#ff4d5e" : "#00F48E"} />
        ))}
      </svg>
    </div>
  );
}

export default function EagleWayScene({ mode = "zones", compact = false }: { mode?: SceneMode; compact?: boolean }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let cleanup: (() => void) | null = null;

    (async () => {
      const THREE = await import("three");
      if (cancelled || !hostRef.current) return;
      const host = hostRef.current;

      const probe = document.createElement("canvas");
      const gl = (probe.getContext("webgl2", { alpha: true, antialias: true }) || probe.getContext("webgl", { alpha: true, antialias: true })) as WebGLRenderingContext | null;
      if (!gl) { setFailed(true); return; }

      let renderer: InstanceType<typeof THREE.WebGLRenderer>;
      try {
        renderer = new THREE.WebGLRenderer({ canvas: probe, context: gl, antialias: true, alpha: true, powerPreference: "low-power" });
      } catch {
        setFailed(true);
        return;
      }
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
      renderer.setClearColor(0x000000, 0);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.15;
      const el = renderer.domElement;
      el.style.width = "100%"; el.style.height = "100%"; el.style.display = "block";
      host.appendChild(el);

      const scene = new THREE.Scene();
      scene.fog = new THREE.Fog(0x000000, 16, 38);
      const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 90);
      camera.position.set(0, 7.6, compact ? 14.5 : 13.6);
      const target = new THREE.Vector3(0, 1.85, 0);
      camera.lookAt(target);

      scene.add(new THREE.AmbientLight(0xd8ffe9, 0.85));
      const keyLight = new THREE.DirectionalLight(0xffffff, 2.0);
      keyLight.position.set(5, 10, 7);
      const rimGreen = new THREE.PointLight(0x00f48e, 30, 32);
      rimGreen.position.set(-5, 5, -3);
      const rimBlueGreen = new THREE.PointLight(0x00e676, 18, 28);
      rimBlueGreen.position.set(6, 2, 5);
      scene.add(keyLight, rimGreen, rimBlueGreen);

      // Ground grid and orbit rings — fog dissolves every far edge into pure black.
      const grid = new THREE.GridHelper(34, 34, 0x00f48e, 0x06391f);
      grid.position.y = -1.4;
      const gridMat = grid.material as InstanceType<typeof THREE.Material>;
      gridMat.transparent = true; gridMat.opacity = 0.22;
      scene.add(grid);
      const ringGeo = new THREE.TorusGeometry(9.8, 0.016, 8, 140);
      const ringMat = new THREE.MeshBasicMaterial({ color: 0x00f48e, transparent: true, opacity: 0.28 });
      const ring1 = new THREE.Mesh(ringGeo, ringMat);
      ring1.rotation.x = Math.PI / 2; ring1.position.y = -1.38;
      const ring2 = new THREE.Mesh(ringGeo, ringMat);
      ring2.rotation.x = Math.PI / 2; ring2.position.y = -1.38; ring2.scale.setScalar(0.78);
      scene.add(ring1, ring2);

      // Horizontal sensitivity rectangles (zones) with glass fill and crisp glowing edges.
      const zoneDefs = [
        { y: -0.15, w: 14.5, d: 7.4, op: 0.16, main: false },
        { y: 2.45, w: 14.5, d: 7.4, op: mode === "respect" || mode === "breakout" ? 0.28 : 0.2, main: true },
        { y: 5.05, w: 14.5, d: 7.4, op: 0.1, main: false },
      ];
      const zoneGroup = new THREE.Group();
      const disposables: { dispose: () => void }[] = [grid.geometry, gridMat, ringGeo, ringMat];
      for (const zd of zoneDefs) {
        const box = new THREE.BoxGeometry(zd.w, 0.28, zd.d);
        const mat = new THREE.MeshStandardMaterial({
          color: 0x00f48e, emissive: 0x00f48e, emissiveIntensity: zd.main ? 0.28 : 0.14,
          transparent: true, opacity: zd.op, roughness: 0.25, metalness: 0.15, depthWrite: false,
        });
        const slab = new THREE.Mesh(box, mat);
        slab.position.y = zd.y;
        const edges = new THREE.EdgesGeometry(box);
        const lineMat = new THREE.LineBasicMaterial({ color: 0x00f48e, transparent: true, opacity: zd.main ? 0.9 : 0.42 });
        slab.add(new THREE.LineSegments(edges, lineMat));
        zoneGroup.add(slab);
        disposables.push(box, mat, edges, lineMat);
      }
      scene.add(zoneGroup);

      // 3D candlesticks generated from a deterministic function + seeded PRNG (InstancedMesh = 2 draw calls).
      const rand = mulberry32(mode === "respect" ? 7701 : mode === "breakout" ? 4409 : 2026);
      const candles: { x: number; z: number; open: number; close: number; high: number; low: number }[] = [];
      let prevClose = pricePath(0, mode);
      for (let i = 0; i < BAR_COUNT; i++) {
        const x = -8.4 + (16.8 * i) / (BAR_COUNT - 1);
        const z = Math.sin(i * 0.21) * 0.75;
        const targetP = pricePath(i, mode);
        const close = targetP + (rand() - 0.5) * 0.24;
        const open = i === 0 ? prevClose : prevClose + (rand() - 0.5) * 0.18;
        const high = Math.max(open, close) + 0.1 + rand() * 0.24;
        const low = Math.min(open, close) - 0.1 - rand() * 0.24;
        candles.push({ x, z, open, close, high, low });
        prevClose = close;
      }

      const bodyGeo = new THREE.BoxGeometry(1, 1, 1);
      const wickGeo = new THREE.BoxGeometry(1, 1, 1);
      const upMat = new THREE.MeshStandardMaterial({ color: 0x00f48e, emissive: 0x00a858, emissiveIntensity: 0.32, roughness: 0.32, metalness: 0.25 });
      const downMat = new THREE.MeshStandardMaterial({ color: 0xff4d5e, emissive: 0x8a1020, emissiveIntensity: 0.25, roughness: 0.35, metalness: 0.2 });
      const upIdx: number[] = [], downIdx: number[] = [];
      candles.forEach((c, i) => (c.close >= c.open ? upIdx : downIdx).push(i));
      const upMesh = new THREE.InstancedMesh(bodyGeo, upMat, Math.max(1, upIdx.length));
      const downMesh = new THREE.InstancedMesh(bodyGeo, downMat, Math.max(1, downIdx.length));
      const wickUp = new THREE.InstancedMesh(wickGeo, upMat, Math.max(1, upIdx.length));
      const wickDown = new THREE.InstancedMesh(wickGeo, downMat, Math.max(1, downIdx.length));
      const dummy = new THREE.Object3D();
      const fillSet = (mesh: InstanceType<typeof THREE.InstancedMesh>, idxs: number[], wick: boolean) => {
        idxs.forEach((ci, j) => {
          const c = candles[ci];
          if (wick) {
            dummy.position.set(c.x, (c.high + c.low) / 2, c.z);
            dummy.scale.set(0.045, Math.max(0.05, c.high - c.low), 0.045);
          } else {
            dummy.position.set(c.x, (c.open + c.close) / 2, c.z);
            dummy.scale.set(0.27, Math.max(0.08, Math.abs(c.close - c.open)), 0.27);
          }
          dummy.rotation.set(0, 0, 0);
          dummy.updateMatrix();
          mesh.setMatrixAt(j, dummy.matrix);
        });
        mesh.instanceMatrix.needsUpdate = true;
        mesh.frustumCulled = false;
      };
      fillSet(upMesh, upIdx, false); fillSet(wickUp, upIdx, true);
      fillSet(downMesh, downIdx, false); fillSet(downMesh, downIdx, true);
      // Keep draw order deterministic and clean.
      fillSet(upMesh, upIdx, false); fillSet(wickUp, upIdx, true);
      fillSet(downMesh, downIdx, false); fillSet(wickDown, downIdx, true);
      scene.add(upMesh, downMesh, wickUp, wickDown);
      disposables.push(bodyGeo, wickGeo, upMat, downMat, upMesh, downMesh, wickUp, wickDown);

      // Glowing price trajectory curve and travelling light bead (single clock render(t)).
      const curvePts: InstanceType<typeof THREE.Vector3>[] = [];
      for (let i = 0; i < BAR_COUNT; i++) curvePts.push(new THREE.Vector3(candles[i].x, candles[i].close + 0.22, candles[i].z));
      const curve = new THREE.CatmullRomCurve3(curvePts);
      const tubeGeo = new THREE.TubeGeometry(curve, 140, 0.022, 6, false);
      const tubeMat = new THREE.MeshBasicMaterial({ color: 0x7dffc2, transparent: true, opacity: 0.5 });
      const tube = new THREE.Mesh(tubeGeo, tubeMat);
      scene.add(tube);

      const beadGeo = new THREE.SphereGeometry(0.13, 18, 18);
      const beadMat = new THREE.MeshBasicMaterial({ color: 0xb8ffdb });
      const bead = new THREE.Mesh(beadGeo, beadMat);
      const beadLight = new THREE.PointLight(0x00f48e, 9, 7);
      bead.add(beadLight);
      scene.add(bead);

      // Entry confirmation arrow(s) in 3D — points at the reaction/break bar.
      const coneGeo = new THREE.ConeGeometry(0.22, 0.55, 20);
      const coneMat = new THREE.MeshStandardMaterial({ color: 0x00f48e, emissive: 0x00f48e, emissiveIntensity: 0.8, roughness: 0.2 });
      const arrows: InstanceType<typeof THREE.Group>[] = [];
      const markerIndices = mode === "respect" ? [10, 29] : mode === "breakout" ? [28] : [14];
      markerIndices.forEach((idx, k) => {
        const c = candles[Math.min(BAR_COUNT - 2, idx)];
        const g = new THREE.Group();
        const cone = new THREE.Mesh(coneGeo, coneMat);
        g.add(cone);
        g.position.set(c.x, c.low - 0.55, c.z);
        g.userData.phase = k * 0.9;
        g.userData.baseY = c.low - 0.55;
        scene.add(g);
        arrows.push(g);
      });
      disposables.push(tubeGeo, tubeMat, beadGeo, beadMat, coneGeo, coneMat);

      let raf = 0;
      let manualSeek: number | null = null;
      const start = performance.now();
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

      const renderAt = (seconds: number) => {
        const t = ((seconds % DURATION) + DURATION) % DURATION;
        const phase = (t / DURATION) * Math.PI * 2;
        // Bounded slow orbital camera sway; loop period DURATION so frame 0 === frame DURATION.
        camera.position.x = Math.sin(phase) * 1.6;
        camera.position.y = (compact ? 7.2 : 7.6) + Math.cos(phase) * 0.28;
        camera.position.z = (compact ? 14.8 : 13.6) + Math.cos(phase) * 0.35;
        camera.lookAt(target);

        const beadU = (t / DURATION) % 1;
        const p = curve.getPointAt(beadU);
        bead.position.copy(p);
        arrows.forEach((a) => {
          const bob = Math.sin(phase * 2 + a.userData.phase) * 0.12;
          a.position.y = a.userData.baseY + bob;
        });
        ring1.rotation.z = phase * 0.25;
        ring2.rotation.z = -phase * 0.35;
        renderer.render(scene, camera);
        window.__EAGLE_SCENE_READY__ = true;
      };

      const resize = () => {
        if (!hostRef.current) return;
        const w = Math.max(1, hostRef.current.clientWidth), h = Math.max(1, hostRef.current.clientHeight);
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderAt(manualSeek ?? 0);
      };
      resize();
      const ro = new ResizeObserver(resize);
      ro.observe(host);

      const loop = () => {
        if (cancelled) return;
        if (manualSeek === null) renderAt((performance.now() - start) / 1000);
        if (!reduced) raf = requestAnimationFrame(loop);
      };
      if (reduced) renderAt(2.5);
      else raf = requestAnimationFrame(loop);
      setReady(true);

      window.__seekEagleScene = (t: number) => { manualSeek = t; renderAt(t); };

      cleanup = () => {
        cancelAnimationFrame(raf);
        ro.disconnect();
        disposables.forEach((d) => { try { d.dispose(); } catch { /* noop */ } });
        renderer.dispose();
        if (el.parentNode === host) host.removeChild(el);
      };
    })().catch(() => { if (!cancelled) setFailed(true); });

    return () => { cancelled = true; cleanup?.(); };
  }, [mode, compact]);

  return (
    <div className="relative h-full w-full overflow-hidden">
      <StaticPoster />
      <div ref={hostRef} className="absolute inset-0" aria-hidden="true" />
      <div className={`pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-3 whitespace-nowrap px-3 pb-2 font-mono-num text-[8px] uppercase leading-none tracking-[0.12em] text-[#9ec7b1] transition-opacity ${ready && !failed ? "opacity-100" : "opacity-60"}`}>
        <span>3D zone model</span>
        <span className="text-[#00F48E]">Illustrative · not live prices</span>
      </div>
    </div>
  );
}
