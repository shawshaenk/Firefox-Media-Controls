const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { buildSync } = require('esbuild');

const code = buildSync({
  entryPoints: ['src/page-hook.ts'], bundle: true, write: false,
  format: 'iife', platform: 'browser', target: 'firefox128'
}).outputFiles[0].text;

class Listeners {
  constructor() { this.map = new Map(); }
  addEventListener(type, fn) {
    if (!this.map.has(type)) this.map.set(type, []);
    this.map.get(type).push(fn);
  }
  removeEventListener() {}
  fire(type, event) {
    for (const fn of this.map.get(type) || []) fn(event);
  }
}

// A minimal page: enough DOM, Media Session and timer surface for the hook.
function loadPage(href, { player = null } = {}) {
  const url = new URL(href);
  let now = 0;
  let nextTimer = 0;
  const timers = new Map();
  const posted = [];
  const media = [];
  const controls = [];
  const queries = new Map();

  class Element {}
  Element.prototype.attachShadow = function () { return new Listeners(); };
  class HTMLMediaElement extends Listeners {
    constructor() {
      super();
      Object.assign(this, {
        paused: true, ended: false, muted: false, volume: 1, currentTime: 0,
        duration: 120, readyState: 4, playbackRate: 1, className: '', id: '',
        isConnected: true, seeking: false, error: null
      });
    }
    closest() { return null; }
    play() { return Promise.resolve(); }
    pause() {}
  }
  class HTMLVideoElement extends HTMLMediaElement {
    constructor() { super(); this.mozHasAudio = true; this.poster = ''; }
  }
  class HTMLAudioElement extends HTMLMediaElement {}
  class HTMLElement extends Listeners {
    constructor(attrs = {}) {
      super();
      this.attrs = attrs;
      this.id = '';
      this.className = '';
      this.parentElement = null;
      this.isConnected = true;
    }
    getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
    getClientRects() { return [{}]; }
    getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 10, width: 100, height: 10 }; }
    closest() { return null; }
    contains() { return false; }
    dispatchEvent(event) { this.fire(event.type, event); return true; }
  }
  class HTMLInputElement extends HTMLElement {
    constructor(props = {}) {
      super();
      Object.assign(this, { type: 'range', min: '0', max: '100', step: '1', labels: [] }, props);
    }
  }
  Object.defineProperty(HTMLInputElement.prototype, 'value', {
    get() { return this._value ?? ''; },
    set(value) { this._value = String(value); },
    configurable: true, enumerable: true
  });

  class MediaMetadata {
    constructor(init = {}) {
      this._title = init.title || '';
      this._artist = init.artist || '';
      this._album = init.album || '';
      this._artwork = init.artwork || [];
    }
  }
  for (const prop of ['title', 'artist', 'album', 'artwork']) {
    Object.defineProperty(MediaMetadata.prototype, prop, {
      get() { return this[`_${prop}`]; },
      set(value) { this[`_${prop}`] = value; },
      configurable: true, enumerable: true
    });
  }
  class MediaSession {
    constructor() { this._metadata = null; this._state = 'none'; }
    setActionHandler() {}
    setPositionState() {}
  }
  Object.defineProperty(MediaSession.prototype, 'metadata', {
    get() { return this._metadata; },
    set(value) { this._metadata = value; },
    configurable: true, enumerable: true
  });
  Object.defineProperty(MediaSession.prototype, 'playbackState', {
    get() { return this._state; },
    set(value) { this._state = value; },
    configurable: true, enumerable: true
  });

  const document = new Listeners();
  Object.assign(document, {
    readyState: 'complete', title: 'Page title', head: null, documentElement: {},
    body: {},
    querySelectorAll: (selector) => selector === 'audio, video' ? media.slice()
      : selector === 'input[type="range"], [role="slider"]' ? controls.slice() : [],
    querySelector: (selector) => queries.get(selector) || null,
    getElementById: (id) => id === 'movie_player' ? player : null
  });

  const window = new Listeners();
  const context = vm.createContext({
    window, document, console, URL, WeakRef, WeakSet,
    navigator: { mediaSession: new MediaSession() },
    location: url, history: { pushState() {}, replaceState() {} },
    Element, HTMLMediaElement, HTMLVideoElement, HTMLAudioElement, HTMLElement, HTMLInputElement,
    Event, MouseEvent: class extends Event {},
    MediaSession, MediaMetadata,
    MutationObserver: class { observe() {} },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    setTimeout: (fn, ms = 0) => { timers.set(++nextTimer, { fn, at: now + ms }); return nextTimer; },
    clearTimeout: (id) => timers.delete(id)
  });
  Object.assign(window, {
    location: url, top: null,
    setTimeout: context.setTimeout, clearTimeout: context.clearTimeout,
    getComputedStyle: context.getComputedStyle,
    postMessage: (message) => posted.push(message)
  });
  window.top = window;
  vm.runInContext(code, context);

  const advance = (ms) => {
    const until = now + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      now = due[1].at;
      due[1].fn();
    }
    now = until;
  };
  const dispatch = (el, type) => {
    const event = { type, target: el, isTrusted: true };
    document.fire(type, event);
    el.fire(type, event);
  };
  const add = (kind, props = {}) => {
    const el = new (kind === 'audio' ? HTMLAudioElement : HTMLVideoElement)();
    Object.assign(el, props);
    media.push(el);
    return el;
  };
  const play = (el) => {
    el.paused = false;
    el.ended = false;
    dispatch(el, 'play');
    dispatch(el, 'playing');
    el.currentTime = Math.max(el.currentTime, 2);
    dispatch(el, 'timeupdate');
  };
  const finish = (el) => {
    el.currentTime = el.duration;
    el.paused = true;
    el.ended = true;
    dispatch(el, 'pause');
    dispatch(el, 'ended');
  };
  const addSlider = (props) => {
    const input = new HTMLInputElement(props);
    controls.push(input);
    return input;
  };
  const command = (cmd) => window.fire('message', {
    source: window, data: { __mcx: 'down', id: 1, cmd }
  });
  const state = () => {
    advance(200);
    const ups = posted.filter((m) => m && m.__mcx === 'up');
    return ups.length ? ups.at(-1).state : null;
  };
  const element = (attrs) => new HTMLElement(attrs);
  return { context, queries, element, add, addSlider, command, play, finish, dispatch, state, advance };
}

test('muted autoplay on an ordinary page never creates a card', () => {
  const page = loadPage('https://news.example.com/article');
  const clip = page.add('video', { muted: true });
  page.play(clip);
  assert.equal(page.state(), null);
  page.finish(clip);
  assert.equal(page.state(), null, 'an ended muted clip must not offer Replay');
});

test('unmuted video without an audio track never creates a card', () => {
  const page = loadPage('https://shop.example.com/product');
  const hero = page.add('video', { mozHasAudio: false });
  page.play(hero);
  assert.equal(page.state(), null);
});

test('media that played with sound gets a Replay card when it ends', () => {
  const page = loadPage('https://news.example.com/story');
  const video = page.add('video');
  page.play(video);
  assert.equal(page.state().playbackState, 'playing');
  page.finish(video);
  const ended = page.state();
  assert.equal(ended.playbackState, 'paused');
  assert.equal(ended.ended, true);
  assert.equal(ended.position.position, ended.position.duration);
});

test('a muted clip ending elsewhere does not stop the playing track', () => {
  const page = loadPage('https://open.spotify.com/');
  page.context.navigator.mediaSession.metadata = new page.context.MediaMetadata({ title: 'Song A', artist: 'Band' });
  const song = page.add('audio');
  const clip = page.add('video', { muted: true });
  page.play(song);
  page.play(clip);
  page.finish(clip);
  const current = page.state();
  assert.equal(current.playbackState, 'playing');
  assert.notEqual(current.ended, true);
});

test('a track change made by mutating the metadata object updates the card', () => {
  const page = loadPage('https://open.spotify.com/');
  const meta = new page.context.MediaMetadata({ title: 'Song A', artist: 'Band' });
  page.context.navigator.mediaSession.metadata = meta;
  const song = page.add('audio');
  page.play(song);
  assert.equal(page.state().metadata.title, 'Song A');
  meta.title = 'Song B';
  assert.equal(page.state().metadata.title, 'Song B');
});

test('an element paused after another one ended is the card, not Replay', () => {
  const page = loadPage('https://news.example.com/story');
  const first = page.add('video');
  const second = page.add('video');
  page.play(first);
  page.finish(first);
  page.play(second);
  second.paused = true;
  page.dispatch(second, 'pause');
  const current = page.state();
  assert.equal(current.playbackState, 'paused');
  assert.notEqual(current.ended, true);
});

test("volume moves the site's own slider and keeps the site's volume curve", () => {
  const page = loadPage('https://open.spotify.com/');
  page.context.navigator.mediaSession.metadata = new page.context.MediaMetadata({ title: 'Song', artist: 'Band' });
  const song = page.add('audio', { volume: 0.25 });
  const slider = page.addSlider({ min: '0', max: '1', step: '0.1', labels: [{ textContent: 'Change volume' }] });
  slider.value = '0.5';
  // The site reacts to its slider and applies its own curve to the element.
  slider.addEventListener('input', () => { song.volume = Number(slider.value) ** 2; });
  page.play(song);
  assert.equal(page.state().volume.level, 0.5, 'the card reads the site slider');
  page.command({ action: 'setvolume', volume: 0.3 });
  assert.equal(slider.value, '0.3');
  page.advance(200);
  assert.ok(Math.abs(song.volume - 0.09) < 1e-9, 'the element is left to the site');
  assert.equal(page.state().volume.level, 0.3);
});

test('volume falls back to the element when the site ignores its slider', () => {
  const page = loadPage('https://player.example.com/');
  const video = page.add('video');
  const slider = page.addSlider({ 'aria-label': 'x', labels: [{ textContent: 'Volume' }] });
  slider.value = '80';
  // A controlled input the site does not handle snaps back to its old value.
  slider.addEventListener('input', () => { slider.value = '80'; });
  page.play(video);
  page.command({ action: 'setvolume', volume: 0.4 });
  page.advance(200);
  assert.equal(video.volume, 0.4);
});

test('without a site control the element volume is set and muted media is unmuted', () => {
  const page = loadPage('https://news.example.com/story');
  const video = page.add('video');
  page.play(video);
  video.muted = true;
  page.command({ action: 'setvolume', volume: 0.6 });
  assert.equal(video.volume, 0.6);
  assert.equal(video.muted, false);
});

test("YouTube volume goes through the player API and leaves the element to YouTube", () => {
  let volume = 50;
  let muted = true;
  const player = {
    getVolume: () => volume, setVolume: (v) => { volume = v; },
    isMuted: () => muted, unMute: () => { muted = false; }
  };
  const page = loadPage('https://www.youtube.com/watch?v=abcdefghijk', { player });
  const video = page.add('video', { volume: 0.7 });
  page.play(video);
  page.command({ action: 'setvolume', volume: 0.2 });
  assert.equal(volume, 20);
  assert.equal(muted, false, 'raising the volume unmutes the player');
  assert.equal(video.volume, 0.7, 'loudness normalization is not overwritten');
});

test('skip forward moves exactly once when the site has its own skip handler', () => {
  const page = loadPage('https://podcasts.example.com/episode');
  const audio = page.add('audio', { duration: 600 });
  page.context.navigator.mediaSession.setActionHandler('seekforward', () => { audio.currentTime += 10; });
  page.play(audio);
  audio.currentTime = 100;
  page.command({ action: 'seekforward', offset: 10 });
  assert.equal(audio.currentTime, 110);
  page.command({ action: 'seekbackward', offset: 10 });
  assert.equal(audio.currentTime, 100);
});

test('loop is offered for finite media and toggles the element loop', () => {
  const page = loadPage('https://podcasts.example.com/episode');
  const audio = page.add('audio', { duration: 600 });
  page.play(audio);
  let current = page.state();
  assert.ok(current.actions.includes('setloop'));
  assert.equal(current.loop, false);
  page.command({ action: 'setloop', loop: true });
  assert.equal(audio.loop, true);
  assert.equal(page.state().loop, true);
  page.command({ action: 'setloop', loop: false });
  assert.equal(audio.loop, false);
  assert.equal(page.state().loop, false);
});

test('live streams get no loop button', () => {
  const page = loadPage('https://radio.example.com/live');
  const stream = page.add('audio', { duration: Infinity });
  page.play(stream);
  assert.equal(page.state().actions.includes('setloop'), false);
});

test("Spotify loop presses its repeat button until it reaches repeat-one", () => {
  const page = loadPage('https://open.spotify.com/');
  page.context.navigator.mediaSession.metadata = new page.context.MediaMetadata({ title: 'Song', artist: 'Band' });
  const song = page.add('audio');
  const modes = ['false', 'true', 'mixed'];
  const repeat = page.element({ 'aria-checked': 'false' });
  let presses = 0;
  repeat.click = () => {
    presses++;
    repeat.attrs['aria-checked'] = modes[(modes.indexOf(repeat.attrs['aria-checked']) + 1) % 3];
  };
  page.queries.set('button[data-testid="control-button-repeat"]', repeat);
  page.play(song);
  assert.equal(page.state().loop, false);
  page.command({ action: 'setloop', loop: true });
  page.advance(1000);
  assert.equal(repeat.attrs['aria-checked'], 'mixed');
  assert.equal(presses, 2);
  assert.notEqual(song.loop, true, 'Spotify keeps control of its own queue');
  assert.equal(page.state().loop, true);
  page.command({ action: 'setloop', loop: false });
  page.advance(1000);
  assert.equal(repeat.attrs['aria-checked'], 'false');
  assert.equal(presses, 3);
  assert.equal(page.state().loop, false);
});
