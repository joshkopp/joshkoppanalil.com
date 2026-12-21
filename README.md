# joshkoppanalil.com

The source for my personal site, [joshkoppanalil.com](https://joshkoppanalil.com). It's a portfolio plus the projects themselves: machine-learning demos and security and study tools, all running client-side.

## Highlights

| Project | What it is | Path |
| --- | --- | --- |
| Monyx | Voice-first dollar wallet on Solana | [monyx.pro](https://www.monyx.pro) |
| FRC Match Predictor | XGBoost model that predicts FIRST Robotics match winners | [Streamlit app](https://frc-predictor-c8bkzggpngxjfjmcdfntmr.streamlit.app/) |
| Brilliant Response | Screenshot a text, get three replies in the vibe you pick | `/brilliant/` |
| Chemistry Lab | Lewis structures, VSEPR shapes and a 3D view for 510 compounds | `/lds/` |
| Argument Map | Turns a debate case into a graph of claims, evidence and weak links | `/argmap/` |
| Digit Classifier | A neural network I trained on MNIST, running in the browser | `/digits/` |
| FRC Note Detector | YOLO model I trained to find Crescendo notes in photos, running in the browser | `/frcvision/` |
| Password Checker | Entropy-based strength checker that catches common patterns | `/password/` |
| Sorting Library | 38 sorting algorithms, visualized and raced | `/sorting/` |
| Tree Lab | Animated explainer of random forests and gradient boosting | `/treelab/` |
| Room Mapper | One chirp measures a room's reverb and rough size; two stacked phones map the walls | `/room/` |
| Beam | Sends a file from a screen to a phone by light. QR modes for any phone (Mega, Giga, Tera and Peta put six or eight QR codes on screen at once), a RaptorQ fountain code (Rust compiled to WebAssembly) so the phone needs just the file's own packet count, a Fill button that gives the code the whole screen (turned sideways on phones), an offer to send big photos as smaller copies, plus Turbo (8 colors, 60 fps), Hyper and Ludicrous (64 colors): a custom widescreen barcode with tear-proof tiles, soft-decision LDPC error correction (on the GPU via WebGPU where that's faster), zstd compression (WebAssembly), and a decoder that learns the camera's color mixing, blur and lighting on every frame. Auto mode listens for the phone's short high-pitched status chirps and climbs to the fastest mode it can keep up with. Works offline once visited (service worker), has a hidden receiver debug readout (`/beam/#debug`), and an Audio mode that sends short messages as sound on six channels, optionally locked with a code (AES) | `/beam/` |
| Auto Tag | Robots play tag on a field with a ramp platform and hills, using only their own late, noisy, limited cameras. Each sighting (range, bearing, elevation) becomes x, y, z, floating ones are thrown out, the Hungarian algorithm matches sightings to memory, and a two-model (IMM) Kalman filter tracks red balls that speed up, slow down and turn. Bounce-aware prediction, catch-soonest choices, A* routes, searching, glances, a tagged-join-in mode with team radio, and a live panel showing every number it works out | `/autotag/` |

All projects are listed at [joshkoppanalil.com/allproj](https://joshkoppanalil.com/allproj/).

## Tech

Plain HTML, CSS and JavaScript with no build step, hosted on GitHub Pages. The homepage uses GSAP and canvas particles; a few projects call small serverless functions (Supabase Edge Functions) for AI features.

## Run it locally

```sh
python3 -m http.server 8000
# then open http://localhost:8000
```

## Contact

josh.koppanalil@gmail.com
