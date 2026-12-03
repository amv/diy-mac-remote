'use strict';
// The page's batching of input (public/index.html, `Batcher`), run as it is in
// the page with a hand-cranked timer and a network whose answers the test lets
// through one at a time.
const fs = require('fs');
const vm = require('vm');
const path = require('path');
const { test, assert } = require('./harness');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);

const Batcher = (() => {
  const src = scripts.find((s) => /var Batcher = /.test(s));
  const ctx = { Promise };
  vm.createContext(ctx);
  vm.runInContext(src + '\nthis.Batcher = Batcher;', ctx);
  return ctx.Batcher;
})();

// A phone with a Batcher. `sent` is every request in order (plain arrays, so they
// compare across the vm boundary); `answer()` lets the oldest unanswered one
// through; `tick()` fires the timer if one is set.
function phone(opts = {}) {
  const p = { sent: [], waiting: [], timers: [] };
  p.b = Batcher.create({
    send: (ops) => {
      p.sent.push(JSON.parse(JSON.stringify(ops)));
      return new Promise((resolve, reject) => p.waiting.push({ resolve, reject }));
    },
    setTimeout: (fn, ms) => { p.timers.push({ fn, ms }); },
    windowMs: 0,
    maxOps: opts.maxOps || 32,
    maxBytes: opts.maxBytes || 16 * 1024,
  });
  p.tick = () => {
    const t = p.timers.shift();
    if (t) t.fn();
    return t;
  };
  p.answer = async (fail) => {
    const w = p.waiting.shift();
    if (fail) w.reject(new Error('offline')); else w.resolve();
    await new Promise((r) => setImmediate(r)); // let the batcher see the answer
  };
  return p;
}

const key = (text) => ({ t: 'k', b: { text } });
const down = { t: 'm', k: 'dn', btn: 'l' };
const up = { t: 'm', k: 'up', btn: 'l' };
const mv = (dx, dy) => ({ t: 'm', k: 'mv', dx, dy });

test('input from one event goes as one request, once the event is handled', () => {
  const p = phone();
  p.b.op(key('a'));
  p.b.op(key('b'));
  p.b.move(3, 4);
  assert.strictEqual(p.sent.length, 0, 'nothing while the event is still being handled');
  assert.strictEqual(p.timers.length, 1, 'one timer for the whole burst');
  assert.strictEqual(p.timers[0].ms, 0);
  p.tick();
  assert.deepStrictEqual(p.sent, [[key('a'), key('b'), mv(3, 4)]]);
});

test('nothing new goes while a request is out; what piled up goes when it is answered', async () => {
  const p = phone();
  p.b.move(5, 0);
  p.tick();
  p.b.move(1, 0); p.b.move(2, 0); p.b.op(key('x')); p.b.move(0, 7);
  assert.strictEqual(p.timers.length, 0, 'no timer while a request is out');
  assert.strictEqual(p.sent.length, 1);
  await p.answer();
  assert.strictEqual(p.sent.length, 2, 'sent straight away, without another window');
  assert.deepStrictEqual(p.sent[1], [mv(3, 0), key('x'), mv(0, 7)]);
  await p.answer();
  assert.strictEqual(p.sent.length, 2, 'and then quiet');
  assert.strictEqual(p.timers.length, 0);
});

test('a drag made while a request is out still arrives as a drag', async () => {
  const p = phone();
  p.b.op(key('a'));
  p.tick();
  p.b.move(10, 0);
  p.b.op(down);
  p.b.move(40, 20);
  p.b.move(60, 30);
  p.b.op(up);
  p.b.move(-5, 0);
  await p.answer();
  assert.deepStrictEqual(p.sent[1], [mv(10, 0), down, mv(100, 50), up, mv(-5, 0)]);
});

test('slow movement keeps its fractions, and is not rounded towards one side', async () => {
  const p = phone();
  // 0.4 at a time rounds to nothing on its own, every time.
  for (let i = 0; i < 5; i++) {
    p.b.move(0.4, -0.4);
    p.tick();
    if (p.waiting.length) await p.answer();
  }
  const total = p.sent.flat().reduce((a, o) => ({ dx: a.dx + o.dx, dy: a.dy + o.dy }), { dx: 0, dy: 0 });
  assert.deepStrictEqual(total, { dx: 2, dy: -2 });
  // Math.round(2.5) is 3 but Math.round(-2.5) is -2: there and back must net zero.
  const q = phone();
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    q.b.move(i % 2 ? -2.5 : 2.5, 0);
    q.tick();
    if (q.waiting.length) await q.answer();
  }
  for (const batch of q.sent) for (const o of batch) sum += o.dx;
  assert.strictEqual(sum, 0);
});

test('scrolling merges too, and keeps its own place in the order', async () => {
  const p = phone();
  p.b.scroll(1.5);
  p.b.scroll(1.6);
  p.b.op(key('a'));
  p.b.scroll(-4);
  p.tick();
  assert.deepStrictEqual(p.sent[0], [{ t: 'm', k: 'sc', dy: 3 }, key('a'), { t: 'm', k: 'sc', dy: -4 }]);
});

test('a big pile goes in several requests of at most maxOps, in order, one at a time', async () => {
  const p = phone({ maxOps: 4 });
  for (let i = 0; i < 10; i++) p.b.op(key(String(i)));
  p.tick();
  assert.strictEqual(p.sent.length, 1);
  await p.answer();
  await p.answer();
  assert.strictEqual(p.waiting.length, 1, 'never more than one out');
  await p.answer();
  assert.deepStrictEqual(p.sent.map((b) => b.length), [4, 4, 2]);
  assert.deepStrictEqual(p.sent.flat().map((o) => o.b.text).join(''), '0123456789');
});

test('a request stays under maxBytes, and one larger operation still goes, alone', async () => {
  const p = phone({ maxBytes: 100 });
  const big = key('x'.repeat(500));
  p.b.op(key('a')); p.b.op(key('b')); p.b.op(big); p.b.op(key('c'));
  p.tick();
  await p.answer(); await p.answer(); await p.answer();
  assert.deepStrictEqual(p.sent, [[key('a'), key('b')], [big], [key('c')]]);
});

test('bytes are counted as UTF-8, as they go on the wire', () => {
  assert.strictEqual(Batcher.utf8Length('a'), 1);
  assert.strictEqual(Batcher.utf8Length('ä'), 2);
  assert.strictEqual(Batcher.utf8Length('€'), 3);
  assert.strictEqual(Batcher.utf8Length('🙂'), 4);
  assert.strictEqual(Batcher.utf8Length('a🙂ä'), 7);
});

test('a request that fails does not jam the ones after it', async () => {
  const p = phone();
  p.b.op(key('a'));
  p.tick();
  p.b.op(key('b'));
  await p.answer(true);
  assert.deepStrictEqual(p.sent, [[key('a')], [key('b')]]);
  await p.answer();
  p.b.op(key('c'));
  assert.strictEqual(p.timers.length, 1, 'back to sending at once when things are quiet');
});

test('a timer with only a fraction to send sends nothing', () => {
  const p = phone();
  p.b.move(0.2, 0);
  p.tick();
  assert.strictEqual(p.sent.length, 0);
  p.b.move(0.4, 0);
  p.tick();
  assert.deepStrictEqual(p.sent, [[mv(1, 0)]]);
});

test('the page itself sends at once: no waiting window', () => {
  assert.match(html, /Batcher\.create\(\{[\s\S]*?windowMs: 0,/);
});
