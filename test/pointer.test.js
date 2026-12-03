'use strict';
// Where a relative move puts the cursor (app/pointer.js): never onto a point
// that is on no display, so a push past an edge cannot leave a hidden position
// off the screen for the way back to work off first.
const { test, assert } = require('./harness');
const { moveTarget } = require('../app/pointer');

// A display arrangement the way CoreGraphics reports one: rectangles in global
// coordinates, y growing downwards, the main display at the origin. `layout` is
// read on every question, so a test can change it between moves the way
// plugging in a monitor would.
function arrangement(layout) {
  const screens = {
    layout,
    asked: 0,
    displayAt(p) {
      screens.asked++;
      for (const d of screens.layout) {
        if (p.x >= d.x && p.x < d.x + d.w && p.y >= d.y && p.y < d.y + d.h) return d.id;
      }
      return null;
    },
    bounds(id) {
      const d = screens.layout.find((s) => s.id === id);
      return d ? { x: d.x, y: d.y, w: d.w, h: d.h } : null;
    },
    main() { return screens.layout.length ? screens.layout[0].id : 0; },
  };
  return screens;
}

const LAPTOP = { id: 1, x: 0, y: 0, w: 1440, h: 900 };
// A taller monitor to the right of it, its top 300 points lower.
const RIGHT = { id: 2, x: 1440, y: 300, w: 1920, h: 1080 };
// And one to the left, which puts negative x on the screen.
const LEFT = { id: 3, x: -1280, y: 0, w: 1280, h: 1024 };

// The cursor the way the server sees it on a Mac: what it reads back before
// each move is the point it posted last, not where macOS drew the cursor. That
// is what made the dead zone; with moveTarget in the way, the two never differ.
function cursor(screens, at) {
  let here = at;
  return {
    move(dx, dy) { here = moveTarget(here, { x: here.x + dx, y: here.y + dy }, screens); return here; },
    get at() { return here; },
  };
}

test('a move that stays on the screen goes exactly where it was asked to', () => {
  const s = arrangement([LAPTOP]);
  assert.deepStrictEqual(moveTarget({ x: 100, y: 100 }, { x: 130, y: 80 }, s), { x: 130, y: 80 });
  assert.strictEqual(s.asked, 1, 'one question to CoreGraphics on the common path');
});

test('a push past the top stops at the top, and the way back has no dead zone', () => {
  const c = cursor(arrangement([LAPTOP]), { x: 500, y: 40 });
  for (let i = 0; i < 10; i++) c.move(0, -2500);
  assert.deepStrictEqual(c.at, { x: 500, y: 0 });
  c.move(0, 20);
  assert.deepStrictEqual(c.at, { x: 500, y: 20 }, 'the first move down moves the cursor');
});

test('every edge and corner holds, at the last point on the display', () => {
  const s = arrangement([LAPTOP]);
  const from = { x: 700, y: 450 };
  assert.deepStrictEqual(moveTarget(from, { x: 700, y: 5000 }, s), { x: 700, y: 899 });
  assert.deepStrictEqual(moveTarget(from, { x: -5000, y: 450 }, s), { x: 0, y: 450 });
  assert.deepStrictEqual(moveTarget(from, { x: 9000, y: 450 }, s), { x: 1439, y: 450 });
  assert.deepStrictEqual(moveTarget(from, { x: -3000, y: -3000 }, s), { x: 0, y: 0 });
});

test('a slanted push against an edge slides along it', () => {
  const s = arrangement([LAPTOP]);
  assert.deepStrictEqual(moveTarget({ x: 500, y: 10 }, { x: 560, y: -50 }, s), { x: 560, y: 0 });
});

test('a move crosses onto the next display, and stops at that display’s far edge', () => {
  const s = arrangement([LAPTOP, RIGHT]);
  assert.deepStrictEqual(moveTarget({ x: 1400, y: 500 }, { x: 1600, y: 500 }, s), { x: 1600, y: 500 });
  // One flick over the whole of the right-hand monitor and beyond: it ends at
  // that monitor's far edge, not back at the border it started from. Clamped
  // to the display it started on, it would stop at the border every time.
  assert.deepStrictEqual(moveTarget({ x: 1400, y: 500 }, { x: 5000, y: 500 }, s), { x: 3359, y: 500 });
});

test('where the next display does not reach, the edge holds', () => {
  const s = arrangement([LAPTOP, RIGHT]);
  // At y=100 there is no monitor to the right of the laptop (it starts at 300).
  assert.deepStrictEqual(moveTarget({ x: 1400, y: 100 }, { x: 1600, y: 100 }, s), { x: 1439, y: 100 });
  // And under the laptop, which is shorter than the monitor beside it.
  assert.deepStrictEqual(moveTarget({ x: 1400, y: 880 }, { x: 1400, y: 1000 }, s), { x: 1400, y: 899 });
});

test('a display left of the main one, at negative x, is reachable and holds its own edge', () => {
  const s = arrangement([LAPTOP, LEFT]);
  assert.deepStrictEqual(moveTarget({ x: 20, y: 500 }, { x: -200, y: 500 }, s), { x: -200, y: 500 });
  assert.deepStrictEqual(moveTarget({ x: -1200, y: 500 }, { x: -9000, y: 500 }, s), { x: -1280, y: 500 });
});

test('an overshoot left by an older server comes back to the main display at once', () => {
  const c = cursor(arrangement([LAPTOP]), { x: 500, y: -3000 });
  c.move(0, 20);
  assert.deepStrictEqual(c.at, { x: 500, y: 0 });
  c.move(0, 20);
  assert.deepStrictEqual(c.at, { x: 500, y: 20 });
});

test('displays that come and go between moves are what the next move sees', () => {
  const s = arrangement([LAPTOP]);
  const c = cursor(s, { x: 1400, y: 500 });
  c.move(200, 0);
  assert.deepStrictEqual(c.at, { x: 1439, y: 500 }, 'one display: the right edge holds');

  s.layout = [LAPTOP, RIGHT]; // plugged in
  c.move(200, 0);
  assert.deepStrictEqual(c.at, { x: 1639, y: 500 }, 'plugged in: the move crosses onto it');

  s.layout = [LAPTOP]; // unplugged with the cursor on it: macOS has not moved it yet
  c.move(10, 0);
  assert.deepStrictEqual(c.at, { x: 1439, y: 500 }, 'unplugged: back onto the main display');
  c.move(-20, 0);
  assert.deepStrictEqual(c.at, { x: 1419, y: 500 }, 'and it moves at once');

  s.layout = [{ id: 1, x: 0, y: 0, w: 1024, h: 640 }]; // resolution changed
  c.move(0, 0);
  assert.deepStrictEqual(c.at, { x: 1023, y: 500 }, 'a smaller resolution is the new edge');
});

test('when CoreGraphics cannot tell, the move goes where it was asked to, as before', () => {
  const unknown = { displayAt: () => undefined, bounds: () => null, main: () => 1 };
  assert.deepStrictEqual(moveTarget({ x: 5, y: 5 }, { x: 5, y: -500 }, unknown), { x: 5, y: -500 });
  // Known at the target but not along the way: still nothing is guessed.
  const s = arrangement([LAPTOP]);
  const partial = { ...s, displayAt: (p) => (p.y === -500 ? null : undefined) };
  assert.deepStrictEqual(moveTarget({ x: 5, y: 5 }, { x: 5, y: -500 }, partial), { x: 5, y: -500 });
});

test('a display with no size (lid closed, nothing attached) clamps nothing', () => {
  const s = arrangement([{ id: 1, x: 0, y: 0, w: 0, h: 0 }]);
  assert.deepStrictEqual(moveTarget({ x: 5, y: 5 }, { x: 5, y: -500 }, s), { x: 5, y: -500 });
});
