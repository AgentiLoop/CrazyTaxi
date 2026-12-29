// How often the game is drawn. A computer that keeps up with its screen draws every picture. One that cannot would show some
// for two of the screen's turns and some for three, so there about every second turn of a 60 Hz screen gets one: 31 a second,
// which leaves room for one that is late.
// So that this holds in the busy streets too, its pictures are made of fewer pixels if they take nearly all of that time.
//
// Another size of the canvas can hold a slow computer up for a second. So the size is chosen once, soon after the start, and
// kept for the next time.
const PERIOD = 1000 / 31;
const EARLY = 4;            // ms before a picture's time that count as on time: the screen's turns do not fall exactly there
const LOOK = 1000;          // ms that pictures are counted for
const KEEPS_UP = 48;        // a second
const UNSEEN = 12;          // with so few the page is behind another one: that says nothing about the computer
const LATE = 29.5;
const ROOM = 27.5;          // ms that a picture may take where the game begins, as others take longer
const BY_PIXELS = 0.7;      // how much of a picture's time goes with its pixels
const LEAST = 0.5;          // of the pixels
const NAME = 'taxi-pace';

export class Pace {
  /** onSlow: once, when the pictures become even; onSize: when `share`, of the pixels there would be, is another. store: localStorage, or nothing. */
  constructor(onSlow, onSize, store = null) {
    this.onSlow = onSlow;
    this.onSize = onSize;
    this.store = store;
    this.isEven = false;
    this.size = '';
    this.share = 1;
    this.begin('');
  }

  /** From the start, for a window of that size. */
  begin(size) {
    this.start = this.last = null;
    this.count = this.slow = this.best = 0;
    this.isKnown = false;
    this.isEven = false;
    this.share = 1;
    this.size = size;
    try {
      const kept = JSON.parse((this.store && this.store.getItem(NAME)) || 'null');
      if (kept && kept.size === size && kept.share >= LEAST && kept.share <= 1) { this.share = kept.share; this.isKnown = true; }
    } catch { /* then it is found out again */ }
  }

  /** Whether the picture is to be drawn at `now`, requestAnimationFrame's time. */
  isDue(now) {
    if (this.isEven && now < this.due - EARLY) return false;
    if (this.isEven) this.due = Math.max(this.due + PERIOD, now + PERIOD / 2);
    if (this.start === null || now - this.last > 300) { this.start = now; this.count = 0; }     // it stood still: loading, or paused
    else this.count++;
    this.last = now;
    if (now - this.start >= LOOK) this.judge(this.count * 1000 / (now - this.start), now);
    return true;
  }

  judge(rate, now) {
    this.start = now;
    this.count = 0;
    if (rate >= (this.isEven ? LATE : KEEPS_UP)) {
      this.slow = 0;
      if (!this.isEven && this.isKnown) this.choose(1);     // it was slow another time only
      return;
    }
    if (rate < UNSEEN) { this.slow = 0; return; }
    this.best = this.slow++ ? Math.max(this.best, rate) : rate;
    if (this.slow < (this.isEven ? 4 : 3)) return;
    this.slow = 0;
    if (this.isEven) { this.choose(this.share * 0.85); return; }
    this.isEven = true;
    this.due = now + PERIOD;
    this.onSlow();
    if (this.isKnown) return;
    const took = 1000 / this.best;
    this.choose(Math.min(1, 1 - (took - ROOM) / (took * BY_PIXELS)));
  }

  choose(share) {
    share = Math.max(LEAST, Math.round(share * 100) / 100);
    const isOther = share !== this.share;
    this.share = share;
    this.isKnown = this.isEven;
    try { if (this.store) { if (this.isEven) this.store.setItem(NAME, JSON.stringify({ size: this.size, share })); else this.store.removeItem(NAME); } } catch { /* full, or forbidden */ }
    if (!isOther) return;
    this.start = null;      // the canvas takes a moment
    this.onSize();
  }
}
