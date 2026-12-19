'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const LAYOUT_PATH = path.resolve(__dirname, '..', 'public', 'js', 'layout.js');

function getFunction(source, name) {
  const start = source.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('Function not found: ' + name);
  let depth = 0;
  let sawBrace = false;
  for (let i = start; i < source.length; i += 1) {
    const char = source[i];
    if (char === '{') {
      depth += 1;
      sawBrace = true;
    } else if (char === '}') {
      depth -= 1;
      if (sawBrace && depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error('Unterminated function: ' + name);
}

function loadFunctions(names) {
  const source = fs.readFileSync(LAYOUT_PATH, 'utf8');
  const sandbox = {
    console,
    Math,
    document: {},
    window: {},
    requestAnimationFrame() {},
    setTimeout() {},
  };
  vm.createContext(sandbox);
  names.forEach((name) => vm.runInContext(getFunction(source, name), sandbox));
  return sandbox;
}

describe('layout.js docked bar synchronization', () => {
  test('syncDockedBar performs reads before style-invalidating writes', () => {
    const sandbox = loadFunctions(['placeDockedBar', 'syncDockedBar']);
    const events = [];
    const bar = { parentElement: { nodeType: 1 }, nextSibling: null, _dockHome: null, offsetHeight: 44 };
    const root = {
      style: {
        setProperty(name, value) {
          events.push({ type: 'write', name, value });
        },
      },
      classList: {
        toggle(name, force) {
          events.push({ type: 'write', name: 'class:' + name, value: force });
        },
      },
    };

    sandbox.document = {
      documentElement: root,
      querySelectorAll: jest.fn(() => [bar]),
      activeElement: null,
      body: { appendChild: jest.fn() },
    };
    sandbox.window = {
      innerHeight: 800,
      visualViewport: { height: 650, offsetTop: 0 },
      getComputedStyle: jest.fn(() => {
        events.push({ type: 'read', name: 'getComputedStyle' });
        return { position: 'fixed' };
      }),
    };

    sandbox.syncDockedBar();

    const types = events.map((event) => event.type);
    expect(types.lastIndexOf('read')).toBeGreaterThanOrEqual(0);
    expect(types.indexOf('write')).toBeGreaterThan(types.lastIndexOf('read'));
    expect(events).toEqual(
      expect.arrayContaining([
        { type: 'write', name: '--keyboard-inset', value: '150px' },
        { type: 'write', name: 'class:keyboard-open', value: true },
        { type: 'write', name: '--docked-bar-height', value: '44px' },
      ])
    );
  });

  test('installDockedBarSync coalesces repeated change notifications into one frame', () => {
    const sandbox = loadFunctions(['installDockedBarSync']);
    const frames = [];
    const callbacks = { resize: [], focus: [], vv: [] };
    const resizeObservers = [];

    sandbox.requestAnimationFrame = (callback) => {
      frames.push(callback);
      return frames.length;
    };
    sandbox.setTimeout = () => {};
    sandbox.ResizeObserver = class {
      constructor(callback) {
        this.callback = callback;
        resizeObservers.push(this);
      }
      observe() {}
      disconnect() {}
    };
    sandbox.MutationObserver = class {
      constructor() {
        this.observe = jest.fn();
        this.disconnect = jest.fn();
      }
    };
    sandbox.document = {
      readyState: 'complete',
      body: {},
      querySelectorAll: () => [],
      getElementById: () => null,
      addEventListener() {},
    };
    sandbox.window = {
      addEventListener(name, callback) {
        if (callbacks[name]) callbacks[name].push(callback);
      },
      visualViewport: {
        addEventListener(name, callback) {
          if (name === 'resize') callbacks.vv.push(callback);
        },
      },
    };
    const sync = jest.fn();
    sandbox.syncDockedBar = sync;

    sandbox.installDockedBarSync();

    callbacks.vv[0]();
    callbacks.resize[0]();
    resizeObservers[0].callback();
    expect(frames).toHaveLength(1);
    expect(sync).not.toHaveBeenCalled();

    frames.shift()();
    expect(sync).toHaveBeenCalledTimes(1);

    callbacks.resize[0]();
    callbacks.vv[0]();
    expect(frames).toHaveLength(1);
  });
});
