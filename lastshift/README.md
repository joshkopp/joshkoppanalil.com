# THE LAST SHIFT

Co-op multiplayer horror game (1–4 players) at `/lastshift/`. Hidden: type `horror` into the homepage access code box.

## How it works

- **Rendering:** three.js 0.160 (loaded from unpkg via import map), post-processing (bloom + a VHS/film shader), flashlight shadows, fog, dust motes.
- **Rooms:** Supabase Realtime on the existing `casino` project. One channel per room: `lastshift-<CODE>`.
  - *Presence* holds who is in the room, their name, ready state and phase (`lobby` / `game`).
  - *Broadcast* carries everything else: chat, player state (~7 Hz), world state, effects, requests and WebRTC voice signalling.
  - No database tables or migrations are needed. The publishable key is public by design.
- **Authority:** the host's browser (whoever joined the room first) runs the monster AI, the world state (items, doors, fuses, power, exits, downed/revived/taken) and win/lose checks. Other clients send requests (`req`) and render the host's state. If the host disconnects, the next player in join order takes over from the last replicated state automatically.
- **Voice:** WebRTC mesh between players (STUN only), signalled over the room channel. Volume falls off with distance and is muffled through walls. The monster can hear players who talk.
- **Audio:** every sound is synthesized with Web Audio. There are no sound files.
- **Assets:** reuses the PBR textures in `/fps/tex/`; everything else (creature, players, props, signs) is procedural.

## Files

| File | What it does |
| --- | --- |
| `index.html` | UI: menu, lobby, settings, HUD, keypad, end screens |
| `js/main.js` | Game client: rounds, host authority, player controller, interaction, director, HUD |
| `js/map.js` | The 6 map layouts, difficulty table, per-round randomization, collision, line of sight, A* pathfinding |
| `js/world.js` | Builds and animates the 3D facility (per-map themes, walls, doors, props, lamps, decals) |
| `js/monster.js` | Creature, R-7 robot and Passenger models + host-side AI (one per monster) (roam, investigate, chase, search, locker grab, leave, stalking) |
| `js/net.js` | Supabase room transport (+ local test transports) |
| `js/voice.js` | Proximity voice chat |
| `js/audio.js` | Synthesized positional audio |
| `js/players.js` | Teammate avatars + VHS shader |

## Setup / running locally

Nothing to install. Serve the repo root with any static server (`python3 -m http.server`) and open `/lastshift/`. ES modules need `http://`, not `file://`.

Test flags (not linked anywhere):
- `?offline`: single player with no network.
- `?bc`: two tabs in the same browser talk over `BroadcastChannel` instead of Supabase.
- `?room=CODE`: prefills the join code (this is what the lobby's **Link** button copies).

If Supabase Realtime ever stops connecting, check the project is not paused and that Realtime allows public channels (the casino chat uses the same setting).

## Maps

The host picks the map and difficulty in the lobby (synced to everyone through presence). Every map uses the same objective chain below, just with different buildings, wording and hiding spots.

| Map | Setting | Notes |
| --- | --- | --- |
| St. Agnes Memorial | Hospital | The original. Lots of lockers. |
| The Grand Vesper | Hotel | Long guest halls, ballroom, wardrobes, flooded service level. |
| Halcyon Research Site | Lab | Ring corridor around an open lab, containment sublevel, sideways access ramp. |
| Ashgrove Mall | Mall | Wide-open concourse, parking garage with cars and pillars, few hiding spots. |
| The Computer Lab | School | The easy map. Computer labs, library, robotics lab, server room. The monster is R-7, the robotics club's robot. Parts only spawn inside labelled rooms (never hallways or tunnels), they glow with a light column, the objective list names the room each part is in, hints recharge twice as fast, and the halls are full of lockers. |
| Blackwood International | Airport | The hard map. Two monsters (the Passengers: tall, pale, faces that split open, drop to all fours to chase). The terminal lights are on from the start, so you can see across the whole open concourse, and they can see you. Gates and shops open straight onto the concourse, luggage lockers and restroom stalls to hide in, baggage handling and cargo below. The two spread out instead of hunting as a pack, and the second one waits a few seconds at the start. |

## Difficulty

`DIFFS` in `map.js`: Easy, Normal, Hard, Nightmare. Changes creature speed (and whether it can outrun a sprint), sight and hearing range, aggression, bleed-out time, flashlight drain, spare batteries, revive time, how long it lingers near a hiding spot, and the grace period after leaving one.

## Hiding

The creature no longer camps hiding spots. If it didn't see you climb in, it sniffs around for a while (the difficulty's `patience`), then walks somewhere far away and avoids that area for a bit. Players who come out of a spot it didn't see them enter get a few seconds where it can't spot them. If it *did* see you climb in, it still drags you out.

## No camping

The monsters don't wait outside your hiding spot. Hanging around near someone who's hiding runs out its patience (Easy 3s, Normal 4.5s, Hard 6s, Nightmare 8s; twice as fast if it's standing still), then it walks far away. It never picks a wander destination near a spot someone is hiding in, and if it lost you right where you hid, it gives up after a short look around. With two monsters, when one gives up on a spot the other stays away from it too. If it *saw* you get in, it can still drag you out.

## Hints

Press **H** (or the **?** button on touch screens) for a hint. It points an arrow along the walking route to the nearest thing the team needs next (a fuse, the breaker, the keycard, the monitor, the valve, the cutters, the keypad or grate, then the open exit), says which room it's in and whether to go up or downstairs, and plays a ping from that spot. Cooldown: 12s on Easy, 25s Normal, 45s Hard, 70s Nightmare (halved on The Computer Lab). On Easy difficulty and on The Computer Lab, the objective list also names the room each missing part is in.

## Danger bar

Top of the HUD. Measures the creature's walking distance to you (A* path, so walls and floors count), and turns red with "IT SEES YOU" when it's chasing you. Works while hiding.

## Gameplay loop

1. Find 3 fuses and install them at the breaker in Electrical (basement). That restores power, and the creature gets more aggressive.
2. Pick an exit:
   - **Main gate:** get the security keycard, open Security, read the exit code on the monitor, and enter it at the reception keypad.
   - **Sewer:** open the drain valve in the Boiler Room (needs power), find bolt cutters, and cut the grate in the tunnels.
3. Everyone still standing has to reach the exit. Downed players bleed out after 60s unless a teammate holds E on them.

Each round randomizes item spots, the exit code, which hidden passages exist, which doors start open, where the monster spawns, lamp failures, wall writing and scare timing.
