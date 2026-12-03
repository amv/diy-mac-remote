'use strict';

// Where a relative mouse move should put the cursor.
//
// The phone sends deltas, and the host turns each one into an absolute point:
// where the cursor is, plus the delta. macOS draws the cursor clamped to the
// screen, but the position the next move reads back is the point that was
// posted, not where the cursor was drawn. So a push past an edge leaves a
// hidden position off the screen, every further push piles onto it, and the
// way back starts with a dead zone as long as the overshoot: the cursor sits at
// the top while the finger travels down. The cure is never to post a point
// that is on no display. A move that would leave the screen stops at the edge
// of the display it was last on, and slides along that edge.
//
// The display arrangement is asked afresh on every move and never kept, so a
// display plugged in, unplugged, rearranged or switched to another resolution
// while the server runs is simply what the next move sees. `screens` is how
// the host (app/sys-jxa.js) answers:
//
//   displayAt(point)  the display under a point: its id, null if the point is
//                     on no display, or undefined if that cannot be told
//   bounds(id)        that display's rectangle in global coordinates,
//                     { x, y, w, h } (y grows downwards), or null
//   main()            the main display's id
//
// It is kept apart from the host so it can be checked without a Mac
// (test/pointer.test.js).

// Halvings of the path when looking for the display a move left the screen
// from. Twelve narrow the longest move one op can make (10 000 points on each
// axis, app/input.js) to under 4 points, far finer than any display.
var STEPS = 12;

function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

function along(from, to, t) {
  return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
}

// The display a move was on when it left the screen: the path from `from` to
// `to` is halved towards the last point of it that is on a display. Asking for
// the display under `from` alone would not do. A quick flick that crosses onto
// the next monitor and past its far edge in one move belongs at that far edge,
// and clamped to the display it started on it would stop at the border, every
// time, however often it was repeated. null if `from` is itself on no display;
// undefined if the displays could not be told.
function displayLeftFrom(from, to, screens) {
  var id = screens.displayAt(from);
  if (id === null || id === undefined) return id;
  var on = 0, off = 1;
  for (var i = 0; i < STEPS; i++) {
    var t = (on + off) / 2;
    var d = screens.displayAt(along(from, to, t));
    if (d === undefined) return undefined;
    if (d === null) { off = t; } else { on = t; id = d; }
  }
  return id;
}

function moveTarget(from, to, screens) {
  var onto = screens.displayAt(to);
  // On a display (another monitor than the cursor is on now is how the pointer
  // crosses between them), or no way to tell: then the move goes where it was
  // asked to, as it always did.
  if (onto !== null) return to;
  var id = displayLeftFrom(from, to, screens);
  if (id === undefined) return to;
  // A cursor already on no display is a hidden position left off the screen
  // (by a server without this fix, or by a display that has just gone away).
  // The main display is where it comes back to, at once.
  var b = screens.bounds(id === null ? screens.main() : id);
  if (!b || !(b.w > 0) || !(b.h > 0) || !isFinite(b.x) || !isFinite(b.y)) return to;
  return {
    x: clamp(to.x, b.x, b.x + b.w - 1),
    y: clamp(to.y, b.y, b.y + b.h - 1),
  };
}

module.exports = { moveTarget: moveTarget };
