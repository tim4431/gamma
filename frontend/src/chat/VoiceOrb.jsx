import React, { useEffect, useRef } from "react";

// A small cloud field inside a fixed circle. Sample continuous noise at
// three scales so the edge curls as it drifts, without spinning the icon.
const size = 80;
const grain = new Float32Array(64 * 64);
let seed = 27;
for (let i = 0; i < grain.length; i++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  grain[i] = seed / 4294967296 - 0.5;
}
const smooth = (x) => x * x * (3 - 2 * x);
function noise(x, y) {
  const i = Math.floor(x), j = Math.floor(y);
  const u = smooth(x - i), v = smooth(y - j);
  const a = (j & 63) * 64, b = ((j + 1) & 63) * 64;
  const l = i & 63, r = (i + 1) & 63;
  return (grain[a + l] * (1 - u) + grain[a + r] * u) * (1 - v)
    + (grain[b + l] * (1 - u) + grain[b + r] * u) * v;
}

// The pale sky, sunlit edge, then increasingly deep water.
const stops = [[220, 247, 255], [223, 248, 255], [250, 253, 242], [160, 230, 255],
  [92, 194, 255], [46, 157, 255], [19, 122, 255], [37, 98, 248]];
function draw(ctx, pixels, time, volume) {
  const drift = time * 0.34;
  const data = pixels.data;
  for (let x = 0; x < size; x++) {
    const u = x / size;
    const height = 0.52 + 0.16 * Math.sin(u * 4.7 + time - 1.8)
      + 0.05 * Math.sin(u * 8 - time * 1.7 + 1) - volume * 0.18;
    for (let y = 0; y < size; y++) {
      const v = y / size;
      const curl = noise(3 * u + drift, 2 * v - drift);
      const cloud = noise(8 * u + curl * 1.7 - drift, v * 6 + drift * 1.6);
      const mist = noise(24 * u + cloud * 3 + drift, 19 * v + drift * 2.1);
      const depth = v - height + curl * 0.28 + cloud * 0.14 + mist * 0.045;
      const shade = Math.min(6.99, Math.max(0, 2 + depth * (10 + 5 * u) + (v - 0.6) * 0.9));
      const i = Math.floor(shade), blend = shade - i;
      const p = (y * size + x) * 4;
      for (let k = 0; k < 3; k++) data[p + k] = stops[i][k] * (1 - blend) + stops[i + 1][k] * blend;
      data[p + 3] = 255;
    }
  }
  ctx.putImageData(pixels, 0, 0);
}

export default function VoiceOrb({ still, level, floating = false }) {
  const canvas = useRef(null);
  const time = useRef(0);
  useEffect(() => {
    const ctx = canvas.current.getContext("2d");
    if (!ctx) return;
    const pixels = ctx.createImageData(size, size);
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame, last, volume = 0;
    function tick(now) {
      frame = requestAnimationFrame(tick);
      const ms = Math.min(80, now - last);
      if (ms < 1000 / 30) return;
      last = now;
      const target = level();
      // Follow syllables quickly, then let the surface settle more slowly.
      volume += (target - volume) * (target > volume ? 0.5 : 0.16);
      if (floating) ctx.canvas.style.setProperty("--voice-level", volume.toFixed(2));
      time.current += ms * (0.00036 + 0.0018 * volume);
      draw(ctx, pixels, time.current, volume);
    }
    function update() {
      cancelAnimationFrame(frame);
      if (floating) ctx.canvas.style.removeProperty("--voice-level");
      volume = 0;
      draw(ctx, pixels, time.current, 0);
      if (still || motion.matches) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    }
    update();
    motion.addEventListener("change", update);
    return () => {
      motion.removeEventListener("change", update);
      cancelAnimationFrame(frame);
    };
  }, [level, still, floating]);
  return <canvas className="chatVoiceOrb" width={size} height={size} ref={canvas} aria-hidden="true" />;
}
