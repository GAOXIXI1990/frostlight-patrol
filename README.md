# Frostlight Patrol

[![make.fun](https://make.fun/badge/best-flight-game-20261220-1200.svg)](https://make.fun/bounty/best-flight-game-20261220-1200)
[![rank](https://make.fun/badge/best-flight-game-20261220-1200/GAOXIXI1990/frostlight-patrol/rank.svg)](https://make.fun/bounty/best-flight-game-20261220-1200)
[![reward](https://make.fun/badge/best-flight-game-20261220-1200/GAOXIXI1990/frostlight-patrol/reward.svg)](https://make.fun/bounty/best-flight-game-20261220-1200)

An aurora-night supply-drop flight game that plays offline in a desktop
browser. Fly a ski-plane down a frozen fjord under the northern lights
and drop supply crates into the eight lit circles on the ice — read the
wind, line up the impact reticle, bullseyes and combos score big —
then land slow and flat on the home ice strip before the fuel runs out.

![Chase view: ski-plane, aurora, target circle and lit instruments](screenshots/1-flight.jpg)

## Play

Open `game/index.html` in Chrome, or serve the folder:

```sh
node serve.ts   # http://localhost:8080
```

- **Mouse** or **arrow keys / A, D** — bank, climb and dive
- **W / S** — throttle up / down · **Shift** — boost · **B** — brake
- **Space** or **click** — drop a supply crate (the ring on the ice
  predicts where it lands, parachute and wind drift included)
- **R** — restart · **P** — pause · **M** — mute
- Chase view over a procedural frozen fjord: aurora ribbons, pine
  forests, snow ridges, camp cabins with lit windows, a beacon-lit
  target circle with distance readout, and a lamp-edged home ice strip
- Lit instrument cluster: airspeed and altitude gauges, artificial
  horizon, compass tape with heading and target bug, throttle / fuel /
  hull bars, wind readout, score / combo / camps / crates
- Stall and terrain warnings, nav-light strobes, searchlight cone,
  exhaust puffs, synthesized WebAudio engine, wind, drop whistle and
  score chimes — no network, no assets

## Layout

- `game/` — the playable static game (`index.html`, `style.css`, `src/`)
- `main.ts` — Node 22 hand-in program; writes the dossier to `/output`
- `vendor/makefun-game.ts` — the make.fun kit library, unchanged
- `screenshots/` — real renders of the game (flight, title, drop, delivered)
- `tests/logic.test.mjs` — headless autopilot flies all eight drops and
  the home landing, plus stall, crash and crate-physics checks

Entered in [Make the best flight game](https://make.fun/bounty/best-flight-game-20261220-1200)
on make.fun. MIT licensed.
