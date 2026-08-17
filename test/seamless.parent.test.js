'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.join(__dirname, '..');
const LIB = ['lib/postmessage/postmessage.js', 'src/seamless.base.js', 'src/seamless.connection.js', 'src/seamless.parent.js']
  .map((p) => fs.readFileSync(path.join(ROOT, p), 'utf8'))
  .join('\n;\n');

const PARENT_ORIGIN = 'https://portal.example';

function setup() {
  const nav = { count: 0 };
  const vc = new VirtualConsole();
  vc.on('jsdomError', (err) => {
    if (/navigation/i.test(err.message)) nav.count++;
  });
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: PARENT_ORIGIN + '/',
    runScripts: 'dangerously',
    virtualConsole: vc,
  });
  dom.window.eval(LIB);
  return { win: dom.window, nav: nav, close: () => dom.window.close() };
}

// Register a child iframe exactly as consumers do: window.seamless(iframe).
// The returned iframe's contentWindow is the legitimate sender window.
function registerFrame(win, src) {
  const iframe = win.document.createElement('iframe');
  iframe.setAttribute('src', src);
  win.document.body.appendChild(iframe);
  win.seamless(iframe, { fallback: false, showLoadingIndicator: false });
  return iframe;
}

// Deliver a seamless_noiframe message with a chosen sender window and origin,
// and return how many navigations it triggered.
function deliverNoiframe(ctx, opts) {
  ctx.nav.count = 0; // isolate the handler from any setup navigation noise
  const evt = new ctx.win.MessageEvent('message', {
    data: JSON.stringify({ type: 'seamless_noiframe', data: { href: opts.href } }),
    origin: opts.origin,
  });
  Object.defineProperty(evt, 'source', { value: opts.source, configurable: true });
  ctx.win.dispatchEvent(evt);
  return ctx.nav.count;
}

describe('seamless.parent seamless_noiframe origin validation', function () {
  let ctx;
  afterEach(function () {
    if (ctx) ctx.close();
    ctx = null;
  });

  it('ignores a break-out request from a window that is not a registered child frame', function () {
    ctx = setup();
    registerFrame(ctx.win, PARENT_ORIGIN + '/child'); // a real frame exists...
    // ...but the message arrives from a different window. The href is a benign
    // same-origin http URL, so ONLY the sender check can stop it.
    const navs = deliverNoiframe(ctx, {
      href: PARENT_ORIGIN + '/anywhere',
      source: {}, // a window we never created
      origin: 'https://attacker.example',
    });
    assert.strictEqual(navs, 0, 'must reject a sender that is not one of our child frames');
  });

  it('ignores a break-out request when no child frames are registered at all', function () {
    ctx = setup();
    const navs = deliverNoiframe(ctx, {
      href: PARENT_ORIGIN + '/anywhere',
      source: ctx.win,
      origin: PARENT_ORIGIN,
    });
    assert.strictEqual(navs, 0, 'no registered frames means nothing to break out');
  });

  ['vbscript:msgbox(1)', 'data:text/html,<script>alert(1)</script>'].forEach(function (href) {
    it('refuses to navigate to a dangerous non-http(s) scheme from a registered frame: ' + href.split(':')[0] + ':', function () {
      ctx = setup();
      const iframe = registerFrame(ctx.win, PARENT_ORIGIN + '/child');
      const navs = deliverNoiframe(ctx, { href: href, source: iframe.contentWindow, origin: PARENT_ORIGIN });
      assert.strictEqual(navs, 0, 'non-http(s) schemes must never reach location.replace');
    });
  });

  it('refuses to navigate cross-origin even from a registered child frame (no open redirect)', function () {
    ctx = setup();
    const iframe = registerFrame(ctx.win, PARENT_ORIGIN + '/child');
    const navs = deliverNoiframe(ctx, { href: 'https://evil.example/phish', source: iframe.contentWindow, origin: PARENT_ORIGIN });
    assert.strictEqual(navs, 0, 'must not redirect to a different origin');
  });

  it('refuses a protocol-relative cross-origin target (//evil) from a registered frame', function () {
    ctx = setup();
    const iframe = registerFrame(ctx.win, PARENT_ORIGIN + '/child');
    const navs = deliverNoiframe(ctx, { href: '//evil.example/phish', source: iframe.contentWindow, origin: PARENT_ORIGIN });
    assert.strictEqual(navs, 0, 'protocol-relative cross-origin must be refused');
  });

  it('breaks out to the child\'s own same-origin http(s) URL when the request is from that registered frame', function () {
    ctx = setup();
    const iframe = registerFrame(ctx.win, PARENT_ORIGIN + '/form?noiframe=1');
    const navs = deliverNoiframe(ctx, { href: PARENT_ORIGIN + '/form?noiframe=1', source: iframe.contentWindow, origin: PARENT_ORIGIN });
    assert.strictEqual(navs, 1, 'the legitimate break-out must still navigate');
  });
});
