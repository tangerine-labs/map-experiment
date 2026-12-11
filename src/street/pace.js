// How finely the picture is drawn, so that every frame is done in time for the
// screen: 60 a second. The picture is drawn at a share of the screen's own
// pixels along a side, and the share follows the frames. When they come late
// it goes down at once. Nothing says how much room there is when they come in
// time, so going up is a trial: after a calm while a picture a good deal
// larger is drawn for a few seconds. If that holds, a picture a little larger
// is kept, which then has room to spare; if frames come late, it goes back to
// what it was at once, and from then on trials are twice as far apart. Plain
// arithmetic: no three and no browser here.

const LATE = 25; // ms: a frame that took longer missed its turn on a screen of 60 a second
const SLOW = 17.6; // ms: frames this long on the whole are fewer than 57 a second, with none of them late by itself
const ENOUGH = 20; // frames it takes to say what most of them are
const WINDOW = 1000; // ms of frames looked back at
const TOO_MANY = 6; // late frames in the window: one alone is a hiccup, not the picture's size
const HALVED = 30; // ms: frames this long on the whole are shown at half the rate or worse
const SETTLE = 500; // ms after a change that are not counted: the change itself costs a frame or two
const CALM = 15000; // ms without trouble before a larger picture is tried
const PATIENCE = 960000; // ms at most between trials
const TRIAL = 3000; // ms the larger picture of a trial has to hold
const TRIED = 1.5; // times the share, in a trial: more than twice the pixels, since some streets cost a good deal more than others
const KEPT = 1.1; // times the share, after a trial that held
const FAILED = 2; // late frames that end a trial
const GLANCE = 250; // ms after a trial starts that are not counted: it is to be over fast if it fails
const FEW = 10; // frames it takes to say that a trial is slow on the whole
const STEP = 0.05; // the share moves in steps of this

const stepped = (share) => Math.round(share / STEP) * STEP;
const tidy = (share) => Math.round(share * 100) / 100;

/** The share of the screen's pixels along a side that makes `pixels` of `width` by `height` at pixel ratio `ratio`, 1 at most. */
export function shareFor(pixels, width, height, ratio) {
  return tidy(Math.min(1, Math.max(STEP, Math.floor(Math.sqrt(pixels / Math.max(1, width * height * ratio * ratio)) / STEP + 1e-6) * STEP)));
}

/**
 * `share` is where to start, between `least` and `most`. Returns
 *
 *   share                  the share of the screen's pixels along a side to draw now
 *   frame(interval, now)   tell it of a frame: the ms between the graphics card finishing the one before
 *                          and this one, at time `now` (ms). Returns the new share if it changed, or null
 */
export function createPace({ share = 1, least = 0.3, most = 1 } = {}) {
  let frames = []; // [now, interval]
  let quiet = -Infinity; // frames before this are not counted
  let changed = null; // when the share last changed, or since when frames are watched
  let wait = CALM;
  let trial = null; // { from, until }: a larger picture being tried
  const set = (to, now, settle = SETTLE) => {
    pace.share = tidy(Math.min(most, Math.max(least, to)));
    frames = [];
    quiet = now + settle;
    changed = now;
    return pace.share;
  };
  const pace = {
    share: tidy(Math.min(most, Math.max(least, share))),
    frame(interval, now) {
      changed ??= now;
      if (now < quiet) return null;
      frames.push([now, interval]);
      while (now - frames[0][0] > WINDOW) frames.shift();
      const late = frames.filter(([, ms]) => ms > LATE).length;
      // What the frames come to but for the two longest, which may be hiccups: frames can all be a little
      // late without any being a whole turn late, where the screen keeps no strict time.
      const sorted = frames.map(([, ms]) => ms).sort((a, b) => a - b);
      const usual = sorted.slice(0, Math.max(1, sorted.length - 2)).reduce((sum, ms) => sum + ms, 0) / Math.max(1, sorted.length - 2);
      const slow = frames.length >= (trial ? FEW : ENOUGH) && usual > SLOW;
      if (trial) {
        const { from, until } = trial;
        if (late >= FAILED || slow) {
          // Too large: back to what it was, and longer until the next.
          trial = null;
          wait = Math.min(PATIENCE, wait * 2);
          return set(from, now);
        }
        if (now < until) return null;
        trial = null;
        return set(Math.max(from + STEP, stepped(from * KEPT)), now);
      }
      if (late >= TOO_MANY || slow) {
        if (pace.share <= least) {
          frames = [];
          return null;
        }
        // Smaller by a quarter along a side if the frames are shown at half the rate, by an eighth if they are a little late.
        const factor = usual >= HALVED ? 0.75 : 0.875;
        wait = CALM * 2; // things have changed: what failed before may hold now
        return set(Math.min(pace.share - STEP, stepped(pace.share * factor)), now);
      }
      if (pace.share < most && now - changed >= wait && late === 0 && usual <= SLOW) {
        trial = { from: pace.share, until: now + GLANCE + TRIAL };
        return set(Math.max(pace.share + STEP, stepped(pace.share * TRIED)), now, GLANCE);
      }
      return null;
    },
  };
  return pace;
}
