import { useEffect, useRef, useState } from "react";

export default function CoinScene({ className = "" }: { className?: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let cleanupFn: (() => void) | null = null;

    (async () => {
      const THREE = await import("three");
      if (cancelled || !hostRef.current) return;
      const host = hostRef.current;

      // Pre-flight check without losing contexts; reuse this exact context for Three.js.
      const canvasEl = document.createElement("canvas");
      let gl: WebGLRenderingContext | null = null;
      try {
        gl = (canvasEl.getContext("webgl2", { alpha: true, antialias: true }) ||
          canvasEl.getContext("webgl", { alpha: true, antialias: true })) as WebGLRenderingContext | null;
      } catch { gl = null; }
      if (!gl) { setFailed(true); return; }

      let renderer: InstanceType<typeof THREE.WebGLRenderer>;
      try {
        renderer = new THREE.WebGLRenderer({
          canvas: canvasEl, context: gl, antialias: true, alpha: true, powerPreference: "low-power",
        });
      } catch {
        setFailed(true);
        return;
      }
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.6));
      renderer.setClearColor(0x000000, 0);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.domElement.style.width = "100%";
      renderer.domElement.style.height = "100%";
      renderer.domElement.style.display = "block";
      host.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 100);
      camera.position.set(0, 0.15, 5.4);

      const ambient = new THREE.AmbientLight(0xffffff, 0.9);
      const key = new THREE.DirectionalLight(0xffffff, 2.4);
      key.position.set(3, 4, 6);
      const blueRim = new THREE.PointLight(0x1e7bff, 26, 20);
      blueRim.position.set(-3, 1.4, 3.5);
      const blueBack = new THREE.PointLight(0x1e7bff, 18, 20);
      blueBack.position.set(3, -2, -2);
      scene.add(ambient, key, blueRim, blueBack);

      // Soft blue halo behind coin
      const haloCanvas = document.createElement("canvas");
      haloCanvas.width = haloCanvas.height = 256;
      const hctx = haloCanvas.getContext("2d")!;
      const grad = hctx.createRadialGradient(128, 128, 8, 128, 128, 128);
      grad.addColorStop(0, "rgba(30,123,255,0.48)");
      grad.addColorStop(0.4, "rgba(30,123,255,0.16)");
      grad.addColorStop(1, "rgba(30,123,255,0)");
      hctx.fillStyle = grad;
      hctx.fillRect(0, 0, 256, 256);
      const haloTex = new THREE.CanvasTexture(haloCanvas);
      const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
      halo.scale.set(5.4, 5.4, 1);
      halo.position.z = -0.8;

      const group = new THREE.Group();
      group.rotation.z = -0.1;
      group.rotation.x = 0.24;

      const edgeMat = new THREE.MeshStandardMaterial({ color: 0x1e7bff, metalness: 0.92, roughness: 0.2 });
      const bodyMat = new THREE.MeshStandardMaterial({ color: 0x0b1322, metalness: 0.85, roughness: 0.26 });
      const bodyGeo = new THREE.CylinderGeometry(1.34, 1.34, 0.2, 96);
      bodyGeo.rotateX(Math.PI / 2);
      const body = new THREE.Mesh(bodyGeo, [edgeMat, bodyMat, bodyMat]);

      const ringMat = new THREE.MeshStandardMaterial({ color: 0x2b8bff, emissive: 0x0b3d91, emissiveIntensity: 0.8, metalness: 0.8, roughness: 0.25 });
      const rimGeo1 = new THREE.TorusGeometry(1.3, 0.016, 12, 128);
      const rim1 = new THREE.Mesh(rimGeo1, ringMat);
      rim1.position.z = 0.105;
      const rim2 = rim1.clone();
      rim2.position.z = -0.105;

      // Front official logo texture on circle
      const loader = new THREE.TextureLoader();
      const logoTex = await new Promise<InstanceType<typeof THREE.Texture>>((resolve) => {
        loader.load("/brand/bzcoyn-logo-transparent.svg", (t) => resolve(t), undefined, () => resolve(logoCanvasFallback(THREE)));
      });
      logoTex.colorSpace = THREE.SRGBColorSpace;
      const faceMatFront = new THREE.MeshStandardMaterial({ map: logoTex, transparent: true, metalness: 0.25, roughness: 0.4 });
      const faceGeo = new THREE.CircleGeometry(1.21, 96);
      const frontFace = new THREE.Mesh(faceGeo, faceMatFront);
      frontFace.position.z = 0.102;

      const backTex = new THREE.CanvasTexture(drawBackFace());
      backTex.colorSpace = THREE.SRGBColorSpace;
      const backMat = new THREE.MeshStandardMaterial({ map: backTex, metalness: 0.45, roughness: 0.35 });
      const backFace = new THREE.Mesh(faceGeo, backMat);
      backFace.rotation.y = Math.PI;
      backFace.position.z = -0.102;

      group.add(body, rim1, rim2, frontFace, backFace);

      // Sparse blue depth particles
      const count = 56;
      const positions = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        positions[i * 3] = (Math.random() - 0.5) * 9;
        positions[i * 3 + 1] = (Math.random() - 0.5) * 6;
        positions[i * 3 + 2] = (Math.random() - 0.5) * 5 - 1.5;
      }
      const pGeo = new THREE.BufferGeometry();
      pGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      const pMat = new THREE.PointsMaterial({ color: 0x4b98ff, size: 0.035, transparent: true, opacity: 0.55 });
      const particles = new THREE.Points(pGeo, pMat);

      scene.add(halo, group, particles);

      const resize = () => {
        if (!host) return;
        const w = Math.max(1, host.clientWidth);
        const h = Math.max(1, host.clientHeight);
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      };
      resize();
      const ro = new ResizeObserver(resize);
      ro.observe(host);

      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      let raf = 0;
      const start = performance.now();
      const render = () => {
        const t = (performance.now() - start) / 1000;
        group.rotation.y = reduceMotion ? -0.35 : -0.35 + t * 0.42;
        group.position.y = reduceMotion ? 0 : Math.sin(t * 1.15) * 0.055;
        particles.rotation.z = reduceMotion ? 0 : t * 0.03;
        renderer.render(scene, camera);
      };
      render();
      setReady(true);

      const loop = () => {
        if (!reduceMotion && !document.hidden) render();
        raf = requestAnimationFrame(loop);
      };
      if (!reduceMotion) raf = requestAnimationFrame(loop);

      cleanupFn = () => {
        cancelAnimationFrame(raf);
        ro.disconnect();
        bodyGeo.dispose(); faceGeo.dispose(); rimGeo1.dispose(); pGeo.dispose();
        edgeMat.dispose(); bodyMat.dispose(); ringMat.dispose(); faceMatFront.dispose(); backMat.dispose(); pMat.dispose();
        logoTex.dispose(); backTex.dispose(); haloTex.dispose(); halo.material.dispose();
        renderer.dispose();
        renderer.domElement.remove();
      };
    })().catch(() => { if (!cancelled) setFailed(true); });

    return () => {
      cancelled = true;
      cleanupFn?.();
    };
  }, []);

  return (
    <div className={`relative flex items-center justify-center ${className}`} aria-hidden="true">
      <div
        className={`pointer-events-none absolute h-[62%] w-[62%] rounded-full bg-[#1E7BFF]/20 blur-3xl transition-opacity duration-500 ${ready && !failed ? "opacity-60" : "opacity-100"}`}
      />
      {(!ready || failed) && (
        <div className="absolute inset-0 flex items-center justify-center" style={{ perspective: "1000px" }}>
          <div className="coin-3d relative h-[68%] aspect-square rounded-full shadow-[0_0_80px_rgba(30,123,255,0.4)]" style={{ transformStyle: "preserve-3d" }}>
            <div className="absolute inset-0 rounded-full bg-gradient-to-r from-[#0a4fb5] via-[#58a5ff] to-[#0a4fb5]" style={{ transform: "translateZ(0px)" }} />
            <img src="/brand/bzcoyn-logo-transparent.svg" alt="" className="absolute inset-0 h-full w-full rounded-full" style={{ transform: "translateZ(7px)" }} />
            <div className="absolute inset-0 flex items-center justify-center rounded-full bg-[#0a101b] border-[10px] border-[#1E7BFF]" style={{ transform: "rotateY(180deg) translateZ(7px)" }}>
              <span className="font-display text-7xl font-bold text-[#1E7BFF]">Z</span>
            </div>
          </div>
        </div>
      )}
      <div ref={hostRef} className={`relative z-10 h-full w-full transition-opacity duration-500 ${ready && !failed ? "opacity-100" : "opacity-0"}`} />
    </div>
  );
}

function logoCanvasFallback(THREE: typeof import("three")) {
  const tex = new THREE.CanvasTexture(drawBackFace());
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function drawBackFace(): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = c.height = 1024;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#0a101b";
  ctx.beginPath(); ctx.arc(512, 512, 512, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = "#1E7BFF"; ctx.lineWidth = 18;
  ctx.beginPath(); ctx.arc(512, 512, 468, 0, Math.PI * 2); ctx.stroke();
  ctx.fillStyle = "#1E7BFF";
  const s = 1.05, ox = -32, oy = -20;
  ctx.beginPath();
  ctx.moveTo(340 * s + ox, 250 * s + oy);
  ctx.lineTo(684 * s + ox, 250 * s + oy);
  ctx.lineTo(684 * s + ox, 318 * s + oy);
  ctx.lineTo(468 * s + ox, 412 * s + oy);
  ctx.lineTo(684 * s + ox, 412 * s + oy);
  ctx.lineTo(684 * s + ox, 482 * s + oy);
  ctx.lineTo(340 * s + ox, 482 * s + oy);
  ctx.lineTo(340 * s + ox, 414 * s + oy);
  ctx.lineTo(556 * s + ox, 320 * s + oy);
  ctx.lineTo(340 * s + ox, 320 * s + oy);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.font = "600 44px sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("BZCOYN", 512, 830);
  return c;
}
