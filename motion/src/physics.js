// Car physics: a single-track (bicycle) model with real tyre slip, downforce, drag, load transfer,
// a friction circle shared between braking/drive and cornering, lockups and wheelspin.
// Body frame: u = forward speed, vr = sideways speed (to the right), om = yaw rate (turning right is positive).

export const P = {
  m: 800, g: 9.81, rho: 1.2,
  ClA: 4.6, CdA: 1.4, aeroFront: .43, // downforce and drag areas (m²), front share of downforce
  power: 760e3, Fmax: 13500, // engine: 760 kW, traction-limited low gears
  mu: 1.9, Bmax: 47000, brakeFront: .62, // slick tyre peak friction, brake force at full pedal
  a: 1.95, b: 1.65, h: .28, Iz: 1150, roll: .015, // CoG to front/rear axle, CoG height, yaw inertia
};
const L = P.a + P.b, K = .5 * P.rho;
export const ERS_W = 120e3;

// the speed a car can carry through a corner of radius R (downforce grows with speed, so fast corners hold more g)
export function vCorner(R, mu = P.mu, aero = 1) { const k = K * P.ClA * aero / P.m, d = 1 / R - mu * k; return d <= 0 ? 200 : Math.sqrt(mu * P.g / d); }
export function maxBrake(v, mu = P.mu) { const grip = mu * (P.m * P.g + K * P.ClA * v * v); return (Math.min(P.Bmax, grip) + K * P.CdA * v * v) / P.m; }
export function maxAccel(v, mu = P.mu, power = 1) { const rear = mu * (P.m * P.g * P.a / L + K * P.ClA * v * v * (1 - P.aeroFront));
  return (Math.min(P.power * power / Math.max(v, 1), P.Fmax * power, rear) - K * P.CdA * v * v - P.roll * P.m * P.g) / P.m; }
// how much steering lock is available at speed u (a wheel, not a filter: it's how far a pad/keyboard full-lock maps to)
export const lockAt = u => .46 / (1 + (Math.abs(u) / 38) ** 1.6);

const pac = (al, B, C) => Math.sin(C * Math.atan(B * al)); // tyre force vs slip angle: rises, peaks, then falls away as it slides
// the rears are wider: more grip and stiffer, so at the limit the nose washes wide before the tail lets go (unless you're hard on the power)
export const TYRE = { fB: 13, fC: 1.4, rB: 19, rC: 1.3, rMu: 1.25 };

/* one integration step.
   ctl: { thr 0..1, brk 0..1, delta rad, tc, abs }
   env: { mu, power, aero, drag, ers (W), extra (N of resistance, e.g. gravel) } */
export function stepDyn(c, h, ctl, env) {
  let u = c.v, vr = c.vr || 0, om = c.om || 0; const sgn = u >= 0 ? 1 : -1;
  const down = K * P.ClA * env.aero * u * u, drag = (K * P.CdA * env.drag * u * u + P.roll * P.m * P.g + (env.extra || 0)) * sgn;
  const W = P.m * P.g, tr = P.m * (c.ax || 0) * P.h / L;
  const Fzf = Math.max(400, W * P.b / L + down * P.aeroFront - tr), Fzr = Math.max(400, W * P.a / L + down * (1 - P.aeroFront) + tr);
  const capF = env.mu * Fzf, capR = env.mu * TYRE.rMu * Fzr, ue = Math.max(Math.abs(u), 1);
  // longitudinal demands
  let drive = ctl.thr * Math.min((P.power * env.power + (env.ers || 0)) / ue, P.Fmax * env.power);
  if (ctl.thr < .05 && Math.abs(u) > 2) drive = -900 * (1 - ctl.brk * .8); // engine braking on the rear axle
  const Bm = P.Bmax * (env.brake || 1); let Fbf = ctl.brk * Bm * P.brakeFront, Fbr = ctl.brk * Bm * (1 - P.brakeFront), lockF = false, lockR = false, spin = false;
  // what each axle can still give in braking once it's holding the car in the corner (lateral force from the last step)
  const roomF = Math.sqrt(Math.max(0, capF * capF - Math.min(capF * .55, Math.abs(c.fyf || 0)) ** 2)), roomR = Math.sqrt(Math.max(0, capR * capR - Math.min(capR * .95, Math.abs(c.fyr || 0)) ** 2)); // fronts keep braking, rears keep the car straight
  if (Math.abs(u) < 3) { Fbf = Math.min(Fbf, capF * .97); Fbr = Math.min(Fbr, capR * .97); }
  else if (ctl.abs) { Fbf = Math.min(Fbf, Math.max(capF * .3, roomF * .95)); Fbr = Math.min(Fbr, capR * .72, Math.max(capR * .1, roomR * .9 - Math.max(0, -drive))); }
  else { if (Fbf > roomF) { lockF = true; Fbf = capF * .78; } if (Fbr - Math.min(0, drive) > roomR) { lockR = true; Fbr = capR * .78; } }
  // traction control keeps the rears hooked up: it only lets through what's left after the cornering load (lagged a step, like the real thing)
  if (ctl.tc) { const need = Math.min(capR * .9, Math.abs(c.fyr || 0)); drive = Math.min(drive, Math.max(capR * .12, Math.sqrt(Math.max(0, (capR * .92) ** 2 - need * need)))); }
  else if (drive > capR) { spin = true; drive = capR * .8; }
  const Fxr = drive - Fbr * sgn;
  // slip angles (low speed floor keeps it stable when nearly stopped)
  const ud = Math.max(Math.abs(u), 5), af = ctl.delta * sgn - Math.atan2(vr + P.a * om, ud) * 1, ar = -Math.atan2(vr - P.b * om, ud);
  // friction circle: whatever the tyre spends on braking/drive it can't use for cornering
  const latF = lockF ? capF * .3 : Math.sqrt(Math.max(0, capF * capF - Fbf * Fbf)), latR = lockR || spin ? capR * .42 : Math.sqrt(Math.max(0, capR * capR - Fxr * Fxr));
  const Fyf = latF * pac(af, TYRE.fB, TYRE.fC), Fyr = latR * pac(ar, TYRE.rB, TYRE.rC), cd = Math.cos(ctl.delta), sd = Math.sin(ctl.delta);
  const du = (Fxr - Fbf * sgn * cd - Fyf * sd - drag) / P.m + vr * om;
  const dvr = (Fyf * cd + Fyr) / P.m - u * om, dom = (P.a * Fyf * cd - P.b * Fyr) / P.Iz;
  const u0 = u; u += du * h; vr += dvr * h; om += dom * h;
  if (ctl.brk > .05 && ctl.thr < .05 && u0 > 0 && u < 0) u = 0; // brakes hold, they don't reverse you
  // at walking pace tyres don't slip: blend toward a plain kinematic car so parking-speed driving is sane
  const k = Math.min(1, Math.max(0, (Math.abs(u) - 1.5) / 4));
  if (k < 1) { const omK = u * Math.tan(ctl.delta) / L; om = om * k + omK * (1 - k); vr *= k; }
  c.ax = du; c.v = u; c.vr = vr; c.om = om; c.fyr = Fyr; c.fyf = Fyf;
  c.yaw -= om * h; const s = Math.sin(c.yaw), co = Math.cos(c.yaw);
  c.x += (s * u - co * vr) * h; c.z += (co * u + s * vr) * h;
  c.slideAmt = Math.max(0, (Math.max(Math.abs(af), Math.abs(ar)) - .12) * 7) + (lockF || lockR ? .7 : 0) + (spin ? .6 : 0);
  c.lockup = lockF || lockR; c.wheelspin = spin; c.yawRate = -om; c.slipR = ar; c.slipF = af;
}
