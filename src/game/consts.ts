/**
 * The bowling centre, in metres. x across the lanes, y up (0 = lane surface),
 * z along them: the foul line is z = 0 and the pins are down at -z, 60 ft away.
 *
 * Lane, gutter, pin and ball sizes are the regulation ones (USBC): a 41.5 in
 * lane, 9.25 in gutters, 15 in pins on 12 in centres, an 8.5 in ball.
 */

export const FT = 0.3048;
export const IN = 0.0254;

export const LANES = 4;
export const LANE_W = 41.5 * IN;            // 1.054
export const GUTTER_W = 9.25 * IN;          // 0.235
/** the capping between one lane's gutter and the next */
export const CAP_W = 0.16;
export const LANE_PITCH = LANE_W + 2 * GUTTER_W + CAP_W;
export const laneX = (i: number) => (i - (LANES - 1) / 2) * LANE_PITCH;

export const FOUL_Z = 0;
/** the 1 pin: 60 ft from the foul line */
export const HEAD_PIN_Z = -60 * FT;
export const PIN_SPACING = 12 * IN;
export const PIN_ROW = PIN_SPACING * Math.sqrt(3) / 2;
/** the pin deck ends 34 3/16 in past the head pin, then the pit */
export const DECK_END_Z = HEAD_PIN_Z - 34.1875 * IN;
export const PIT_BACK_Z = DECK_END_Z - 0.78;
/** deep enough that pins knocked into the pit drop out of sight behind the deck */
export const PIT_FLOOR_Y = -0.6;
/** the oil pattern: the ball skids through the first 40 ft, then hooks */
export const OIL_END_Z = -40 * FT;
/** the kickbacks (side boards at the pins) start a little before the head pin */
export const KICKBACK_Z = HEAD_PIN_Z + 0.95;
export const APPROACH_Z = 15 * FT;
/** gutters are half-pipes, as wide as they are deep x2 */
export const GUTTER_R = GUTTER_W / 2;

export const BALL_R = 8.5 * IN / 2;         // 0.108
export const BALL_MASS = 6.35;              // 14 lb
/** radius of gyration: a typical modern ball */
export const BALL_RG = 0.0655;

export const PIN_H = 15 * IN;
export const PIN_MASS = 1.53;
/** centre of mass above the base: a touch lower than a real pin's 0.145, so they're steadier */
export const PIN_CG = 0.128;
/** principal inertias about the CG (across, along the pin's axis) */
export const PIN_I_ACROSS = 0.0125;
export const PIN_I_AXIS = 0.0022;

/** the ten spots, 1 to 10, as [x, z] relative to the lane centre */
export const PIN_SPOTS: [number, number][] = (() => {
  const s = PIN_SPACING, r = PIN_ROW, h = HEAD_PIN_Z;
  return [
    [0, h],
    [-s / 2, h - r], [s / 2, h - r],
    [-s, h - 2 * r], [0, h - 2 * r], [s, h - 2 * r],
    [-1.5 * s, h - 3 * r], [-s / 2, h - 3 * r], [s / 2, h - 3 * r], [1.5 * s, h - 3 * r],
  ];
})();
export const FULL_RACK = 0b1111111111;

/** the ball return, between lanes 1 & 2 and 3 & 4, on the approach */
export const RETURN_Z = 1.0;

/** the camera standing on the approach */
export const CAMERA = { y: 1.42, z: 3.05, lookY: 0.12, lookZ: -12 };
/** where the held ball sits: the vertical plane it moves on, and its limits */
export const HAND_Z = 1.55;
export const HAND_X = 0.44;

export const COUNTDOWN = 3;
export const FRAMES = 10;

/** neon by lane: pink, green, blue, violet */
export const ACCENTS = [0xff3fa4, 0x39ff88, 0x3fb6ff, 0xb46bff];
export const NEON = { pink: 0xff3fa4, green: 0x39ff88, blue: 0x3fb6ff };
