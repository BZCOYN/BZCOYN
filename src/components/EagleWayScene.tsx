import { useEffect, useRef, useState } from "react";

export type SceneMode = "zones" | "respect" | "breakout";

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DURATION = 16;
const BAR_COUNT = 42;

function pricePath(i: number): number {
  const base = 1.4 + 0.32 * i + Math.sin(i * 0.55) * 0.42;
  const dip = i >= 24 && i <= 29 ? -Math.sin(((i - 24) / 5) * Math.PI) * 2.15 : 0;
  return base + dip;
}

function StaticPoster({ mode }: { mode: SceneMode }) {
  const bars = Array.from({ length: 32 }, (_, i) => {
    const x = 24 + i * 11;
    const y = 176 - i * 3.1 + Math.sin(i * 0.6) * 9 - (i >= 19 && i <= 22 ? Math.sin(((i - 19) / 3) * Math.PI) * 34 : 0);
    const up = i % 3 !== 0;
    return { x, y, up, h: 10 + ((i * 7) % 12) };
  });
  return (
    <svg viewBox="0 0 380 230" className="h-full w-full" aria-hidden="true">
      <defs>
        <radialGradient id="ew-glow" cx="50%" cy="45%" r="60%">
          <stop offset="0%" stopColor="#00F48E" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#000000" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="ew-zone" x1="0" x2="1">
          <stop offset="0%" stopColor="#00F48E" stopOpacity="0.04" />
          <stop offset="50%" stopColor="#00F48E" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#00F48E" stopOpacity="0.05" />
        </linearGradient>
      </defs>
      <rect width="380" height="230" fill="url(#ew-glow)" />
      {[0, 1, 2, 3, 4, 5].map((g) => (
        <line key={g} x1="16" x2="364" y1={36 + g * 32} y2={36 + g * 32} stroke="#00F48E" strokeOpacity="0.08" />
      ))}
      <polygon points="16,118 364,98 364,126 16,146" fill="url(#ew-zone)" stroke="#00F48E" strokeOpacity="0.45" />
      <polygon points="16,56 364,40 364,60 16,76" fill="url(#ew-zone)" stroke="#00F48E" strokeOpacity="0.3" />
      {bars.map((b, i) => (
        <g key={i}>
          <line x1={b.x} x2={b.x} y1={b.y - b.h} y2={b.y + b.h} stroke={b.up ? "#00F48E" : "#ff4d5e"} strokeOpacity="0.7" />
          <rect x={b.x - 3} y={b.y - b.h / 2} width="6" height={b.h} fill={b.up ? "#00F48E" : "#ff4d5e"} opacity={mode === "breakout" && i > 24 ? 0.95 : 0.8} />
        </g>
      ))}
    </svg>
  );
}

export default function EagleWayScene({ mode = "zones", compact = false }: { mode?: SceneMode; compact?: boolean }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const modeRef = useRef<SceneMode>(mode);
  const [failed, setFailed] = useState(false);
  modeRef.current = mode;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let disposed = false;
    let cleanup: (() => void) | null = null;

    (async () => {
      try {
        const THREE = await import("three");
        if (disposed || !host) return;
        const width = host.clientWidth || 360;
        const height = host.clientHeight || 230;
        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(width, height);
        renderer.setClearColor(0x000000, 0);
        renderer.domElement.setAttribute("aria-label", "Eagle Way 3D zone model");
        renderer.domElement.style.display = "block";
        renderer.domElement.style.width = "100%";
        renderer.domElement.style.height = "100%";
        host.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(38, width / height, 0.1, 120);
        const target = new THREE.Vector3(0.5, 4.4, 0);
        camera.position.set(9.5, 9.2, 19.5);
        camera.lookAt(target);

        const ambient = new THREE.AmbientLight(0x9effd4, 0.7);
        scene.add(ambient);
        const key = new THREE.DirectionalLight(0xd8ffee, 2.1);
        key.position.set(4, 14, 9);
        scene.add(key);
        const rim = new THREE.PointLight(0x00f48e, 18, 32, 1.6);
        rim.position.set(-6, 5, -4);
        scene.add(rim);

        const group = new THREE.Group();
        scene.add(group);

        // Floor grid + reference grid lines
        const grid = new THREE.GridHelper(34, 28, 0x00f48e, 0x073b24);
        grid.position.y = -1.4;
        (grid.material as { transparent: boolean; opacity: number }).transparent = true;
        (grid.material as { opacity: number }).opacity = 0.32;
        group.add(grid);

        // 3D rectangle zones (glass slabs)
        const zoneDefs = [
          { y: -0.15, w: 26, d: 5.2, h: 0.78, opacity: 0.24, color: 0x00f48e },
          { y: 2.45, w: 26, d: 4.6, h: 0.7, opacity: 0.2, color: 0x00f48e },
          { y: 5.05, w: 26, d: 4.4, h: 0.72, opacity: 0.17, color: 0x00f48e },
        ];
        const zoneMats: Array<{ opacity: number }> = [];
        const zoneEdges: Array<{ material: { opacity: number } }> = [];
        zoneDefs.forEach((z, idx) => {
          const geo = new THREE.BoxGeometry(z.w, z.h, z.d);
          const mat = new THREE.MeshPhysicalMaterial({
            color: z.color,
            transparent: true,
            opacity: z.opacity,
            roughness: 0.18,
            metalness: 0.1,
            transmission: 0,
            depthWrite: false,
          });
          const mesh = new THREE.Mesh(geo, mat);
          mesh.position.set(0, z.y, 0);
          mesh.userData.baseY = z.y;
          mesh.userData.idx = idx;
          group.add(mesh);
          zoneMats.push(mat);

          const edgeGeo = new THREE.EdgesGeometry(geo);
          const edgeMat = new THREE.LineBasicMaterial({ color: 0x00f48e, transparent: true, opacity: 0.55 });
          const edges = new THREE.LineSegments(edgeGeo, edgeMat);
          mesh.add(edges);
          zoneEdges.push(edgeMat);
        });

        // Instanced candles
        const rand = mulberry32(20261229);
        const candleGeo = new THREE.BoxGeometry(0.34, 1, 0.34);
        const wickGeo = new THREE.BoxGeometry(0.05, 1, 0.05);
        const upMat = new THREE.MeshStandardMaterial({ color: 0x00f48e, emissive: 0x00b865, emissiveIntensity: 0.55, roughness: 0.35 });
        const downMat = new THREE.MeshStandardMaterial({ color: 0xff4d5e, emissive: 0x7a1020, emissiveIntensity: 0.4, roughness: 0.35 });
        const bodiesUp = new THREE.InstancedMesh(candleGeo, upMat, BAR_COUNT);
        const bodiesDown = new THREE.InstancedMesh(candleGeo, downMat, BAR_COUNT);
        const wicksUp = new THREE.InstancedMesh(wickGeo, upMat, BAR_COUNT);
        const wicksDown = new THREE.InstancedMesh(wickGeo, downMat, BAR_COUNT);
        group.add(bodiesUp, bodiesDown, wicksUp, wicksDown);

        const bars: Array<{ x: number; open: number; close: number; high: number; low: number; up: boolean }> = [];
        let prev = pricePath(0);
        for (let i = 0; i < BAR_COUNT; i++) {
          const p = pricePath(i);
          const open = i === 0 ? prev - 0.25 : prev + (rand() - 0.5) * 0.25;
          const close = i >= 27 && i <= 30 ? p - 0.9 : p + (rand() - 0.5) * 0.35;
          const high = Math.max(open, close) + 0.14 + rand() * 0.28;
          const low = Math.min(open, close) - 0.14 - rand() * 0.28;
          bars.push({ x: (i - BAR_COUNT / 2) * 0.62, open, close, high, low, up: close >= open });
          prev = close;
        }

        const dummy = new THREE.Object3D();
        const fillSet = (t: number) => {
          const phase = (t % DURATION) / DURATION;
          const head = Math.floor(phase * (BAR_COUNT + 8));
          let uCount = 0;
          let dCount = 0;
          bars.forEach((b, i) => {
            const visible = modeRef.current === "breakout" ? 1 : Math.min(1, Math.max(0.15, (head - i + 6) / 6));
            const scaleH = Math.abs(b.close - b.open) || 0.12;
            const mid = (b.close + b.open) / 2;
            dummy.position.set(b.x, mid, 0);
            dummy.scale.set(1, scaleH * visible, 1);
            dummy.updateMatrix();
            if (b.up) bodiesUp.setMatrixAt(uCount++, dummy.matrix);
            else bodiesDown.setMatrixAt(dCount++, dummy.matrix);

            dummy.position.set(b.x, (b.high + b.low) / 2, 0);
            dummy.scale.set(1, (b.high - b.low) * visible, 1);
            dummy.updateMatrix();
            if (b.up) wicksUp.setMatrixAt(uCount - (b.up ? 1 : 0), dummy.matrix);
            else wicksDown.setMatrixAt(dCount - (!b.up ? 1 : 0), dummy.matrix);
          });
          bodiesUp.count = uCount;
          bodiesDown.count = dCount;
          wicksUp.count = uCount;
          wicksDown.count = dCount;
          bodiesUp.instanceMatrix.needsUpdate = true;
          bodiesDown.instanceMatrix.needsUpdate = true;
          wicksUp.instanceMatrix.needsUpdate = true;
          wicksDown.instanceMatrix.needsUpdate = true;
        };
        fillSet(4);
        fillSet(4);

        // Path curve + signal bead
        const pts = bars.filter((_, i) => i % 2 === 0).map((b) => new THREE.Vector3(b.x, (b.open + b.close) / 2, 0.55));
        const curve = new THREE.CatmullRomCurve3(pts);
        const tubeGeo = new THREE.TubeGeometry(curve, 120, 0.035, 8, false);
        const tubeMat = new THREE.MeshBasicMaterial({ color: 0x00f48e, transparent: true, opacity: 0.55 });
        const tube = new THREE.Mesh(tubeGeo, tubeMat);
        group.add(tube);

        const bead = new THREE.Mesh(
          new THREE.SphereGeometry(0.17, 20, 20),
          new THREE.MeshStandardMaterial({ color: 0xeafff4, emissive: 0x00f48e, emissiveIntensity: 2.2 }),
        );
        group.add(bead);
        const beadLight = new THREE.PointLight(0x00f48e, 8, 8, 1.5);
        bead.add(beadLight);

        // Reaction arrows at zone touches
        const arrows: Array<{ mesh: InstanceType<typeof THREE.Mesh>; baseY: number; kind: "buy" | "sell" }> = [];
        const buyMat = new THREE.MeshStandardMaterial({ color: 0x00f48e, emissive: 0x00f48e, emissiveIntensity: 0.8, transparent: true, opacity: 0.95 });
        const sellMat = new THREE.MeshStandardMaterial({ color: 0xff4d5e, emissive: 0xff4d5e, emissiveIntensity: 0.6, transparent: true, opacity: 0.95 });
        [
          { x: -7.2, y: 1.0, dir: 1, kind: "buy" as const },
          { x: -2.5, y: 3.4, dir: 1, kind: "buy" as const },
          { x: 3.4, y: 5.85, dir: -1, kind: "sell" as const },
          { x: 6.2, y: 0.95, dir: 1, kind: "buy" as const },
        ].forEach((a) => {
          const cone = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.75, 16), a.dir > 0 ? buyMat : sellMat);
          if (a.dir < 0) cone.rotation.x = Math.PI;
          cone.position.set(a.x, a.y, 0.9);
          group.add(cone);
          arrows.push({ mesh: cone, baseY: a.y, kind: a.kind });
        });

        // Particle field (seeded)
        const pCount = 90;
        const positions = new Float32Array(pCount * 3);
        for (let i = 0; i < pCount; i++) {
          positions[i * 3] = (rand() - 0.5) * 30;
          positions[i * 3 + 1] = rand() * 12 - 1;
          positions[i * 3 + 2] = (rand() - 0.5) * 14;
        }
        const pGeo = new THREE.BufferGeometry();
        pGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        const pMat = new THREE.PointsMaterial({ color: 0x00f48e, size: 0.07, transparent: true, opacity: 0.5 });
        const particles = new THREE.Points(pGeo, pMat);
        group.add(particles);

        let raf = 0;
        let manualTime: number | null = null;
        const start = performance.now();
        const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

        const renderAt = (t: number) => {
          const loopT = ((t % DURATION) + DURATION) % DURATION;
          const phase = loopT / DURATION;
          group.rotation.y = -0.28 + Math.sin(phase * Math.PI * 2) * 0.34;
          group.rotation.x = 0.06;
          const u = curve.getPointAt(phase);
          bead.position.copy(u);
          fillSet(loopT * 1.9);

          const activeMode = modeRef.current;
          zoneMats.forEach((m, i) => {
            const pulse = 0.5 + 0.5 * Math.sin(loopT * 1.4 + i * 1.7);
            const boost = activeMode === "respect" && i === 1 ? 0.16 : activeMode === "breakout" && i === 2 ? 0.12 : 0;
            m.opacity = zoneDefs[i].opacity + pulse * 0.08 + boost;
            zoneEdges[i].material.opacity = 0.35 + pulse * 0.35 + boost;
          });
          arrows.forEach((a, i) => {
            const active = a.kind === "buy" ? activeMode !== "breakout" : activeMode === "breakout";
            const bob = Math.sin(loopT * 3 + i) * 0.12;
            a.mesh.position.y = a.baseY + bob;
            a.mesh.scale.setScalar(active ? 1.05 : 0.72);
          });
          particles.rotation.y = phase * 0.4;
          renderer.render(scene, camera);
        };

        const tickFn = () => {
          if (disposed) return;
          if (manualTime === null) {
            renderAt(reduced ? 3.2 : (performance.now() - start) / 1000);
          }
          raf = requestAnimationFrame(tickFn);
        };

        const seek = (t: number) => {
          manualTime = t;
          renderAt(t);
        };
        (window as unknown as Record<string, unknown>).__seekEagleScene = seek;
        renderAt(3.2);
        tickFn();
        (window as unknown as Record<string, unknown>).__EAGLE_SCENE_READY__ = true;

        const ro = new ResizeObserver(() => {
          const w = host.clientWidth || width;
          const h = host.clientHeight || height;
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          renderer.setSize(w, h);
          renderAt(manualTime ?? 3.2);
        });
        ro.observe(host);

        cleanup = () => {
          cancelAnimationFrame(raf);
          ro.disconnect();
          scene.traverse((obj) => {
            const m = obj as unknown as { geometry?: { dispose: () => void }; material?: { dispose: () => void } | Array<{ dispose: () => void }> };
            m.geometry?.dispose();
            if (Array.isArray(m.material)) m.material.forEach((mm) => mm.dispose());
            else m.material?.dispose();
          });
          renderer.dispose();
          renderer.domElement.remove();
        };
      } catch {
        if (!disposed) setFailed(true);
      }
    })();

    return () => {
      disposed = true;
      cleanup?.();
    };
  }, []);

  return (
    <div className={`relative w-full overflow-hidden rounded-2xl border border-[#00F48E]/20 bg-black ${compact ? "h-44" : "h-56 sm:h-64"}`}>
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_40%,rgba(0,244,142,0.14),transparent_70%)]" />
      {failed ? (
        <div className="absolute inset-0">
          <StaticPoster mode={mode} />
        </div>
      ) : (
        <div ref={hostRef} className="absolute inset-0" />
      )}
      <div className="pointer-events-none absolute left-2.5 top-2 flex items-center gap-1.5 rounded-full border border-[#00F48E]/30 bg-black/80 px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-[#00F48E]">
        <span className="h-1.5 w-1.5 rounded-full bg-[#00F48E]" />
        Eagle Way · 3D zones
      </div>
      <div className="pointer-events-none absolute inset-x-2.5 bottom-2 flex items-center justify-between gap-2 whitespace-nowrap text-[8px] uppercase tracking-wider text-zinc-400">
        <span>3D zone model</span>
        <span className="text-[#00F48E]">Illustrative · not live prices</span>
      </div>
    </div>
  );
}
