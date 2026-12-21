// Replays the same round with different brains, off the main thread.
import { runRound } from './engine.js';

self.onmessage = (e) => {
  e.data.forEach((cfg, i) => self.postMessage({ i, r: runRound(cfg) }));
};
