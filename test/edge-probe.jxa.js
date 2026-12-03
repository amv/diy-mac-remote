// A JXA script that pushes the pointer past every edge of the screen and checks
// that it stops there and comes straight back, and nothing else.
//
//   ./test/jxa-smoke.sh --edges          (which is how you should run it)
//
// The keeping-on-screen itself (app/pointer.js) is checked by `npm test` on any
// machine. What only a Mac can tell is whether the display questions it asks
// get answers through the JXA bridge (CGGetDisplaysWithPoint, CGDisplayBounds
// in app/sys-jxa.js), and whether macOS then puts the pointer where they say.
//
// It runs twice in the one process, with a pause between, so you can plug in or
// unplug a display, rearrange them or change a resolution in between: nothing
// about the displays is kept from one move to the next, and the second round is
// where that shows. Keep your hands off the trackpad while a round runs.
//
// It needs Accessibility for whatever runs it (your Terminal, if you run it
// there), the same as the mouse in the server.
//
// The bootstrap below is deliberately the same shape as app/host-jxa.js: read
// two modules by hand, build the loader out of them, install the platform layer
// on the global where app/sys.js looks for it.

ObjC.import('Foundation');
ObjC.import('CoreGraphics');

var GLOBAL = (typeof globalThis !== 'undefined') ? globalThis : Function('return this')();

function readText(path) {
  var s = $.NSString.stringWithContentsOfFileEncodingError($(path), $.NSUTF8StringEncoding, $());
  return (!s || s.isNil()) ? null : ObjC.unwrap(s);
}

function bootstrap(file) {
  var src = readText(file);
  if (src === null) throw new Error('cannot read ' + file);
  var module = { exports: {} };
  new Function('exports', 'module', '__filename', src)(module.exports, module, file);
  return module.exports;
}

var ROOT = ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey('DIY_MAC_REMOTE_ROOT'));
if (!ROOT) throw new Error('DIY_MAC_REMOTE_ROOT is unset — run test/jxa-smoke.sh instead');
var APP = ROOT + '/app';

var pathutil = bootstrap(APP + '/pathutil.js');
var loaderModule = bootstrap(APP + '/loader.js');
var loader = loaderModule.createLoader({
  readText: readText,
  exists: function (p) { return $.NSFileManager.defaultManager.fileExistsAtPath(p); },
  path: pathutil,
});
loader.define(APP + '/pathutil.js', pathutil);
loader.define(APP + '/loader.js', loaderModule);

var require = loader.requireFrom(APP);
var sys = require('./sys-jxa');
GLOBAL.__DIY_MAC_REMOTE_SYS__ = sys;
var input = require('./input');
var screens = sys.input.screens;

// Where the pointer is, read the same way the server reads it before a move.
function where() {
  var l = $.CGEventGetLocation($.CGEventCreate($()));
  return { x: Number(ObjC.unwrap(l.x)), y: Number(ObjC.unwrap(l.y)) };
}

function pt(p) { return Math.round(p.x * 10) / 10 + ',' + Math.round(p.y * 10) / 10; }

function describe(id) {
  var b = screens.bounds(id);
  return b ? 'display ' + id + ', ' + b.w + 'x' + b.h + ' at ' + b.x + ',' + b.y
           : 'display ' + id + ' (no bounds came back)';
}

var failures = 0;
function check(ok, what) {
  console.log((ok ? '  ok    ' : '  FAIL  ') + what);
  if (!ok) failures++;
  return ok;
}

var EDGES = [
  { name: 'top', dx: 0, dy: -1 },
  { name: 'bottom', dx: 0, dy: 1 },
  { name: 'left', dx: -1, dy: 0 },
  { name: 'right', dx: 1, dy: 0 },
];

function edgeOf(b, e) {
  if (e.dy < 0) return b.y;
  if (e.dy > 0) return b.y + b.h - 1;
  if (e.dx < 0) return b.x;
  return b.x + b.w - 1;
}

function round() {
  var start = where();
  var id = screens.displayAt(start);
  if (!check(id !== undefined, 'CoreGraphics says which display the pointer is on')) {
    console.log('        (the line just above says what the bridge answered)');
    return;
  }
  check(id !== null, 'the pointer starts on a display: ' +
        (id === null ? 'it is on none, at ' + pt(start) : describe(id)));
  console.log('        main ' + describe(screens.main()));

  for (var i = 0; i < EDGES.length; i++) {
    var e = EDGES[i];
    // Five of the largest move one op may carry: the overshoot that used to
    // pile up off the screen.
    for (var n = 0; n < 5; n++) {
      input.runMouse({ k: 'mv', dx: e.dx * 10000, dy: e.dy * 10000 });
      sys.input.sleep(0.03);
    }
    sys.input.sleep(0.1);
    var at = where();
    var d = screens.displayAt(at);
    var b = (d === null || d === undefined) ? null : screens.bounds(d);
    var coord = e.dy ? at.y : at.x;
    check(b !== null && Math.abs(coord - edgeOf(b, e)) < 0.5,
          'pushed past the ' + e.name + ' edge, it stops on it (at ' + pt(at) +
          (b ? ', ' + describe(d) : ', on no display') + ')');

    input.runMouse({ k: 'mv', dx: -e.dx * 40, dy: -e.dy * 40 });
    sys.input.sleep(0.1);
    var back = where();
    var moved = e.dy ? (at.y - back.y) * e.dy : (at.x - back.x) * e.dx;
    check(Math.abs(moved - 40) < 0.5,
          'and 40 points back moves it 40 points, with no dead zone (moved ' +
          Math.round(moved * 10) / 10 + ')');
  }

  // Back where it started, if that is still on a display.
  if (screens.displayAt(start) !== null) $.CGWarpMouseCursorPosition($.CGPointMake(start.x, start.y));
}

console.log('Pushing the pointer past every edge. Hands off the trackpad...');
sys.input.sleep(1);
console.log('');
console.log('Round 1');
round();

var PAUSE = 30;
console.log('');
console.log('Now change your displays if you can: plug one in or unplug one, drag');
console.log('them around in System Settings > Displays, or change a resolution.');
console.log('Then hands off again. Round 2, in this same process, in ' + PAUSE + ' seconds');
console.log('(Ctrl-C to stop here).');
for (var s = PAUSE; s > 0; s -= 5) {
  console.log('  ' + s);
  sys.input.sleep(5);
}
console.log('');
console.log('Round 2');
round();

console.log('');
if (failures) {
  console.log(failures + ' check(s) failed. Paste everything above into the conversation.');
  throw new Error(failures + ' check(s) failed');
}
console.log('All good: the pointer stops at every edge and comes straight back,');
console.log('before and after the displays changed.');
undefined;
