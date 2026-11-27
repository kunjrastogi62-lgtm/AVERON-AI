import { useEffect, useRef } from "react";

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  alpha: number;
  phase: number;
  hue: string;
}

export function AnimatedBackground({ subtle = false }: { subtle?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    let reducedMotion = mediaQuery.matches;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();

    const particleCount = subtle
      ? Math.min(28, Math.max(16, Math.floor(width / 58)))
      : Math.min(62, Math.max(28, Math.floor(width / 26)));

    const hues = ["56, 189, 248", "96, 165, 250", "129, 140, 248"];
    const particles: Particle[] = Array.from({ length: particleCount }, (_, i) => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.24 + 0.06,
      vy: (Math.random() - 0.5) * 0.18 - 0.04,
      radius: Math.random() * 1.55 + 0.65,
      alpha: Math.random() * 0.38 + 0.14,
      phase: Math.random() * Math.PI * 2,
      hue: hues[i % hues.length],
    }));

    let rafId = 0;
    let tick = 0;

    const drawFrame = () => {
      ctx.clearRect(0, 0, width, height);
      tick += 0.008;

      for (const p of particles) {
        if (!reducedMotion) {
          p.x += p.vx + Math.sin(tick + p.phase) * 0.14;
          p.y += p.vy + Math.cos(tick * 0.85 + p.phase) * 0.1;

          if (p.x < -12) p.x = width + 12;
          if (p.x > width + 12) p.x = -12;
          if (p.y < -12) p.y = height + 12;
          if (p.y > height + 12) p.y = -12;
        }

        const pulse = reducedMotion
          ? p.alpha
          : p.alpha * (0.72 + 0.28 * Math.sin(tick * 1.6 + p.phase));

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${p.hue}, ${pulse.toFixed(3)})`;
        ctx.fill();
      }
    };

    const loop = () => {
      if (!document.hidden && !reducedMotion) {
        drawFrame();
        rafId = window.requestAnimationFrame(loop);
      }
    };

    drawFrame();
    if (!reducedMotion) {
      rafId = window.requestAnimationFrame(loop);
    }

    const onVisibilityChange = () => {
      window.cancelAnimationFrame(rafId);
      if (!document.hidden && !reducedMotion) {
        rafId = window.requestAnimationFrame(loop);
      }
    };

    const onMotionChange = (e: MediaQueryListEvent) => {
      reducedMotion = e.matches;
      window.cancelAnimationFrame(rafId);
      drawFrame();
      if (!reducedMotion) {
        rafId = window.requestAnimationFrame(loop);
      }
    };

    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", onVisibilityChange);
    mediaQuery.addEventListener("change", onMotionChange);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      mediaQuery.removeEventListener("change", onMotionChange);
    };
  }, [subtle]);

  const opacityScale = subtle ? "opacity-45" : "opacity-100";

  return (
    <div
      className={`pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#05070B] ${opacityScale}`}
      aria-hidden="true"
    >
      {/* Base midnight-navy atmospheric gradient */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(120% 90% at 50% 18%, rgba(17, 36, 82, 0.56) 0%, rgba(10, 17, 34, 0.72) 48%, #05070B 100%)",
        }}
      />

      {/* Slowly flowing abstract light wave A (midnight navy & cobalt) */}
      <div
        className="averon-wave-a absolute -top-[22%] -left-[18%] h-[78vh] w-[82vw] rounded-full blur-[110px]"
        style={{
          background:
            "radial-gradient(circle at 42% 45%, rgba(37, 99, 235, 0.28) 0%, rgba(29, 78, 216, 0.14) 42%, rgba(10, 17, 34, 0) 74%)",
        }}
      />

      {/* Slowly flowing abstract light wave B (deep indigo & restrained cyan) */}
      <div
        className="averon-wave-b absolute -right-[18%] -bottom-[24%] h-[80vh] w-[82vw] rounded-full blur-[120px]"
        style={{
          background:
            "radial-gradient(circle at 58% 55%, rgba(79, 70, 229, 0.24) 0%, rgba(56, 189, 248, 0.11) 44%, rgba(6, 8, 13, 0) 75%)",
        }}
      />

      {/* Organic diagonal light ribbon */}
      <div
        className="averon-wave-ribbon absolute top-[22%] left-[-12%] h-[42vh] w-[124vw] blur-[88px]"
        style={{
          background:
            "linear-gradient(105deg, rgba(15, 23, 42, 0) 0%, rgba(37, 99, 235, 0.16) 32%, rgba(56, 189, 248, 0.13) 54%, rgba(79, 70, 229, 0.14) 74%, rgba(6, 8, 13, 0) 100%)",
        }}
      />

      {/* Subtle moving blue/cyan particle field */}
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />

      {/* Crisp vignette for legibility and depth */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "radial-gradient(circle at 50% 50%, transparent 45%, rgba(4, 6, 10, 0.72) 100%)",
        }}
      />
    </div>
  );
}
