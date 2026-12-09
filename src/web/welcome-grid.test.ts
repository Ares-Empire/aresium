// The front page's background grid, run in a made-up browser: the page's own inline script with stand-ins for what it
// touches. The test drives the pointer and the animation frames and counts what the canvas draws.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { welcomePage } from "./login-page.js";

type Listener = (event: Record<string, unknown>) => void;

// A stand-in for any element or value the carousel part of the script reads: every property and call gives itself
// back, and it counts as 0 in arithmetic, so the carousel finds no slides and stays out of the way.
function anything(): any {
  const target = function () {};
  const self: any = new Proxy(target, {
    get: (_t, key) => (key === Symbol.toPrimitive ? () => 0 : self),
    set: () => true,
    apply: () => self,
  });
  return self;
}

function browser() {
  const script = welcomePage().match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script, "the page has its inline script");
  const listeners = new Map<string, Listener[]>();
  const listen = (type: string, fn: Listener) => listeners.set(type, [...(listeners.get(type) ?? []), fn]);
  let frames: Array<(now: number) => void> = [];
  const drawn = { clears: 0, squares: 0 };
  const ctx = new Proxy({}, {
    get: (_t, key) => {
      if (key === "clearRect") return () => { drawn.clears++; };
      if (key === "fillRect") return () => { drawn.squares++; };
      return () => {};
    },
    set: () => true,
  });
  const canvas = { getContext: () => ctx, width: 0, height: 0 };
  const media = (query: string) => ({
    matches: query.includes("pointer: fine"),
    addEventListener: () => {},
  });
  const global: Record<string, unknown> = {
    document: {
      querySelector: (selector: string) => (selector === ".grid canvas" ? canvas : anything()),
      addEventListener: listen,
      documentElement: { clientWidth: 1280, clientHeight: 900 },
      body: anything(),
    },
    matchMedia: media,
    addEventListener: listen,
    getComputedStyle: () => ({ getPropertyValue: () => " 196, 36, 58" }),
    requestAnimationFrame: (fn: (now: number) => void) => frames.push(fn),
    setTimeout: () => 0,
    clearTimeout: () => {},
    devicePixelRatio: 2,
    innerWidth: 1295, // a classic 15 px scrollbar: the canvas must use the root's client width instead
    innerHeight: 900,
    Math,
    Map,
    String,
  };
  global.window = global;
  runInNewContext(script, global);
  let now = 1000;
  return {
    drawn,
    canvas,
    fire: (type: string, event: Record<string, unknown>) => listeners.get(type)?.forEach((fn) => fn(event)),
    // Runs animation frames (16 ms apart) until none is asked for, or gives up after `limit`. Returns how many ran.
    run(limit = 1000) {
      let ran = 0;
      while (frames.length && ran < limit) {
        const due = frames;
        frames = [];
        now += 16;
        due.forEach((fn) => fn(now));
        ran++;
      }
      return { ran, settled: frames.length === 0 };
    },
  };
}

test("a resting mouse pointer lets the grid's light settle, wherever it rests", () => {
  const page = browser();
  // Every 7 px over two squares, as the review that found the endless loop sampled it (review 261209-2133 #1).
  for (let x = 300; x < 300 + 96; x += 7) {
    for (let y = 300; y < 300 + 96; y += 7) {
      page.fire("pointermove", { pointerType: "mouse", clientX: x, clientY: y });
      const { ran, settled } = page.run();
      assert.ok(settled, `still redrawing after ${ran} frames with the pointer resting at ${x}, ${y}`);
    }
  }
});

test("the grid lights up around the pointer and goes dark when it leaves the window", () => {
  const page = browser();
  page.fire("pointermove", { pointerType: "mouse", clientX: 640, clientY: 450 });
  page.run();
  assert.ok(page.drawn.squares > 0, "squares light up near the pointer");
  assert.equal(page.canvas.width, 1280 * 2, "as wide as the page without the scrollbar, at the screen's pixel ratio");
  page.fire("pointerout", { relatedTarget: null });
  const { settled } = page.run();
  assert.ok(settled, "the light fades and the drawing stops");
  const before = page.drawn.squares;
  page.fire("pointermove", { pointerType: "touch", clientX: 100, clientY: 100 });
  page.run();
  assert.equal(page.drawn.squares, before, "a touch pointer lights nothing");
});
