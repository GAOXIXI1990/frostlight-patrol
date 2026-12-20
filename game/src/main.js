// Frostlight Patrol — canvas renderer, input and screens.
// Logic lives in logic.js; this file only draws it and feeds it input.
import {
  newGame, startFlight, step, dropCrate, activeZone, predictImpact,
  terrainHeight, lakeCenter, lakeHalfWidth, headingDeg, bearingDeg,
  WORLD, clamp,
} from './logic.js';
import { SoundBank } from './audio.js';

const W = 1280, H = 720;
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const sound = new SoundBank();

const params = new URLSearchParams(location.search);
const shotMode = params.get('shot');
const seed = Number(params.get('seed') ?? 1) || 1;

let game = newGame(seed);
let paused = false;
let clock = 0; // render clock for aurora / strobes (frozen in shot mode)
let popups = []; // floating score labels {x, z, text, born, colour}
let puffs = []; // exhaust particles in screen space
let best = 0;
try { best = Number(localStorage.getItem('frostlight-best') ?? 0) || 0; } catch { /* file:// */ }

const keys = new Set();
const mouse = { x: W / 2, y: H / 2, seen: false };

const stars = Array.from({ length: 240 }, (_, i) => ({
  x: ((i * 2654435761) % 10000) / 10000,
  y: ((i * 40503 + 12345) % 10000) / 10000 * 0.62,
  r: 0.6 + ((i * 97) % 10) / 7,
  tw: (i % 17) / 17 * Math.PI * 2,
}));

// ---- camera -------------------------------------------------------------
// Chase camera behind and above the aircraft. World points project
// through a heading/pitch basis; the whole frame rolls against the bank
// so the horizon tilts as it should.
function camera() {
  const p = game.plane;
  const fx = Math.sin(p.heading), fz = Math.cos(p.heading);
  const pitch = p.pitch * 0.45 + 0.012;
  const fwd = { x: fx * Math.cos(pitch), y: Math.sin(pitch), z: fz * Math.cos(pitch) };
  const right = { x: fz, y: 0, z: -fx };
  const up = {
    x: fwd.y * right.z - fwd.z * right.y,
    y: fwd.z * right.x - fwd.x * right.z,
    z: fwd.x * right.y - fwd.y * right.x,
  };
  return {
    pos: { x: p.x - fx * 48, y: p.y + 16, z: p.z - fz * 48 },
    fwd, right, up, fx, fz,
    focal: H * 1.02,
    roll: -p.bank * 0.5,
  };
}

function project(cam, x, y, z) {
  const rx = x - cam.pos.x, ry = y - cam.pos.y, rz = z - cam.pos.z;
  const cz = rx * cam.fwd.x + ry * cam.fwd.y + rz * cam.fwd.z;
  if (cz < 3) return null;
  const cx = rx * cam.right.x + ry * cam.right.y + rz * cam.right.z;
  const cy = rx * cam.up.x + ry * cam.up.y + rz * cam.up.z;
  let sx = cx / cz * cam.focal;
  let sy = -cy / cz * cam.focal;
  const cos = Math.cos(cam.roll), sin = Math.sin(cam.roll);
  const rx2 = sx * cos - sy * sin, ry2 = sx * sin + sy * cos;
  return { x: W / 2 + rx2, y: H / 2 + ry2, depth: cz, scale: cam.focal / cz };
}

function poly(points, fill) {
  ctx.beginPath();
  points.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

// ---- sky ----------------------------------------------------------------
function drawSky(cam) {
  const horizonY = H * 0.52 + game.plane.pitch * 130;
  const grad = ctx.createLinearGradient(0, 0, 0, horizonY + 90);
  grad.addColorStop(0, '#050b1e');
  grad.addColorStop(0.45, '#0a1c38');
  grad.addColorStop(0.8, '#14365a');
  grad.addColorStop(1, '#1d4a66');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Stars, drifting slowly against heading.
  const drift = -game.plane.heading * 90;
  for (const s of stars) {
    const x = ((s.x * (W + 240) + drift) % (W + 240) + W + 240) % (W + 240) - 120;
    const a = 0.35 + 0.65 * Math.abs(Math.sin(clock * 0.7 + s.tw));
    ctx.fillStyle = `rgba(220,235,255,${(a * 0.85).toFixed(3)})`;
    ctx.beginPath();
    ctx.arc(x, s.y * H, s.r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Moon with a cold halo.
  const moonX = W * 0.82 - Math.sin(game.plane.heading) * 60;
  const moonY = H * 0.14;
  const halo = ctx.createRadialGradient(moonX, moonY, 8, moonX, moonY, 120);
  halo.addColorStop(0, 'rgba(210,230,255,0.5)');
  halo.addColorStop(1, 'rgba(210,230,255,0)');
  ctx.fillStyle = halo;
  ctx.fillRect(moonX - 120, moonY - 120, 240, 240);
  ctx.fillStyle = '#e8f1fc';
  ctx.beginPath(); ctx.arc(moonX, moonY, 21, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(170,190,215,0.55)';
  ctx.beginPath(); ctx.arc(moonX - 7, moonY - 4, 4.5, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(moonX + 8, moonY + 7, 3.2, 0, Math.PI * 2); ctx.fill();

  drawAurora(horizonY);
  drawFarPeaks(horizonY, '#0d2440', 52, 0.9);
  drawFarPeaks(horizonY, '#122f4f', 34, 1.7);
}

function drawAurora(horizonY) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const bands = [
    { base: 0.10, amp: 46, hue: '64,255,170', alpha: 0.30, speed: 0.11, len: 210 },
    { base: 0.16, amp: 60, hue: '52,220,220', alpha: 0.22, speed: 0.07, len: 260 },
    { base: 0.07, amp: 34, hue: '150,110,255', alpha: 0.16, speed: 0.05, len: 170 },
  ];
  for (const b of bands) {
    for (let x = -40; x <= W + 40; x += 10) {
      const wave = Math.sin(x * 0.004 + clock * b.speed * 6) * b.amp
        + Math.sin(x * 0.011 - clock * b.speed * 4) * b.amp * 0.4;
      const top = H * b.base + wave;
      const flicker = 0.82 + 0.18 * Math.sin(x * 0.013 + clock * 1.7 + b.base * 40);
      const g = ctx.createLinearGradient(0, top, 0, top + b.len);
      g.addColorStop(0, `rgba(${b.hue},${(b.alpha * flicker).toFixed(3)})`);
      g.addColorStop(0.55, `rgba(${b.hue},${(b.alpha * 0.4 * flicker).toFixed(3)})`);
      g.addColorStop(1, `rgba(${b.hue},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(x, top, 11, Math.min(b.len, horizonY - top + 40));
    }
  }
  ctx.restore();
}

function drawFarPeaks(horizonY, colour, height, freq) {
  ctx.beginPath();
  ctx.moveTo(-20, horizonY + 30);
  for (let x = -20; x <= W + 20; x += 26) {
    const n = Math.sin((x + game.plane.heading * 260 * freq) * 0.006 * freq)
      + 0.55 * Math.sin((x + game.plane.heading * 260 * freq) * 0.017 * freq + 2)
      + 0.3 * Math.sin((x + game.plane.heading * 260 * freq) * 0.043 * freq + 5);
    ctx.lineTo(x, horizonY - Math.max(0, n) * height);
  }
  ctx.lineTo(W + 20, horizonY + 30);
  ctx.closePath();
  ctx.fillStyle = colour;
  ctx.fill();
}

// ---- terrain ------------------------------------------------------------
const FOG = [32, 66, 98];
function fogged(rgb, dist) {
  const f = 1 - Math.exp(-dist / 3100);
  return `rgb(${rgb.map((c, i) => Math.round(c + (FOG[i] - c) * f)).join(',')})`;
}

function cellHash(x, z) {
  const n = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return n - Math.floor(n);
}

function groundColour(x, z, h, slope) {
  if (h <= 0.01) {
    // Frozen lake: pale ice with pressure-crack variation.
    const crack = cellHash(Math.floor(x / 270), Math.floor(z / 270));
    const base = crack > 0.82 ? [172, 210, 234] : [158, 202, 228];
    return base;
  }
  const snow = [210, 228, 246];
  const forest = [30, 76, 68];
  const rock = [86, 100, 122];
  let rgb;
  const forestMask = 0.5 + 0.5 * Math.sin(x * 0.0042 + Math.sin(z * 0.0031) * 2.2)
    * Math.sin(z * 0.0037 + Math.sin(x * 0.0026) * 2.0);
  if (slope > 1.05) rgb = rock;
  else if (h < 175 && slope < 0.75 && forestMask > 0.38) {
    const t = clamp((h - 6) / 70, 0, 1) * 0.5 + clamp((forestMask - 0.38) * 1.4, 0, 0.5);
    rgb = forest.map((c, i) => c + (snow[i] - c) * clamp(t, 0, 1));
  } else rgb = snow;
  const shade = clamp(1.04 - slope * 0.3, 0.72, 1.06);
  return rgb.map((c) => Math.min(255, c * shade));
}

function drawTerrain(cam) {
  const rows = 50, cols = 64;
  const grid = [];
  for (let r = 0; r <= rows; r++) {
    const d = 24 * Math.pow(1.125, r); // 24 m .. ~5.4 km
    const half = d * 1.25 + 60;
    const row = [];
    for (let c = 0; c <= cols; c++) {
      const lat = (c / cols * 2 - 1) * half;
      const wx = cam.pos.x + cam.fx * d + cam.fz * lat;
      const wz = cam.pos.z + cam.fz * d - cam.fx * lat;
      const h = terrainHeight(wx, wz);
      row.push({ wx, wz, h, pt: project(cam, wx, h, wz), d });
    }
    grid.push(row);
  }
  for (let r = rows - 1; r >= 0; r--) {
    for (let c = 0; c < cols; c++) {
      const a = grid[r][c], b = grid[r][c + 1];
      const d2 = grid[r + 1][c + 1], e = grid[r + 1][c];
      if (!a.pt || !b.pt || !d2.pt || !e.pt) continue;
      const hMid = (a.h + b.h + d2.h + e.h) / 4;
      const slope = Math.abs(b.h - a.h) / 60 + Math.abs(e.h - a.h) / 60;
      const rgb = groundColour((a.wx + d2.wx) / 2, (a.wz + d2.wz) / 2, hMid, slope);
      poly([a.pt, b.pt, d2.pt, e.pt], fogged(rgb, a.d));
    }
  }
  drawTrees(cam);
}

function drawTrees(cam) {
  const p = game.plane;
  const cell = 70, range = 1500;
  const trees = [];
  const cx0 = Math.floor((p.x - range) / cell), cx1 = Math.floor((p.x + range) / cell);
  const cz0 = Math.floor((p.z - range) / cell), cz1 = Math.floor((p.z + range) / cell);
  for (let cx = cx0; cx <= cx1; cx++) {
    for (let cz = cz0; cz <= cz1; cz++) {
      const hsh = cellHash(cx * 3.1, cz * 7.7);
      if (hsh < 0.3) continue;
      const wx = cx * cell + hsh * 70, wz = cz * cell + cellHash(cx, cz) * 70;
      const h = terrainHeight(wx, wz);
      if (h < 4 || h > 170) continue;
      const dist = Math.hypot(wx - p.x, wz - p.z);
      if (dist > range) continue;
      trees.push({ wx, wz, h, dist, s: 16 + hsh * 15 });
    }
  }
  trees.sort((a, b) => b.dist - a.dist);
  for (const t of trees.slice(0, 380)) {
    const base = project(cam, t.wx, t.h, t.wz);
    const tip = project(cam, t.wx, t.h + t.s, t.wz);
    if (!base || !tip) continue;
    const wdt = Math.max(1.2, t.s * 0.34 * base.scale);
    const alpha = clamp(1.15 - t.dist / range, 0.15, 1);
    ctx.fillStyle = `rgba(16,48,46,${alpha.toFixed(2)})`;
    ctx.beginPath();
    ctx.moveTo(base.x - wdt, base.y);
    ctx.lineTo(tip.x, tip.y);
    ctx.lineTo(base.x + wdt, base.y);
    ctx.closePath();
    ctx.fill();
    // Snowy shoulder line.
    ctx.fillStyle = `rgba(205,226,244,${(alpha * 0.45).toFixed(2)})`;
    ctx.beginPath();
    ctx.moveTo(base.x - wdt * 0.55, base.y - (base.y - tip.y) * 0.45);
    ctx.lineTo(tip.x, tip.y);
    ctx.lineTo(base.x + wdt * 0.55, base.y - (base.y - tip.y) * 0.45);
    ctx.closePath();
    ctx.fill();
  }
}

// ---- runway, zones, crates ----------------------------------------------
function groundRing(cam, x, z, radius, y = 1.2) {
  const pts = [];
  for (let i = 0; i <= 40; i++) {
    const a = i / 40 * Math.PI * 2;
    const pt = project(cam, x + Math.sin(a) * radius, y, z + Math.cos(a) * radius);
    if (pt) pts.push(pt);
  }
  return pts;
}

function strokeRing(pts, colour, width) {
  if (pts.length < 3) return;
  ctx.beginPath();
  pts.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
  ctx.closePath();
  ctx.strokeStyle = colour;
  ctx.lineWidth = width;
  ctx.stroke();
}

function drawRunway(cam) {
  const p = game.plane;
  if (Math.hypot(p.x - lakeCenter(150), p.z - 150) > 6500) return;
  const { z0, z1, halfWidth } = WORLD.runway;
  const segs = 14;
  for (let i = 0; i < segs; i++) {
    const za = z0 + (z1 - z0) * i / segs;
    const zb = z0 + (z1 - z0) * (i + 1) / segs;
    const corners = [
      project(cam, lakeCenter(za) - halfWidth, 0.6, za),
      project(cam, lakeCenter(za) + halfWidth, 0.6, za),
      project(cam, lakeCenter(zb) + halfWidth, 0.6, zb),
      project(cam, lakeCenter(zb) - halfWidth, 0.6, zb),
    ];
    if (corners.every(Boolean)) poly(corners, 'rgba(38,62,88,0.92)');
  }
  // Edge lights and centreline dashes.
  for (let z = z0; z <= z1; z += 100) {
    for (const side of [-1, 1]) {
      const pt = project(cam, lakeCenter(z) + side * (halfWidth + 7), 2.5, z);
      if (!pt) continue;
      const r = clamp(3.2 * pt.scale, 1.4, 7);
      const glow = ctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, r * 3.4);
      glow.addColorStop(0, 'rgba(255,190,90,0.95)');
      glow.addColorStop(1, 'rgba(255,190,90,0)');
      ctx.fillStyle = glow;
      ctx.beginPath(); ctx.arc(pt.x, pt.y, r * 3.4, 0, Math.PI * 2); ctx.fill();
    }
    const dash = project(cam, lakeCenter(z + 30), 0.8, z + 30);
    const dash2 = project(cam, lakeCenter(z + 62), 0.8, z + 62);
    if (dash && dash2) {
      ctx.strokeStyle = 'rgba(230,242,252,0.85)';
      ctx.lineWidth = clamp(2.6 * dash.scale, 1, 6);
      ctx.beginPath(); ctx.moveTo(dash.x, dash.y); ctx.lineTo(dash2.x, dash2.y); ctx.stroke();
    }
  }
  const label = project(cam, lakeCenter(z0 - 60), 6, z0 - 60);
  if (label && label.depth < 3200) {
    ctx.fillStyle = 'rgba(255,205,120,0.95)';
    ctx.font = `700 ${clamp(15 * label.scale, 11, 26)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText('HOME ICE STRIP', label.x, label.y);
  }
}

function drawCabin(cam, x, z, s, seedN) {
  const base = project(cam, x, 0, z);
  const top = project(cam, x, 9 * s, z);
  if (!base || !top) return;
  const wdt = 15 * s * base.scale, hgt = base.y - top.y;
  if (wdt < 2) return;
  ctx.fillStyle = '#2c2118';
  ctx.fillRect(base.x - wdt / 2, base.y - hgt, wdt, hgt);
  ctx.fillStyle = '#e6eef8';
  ctx.beginPath();
  ctx.moveTo(base.x - wdt * 0.62, base.y - hgt);
  ctx.lineTo(base.x, base.y - hgt * 1.55);
  ctx.lineTo(base.x + wdt * 0.62, base.y - hgt);
  ctx.closePath(); ctx.fill();
  // Lit windows: the camp is awake and waiting.
  ctx.fillStyle = 'rgba(255,196,96,0.98)';
  const wins = 2 + (seedN % 2);
  for (let i = 0; i < wins; i++) {
    const wx = base.x - wdt * 0.3 + i * wdt * 0.3;
    ctx.fillRect(wx, base.y - hgt * 0.62, Math.max(1.6, wdt * 0.13), Math.max(1.6, hgt * 0.3));
  }
}

function drawZones(cam) {
  const p = game.plane;
  for (const zone of game.zones) {
    const dist = Math.hypot(zone.x - p.x, zone.z - p.z);
    if (dist > 5200) continue;
    const isActive = zone === activeZone(game) && game.phase === 'flying';
    // Camp cabins beside the circle.
    drawCabin(cam, zone.x - 128, zone.z + 40, 1, zone.id);
    drawCabin(cam, zone.x - 104, zone.z - 52, 0.8, zone.id + 3);
    drawCabin(cam, zone.x + 122, zone.z - 30, 0.9, zone.id + 5);

    const ring = groundRing(cam, zone.x, zone.z, WORLD.zoneRadius);
    const inner = groundRing(cam, zone.x, zone.z, WORLD.bullseyeRadius);
    if (zone.done) {
      strokeRing(ring, 'rgba(96,230,160,0.55)', 3);
      strokeRing(inner, 'rgba(96,230,160,0.4)', 2);
    } else if (isActive) {
      const pulse = 0.72 + 0.28 * Math.sin(clock * 3.4);
      if (ring.length > 2) {
        ctx.beginPath();
        ring.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.x, pt.y) : ctx.lineTo(pt.x, pt.y)));
        ctx.closePath();
        ctx.fillStyle = `rgba(255,166,60,${(0.13 * pulse).toFixed(3)})`;
        ctx.fill();
      }
      strokeRing(ring, `rgba(255,178,72,${pulse.toFixed(3)})`, 5);
      strokeRing(inner, 'rgba(255,226,150,0.95)', 3.5);
      // Beacon pillar so the circle reads from kilometres out.
      const foot = project(cam, zone.x, 0, zone.z);
      const head = project(cam, zone.x, 260, zone.z);
      if (foot && head) {
        const wdt = clamp(26 * foot.scale, 3, 90);
        const g = ctx.createLinearGradient(0, head.y, 0, foot.y);
        g.addColorStop(0, 'rgba(255,190,90,0)');
        g.addColorStop(1, `rgba(255,190,90,${(0.34 * pulse).toFixed(3)})`);
        ctx.fillStyle = g;
        ctx.fillRect(foot.x - wdt / 2, head.y, wdt, foot.y - head.y);
        // Chevron + label floating above the ring.
        const ringTop = ring.length ? Math.min(...ring.map((pt) => pt.y)) : foot.y - 60;
        const labelY = Math.min(ringTop - 34, foot.y - 70, H - 205);
        const bob = Math.sin(clock * 2.6) * 5;
        ctx.fillStyle = '#ffbe5a';
        ctx.beginPath();
        ctx.moveTo(foot.x - 13, labelY + 16 + bob);
        ctx.lineTo(foot.x + 13, labelY + 16 + bob);
        ctx.lineTo(foot.x, labelY + 36 + bob);
        ctx.closePath(); ctx.fill();
        ctx.font = '700 17px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(6,16,30,0.72)';
        const label = `${zone.name} · ${Math.round(dist)} m`;
        const tw = ctx.measureText(label).width;
        ctx.fillRect(foot.x - tw / 2 - 9, labelY - 26 + bob, tw + 18, 27);
        ctx.fillStyle = '#ffd9a0';
        ctx.fillText(label, foot.x, labelY - 7 + bob);
      }
    } else {
      strokeRing(ring, 'rgba(150,190,225,0.4)', 2.5);
    }
  }
}

function drawCrates(cam) {
  for (const c of game.crates) {
    const pt = project(cam, c.x, c.y, c.z);
    if (!pt) continue;
    const s = clamp(7 * pt.scale, 2, 30);
    const ground = terrainHeight(c.x, c.z);
    const chuteOpen = !c.landed && (c.y - ground < 75 || c.age > 7);
    if (chuteOpen) {
      const canopyY = pt.y - s * 2.1;
      ctx.strokeStyle = 'rgba(235,242,250,0.85)';
      ctx.lineWidth = 1.4;
      for (const dx of [-1, -0.4, 0.4, 1]) {
        ctx.beginPath();
        ctx.moveTo(pt.x + dx * s * 1.15, canopyY + s * 0.35);
        ctx.lineTo(pt.x, pt.y - s * 0.4);
        ctx.stroke();
      }
      ctx.fillStyle = '#ff7a45';
      ctx.beginPath();
      ctx.arc(pt.x, canopyY + s * 0.4, s * 1.25, Math.PI, 0);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#ffd9a0';
      ctx.beginPath();
      ctx.arc(pt.x, canopyY + s * 0.4, s * 0.55, Math.PI, 0);
      ctx.closePath(); ctx.fill();
    }
    ctx.fillStyle = c.landed ? '#7a5a34' : '#9a713f';
    ctx.fillRect(pt.x - s / 2, pt.y - s / 2, s, s);
    ctx.strokeStyle = 'rgba(40,26,12,0.8)';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(pt.x - s / 2, pt.y - s / 2, s, s);
    ctx.beginPath();
    ctx.moveTo(pt.x - s / 2, pt.y); ctx.lineTo(pt.x + s / 2, pt.y);
    ctx.stroke();
    if (c.landed) {
      // Marker light so landed crates stay visible in the snow.
      const blink = 0.4 + 0.6 * Math.abs(Math.sin(clock * 2.4 + c.x));
      ctx.fillStyle = `rgba(120,255,170,${blink.toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y - s * 0.85, Math.max(1.8, s * 0.16), 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawReticle(cam) {
  if (game.phase !== 'flying' || game.cratesLeft <= 0 || game.landed) return;
  const impact = predictImpact(game);
  const pt = project(cam, impact.x, terrainHeight(impact.x, impact.z) + 1.5, impact.z);
  if (!pt || pt.depth > 2600) return;
  const zone = activeZone(game);
  let colour = 'rgba(255,205,120,0.95)';
  if (zone) {
    const d = Math.hypot(impact.x - zone.x, impact.z - zone.z);
    colour = d <= WORLD.bullseyeRadius ? 'rgba(110,255,170,1)'
      : d <= WORLD.nearRadius ? 'rgba(190,255,140,0.95)'
      : 'rgba(255,150,90,0.9)';
  }
  const r = clamp(15 * pt.scale, 9, 34);
  ctx.strokeStyle = colour;
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.arc(pt.x, pt.y, r, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(pt.x - r * 1.5, pt.y); ctx.lineTo(pt.x - r * 0.5, pt.y);
  ctx.moveTo(pt.x + r * 0.5, pt.y); ctx.lineTo(pt.x + r * 1.5, pt.y);
  ctx.moveTo(pt.x, pt.y - r * 1.5); ctx.lineTo(pt.x, pt.y - r * 0.5);
  ctx.moveTo(pt.x, pt.y + r * 0.5); ctx.lineTo(pt.x, pt.y + r * 1.5);
  ctx.stroke();
}

// ---- the aircraft ---------------------------------------------------------
function drawPlane(cam) {
  const p = game.plane;
  // Searchlight cone onto the ice ahead.
  const aheadX = p.x + Math.sin(p.heading) * 300;
  const aheadZ = p.z + Math.cos(p.heading) * 300;
  const spot = project(cam, aheadX, terrainHeight(aheadX, aheadZ) + 1, aheadZ);
  const cx = W / 2, cy = H * 0.60 - p.pitch * 60;
  if (spot && game.phase !== 'crashed') {
    const g = ctx.createLinearGradient(cx, cy, spot.x, spot.y);
    g.addColorStop(0, 'rgba(255,240,200,0.20)');
    g.addColorStop(1, 'rgba(255,240,200,0.02)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(cx - 14, cy + 16);
    ctx.lineTo(spot.x - 66, spot.y);
    ctx.lineTo(spot.x + 66, spot.y);
    ctx.lineTo(cx + 14, cy + 16);
    ctx.closePath(); ctx.fill();
    const pool = ctx.createRadialGradient(spot.x, spot.y, 2, spot.x, spot.y, 78);
    pool.addColorStop(0, 'rgba(255,242,205,0.30)');
    pool.addColorStop(1, 'rgba(255,242,205,0)');
    ctx.fillStyle = pool;
    ctx.beginPath();
    ctx.ellipse(spot.x, spot.y, 84, 24, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Exhaust puffs drifting past the camera.
  if (game.phase === 'flying' && !shotMode) {
    puffs.push({ x: cx + (Math.random() - 0.5) * 26, y: cy + 30, r: 4, a: 0.32 });
  }
  puffs = puffs.filter((pf) => pf.a > 0.02);
  for (const pf of puffs) {
    pf.y += 2.6; pf.r += 0.9; pf.a *= 0.94;
    ctx.fillStyle = `rgba(200,218,236,${pf.a.toFixed(3)})`;
    ctx.beginPath(); ctx.arc(pf.x, pf.y, pf.r, 0, Math.PI * 2); ctx.fill();
  }

  ctx.save();
  ctx.translate(cx, cy + Math.sin(clock * 2.1) * 2.2);
  ctx.rotate(p.bank * 0.82);
  const s = 1.0;
  // Wingtip vapour in a hard turn.
  if (Math.abs(p.bank) > 0.45 && game.phase === 'flying') {
    ctx.strokeStyle = 'rgba(220,238,252,0.5)';
    ctx.lineWidth = 5;
    for (const side of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(side * 196 * s, -34 * s);
      ctx.quadraticCurveTo(side * 230 * s, 26 * s, side * 205 * s, 96 * s);
      ctx.stroke();
    }
  }
  // Main wing (high-wing bush plane) with orange tips.
  const wingGrad = ctx.createLinearGradient(-200, 0, 200, 0);
  wingGrad.addColorStop(0, '#e8641e');
  wingGrad.addColorStop(0.16, '#f4f7fa');
  wingGrad.addColorStop(0.5, '#dfe9f2');
  wingGrad.addColorStop(0.84, '#f4f7fa');
  wingGrad.addColorStop(1, '#e8641e');
  ctx.fillStyle = wingGrad;
  ctx.beginPath();
  ctx.moveTo(-202 * s, -26 * s);
  ctx.lineTo(-58 * s, -44 * s);
  ctx.lineTo(58 * s, -44 * s);
  ctx.lineTo(202 * s, -26 * s);
  ctx.lineTo(196 * s, -8 * s);
  ctx.lineTo(56 * s, -22 * s);
  ctx.lineTo(-56 * s, -22 * s);
  ctx.lineTo(-196 * s, -8 * s);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(20,34,52,0.55)';
  ctx.lineWidth = 2;
  ctx.stroke();
  // Fuselage from behind: tapered body, lit cabin windows.
  const bodyGrad = ctx.createLinearGradient(0, -52, 0, 66);
  bodyGrad.addColorStop(0, '#f7fafc');
  bodyGrad.addColorStop(0.55, '#cfdde9');
  bodyGrad.addColorStop(1, '#8fa9bf');
  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.moveTo(-34 * s, -46 * s);
  ctx.quadraticCurveTo(-40 * s, 6 * s, -17 * s, 52 * s);
  ctx.quadraticCurveTo(0, 66 * s, 17 * s, 52 * s);
  ctx.quadraticCurveTo(40 * s, 6 * s, 34 * s, -46 * s);
  ctx.quadraticCurveTo(0, -58 * s, -34 * s, -46 * s);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(20,34,52,0.6)';
  ctx.stroke();
  // Orange cheatline.
  ctx.fillStyle = '#e8641e';
  ctx.beginPath();
  ctx.moveTo(-37 * s, 2 * s);
  ctx.quadraticCurveTo(0, 14 * s, 37 * s, 2 * s);
  ctx.lineTo(35 * s, 14 * s);
  ctx.quadraticCurveTo(0, 26 * s, -35 * s, 14 * s);
  ctx.closePath(); ctx.fill();
  // Cabin glass, warmly lit.
  ctx.fillStyle = '#ffd9a0';
  ctx.beginPath();
  ctx.moveTo(-26 * s, -44 * s);
  ctx.quadraticCurveTo(0, -54 * s, 26 * s, -44 * s);
  ctx.lineTo(24 * s, -24 * s);
  ctx.quadraticCurveTo(0, -32 * s, -24 * s, -24 * s);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(20,34,52,0.7)';
  ctx.lineWidth = 2.4;
  ctx.beginPath(); ctx.moveTo(0, -50 * s); ctx.lineTo(0, -28 * s); ctx.stroke();
  // Tail fin + tailplane.
  ctx.fillStyle = '#e8641e';
  ctx.beginPath();
  ctx.moveTo(-6 * s, -40 * s);
  ctx.lineTo(2 * s, -96 * s);
  ctx.lineTo(20 * s, -94 * s);
  ctx.lineTo(16 * s, -38 * s);
  ctx.closePath(); ctx.fill();
  ctx.fillStyle = '#eef3f8';
  ctx.beginPath();
  ctx.moveTo(-72 * s, 34 * s);
  ctx.lineTo(72 * s, 34 * s);
  ctx.lineTo(66 * s, 48 * s);
  ctx.lineTo(-66 * s, 48 * s);
  ctx.closePath(); ctx.fill();
  ctx.strokeStyle = 'rgba(20,34,52,0.5)';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  // Skis and struts.
  ctx.strokeStyle = '#33465e';
  ctx.lineWidth = 4;
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(side * 18 * s, 38 * s);
    ctx.lineTo(side * 44 * s, 74 * s);
    ctx.moveTo(side * 30 * s, 30 * s);
    ctx.lineTo(side * 46 * s, 74 * s);
    ctx.stroke();
    ctx.fillStyle = '#22344a';
    ctx.beginPath();
    ctx.moveTo(side * 20 * s, 82 * s);
    ctx.quadraticCurveTo(side * 52 * s, 86 * s, side * 78 * s, 72 * s);
    ctx.lineTo(side * 76 * s, 80 * s);
    ctx.quadraticCurveTo(side * 50 * s, 94 * s, side * 22 * s, 90 * s);
    ctx.closePath(); ctx.fill();
  }
  // Nav lights: red port, green starboard, white tail strobe.
  const light = (x, y, colour, r) => {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r * 4);
    g.addColorStop(0, colour);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, r * 4, 0, Math.PI * 2); ctx.fill();
  };
  light(-200 * s, -18 * s, 'rgba(255,70,60,0.95)', 5);
  light(200 * s, -18 * s, 'rgba(70,255,140,0.95)', 5);
  if ((clock % 1.1) < 0.09) light(10 * s, -94 * s, 'rgba(255,255,255,1)', 6);
  ctx.restore();
}

function drawPopups(cam) {
  popups = popups.filter((pp) => clock - pp.born < 2.6);
  for (const pp of popups) {
    const pt = project(cam, pp.x, 26 + (clock - pp.born) * 22, pp.z);
    if (!pt) continue;
    const a = clamp(1.3 - (clock - pp.born) / 2, 0, 1);
    ctx.font = '800 30px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = `rgba(6,16,30,${(a * 0.75).toFixed(3)})`;
    ctx.fillText(pp.text, pt.x + 2, pt.y + 2);
    ctx.fillStyle = pp.colour.replace('A', a.toFixed(3));
    ctx.fillText(pp.text, pt.x, pt.y);
  }
}

// ---- HUD ------------------------------------------------------------------
function panel(x, y, w, h, r = 14) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fillStyle = 'rgba(7,17,32,0.78)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(120,190,235,0.4)';
  ctx.lineWidth = 1.4;
  ctx.stroke();
}

function gauge(cx, cy, r, value, min, max, label, unit, colour) {
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(10,24,44,0.92)'; ctx.fill();
  ctx.strokeStyle = 'rgba(140,205,245,0.55)'; ctx.lineWidth = 2; ctx.stroke();
  const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25;
  for (let i = 0; i <= 10; i++) {
    const a = a0 + (a1 - a0) * i / 10;
    const inner = i % 5 === 0 ? r * 0.74 : r * 0.83;
    ctx.strokeStyle = 'rgba(205,232,252,0.8)';
    ctx.lineWidth = i % 5 === 0 ? 2.4 : 1.2;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
    ctx.lineTo(cx + Math.cos(a) * r * 0.92, cy + Math.sin(a) * r * 0.92);
    ctx.stroke();
  }
  const t = clamp((value - min) / (max - min), 0, 1);
  const a = a0 + (a1 - a0) * t;
  ctx.strokeStyle = colour;
  ctx.lineWidth = 3.6;
  ctx.beginPath();
  ctx.moveTo(cx - Math.cos(a) * r * 0.18, cy - Math.sin(a) * r * 0.18);
  ctx.lineTo(cx + Math.cos(a) * r * 0.8, cy + Math.sin(a) * r * 0.8);
  ctx.stroke();
  ctx.fillStyle = '#eaf4fd';
  ctx.beginPath(); ctx.arc(cx, cy, 4.5, 0, Math.PI * 2); ctx.fill();
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(170,215,248,0.95)';
  ctx.font = '700 12px system-ui, sans-serif';
  ctx.fillText(label, cx, cy + r * 0.52);
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 19px system-ui, sans-serif';
  ctx.fillText(`${Math.round(value)}`, cx, cy + r * 0.8);
  ctx.fillStyle = 'rgba(170,215,248,0.8)';
  ctx.font = '600 10px system-ui, sans-serif';
  ctx.fillText(unit, cx + 26, cy + r * 0.8);
}

function artificialHorizon(cx, cy, r) {
  const p = game.plane;
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.clip();
  ctx.translate(cx, cy);
  ctx.rotate(-p.bank);
  const pitchOff = p.pitch * r * 1.5;
  ctx.fillStyle = '#1c4d78';
  ctx.fillRect(-r * 1.6, -r * 1.6 + pitchOff, r * 3.2, r * 1.6);
  ctx.fillStyle = '#5d4326';
  ctx.fillRect(-r * 1.6, pitchOff, r * 3.2, r * 1.6);
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(-r * 1.6, pitchOff); ctx.lineTo(r * 1.6, pitchOff); ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,0.45)';
  for (const dy of [-0.45, 0.45]) {
    ctx.beginPath();
    ctx.moveTo(-r * 0.34, pitchOff + dy * r);
    ctx.lineTo(r * 0.34, pitchOff + dy * r);
    ctx.stroke();
  }
  ctx.restore();
  ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(140,205,245,0.55)'; ctx.lineWidth = 2; ctx.stroke();
  // Fixed aircraft symbol.
  ctx.strokeStyle = '#ffbe5a';
  ctx.lineWidth = 3.4;
  ctx.beginPath();
  ctx.moveTo(cx - r * 0.62, cy); ctx.lineTo(cx - r * 0.2, cy); ctx.lineTo(cx - r * 0.2, cy + 7);
  ctx.moveTo(cx + r * 0.62, cy); ctx.lineTo(cx + r * 0.2, cy); ctx.lineTo(cx + r * 0.2, cy + 7);
  ctx.stroke();
  ctx.fillStyle = '#ffbe5a';
  ctx.beginPath(); ctx.arc(cx, cy, 3.4, 0, Math.PI * 2); ctx.fill();
}

function bar(x, y, w, h, t, colour, label, valueText) {
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  ctx.beginPath(); ctx.roundRect(x, y, w, h, h / 2); ctx.fill();
  ctx.fillStyle = colour;
  if (t > 0.01) {
    ctx.beginPath(); ctx.roundRect(x, y, Math.max(h, w * clamp(t, 0, 1)), h, h / 2); ctx.fill();
  }
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(190,225,250,0.95)';
  ctx.font = '700 11.5px system-ui, sans-serif';
  ctx.fillText(label, x, y - 5);
  ctx.textAlign = 'right';
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 12.5px system-ui, sans-serif';
  ctx.fillText(valueText, x + w, y - 5);
}

function drawCompass() {
  const p = game.plane;
  const cx = W / 2, y = 26, w = 470, pxPerDeg = 3.1;
  panel(cx - w / 2, y, w, 52, 12);
  const hdg = headingDeg(p);
  ctx.save();
  ctx.beginPath(); ctx.roundRect(cx - w / 2 + 4, y + 3, w - 8, 46, 10); ctx.clip();
  ctx.textAlign = 'center';
  for (let d = -90; d <= 90; d += 5) {
    const deg = Math.round((hdg + d) / 5) * 5;
    const off = ((deg - hdg + 540) % 360) - 180;
    const x = cx + off * pxPerDeg;
    if (x < cx - w / 2 + 8 || x > cx + w / 2 - 8) continue;
    const norm = ((deg % 360) + 360) % 360;
    const major = norm % 45 === 0;
    ctx.strokeStyle = 'rgba(205,232,252,0.85)';
    ctx.lineWidth = major ? 2.2 : 1.1;
    ctx.beginPath();
    ctx.moveTo(x, y + 34);
    ctx.lineTo(x, y + (major ? 22 : 28));
    ctx.stroke();
    if (major) {
      const names = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
      ctx.fillStyle = norm === 0 ? '#ffbe5a' : '#eaf4fd';
      ctx.font = '800 16px system-ui, sans-serif';
      ctx.fillText(names[norm], x, y + 19);
    }
  }
  // Target bug.
  const zone = activeZone(game);
  const target = zone ?? { x: lakeCenter(150), z: 150 };
  if (game.phase === 'flying') {
    const brg = bearingDeg(game, target.x, target.z);
    const off = clamp(((brg - hdg + 540) % 360) - 180, -72, 72);
    const x = cx + off * pxPerDeg;
    ctx.fillStyle = '#ffbe5a';
    ctx.beginPath();
    ctx.moveTo(x, y + 44); ctx.lineTo(x - 7, y + 34); ctx.lineTo(x + 7, y + 34);
    ctx.closePath(); ctx.fill();
  }
  ctx.restore();
  // Heading readout.
  ctx.fillStyle = '#ffbe5a';
  ctx.beginPath();
  ctx.moveTo(cx, y + 52); ctx.lineTo(cx - 8, y + 40); ctx.lineTo(cx + 8, y + 40);
  ctx.closePath(); ctx.fill();
  panel(cx - 38, y + 54, 76, 30, 8);
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 18px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(`${String(Math.round(hdg)).padStart(3, '0')}°`, cx, y + 75);
}

function drawHUD() {
  if (game.phase === 'title') return;
  const p = game.plane;
  drawCompass();

  // Score block, top-left.
  panel(22, 22, 238, 96);
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(170,215,248,0.95)';
  ctx.font = '700 12px system-ui, sans-serif';
  ctx.fillText('SCORE', 40, 46);
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 34px system-ui, sans-serif';
  ctx.fillText(`${game.score}`, 40, 82);
  if (game.combo > 1) {
    ctx.fillStyle = '#ffbe5a';
    ctx.font = '800 16px system-ui, sans-serif';
    ctx.fillText(`COMBO ×${(1 + Math.min(game.combo - 1, 4) * 0.25).toFixed(2).replace(/0$/, '')}`, 40, 106);
  } else if (best > 0) {
    ctx.fillStyle = 'rgba(170,215,248,0.75)';
    ctx.font = '600 13px system-ui, sans-serif';
    ctx.fillText(`BEST ${best}`, 40, 106);
  }

  // Mission block, top-right.
  panel(W - 260, 22, 238, 96);
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(170,215,248,0.95)';
  ctx.font = '700 12px system-ui, sans-serif';
  ctx.fillText('CAMPS SUPPLIED', W - 242, 46);
  for (let i = 0; i < WORLD.zones; i++) {
    ctx.beginPath();
    ctx.arc(W - 230 + i * 26, 66, 9, 0, Math.PI * 2);
    ctx.fillStyle = game.zones[i].done ? '#5ee6a0'
      : i === game.zoneIndex ? '#ffbe5a' : 'rgba(255,255,255,0.18)';
    ctx.fill();
  }
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 16px system-ui, sans-serif';
  ctx.fillText(`Crates ${game.cratesLeft}`, W - 242, 104);
  const zone = activeZone(game);
  ctx.textAlign = 'right';
  if (zone && game.phase === 'flying') {
    const dist = Math.hypot(zone.x - p.x, zone.z - p.z);
    ctx.fillText(`${(dist / 1000).toFixed(1)} km`, W - 40, 104);
  } else if (game.phase === 'flying') {
    ctx.fillStyle = '#5ee6a0';
    ctx.fillText('LAND HOME', W - 40, 104);
  }

  // Instrument panel, bottom centre.
  const pw = 620, px = W / 2 - pw / 2, py = H - 148;
  panel(px, py, pw, 132, 18);
  gauge(px + 86, py + 66, 54, p.speed * 3.6, 0, 360, 'SPEED', 'km/h', '#5ee6a0');
  artificialHorizon(px + 218, py + 66, 54);
  gauge(px + 350, py + 66, 54, Math.max(0, p.y - terrainHeight(p.x, p.z)), 0, 600, 'ALT AGL', 'm', '#7ec8f7');
  const bx = px + 432, bw = 164;
  bar(bx, py + 34, bw, 11, p.throttle, '#ffbe5a', 'THROTTLE', `${Math.round(p.throttle * 100)}%`);
  const fuelT = game.fuel / WORLD.fuelSeconds;
  bar(bx, py + 72, bw, 11, fuelT, fuelT < 0.16 ? '#ff6a5e' : '#5ee6a0', 'FUEL',
    `${Math.floor(game.fuel / 60)}:${String(Math.floor(game.fuel % 60)).padStart(2, '0')}`);
  bar(bx, py + 110, bw, 11, p.hull / 100, p.hull < 35 ? '#ff6a5e' : '#7ec8f7', 'HULL',
    `${Math.round(p.hull)}%`);

  // Wind readout, bottom-left.
  panel(22, H - 108, 196, 86);
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(170,215,248,0.95)';
  ctx.font = '700 12px system-ui, sans-serif';
  ctx.fillText('WIND', 40, H - 84);
  const windSpeed = Math.hypot(game.wind.x, game.wind.z);
  const windFrom = (Math.atan2(-game.wind.x, -game.wind.z) * 180 / Math.PI + 360) % 360;
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 22px system-ui, sans-serif';
  ctx.fillText(`${windSpeed.toFixed(1)} m/s`, 40, H - 52);
  ctx.font = '600 13px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(190,225,250,0.9)';
  ctx.fillText(`from ${String(Math.round(windFrom)).padStart(3, '0')}°`, 40, H - 32);
  // Arrow showing drift relative to heading.
  const rel = Math.atan2(game.wind.x, game.wind.z) - p.heading;
  const ax = 178, ay = H - 62;
  ctx.strokeStyle = '#ffbe5a';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(ax - Math.sin(rel) * 16, ay + Math.cos(rel) * 16);
  ctx.lineTo(ax + Math.sin(rel) * 16, ay - Math.cos(rel) * 16);
  ctx.stroke();
  ctx.fillStyle = '#ffbe5a';
  ctx.beginPath();
  ctx.arc(ax + Math.sin(rel) * 16, ay - Math.cos(rel) * 16, 4, 0, Math.PI * 2);
  ctx.fill();

  // Controls hint, bottom-right.
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(200,228,250,0.78)';
  ctx.font = '600 13px system-ui, sans-serif';
  ctx.fillText('Mouse / ←→ steer · ↑↓ climb · W/S throttle', W - 24, H - 52);
  ctx.fillText('SPACE drop crate · SHIFT boost · R restart', W - 24, H - 32);

  // Centre message.
  if (game.message && clock < game.messageUntil + (shotMode ? 999 : 0)) {
    ctx.font = '700 21px system-ui, sans-serif';
    const tw = ctx.measureText(game.message).width;
    panel(W / 2 - tw / 2 - 18, 118, tw + 36, 42, 12);
    ctx.fillStyle = '#ffe2b0';
    ctx.textAlign = 'center';
    ctx.fillText(game.message, W / 2, 146);
  }

  // Warnings.
  const agl = p.y - terrainHeight(p.x, p.z);
  let warning = '';
  if (game.stall) warning = 'STALL';
  else if (game.phase === 'flying' && agl < 55 && p.vy < -4 && terrainHeight(p.x, p.z) > 6) warning = 'TERRAIN';
  else if (game.phase === 'flying' && game.fuel < 45 && game.fuel > 0) warning = 'LOW FUEL';
  if (warning && (clock % 0.8) < 0.55) {
    ctx.font = '900 34px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(70,8,4,0.72)';
    const tw = ctx.measureText(warning).width;
    ctx.beginPath(); ctx.roundRect(W / 2 - tw / 2 - 20, 176, tw + 40, 50, 10); ctx.fill();
    ctx.fillStyle = '#ff7a5e';
    ctx.fillText(warning, W / 2, 212);
  }
  if (paused) {
    ctx.font = '900 44px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffffff';
    ctx.fillText('PAUSED', W / 2, H / 2 - 60);
  }
}

// ---- screens --------------------------------------------------------------
const titleEl = document.getElementById('title-screen');
const endEl = document.getElementById('end-screen');
const endTitle = document.getElementById('end-title');
const endReason = document.getElementById('end-reason');
const endStats = document.getElementById('end-stats');

function refreshScreens() {
  titleEl.classList.toggle('hidden', game.phase !== 'title');
  const ended = game.phase === 'delivered' || game.phase === 'crashed';
  endEl.classList.toggle('hidden', !ended);
  if (ended) {
    endTitle.textContent = game.phase === 'delivered' ? 'HOME SAFE' : 'DOWN IN THE SNOW';
    endReason.textContent = game.endReason;
    endStats.innerHTML =
      `<div><span>Score</span><strong>${game.score}</strong></div>` +
      `<div><span>Camps supplied</span><strong>${game.hits} / ${WORLD.zones}</strong></div>` +
      `<div><span>Crates left</span><strong>${game.cratesLeft}</strong></div>` +
      `<div><span>Hull</span><strong>${Math.round(game.plane.hull)}%</strong></div>` +
      `<div><span>Best</span><strong>${Math.max(best, game.score)}</strong></div>`;
  }
}

function restart() {
  game = newGame(seed + Math.floor(Math.random() * 1000));
  popups = [];
  paused = false;
  refreshScreens();
}

function begin() {
  sound.ensure();
  sound.click();
  if (game.phase === 'title') {
    startFlight(game);
    refreshScreens();
  } else if (game.phase === 'delivered' || game.phase === 'crashed') {
    restart();
    startFlight(game);
    refreshScreens();
  }
}

document.getElementById('start-btn').addEventListener('click', begin);
document.getElementById('again-btn').addEventListener('click', begin);
canvas.addEventListener('pointermove', (e) => {
  const rect = canvas.getBoundingClientRect();
  mouse.x = (e.clientX - rect.left) / rect.width * W;
  mouse.y = (e.clientY - rect.top) / rect.height * H;
  mouse.seen = true;
});
canvas.addEventListener('pointerdown', () => {
  sound.ensure();
  if (game.phase === 'flying' && dropCrate(game)) { /* event drains below */ }
});

window.addEventListener('keydown', (e) => {
  if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Space'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code);
  sound.ensure();
  if (e.code === 'Enter') begin();
  if (e.code === 'Space' && game.phase === 'flying') dropCrate(game);
  if (e.code === 'KeyR' && game.phase !== 'title') { restart(); startFlight(game); refreshScreens(); }
  if (e.code === 'KeyP') paused = !paused;
  if (e.code === 'KeyM') sound.setMuted(!sound.muted);
});
window.addEventListener('keyup', (e) => keys.delete(e.code));

function readInput() {
  let bank = 0, climb = 0, throttleDelta = 0;
  if (keys.has('ArrowLeft') || keys.has('KeyA')) bank -= 1;
  if (keys.has('ArrowRight') || keys.has('KeyD')) bank += 1;
  if (keys.has('ArrowUp')) climb += 1;
  if (keys.has('ArrowDown')) climb -= 1;
  if (bank === 0 && climb === 0 && mouse.seen && game.phase === 'flying') {
    bank = clamp((mouse.x - W / 2) / (W * 0.34), -1, 1);
    climb = clamp((H * 0.46 - mouse.y) / (H * 0.34), -1, 1);
    if (Math.abs(bank) < 0.06) bank = 0;
    if (Math.abs(climb) < 0.06) climb = 0;
  }
  if (keys.has('KeyW')) throttleDelta += 0.55;
  if (keys.has('KeyS')) throttleDelta -= 0.55;
  return {
    bank, climb, throttleDelta,
    boost: keys.has('ShiftLeft') || keys.has('ShiftRight'),
    brake: keys.has('KeyB'),
  };
}

function drainEvents() {
  for (const e of game.events) {
    if (e.type === 'drop') sound.drop();
    else if (e.type === 'hit') { sound.hit(); popups.push({ x: e.x, z: e.z, text: `${e.label} +${e.pts}`, born: clock, colour: 'rgba(140,255,190,A)' }); }
    else if (e.type === 'bullseye') { sound.bullseye(); popups.push({ x: e.x, z: e.z, text: `BULLSEYE +${e.pts}`, born: clock, colour: 'rgba(255,220,130,A)' }); }
    else if (e.type === 'miss') { sound.miss(); popups.push({ x: e.x, z: e.z, text: e.label, born: clock, colour: 'rgba(255,170,130,A)' }); }
    else if (e.type === 'scrape') sound.scrape();
    else if (e.type === 'crash') sound.crash();
    else if (e.type === 'delivered') {
      sound.delivered();
      if (game.score > best) {
        best = game.score;
        try { localStorage.setItem('frostlight-best', String(best)); } catch { /* ignore */ }
      }
    }
    if (e.type === 'crash' || e.type === 'delivered') refreshScreens();
  }
  game.events.length = 0;
}

// ---- deterministic screenshot poses ---------------------------------------
function setupShot(name) {
  clock = 7.3;
  game = newGame(1);
  const p = game.plane;
  if (name === 'title') {
    // Attract pose behind the title panel: low over the ice, aurora lit.
    p.x = lakeCenter(300); p.z = 300; p.y = 150;
    p.heading = Math.atan2(lakeCenter(1400) - p.x, 1100);
    p.bank = -0.22;
    game.phase = 'title';
  } else if (name === 'flight' || name === 'drop') {
    startFlight(game);
    const zone = game.zones[2];
    game.zoneIndex = 2;
    game.zones[0].done = true;
    game.zones[1].done = true;
    game.hits = 2;
    game.score = 1450;
    game.combo = 2;
    game.cratesLeft = 8;
    const back = name === 'flight' ? 720 : 560;
    p.x = zone.x - (name === 'flight' ? 260 : 190);
    p.z = zone.z - back;
    p.y = name === 'flight' ? 140 : 118;
    p.heading = Math.atan2(zone.x - p.x, zone.z - p.z) - (name === 'flight' ? 0.17 : 0.1);
    p.speed = 64;
    p.bank = 0.18;
    p.throttle = 0.72;
    game.message = `${zone.name} ahead — line the reticle up and drop`;
    game.messageUntil = 999;
    // A crate already falling under its orange canopy.
    game.crates.push({
      x: p.x + Math.sin(p.heading) * 230 + 60, y: p.y - 66,
      z: p.z + Math.cos(p.heading) * 230,
      vx: 0, vz: 0, vy: -10, age: 3, landed: false, score: 0,
    });
    game.crates.push({
      x: game.zones[1].x + 18, y: 1, z: game.zones[1].z - 12,
      vx: 0, vz: 0, vy: 0, age: 9, landed: true, score: 300,
    });
  } else if (name === 'delivered') {
    startFlight(game);
    game.zoneIndex = WORLD.zones;
    game.zones.forEach((z) => { z.done = true; });
    game.hits = WORLD.zones;
    game.score = 5024;
    game.cratesLeft = 3;
    p.x = lakeCenter(260); p.z = 260; p.y = 26;
    p.heading = Math.atan2(lakeCenter(900) - p.x, 640);
    p.speed = 38;
    p.throttle = 0.3;
    game.phase = 'delivered';
    game.endReason = 'Every camp supplied and home safe under the aurora.';
  }
  refreshScreens();
}

// ---- main loop --------------------------------------------------------------
function render() {
  const cam = camera();
  drawSky(cam);
  drawTerrain(cam);
  drawRunway(cam);
  drawZones(cam);
  drawReticle(cam);
  drawCrates(cam);
  drawPopups(cam);
  drawPlane(cam);
  drawHUD();
}

if (shotMode) {
  setupShot(shotMode);
  render();
} else {
  refreshScreens();
  let last = performance.now();
  const frame = (now) => {
    const dt = clamp((now - last) / 1000, 0, 0.05);
    last = now;
    if (!paused) {
      clock += dt;
      if (game.phase === 'flying') {
        // Two substeps keep crate and ground contact stable at low fps.
        step(game, readInput(), dt / 2);
        step(game, readInput(), dt / 2);
        drainEvents();
      } else if (game.phase === 'title') {
        // Gentle attract drift so the title scene lives.
        const p = game.plane;
        p.heading += Math.sin(clock * 0.16) * 0.0006;
        p.bank = Math.sin(clock * 0.4) * 0.16;
        p.x += Math.sin(p.heading) * 34 * dt;
        p.z += Math.cos(p.heading) * 34 * dt;
        if (p.z > 5200) { p.z = -700; p.x = lakeCenter(-700); }
        p.y = 185 + Math.sin(clock * 0.5) * 14;
      }
      sound.updateFlight(game.plane.throttle, game.plane.speed, game.phase === 'flying');
    }
    render();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
