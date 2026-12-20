// Headless checks for Frostlight Patrol logic: an autopilot flies the
// whole route — eight supply drops and the home landing — plus stall,
// crash and crate-physics cases. Run: node tests/logic.test.mjs
import assert from 'node:assert/strict';
import {
  newGame, startFlight, step, dropCrate, activeZone, predictImpact,
  terrainHeight, lakeCenter, WORLD,
} from '../game/src/logic.js';

const dt = 1 / 60;
let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log('ok -', name);
}

// Simple autopilot: steer bank/climb toward a target point + altitude.
function autopilot(g, tx, tz, targetAlt, targetSpeed) {
  const p = g.plane;
  const want = Math.atan2(tx - p.x, tz - p.z);
  let diff = want - p.heading;
  while (diff > Math.PI) diff -= 2 * Math.PI;
  while (diff < -Math.PI) diff += 2 * Math.PI;
  const bank = Math.max(-1, Math.min(1, diff * 1.6));
  const climb = Math.max(-1, Math.min(1, (targetAlt - p.y) / 90));
  const throttleDelta = (targetSpeed - p.speed) / 40;
  return { bank, climb, throttleDelta, boost: false, brake: p.speed > targetSpeed + 12 };
}

check('autopilot supplies all camps and lands home', () => {
  const g = newGame(1);
  startFlight(g);
  let droppedForZone = -1;
  for (let t = 0; t < 60 * 600 && g.phase === 'flying'; t++) {
    const zone = activeZone(g);
    let input;
    if (zone) {
      const distZone = Math.hypot(zone.x - g.plane.x, zone.z - g.plane.z);
      input = autopilot(g, zone.x, zone.z, distZone < 1100 ? 165 : 265, 70);
      // Drop when the predicted impact lands inside the near ring.
      const impact = predictImpact(g);
      const d = Math.hypot(impact.x - zone.x, impact.z - zone.z);
      const crateFalling = g.crates.some((c) => !c.landed);
      if (d < 55 && !crateFalling && droppedForZone !== g.zoneIndex) {
        assert.equal(dropCrate(g), true);
        droppedForZone = g.zoneIndex;
      }
      if (droppedForZone === g.zoneIndex && !crateFalling && !zone.done) {
        droppedForZone = -1; // missed: line up and try again
      }
    } else {
      // Home: waypoint south of the strip, then track the centreline down.
      const p = g.plane;
      const wx = lakeCenter(-1700), wz = -1700;
      const distWaypoint = Math.hypot(wx - p.x, wz - p.z);
      if (!g.__linedUp && distWaypoint > 620) {
        input = autopilot(g, wx, wz, 265, 74);
      } else {
        g.__linedUp = true;
        if (p.z > 720 && !g.landed) g.__linedUp = false; // go around
        const aheadZ = p.z + 520;
        const alt = Math.max(3, Math.min(230, (120 - p.z) * 0.13));
        input = autopilot(g, lakeCenter(aheadZ), aheadZ, alt, p.z > -1600 ? 45 : 64);
        if (p.z > -1200) input.climb = Math.max(-0.8, Math.min(0.5, (alt - p.y) / 42));
        if (p.z > -350) {
          input.climb = Math.max(-0.65, Math.min(0.25, (2 - p.y) / 26));
          input.bank = Math.max(-0.35, Math.min(0.35, input.bank));
        }
      }
    }
    step(g, input, dt);
    for (const e of g.events) {
      if (e.type === 'scrape' || e.type === 'crash' || e.type === 'hit' || e.type === 'bullseye' || e.type === 'miss') {
        console.log(`   t=${Math.round(g.time)}s ${e.type} pos=(${Math.round(g.plane.x)},${Math.round(g.plane.y)},${Math.round(g.plane.z)}) spd=${Math.round(g.plane.speed)} hull=${Math.round(g.plane.hull)} fuel=${Math.round(g.fuel)} zone=${g.zoneIndex}`);
      }
    }
    g.events.length = 0;
  }
  assert.equal(g.hits, WORLD.zones, `hits ${g.hits}/${WORLD.zones}`);
  assert.equal(g.phase, 'delivered', `phase ${g.phase}: ${g.endReason}`);
  assert.ok(g.score > 1500, `score ${g.score}`);
  console.log(`   score ${g.score}, crates left ${g.cratesLeft}, fuel ${Math.round(g.fuel)}s, hull ${Math.round(g.plane.hull)}%`);
});

check('crate prediction matches where the crate lands', () => {
  const g = newGame(3);
  startFlight(g);
  g.plane.y = 240;
  const predicted = predictImpact(g);
  dropCrate(g);
  for (let t = 0; t < 60 * 60 && !g.crates[0].landed; t++) step(g, { bank: 0, climb: 0 }, dt);
  const c = g.crates[0];
  const err = Math.hypot(c.x - predicted.x, c.z - predicted.z);
  assert.ok(err < 26, `prediction error ${err.toFixed(1)} m`);
});

check('diving into the fjord wall crashes', () => {
  const g = newGame(1);
  startFlight(g);
  g.plane.x = lakeCenter(2000) + 1500; // over high ground
  g.plane.z = 2000;
  g.plane.y = terrainHeight(g.plane.x, g.plane.z) + 60;
  for (let t = 0; t < 60 * 30 && g.phase === 'flying'; t++) {
    step(g, { bank: 0, climb: -1, throttleDelta: -1 }, dt);
  }
  assert.equal(g.phase, 'crashed');
});

check('stall sinks the aircraft', () => {
  const g = newGame(1);
  startFlight(g);
  g.plane.speed = 30;
  g.plane.throttle = 0;
  const y0 = g.plane.y;
  for (let t = 0; t < 60 * 4; t++) step(g, { bank: 0, climb: 1 }, dt);
  assert.equal(g.stall, true);
  assert.ok(g.plane.y < y0, 'altitude should bleed off in a stall');
});

check('zones sit on flat ice', () => {
  const g = newGame(7);
  for (const z of g.zones) assert.equal(terrainHeight(z.x, z.z), 0, z.name);
});

check('fuel exhaustion forces a glide, not instant death', () => {
  const g = newGame(1);
  startFlight(g);
  g.fuel = 0.01;
  for (let t = 0; t < 60 * 3; t++) step(g, { bank: 0, climb: 0 }, dt);
  assert.equal(g.fuel, 0);
  assert.equal(g.phase, 'flying');
  assert.ok(g.plane.vy < 0, 'gliding down');
});

console.log(`\n${passed} logic checks passed`);
