// Frostlight Patrol — pure game logic (no DOM), shared by the browser
// renderer and the Node test suite.
//
// One-sentence rule: fly the aurora-night patrol down a frozen fjord,
// drop supply crates into the eight lit circles on the ice, then land
// slow and flat on the home ice strip before the fuel runs out.
//
// World axes: x = east, z = north, y = altitude in metres. Heading is
// radians clockwise from north, so forward = (sin h, cos h) in (x, z).

export const WORLD = {
  zones: 8,
  crates: 11,
  fuelSeconds: 480,
  zoneRadius: 95, // outer scoring ring
  bullseyeRadius: 38,
  nearRadius: 170, // a crate inside this completes the zone
  runway: { z0: -350, z1: 650, halfWidth: 46 },
  gravity: 21, // gamey gravity so drops stay readable
  chuteSink: 10.5, // m/s once the parachute opens
};

function hash2(x, z) {
  let n = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return n - Math.floor(n);
}

function smoothNoise(x, z) {
  const xi = Math.floor(x), zi = Math.floor(z);
  const xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi), b = hash2(xi + 1, zi);
  const c = hash2(xi, zi + 1), d = hash2(xi + 1, zi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** Centre line of the frozen fjord lake at northing z. */
export function lakeCenter(z) {
  return 420 * Math.sin(z * 0.00032) + 160 * Math.sin(z * 0.0011 + 1.7);
}

export function lakeHalfWidth(z) {
  return 330 + 90 * Math.sin(z * 0.0007 + 0.6);
}

/** Terrain height in metres. The lake ice sits at 0. */
export function terrainHeight(x, z) {
  const dLake = Math.abs(x - lakeCenter(z)) - lakeHalfWidth(z);
  if (dLake <= 0) return 0;
  const rise = Math.pow(dLake / 1350, 1.5) * 300;
  const ridge = smoothNoise(x * 0.0013, z * 0.0013) * 150
    + smoothNoise(x * 0.005, z * 0.005) * 20;
  const shore = Math.min(1, dLake / 520);
  return Math.min(400, (rise + ridge * shore) * Math.min(1, dLake / 140 + 0.12));
}

export function isIce(x, z) {
  return Math.abs(x - lakeCenter(z)) <= lakeHalfWidth(z);
}

/** Deterministic drop-zone layout for a seed: circles on the ice,
 *  alternating banks as the fjord winds north. */
export function makeZones(seed = 1) {
  const zones = [];
  let s = seed * 7919 + 13;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
  for (let i = 0; i < WORLD.zones; i++) {
    const z = 1500 + i * 1150 + rnd() * 420;
    const side = i % 2 === 0 ? -1 : 1;
    const off = side * (90 + rnd() * 150);
    zones.push({
      id: i,
      x: lakeCenter(z) + off,
      z,
      done: false,
      best: null, // closest crate distance so far
      name: ['Kittiwake Camp', 'Sled Dog Post', 'Aurora Station', 'Ice Fisher Hut',
        'Reindeer Corral', 'Weather Mast', 'Fuel Cache', 'Northlight Cabin'][i],
    });
  }
  return zones;
}

export function newGame(seed = 1) {
  return {
    phase: 'title', // title | flying | delivered | crashed
    time: 0,
    seed,
    plane: {
      x: lakeCenter(-900), y: 210, z: -900,
      heading: Math.atan2(lakeCenter(0) - lakeCenter(-900), 900),
      speed: 58, vy: 0, bank: 0, pitch: 0,
      throttle: 0.62, hull: 100,
    },
    fuel: WORLD.fuelSeconds,
    cratesLeft: WORLD.crates,
    crates: [], // falling / landed supply crates
    zones: makeZones(seed),
    zoneIndex: 0,
    score: 0,
    combo: 0,
    drops: 0,
    hits: 0,
    wind: { x: 3.5, z: -1.5 },
    message: '',
    messageUntil: 0,
    stall: false,
    landed: false,
    endReason: '',
    events: [], // drained by the renderer for sound / popups
  };
}

export function activeZone(g) {
  return g.zones[g.zoneIndex] ?? null;
}

function say(g, text, seconds = 3.2) {
  g.message = text;
  g.messageUntil = g.time + seconds;
}

export function startFlight(g) {
  if (g.phase === 'title') {
    g.phase = 'flying';
    say(g, 'Drop supplies into the lit circles — Space or click to drop', 4.5);
    g.events.push({ type: 'start' });
  }
}

/** Predicted crate impact point if dropped now (for the HUD reticle). */
export function predictImpact(g) {
  const p = g.plane;
  let x = p.x, y = p.y, z = p.z;
  let vx = Math.sin(p.heading) * p.speed;
  let vz = Math.cos(p.heading) * p.speed;
  let vy = p.vy;
  const dt = 0.08;
  for (let t = 0; t < 40; t += dt) {
    const chute = y - terrainHeight(x, z) < 75 || t > 7;
    vy = chute ? Math.max(vy - WORLD.gravity * dt * 0.25, -WORLD.chuteSink)
               : vy - WORLD.gravity * dt;
    const drag = chute ? 0.55 : 0.06;
    const wx = 4.2 * Math.sin((g.time + t) * 0.021 + g.seed);
    const wz = 2.6 * Math.sin((g.time + t) * 0.013 + 2.1);
    vx += (wx - vx) * drag * dt;
    vz += (wz - vz) * drag * dt;
    x += vx * dt; y += vy * dt; z += vz * dt;
    if (y <= terrainHeight(x, z) + 1) break;
  }
  return { x, z };
}

export function dropCrate(g) {
  if (g.phase !== 'flying' || g.cratesLeft <= 0 || g.landed) return false;
  const p = g.plane;
  g.cratesLeft--;
  g.drops++;
  g.crates.push({
    x: p.x, y: p.y - 3, z: p.z,
    vx: Math.sin(p.heading) * p.speed,
    vz: Math.cos(p.heading) * p.speed,
    vy: p.vy - 1,
    age: 0, landed: false, score: 0,
  });
  g.events.push({ type: 'drop' });
  return true;
}

function resolveCrate(g, crate) {
  const zone = activeZone(g);
  if (!zone) { crate.score = 0; return; }
  const d = Math.hypot(crate.x - zone.x, crate.z - zone.z);
  if (zone.best === null || d < zone.best) zone.best = d;
  let pts = 0, label = '';
  if (d <= WORLD.bullseyeRadius) { pts = 500; label = 'BULLSEYE'; }
  else if (d <= WORLD.zoneRadius) { pts = 300; label = 'IN THE CIRCLE'; }
  else if (d <= WORLD.nearRadius) { pts = 140; label = 'CLOSE ENOUGH'; }
  else if (d <= 320) { pts = 40; label = 'IN THE SNOW'; }
  else { label = 'LOST IN THE DARK'; }

  if (d <= WORLD.nearRadius) {
    g.combo++;
    const mult = 1 + Math.min(g.combo - 1, 4) * 0.25;
    pts = Math.round(pts * mult);
    zone.done = true;
    g.hits++;
    g.fuel = Math.min(WORLD.fuelSeconds, g.fuel + 18);
    g.zoneIndex++;
    const next = activeZone(g);
    say(g, next
      ? `${label} +${pts} — ${zone.name} supplied. Next: ${next.name}`
      : `${label} +${pts} — all camps supplied! Land on the home ice strip`, 4.2);
    g.events.push({ type: d <= WORLD.bullseyeRadius ? 'bullseye' : 'hit', x: crate.x, z: crate.z, pts, label });
  } else {
    g.combo = 0;
    say(g, `${label} — ${Math.round(d)} m from ${zone.name}. ${g.cratesLeft} crates left`, 3.4);
    g.events.push({ type: 'miss', x: crate.x, z: crate.z, pts, label });
    if (g.cratesLeft <= 0 && !g.crates.some((c) => !c.landed)) {
      say(g, 'Out of crates — bring her home to the ice strip', 4.5);
    }
  }
  crate.score = pts;
  g.score += pts;
}

function endGame(g, phase, reason) {
  g.phase = phase;
  g.endReason = reason;
  if (phase === 'delivered') {
    const bonus = Math.round(g.plane.hull * 4 + g.fuel * 2 + g.cratesLeft * 60);
    g.score += bonus;
    g.events.push({ type: 'delivered', bonus });
  } else {
    g.events.push({ type: 'crash' });
  }
}

/**
 * Advance the simulation.
 * input: { bank: -1..1, climb: -1..1, throttleDelta, boost, brake }
 */
export function step(g, input, dt) {
  if (g.phase !== 'flying') return;
  g.time += dt;
  if (g.scrapeCooldown > 0) g.scrapeCooldown -= dt;
  const p = g.plane;

  // Wind wanders slowly so every drop needs a fresh read.
  g.wind.x = 4.2 * Math.sin(g.time * 0.021 + g.seed);
  g.wind.z = 2.6 * Math.sin(g.time * 0.013 + 2.1);

  // Throttle and speed.
  p.throttle = clamp(p.throttle + (input.throttleDelta ?? 0) * dt, 0, 1);
  const targetSpeed = g.fuel > 0
    ? 30 + 62 * p.throttle + (input.boost ? 22 : 0) - (input.brake ? 16 : 0)
    : 34;
  p.speed += clamp(targetSpeed - p.speed, -26 * dt, 15 * dt);
  if (g.fuel > 0) {
    g.fuel = Math.max(0, g.fuel - dt * (input.boost ? 1.9 : 1));
    if (g.fuel === 0) say(g, 'Fuel dry — glide her down gentle', 4);
  }

  // Bank turns the aircraft; climb input pitches the nose.
  const bankTarget = clamp(input.bank ?? 0, -1, 1) * 0.95;
  p.bank += clamp(bankTarget - p.bank, -2.6 * dt, 2.6 * dt);
  p.heading += Math.tan(p.bank) * 9.81 / Math.max(p.speed, 24) * dt * 2.35;

  g.stall = p.speed < 36 && !g.landed;
  const climbTarget = clamp(input.climb ?? 0, -1, 1);
  p.pitch += clamp(climbTarget * 0.42 - p.pitch, -1.8 * dt, 1.8 * dt);
  let vyTarget = Math.sin(p.pitch) * p.speed * 0.62;
  if (g.stall) vyTarget = Math.min(vyTarget, -7);
  if (g.fuel <= 0) vyTarget = Math.min(vyTarget, -2.5);
  p.vy += clamp(vyTarget - p.vy, -30 * dt, 30 * dt);

  p.x += Math.sin(p.heading) * p.speed * dt;
  p.z += Math.cos(p.heading) * p.speed * dt;
  p.y += p.vy * dt;
  p.y = Math.min(p.y, 900);

  // Falling crates.
  for (const c of g.crates) {
    if (c.landed) continue;
    c.age += dt;
    const chute = c.y - terrainHeight(c.x, c.z) < 75 || c.age > 7;
    c.vy = chute ? Math.max(c.vy - WORLD.gravity * dt * 0.25, -WORLD.chuteSink)
                 : c.vy - WORLD.gravity * dt;
    const drag = chute ? 0.55 : 0.06;
    c.vx += (g.wind.x - c.vx) * drag * dt;
    c.vz += (g.wind.z - c.vz) * drag * dt;
    c.x += c.vx * dt; c.y += c.vy * dt; c.z += c.vz * dt;
    const ground = terrainHeight(c.x, c.z);
    if (c.y <= ground + 1) {
      c.y = ground + 1;
      c.landed = true;
      resolveCrate(g, c);
    }
  }

  // Ground effect over flat ice cushions the last metres of a landing.
  const ground = terrainHeight(p.x, p.z);
  const agl = p.y - ground;
  if (ground < 6 && agl < 9 && agl > 0 && p.vy < -3.4 && p.speed < 58) {
    p.vy = Math.max(p.vy, -3.4);
  }

  // Ground contact: landing, scrape or crash.
  if (agl <= 2.2) {
    const onRunway = isOnRunway(p.x, p.z);
    const gentle = p.vy > -6.5 && Math.abs(p.bank) < 0.35;
    if (p.vy < -13 || p.speed > 96) {
      p.y = ground + 1;
      endGame(g, 'crashed', p.vy < -13 ? 'She came down too hard on the ice.'
                                       : 'Too fast — the skis dug in and she cartwheeled.');
      return;
    }
    if (onRunway && gentle && p.speed <= 56) {
      p.y = ground + 2;
      g.landed = true;
      p.vy = 0;
      p.speed = Math.max(0, p.speed - 22 * dt);
      if (p.speed < 3) {
        const allDone = g.zoneIndex >= WORLD.zones;
        endGame(g, 'delivered', allDone
          ? 'Every camp supplied and home safe under the aurora.'
          : `Home safe with ${g.hits} of ${WORLD.zones} camps supplied.`);
      }
      return;
    }
    if (p.vy > -8 && Math.abs(p.bank) < 0.6 && p.speed <= 50 && ground < 6) {
      // A rough ice landing away from the strip: survivable, costly.
      p.y = ground + 2;
      if (!g.landed) p.hull = Math.max(1, p.hull - 18);
      g.landed = true;
      p.vy = 0;
      p.speed = Math.max(0, p.speed - 30 * dt);
      if (p.speed < 3) {
        endGame(g, 'delivered', 'Down safe on rough ice, short of the strip. The sled dogs will find you.');
      }
      return;
    }
    // Scrape: bounce off with hull damage unless it is the final blow.
    // A short grace period stops one touch chaining into instant death.
    if ((g.scrapeCooldown ?? 0) <= 0) {
      p.hull -= 18;
      g.scrapeCooldown = 1.4;
    }
    p.y = ground + 22;
    p.vy = Math.abs(p.vy) * 0.35 + 6;
    g.events.push({ type: 'scrape' });
    if (p.hull <= 0) {
      endGame(g, 'crashed', 'The airframe gave up against the fjord wall.');
      return;
    }
    say(g, `Hull ${Math.round(p.hull)}% — climb, climb!`, 2.6);
  }
}

export function isOnRunway(x, z) {
  const r = WORLD.runway;
  return z >= r.z0 && z <= r.z1 && Math.abs(x - lakeCenter(z)) <= r.halfWidth;
}

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Compass heading in degrees, 0 = north. */
export function headingDeg(p) {
  const d = (p.heading * 180 / Math.PI) % 360;
  return (d + 360) % 360;
}

/** Bearing from the plane to a point, degrees clockwise from north. */
export function bearingDeg(g, x, z) {
  const p = g.plane;
  const d = Math.atan2(x - p.x, z - p.z) * 180 / Math.PI;
  return (d + 360) % 360;
}
