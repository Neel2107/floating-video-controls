// ==UserScript==
// @name         floating-video-controls
// @namespace    https://github.com/Neel2107/floating-video-controls
// @version      1.5.2
// @description  Replaces Chromium's built-in video controls with a small Safari-style bar you can drag anywhere on the video
// @match        http://*/*
// @match        https://*/*
// @run-at       document-end
// @inject-into  content
// @grant        none
// @license      MIT
// @homepageURL  https://github.com/Neel2107/floating-video-controls
// @supportURL   https://github.com/Neel2107/floating-video-controls/issues
// @updateURL    https://raw.githubusercontent.com/Neel2107/floating-video-controls/main/dist/floating-video-controls.user.js
// @downloadURL  https://raw.githubusercontent.com/Neel2107/floating-video-controls/main/dist/floating-video-controls.user.js
// ==/UserScript==

// Only plain <video controls> elements are touched; sites with their own player don't set `controls`.
// The bar is a sibling pinned to the video with CSS anchor positioning, so page layout never changes and
// scrolling or reflow needs no measuring. Videos are found through media and pointer events, not a MutationObserver.

const TAG = 'floating-video-controls';
const MARK = 'data-floating-controls';
const POSITION_KEY = 'floating-video-controls:position';
const IDLE_MS = 2000;
/** Longer while the pointer rests on the bar itself, so the grip stays long enough to grab. */
const BAR_IDLE_MS = 4000;
const LEAVE_MS = 200;
/** Waiting for video this long shows the loading light, so a brief hiccup never flashes. */
const LOADING_MS = 300;
/** Resting on play/pause this long turns its icon into a drag grip. A click still plays or pauses. */
const GRIP_MS = 700;
const DRAG_THRESHOLD = 4;
/** How far ahead of the release point a throw lands, in seconds of its velocity. */
const THROW_SECONDS = 0.14;
const SPRING_SECONDS = 0.4;
const CENTER_SNAP_PX = 14;
const BAR_WIDTH = 400;
const BAR_HEIGHT = 36;
/** Pushing the bar this far past a side folds it into a button; a fast throw has to aim further. */
const DOCK_PUSH_PX = 24;
const DOCK_THROW_PX = 80;
const DOCK_THROW_SPEED = 600;
/** Pulling a docked button this far from its side opens the bar again. */
const UNDOCK_PX = 64;
/** Gap between the timeline and the ends of the bar while seeking. */
const SEEK_INSET = 14;
/** A button fades out within this much of the growing timeline reaching it. */
const LINE_FADE_PX = 5;
const SPEEDS = [1, 1.5, 2, 0.5];
/** Pressing the picture this long fast-forwards until release; sliding right goes from the first speed to the last. */
const HOLD_MS = 300;
const HOLD_SPEEDS = [2, 4] as const;
const HOLD_PX_PER_SPEED = 80;

/**
 * Where the bar sits, as a fraction of the free space, so it carries over between video sizes.
 * `side` is -1 or 1 when it is folded into a button at the left or right.
 */
type Position = { x: number; y: number; side: -1 | 0 | 1 };
const DEFAULT_POSITION: Position = { x: 0.5, y: 1, side: 0 };

const clamp = (n: number, min = 0, max = 1) => Math.min(max, Math.max(min, n));

function loadPosition(): Position {
  try {
    const saved = JSON.parse(localStorage.getItem(POSITION_KEY) ?? 'null');
    if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) {
      const side = saved.side === -1 || saved.side === 1 ? saved.side : 0;
      return { x: side ? (side + 1) / 2 : clamp(saved.x), y: clamp(saved.y), side };
    }
  } catch {}
  return DEFAULT_POSITION;
}

function savePosition(position: Position) {
  try {
    localStorage.setItem(POSITION_KEY, JSON.stringify(position));
  } catch {}
}

let position = loadPosition();

/** Rounds a share of the timeline to steps of about half a pixel. */
const toStep = (share: number) => Math.round(share * BAR_WIDTH) / BAR_WIDTH;

/** One step of a critically damped spring heading for 0. From Blood's site/Spring.tsx (MIT, anomalyco/blood). */
function springStep(x: number, v: number, dt: number) {
  const w = (2 * Math.PI) / SPRING_SECONDS;
  const k = v + w * x;
  const decay = Math.exp(-w * dt);
  return { x: (x + k * dt) * decay, v: (v - w * k * dt) * decay };
}

/** Caps the speed at what the spring can absorb, so a throw at an edge never overshoots the video. */
function absorb(v: number, x: number) {
  const limit = ((2 * Math.PI) / SPRING_SECONDS) * Math.abs(x);
  return Math.sign(v) === -Math.sign(x) ? clamp(v, -limit, limit) : 0;
}

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

// Host positioning lives here, not in the shadow root: anchor names only resolve within their own tree.
const pageSheet = new CSSStyleSheet();
pageSheet.replaceSync(`
  video[${MARK}]::-webkit-media-controls { display: none !important; }
  ${TAG} {
    all: initial !important;
    direction: ltr !important;
    position: absolute !important;
    inset: auto !important;
    top: anchor(top, 0px) !important;
    left: anchor(left, 0px) !important;
    width: anchor-size(width, 0px) !important;
    height: anchor-size(height, 0px) !important;
    position-visibility: always !important;
    z-index: 1 !important;
    overflow: hidden !important;
    pointer-events: none !important;
  }
  video:not([controls]) + ${TAG} { display: none !important; }
`);

const barSheet = new CSSStyleSheet();
barSheet.replaceSync(`
  * { box-sizing: border-box; }
  /* A dialog so that it can go modal: in full screen Chromium makes everything but a modal dialog inert. */
  .stage {
    all: unset;
    position: absolute;
    inset: 0;
    display: block;
    pointer-events: none;
  }
  .stage:modal { position: fixed; pointer-events: auto; }
  .stage:modal:not(:has(.visible)) { cursor: none; }
  .stage::backdrop { display: none; }
  .area { position: absolute; inset: 10px; container-type: size; }
  .bar {
    position: absolute;
    left: calc(var(--x) * 100%);
    top: calc(var(--y) * 100%);
    translate: calc(var(--x) * -100%) calc(var(--y) * -100%);
    /* The glide still to go. Clamped here, not in script, so it holds while the bar is changing size. */
    transform: translate(
      clamp(var(--x) * (100% - 100cqw), var(--dx, 0px), (1 - var(--x)) * (100cqw - 100%)),
      clamp(var(--y) * (100% - 100cqh), var(--dy, 0px), (1 - var(--y)) * (100cqh - 100%))
    );
    width: min(100%, ${BAR_WIDTH}px);
    height: ${BAR_HEIGHT}px;
    color: #fff;
    font: 500 11px/1 -apple-system, system-ui, sans-serif;
    font-variant-numeric: tabular-nums;
    cursor: grab;
    user-select: none;
    touch-action: none;
    pointer-events: none;
    will-change: transform;
    transition: width .42s var(--ease), height .42s var(--ease);
    --ease: cubic-bezier(.22, 1, .36, 1);
  }
  .bar.visible { pointer-events: auto; }
  .bar.docked { width: ${BAR_HEIGHT}px; }
  .bar.tucked { width: min(100%, 120px); height: 5px; }
  .bar.docked.tucked { width: 5px; height: 60px; }
  .bar.speeding { width: 92px; }
  .bar.dragging, .bar.dragging * { cursor: grabbing; }
  .glass {
    position: absolute;
    inset: 0;
    padding: 0 4px;
    display: flex;
    align-items: center;
    gap: 2px;
    overflow: hidden;
    border-radius: 18px;
    background: rgb(20 20 22 / .74);
    backdrop-filter: blur(20px) saturate(1.8);
    box-shadow: inset 0 0 0 .5px rgb(255 255 255 / .22), 0 0 0 rgb(0 0 0 / 0);
    opacity: 0;
    scale: .96;
    filter: blur(2.5px);
    transition: opacity .2s, scale .2s var(--ease), filter .2s, box-shadow .3s;
  }
  .visible .glass, .tucked .glass {
    opacity: 1;
    scale: 1;
    filter: none;
    transition: opacity .28s, scale .34s var(--ease), filter .28s, box-shadow .3s;
  }
  .dragging .glass { scale: 1.02; box-shadow: inset 0 0 0 .5px rgb(255 255 255 / .22), 0 8px 24px rgb(0 0 0 / .4); }
  /* Parts step aside instead of vanishing: docked keeps only play, seeking only the timeline, tucked nothing. */
  /* What leaves goes quickly and what arrives waits for it, so the two never show on top of each other. */
  .glass > * { transition: opacity .2s .08s, scale .3s var(--ease), filter .2s, visibility .2s; }
  .loading .play:not([data-grip]) { opacity: .5; }
  .docked .glass > :not(.play, .ring, .mini, .chip), .speeding .glass > :not(.chip), .tucked .glass > :not(.mini) {
    opacity: 0;
    scale: .8;
    filter: blur(2px);
    visibility: hidden;
    transition: opacity .1s, scale .3s var(--ease), filter .1s, visibility .1s;
  }
  .mini { position: absolute; inset: 0; opacity: 0; pointer-events: none; background: linear-gradient(to right, #fff var(--p), rgb(255 255 255 / .5) var(--p) var(--loaded), rgb(255 255 255 / .24) var(--loaded)); }
  .docked .mini { background: linear-gradient(to top, #fff var(--p), rgb(255 255 255 / .5) var(--p) var(--loaded), rgb(255 255 255 / .24) var(--loaded)); }
  /* Only while the bar is thin: any earlier or later it would be a white slab. */
  .glass > .mini { transition: opacity .04s; }
  .tucked .glass > .mini { opacity: .9; transition: opacity .15s .16s; }
  .ring { position: absolute; inset: 0; pointer-events: none; width: 36px; height: 36px; fill: none; stroke: #fff; stroke-width: 2; rotate: -90deg; opacity: 0; }
  .docked .ring { opacity: 1; }
  .tucked .ring { opacity: 0; }
  .chip { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 7px; font-size: 14px; opacity: 0; scale: .8; pointer-events: none; transition: opacity .08s, scale .3s var(--ease); }
  .speeding .chip { opacity: 1; scale: 1; transition: opacity .2s .08s, scale .3s var(--ease); }
  .chip svg { width: 26px; height: 10px; fill: #fff; }
  /* While the video waits for data, a soft light runs along the part still to play. */
  .light { position: absolute; inset: 0 0 0 var(--p); overflow: hidden; border-radius: inherit; opacity: 0; transition: opacity .25s; }
  .light::before {
    content: '';
    position: absolute;
    inset: 0 60% 0 0;
    background: linear-gradient(to right, transparent, rgb(255 255 255 / .8), transparent);
    animation: light 1.35s linear infinite paused;
  }
  .docked .light { inset: 0 0 var(--p) 0; }
  .docked .light::before { inset: 60% 0 0 0; background: linear-gradient(to top, transparent, rgb(255 255 255 / .8), transparent); animation-name: light-up; }
  .ring .comet { opacity: 0; stroke-dasharray: .1 1; animation: comet 1.35s linear infinite paused; }
  .loading .light { opacity: 1; }
  .loading .light::before, .loading .comet { animation-play-state: running; }
  @keyframes light { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
  @keyframes light-up { from { transform: translateY(100%); } to { transform: translateY(-250%); } }
  @keyframes comet { from { stroke-dashoffset: calc(var(--played) * -1); opacity: 0; } 25%, 75% { opacity: .8; } to { stroke-dashoffset: -1; opacity: 0; } }
  .timeline { position: relative; flex: 1; min-width: 0; height: 28px; }
  .line { position: absolute; left: 0; width: 100%; top: 50%; height: 4px; translate: 0 -50%; border-radius: 5px; background: linear-gradient(to right, rgb(255 255 255 / .5) var(--loaded), rgb(255 255 255 / .24) var(--loaded)); pointer-events: none; transition: height .3s var(--ease); }
  .seeking .line { height: 10px; overflow: hidden; }
  .line-fill { position: relative; height: 100%; width: 0; border-radius: inherit; background: #fff; }
  .thumb { position: absolute; left: 0; top: 50%; width: 10px; height: 10px; margin: -5px; border-radius: 50%; background: #fff; transition: scale .25s var(--ease); }
  .timeline:hover .thumb { scale: 1.2; }
  .seeking .thumb { scale: 0; }
  .timeline:has(:focus-visible) { outline: 2px solid #fff; border-radius: 6px; }
  .bubble {
    position: absolute;
    left: 0;
    bottom: calc(100% + 8px);
    padding: 5px 8px;
    border-radius: 9px;
    font-size: 12px;
    background: rgb(28 28 30 / .8);
    translate: -50% 6px;
    scale: .8;
    opacity: 0;
    pointer-events: none;
    transition: opacity .15s, translate .3s var(--ease), scale .3s var(--ease);
  }
  .bubble.below { bottom: auto; top: calc(100% + 8px); }
  .seeking .bubble { opacity: 1; translate: -50% 0; scale: 1; }
  button {
    all: unset;
    flex: none;
    min-width: 28px;
    height: 28px;
    display: grid;
    place-items: center;
    border-radius: 14px;
    cursor: pointer;
    transition: background-color .15s, scale .25s var(--ease);
  }
  button:active { scale: .9; }
  button:hover { background: rgb(255 255 255 / .16); }
  button:focus-visible, input:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }
  [hidden] { display: none; }
  button svg { width: 16px; height: 16px; fill: currentColor; pointer-events: none; }
  .swap > svg { grid-area: 1 / 1; transition: opacity .2s, scale .3s var(--ease), filter .2s; }
  .swap:not([data-alt]) > :nth-child(2), .swap[data-alt] > :first-child, .play[data-grip] > :not(.grip) { opacity: 0; scale: .6; filter: blur(2px); }
  .play[data-grip] { cursor: grab; }
  /* The dots start bunched up in the middle and spread to their places, one just after the other. */
  .grip circle {
    opacity: 0;
    transform: translate(var(--dx), var(--dy)) scale(.4);
    transform-box: fill-box;
    transform-origin: center;
    transition: opacity .15s, transform .2s var(--ease);
  }
  .play[data-grip] .grip circle {
    opacity: 1;
    transform: none;
    transition: opacity .2s, transform .42s cubic-bezier(.3, 1.5, .5, 1);
    transition-delay: calc(var(--i) * 18ms + 40ms);
  }
  .time { flex: none; padding: 0 4px; opacity: .85; }
  input {
    all: unset;
    height: 28px;
    cursor: pointer;
    border-radius: 6px;
  }
  .scrubber { position: absolute; inset: 0; width: 100%; opacity: 0; }
  .volume { width: 0; margin: 0; opacity: 0; transition: width .3s var(--ease), margin .3s var(--ease), opacity .2s; }
  .sound { display: flex; align-items: center; }
  .sound:hover .volume, .sound:focus-within .volume { width: 48px; margin: 0 6px; opacity: 1; }
  input::-webkit-slider-runnable-track {
    height: 4px;
    border-radius: 2px;
    background: linear-gradient(to right, #fff var(--fill, 0%), rgb(255 255 255 / .3) var(--fill, 0%));
  }
  input::-webkit-slider-thumb {
    -webkit-appearance: none;
    width: 10px;
    height: 10px;
    margin-top: -3px;
    border-radius: 50%;
    background: #fff;
    transition: scale .25s var(--ease);
  }
  input:hover::-webkit-slider-thumb { scale: 1.2; }
  input:active::-webkit-slider-thumb { scale: 1.35; }
  @container (max-width: 330px) { .speed, .pip, .remaining, .volume { display: none; } }
  @container (max-width: 210px) { .elapsed, .sound { display: none; } }
  @media (prefers-reduced-motion: reduce) { *, input::-webkit-slider-thumb { transition: none !important; }
    .light::before { inset: 0; background: rgb(255 255 255 / .35); }
    .light::before, .comet { animation: none !important; }
  }
`);

const ICONS = {
  play: 'M4 2.2v11.6c0 .6.7 1 1.2.7l9-5.8c.5-.3.5-1 0-1.4l-9-5.8C4.700 1.200 4 1.600 4 2.200z',
  pause: 'M4 2h2.800v12H4zM9.200 2H12v12H9.200z',
  sound: 'M1.500 5.500v5H4.500L8.500 14V2L4.500 5.500zM10.500 4.800v1.500a2 2 0 0 1 0 3.400v1.500a3.500 3.500 0 0 0 0-6.400zM10.500 1.800v1.500a5 5 0 0 1 0 9.400v1.500a6.500 6.500 0 0 0 0-12.400z',
  muted: 'M1.500 5.500v5H4.500L8.500 14V2L4.500 5.500zM15 6.200 14 5.200 12.300 6.900 10.600 5.200 9.600 6.200 11.300 7.900 9.600 9.600 10.600 10.600 12.300 8.900 14 10.600 15 9.600 13.300 7.900z',
  pip: 'M1 3h14v4h-1.500V4.500h-11v7H7V13H1zM8.500 8.500H15V13H8.500z',
  fullscreen: 'M9 2h5v5h-1.500V4.600L9.800 7.300 8.700 6.200l2.700-2.700H9zM7 14H2V9h1.500v2.400l2.700-2.700 1.100 1.100-2.700 2.700H7z',
};

function icon(path: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.append(document.createElementNS('http://www.w3.org/2000/svg', 'path'));
  svg.firstElementChild!.setAttribute('d', path);
  return svg;
}

function gripIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'grip');
  [3.5, 8, 12.5].flatMap((y) => [5.5, 10.5].map((x) => ({ x, y }))).forEach(({ x, y }, i) => {
    const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    dot.setAttribute('cx', String(x));
    dot.setAttribute('cy', String(y));
    dot.setAttribute('r', '1.3');
    dot.style.setProperty('--dx', `${8 - x}px`);
    dot.style.setProperty('--dy', `${8 - y}px`);
    dot.style.setProperty('--i', String(i));
    svg.append(dot);
  });
  return svg;
}

/** The three arrows of the fast-forward chip. */
function arrowsIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 26 10');
  for (const x of [0, 9, 18]) {
    const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    arrow.setAttribute('d', `M${x} 0l7 5-7 5z`);
    svg.append(arrow);
  }
  return svg;
}

/** Progress around the docked button. */
function ringIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 36 36');
  svg.setAttribute('class', 'ring');
  for (const className of ['played', 'comet']) {
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    for (const [name, value] of Object.entries({ class: className, cx: 18, cy: 18, r: 16.5, pathLength: 1 })) {
      circle.setAttribute(name, String(value));
    }
    svg.append(circle);
  }
  return svg;
}

/** Two icons in one spot; `data-alt` on the button cross-fades to the second. */
function icons(first: string, second: string) {
  const fragment = document.createDocumentFragment();
  fragment.append(icon(first), icon(second));
  return fragment;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]) {
  const el = document.createElement(tag);
  el.className = className;
  el.append(...children);
  return el;
}

function button(className: string, label: string, content: Node | string, onClick: () => void) {
  const el = element('button', className, content);
  el.type = 'button';
  el.title = label;
  el.ariaLabel = label;
  el.addEventListener('click', onClick);
  return el;
}

function slider(className: string, label: string) {
  const el = element('input', className);
  el.type = 'range';
  el.min = '0';
  el.max = '1';
  el.step = 'any';
  el.ariaLabel = label;
  return el;
}

function setSlider(el: HTMLInputElement, value: number) {
  el.value = String(value);
  el.style.setProperty('--fill', `${value * 100}%`);
}

function formatTime(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const tail = String(s % 60).padStart(2, '0');
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60) % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${tail}` : `${m}:${tail}`;
}

/** A video inside a link: without this the browser drags the link and cancels the pointer. */
const preventNativeDrag = (event: Event) => event.preventDefault();
const swallowClick = (event: Event) => {
  event.preventDefault();
  event.stopImmediatePropagation();
};
const ignoreRejection = (promise: Promise<unknown>) => void promise.catch(() => {});

let anchorCount = 0;

function createControls(video: HTMLVideoElement) {
  const host = document.createElement(TAG);
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.adoptedStyleSheets = [barSheet];
  const anchor = `--${TAG}-${++anchorCount}`;
  video.style.setProperty('anchor-name', anchor);
  host.style.setProperty('position-anchor', anchor, 'important');

  let hideTimer = 0;
  let gripTimer = 0;
  let loadingTimer = 0;
  let frame = 0;
  let started = video.currentTime > 0 || !video.paused;
  let drag: { pointer: number; startX: number; startY: number; fromX: number; fromY: number; moving: boolean; byButton: boolean } | null = null;
  // The bar rests at `at`; `offset` is how far (px) and how fast (px/s) it is still travelling towards it.
  let at = position;
  let offset = { x: 0, y: 0, vx: 0, vy: 0 };
  let springFrame = 0;
  let trail: { x: number; y: number; t: number }[] = [];
  let pendingSeek: number | null = null;
  // `grow` runs from 0 to 1 as the timeline takes over the bar; x values are px from the timeline's normal left end.
  let scrub: { pointer: number; pressX: number; pressValue: number; resume: boolean } | null = null;
  let scrubX = 0;
  let grow = { x: 0, v: 0 };
  let seekFrame = 0;
  // The parts beside the timeline, while the line grows over them.
  let neighbours: HTMLElement[] = [];
  let lastShown: readonly (string | number)[] = [];
  let hold: { pointer: number; startX: number; timer: number; before: { rate: number; paused: boolean } | null } | null = null;
  let arrowAnimations: Animation[] = [];

  const togglePlay = () => (video.paused ? ignoreRejection(video.play()) : video.pause());

  const play = button('play swap', 'Play', icons(ICONS.play, ICONS.pause), () => {
    togglePlay();
    armGrip();
  });
  play.append(gripIcon());
  // No tooltip here: it would pop up over the video just as the grip appears.
  play.removeAttribute('title');
  const elapsed = element('span', 'time elapsed', '0:00');
  const scrubber = slider('scrubber', 'Seek');
  const remaining = element('span', 'time remaining', '');
  const mute = button('mute swap', 'Mute', icons(ICONS.sound, ICONS.muted), () => {
    if (video.muted || video.volume === 0) {
      video.muted = false;
      if (video.volume === 0) video.volume = 1;
    } else video.muted = true;
  });
  const volume = slider('volume', 'Volume');
  const captions = button('captions', 'Captions', 'CC', () => {
    const track = captionTrack();
    if (track) track.mode = track.mode === 'showing' ? 'disabled' : 'showing';
  });
  const speed = button('speed', 'Playback speed', '1×', () => {
    video.playbackRate = SPEEDS[(SPEEDS.indexOf(video.playbackRate) + 1) % SPEEDS.length];
  });
  const pip = button('pip', 'Picture in picture', icon(ICONS.pip), () =>
    ignoreRejection(
      document.pictureInPictureElement === video ? document.exitPictureInPicture() : video.requestPictureInPicture(),
    ),
  );
  const fullscreen = button('fullscreen', 'Full screen', icon(ICONS.fullscreen), () =>
    ignoreRejection(document.fullscreenElement === video ? document.exitFullscreen() : video.requestFullscreen()),
  );
  const lineFill = element('div', 'line-fill');
  const thumb = element('div', 'thumb');
  const line = element('div', 'line', element('div', 'light'), lineFill, thumb);
  const timeline = element('div', 'timeline', line, scrubber);
  const mini = element('div', 'mini', element('div', 'light'));
  const ring = ringIcon();
  const chipSpeed = element('span', '', '');
  const arrows = arrowsIcon();
  const chip = element('div', 'chip', chipSpeed, arrows);
  const glass = element(
    'div', 'glass', mini, ring, chip, play, elapsed, timeline, remaining,
    element('div', 'sound', volume, mute), captions, speed, pip, fullscreen,
  );
  const bubble = element('div', 'bubble');
  const bar = element('div', 'bar', glass, bubble);
  const area = element('div', 'area', bar);
  const stage = element('dialog', 'stage', area);
  stage.tabIndex = -1;
  stage.autofocus = true;
  shadow.append(stage);

  const captionTrack = () => [...video.textTracks].find((t) => t.kind === 'captions' || t.kind === 'subtitles');

  /** Space the bar can move in at the size it has right now, which may still be animating. */
  const free = () => ({
    x: Math.max(0, area.clientWidth - bar.offsetWidth),
    y: Math.max(0, area.clientHeight - bar.offsetHeight),
  });
  /** The same for the open bar at rest. */
  const freeOpen = () => ({
    x: Math.max(0, area.clientWidth - BAR_WIDTH),
    y: Math.max(0, area.clientHeight - BAR_HEIGHT),
  });

  /** Moves the resting spot and leaves any glide in progress running on top of it. */
  function rest(next: Position) {
    at = next;
    bar.style.setProperty('--x', String(at.x));
    bar.style.setProperty('--y', String(at.y));
    bar.classList.toggle('docked', at.side !== 0);
  }

  function place(next: Position) {
    cancelAnimationFrame(springFrame);
    offset = { x: 0, y: 0, vx: 0, vy: 0 };
    bar.style.removeProperty('--dx');
    bar.style.removeProperty('--dy');
    rest(next);
  }

  /** Springs from wherever the bar is now, even mid-flight, to `next`. */
  function springTo(next: Position, vx = offset.vx, vy = offset.vy) {
    const room = free();
    const x = (at.x - next.x) * room.x + offset.x;
    const y = (at.y - next.y) * room.y + offset.y;
    place(next);
    if (reducedMotion.matches) return;
    offset = { x, y, vx: absorb(vx, x), vy: absorb(vy, y) };
    let last = performance.now();
    const step = (now: number) => {
      const dt = clamp((now - last) / 1000, 0, 1 / 30);
      last = now;
      const nx = springStep(offset.x, offset.vx, dt);
      const ny = springStep(offset.y, offset.vy, dt);
      offset = { x: nx.x, y: ny.x, vx: nx.v, vy: ny.v };
      const moving = Math.hypot(offset.x, offset.y) > 0.1 || Math.hypot(offset.vx, offset.vy) > 5;
      if (!moving) return place(at);
      bar.style.setProperty('--dx', `${offset.x}px`);
      bar.style.setProperty('--dy', `${offset.y}px`);
      springFrame = requestAnimationFrame(step);
    };
    step(last);
  }

  /** Where the loaded stretch around `now` ends. */
  function loadedUntil(now: number) {
    const { buffered } = video;
    for (let i = 0; i < buffered.length; i++) {
      if (buffered.start(i) <= now + 0.1 && buffered.end(i) > now) return buffered.end(i);
    }
    return now;
  }

  function renderTime() {
    const finite = Number.isFinite(video.duration) && video.duration > 0;
    const now = pendingSeek ?? video.currentTime;
    const progress = finite ? now / video.duration : 0;
    const loaded = finite ? loadedUntil(now) / video.duration : 0;
    // This runs on every frame of playback, so touch the page only when something would look different.
    const shown = [formatTime(now), finite ? `-${formatTime(video.duration - now)}` : '', toStep(progress), toStep(loaded)] as const;
    if (!seekFrame && shown.every((value, i) => value === lastShown[i])) return;
    lastShown = shown;
    scrubber.disabled = !finite;
    scrubber.value = String(progress);
    elapsed.textContent = scrubber.ariaValueText = shown[0];
    remaining.textContent = shown[1];
    bar.style.setProperty('--p', `${shown[2] * 100}%`);
    bar.style.setProperty('--played', String(shown[2]));
    bar.style.setProperty('--loaded', `${shown[3] * 100}%`);
    ring.firstElementChild!.setAttribute('stroke-dasharray', `${shown[2]} 1`);
    if (!seekFrame) lineFill.style.width = thumb.style.left = `${shown[2] * 100}%`;
    else lastShown = [];
  }

  function renderState() {
    play.toggleAttribute('data-alt', !video.paused);
    play.ariaLabel = video.paused ? 'Play' : 'Pause';
    const silent = video.muted || video.volume === 0;
    mute.toggleAttribute('data-alt', silent);
    mute.title = mute.ariaLabel = silent ? 'Unmute' : 'Mute';
    setSlider(volume, silent ? 0 : video.volume);
    speed.textContent = `${video.playbackRate}×`;
    captions.hidden = !captionTrack();
    pip.hidden = video.disablePictureInPicture || !document.pictureInPictureEnabled;
    fullscreen.hidden = !document.fullscreenEnabled || !!(video as { controlsList?: DOMTokenList }).controlsList?.contains('nofullscreen');
    renderTime();
  }

  function tick() {
    renderTime();
    frame = !video.paused && bar.classList.contains('visible') ? requestAnimationFrame(tick) : 0;
  }

  function clearGrip() {
    clearTimeout(gripTimer);
    play.removeAttribute('data-grip');
  }

  function armGrip() {
    clearGrip();
    gripTimer = window.setTimeout(() => play.setAttribute('data-grip', ''), GRIP_MS);
  }

  // Named, because pages without a doctype ignore a bare `:hover` on anything but links.
  const overBar = () => bar.matches('.bar:hover');
  const overVideo = () => video.matches('video:hover');
  const idleMs = () => (overBar() ? BAR_IDLE_MS : IDLE_MS);

  /** A hidden bar keeps a sliver of progress over a playing video, or anywhere while loading. Otherwise the picture is left clean. */
  function tuck() {
    const playingBelow = !stage.open && !video.paused && overVideo();
    const loading = bar.classList.contains('loading');
    bar.classList.toggle('tucked', !bar.classList.contains('visible') && (loading || playingBelow));
  }

  function renderLoading() {
    const waiting = video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA && !video.error && !video.ended && (!video.paused || video.seeking);
    if (waiting && loadingTimer) return;
    clearTimeout(loadingTimer);
    loadingTimer = waiting ? window.setTimeout(() => setLoading(true), LOADING_MS) : 0;
    if (!waiting) setLoading(false);
  }

  function setLoading(on: boolean) {
    if (on === bar.classList.contains('loading')) return;
    bar.classList.toggle('loading', on);
    tuck();
  }

  function hideAfter(ms: number) {
    clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      if (drag || scrub || hold?.before || !started || shadow.querySelector('button:focus-visible, input:focus-visible')) return;
      bar.classList.remove('visible');
      tuck();
    }, ms);
  }

  function show() {
    if (!bar.classList.contains('visible')) {
      if (at !== position) place(position);
      renderState();
      bar.classList.remove('tucked');
      bar.classList.add('visible');
    }
    if (!frame) tick();
    clearTimeout(hideTimer);
    if (!video.paused) hideAfter(idleMs());
  }

  function seek(seconds: number) {
    const target = clamp(seconds, 0, video.duration);
    // One seek at a time: queueing every slider step makes the picture lag behind the pointer.
    if (video.seeking) pendingSeek = target;
    else video.currentTime = target;
    renderTime();
  }

  scrubber.addEventListener('input', () => seek(Number(scrubber.value) * video.duration));

  /** Puts the timeline and the parts beside it back to normal. */
  function restLine() {
    cancelAnimationFrame(seekFrame);
    seekFrame = 0;
    grow = { x: 0, v: 0 };
    line.style.left = line.style.width = '';
    for (const el of neighbours) el.style.opacity = el.style.scale = el.style.transition = '';
    neighbours = [];
    renderTime();
  }

  function growLine(now: number, last: number) {
    const dt = clamp((now - last) / 1000, 0, 1 / 30);
    const target = scrub ? 1 : 0;
    const next = reducedMotion.matches ? { x: 0, v: 0 } : springStep(grow.x - target, grow.v, dt);
    grow = { x: clamp(next.x + target), v: next.v };
    if (!scrub && grow.x < 0.002) return restLine();
    const slot = timeline.clientWidth;
    const before = timeline.offsetLeft - SEEK_INSET;
    const after = glass.clientWidth - SEEK_INSET - timeline.offsetLeft - slot;
    const left = -before * grow.x;
    const width = slot + (before + after) * grow.x;
    // Under the pointer while seeking, then easing back to where the time really is.
    const byTime = Number(scrubber.value) * width;
    const filled = byTime + (scrubX - left - byTime) * (scrub ? 1 : grow.x);
    line.style.left = `${left}px`;
    line.style.width = `${width}px`;
    lineFill.style.width = thumb.style.left = `${filled}px`;
    // Each part gives way just as the line reaches it, and comes back once the line has left it.
    const lineStart = timeline.offsetLeft + left;
    const covered = neighbours.map((el) =>
      el.offsetLeft < timeline.offsetLeft ? el.offsetLeft + el.offsetWidth - lineStart : lineStart + width - el.offsetLeft,
    );
    neighbours.forEach((el, i) => {
      const shown = clamp(1 - covered[i] / LINE_FADE_PX);
      el.style.opacity = String(shown);
      el.style.scale = String(0.8 + 0.2 * shown);
    });
    bubble.style.left = `${lineStart + filled}px`;
    seekFrame = requestAnimationFrame((time) => growLine(time, now));
  }

  function scrubTo(event: PointerEvent) {
    if (!scrub) return;
    const min = SEEK_INSET - timeline.offsetLeft;
    const max = min + glass.clientWidth - 2 * SEEK_INSET;
    scrubX = clamp(event.clientX - timeline.getBoundingClientRect().left, min, max);
    // The line gets longer after the press. Stretching each side of the press separately keeps the time under the
    // pointer from jumping, and still reaches both ends.
    const { pressX, pressValue } = scrub;
    const value =
      scrubX < pressX
        ? (pressValue * (scrubX - min)) / (pressX - min)
        : pressValue + ((1 - pressValue) * (scrubX - pressX)) / Math.max(1, max - pressX);
    seek(value * video.duration);
    bubble.textContent = formatTime(value * video.duration);
  }

  scrubber.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || scrubber.disabled || at.side) return;
    event.preventDefault();
    const slot = timeline.clientWidth;
    const pressX = clamp(event.clientX - timeline.getBoundingClientRect().left, 0, slot);
    scrub = {
      pointer: event.pointerId,
      pressX,
      pressValue: slot ? pressX / slot : 0,
      resume: !video.paused,
    };
    if (!neighbours.length) {
      neighbours = [...glass.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el !== timeline && el !== mini && el !== chip);
      for (const el of neighbours) el.style.transition = 'none';
    }
    video.pause();
    scrubber.setPointerCapture(event.pointerId);
    bubble.classList.toggle('below', bar.offsetTop + bar.getBoundingClientRect().height * -at.y < 30);
    bar.classList.add('seeking');
    scrubTo(event);
    if (!seekFrame) growLine(performance.now(), performance.now());
  });
  scrubber.addEventListener('pointermove', scrubTo);
  for (const type of ['pointerup', 'pointercancel'] as const) {
    scrubber.addEventListener(type, (event) => {
      if (!scrub || event.pointerId !== scrub.pointer) return;
      const { resume } = scrub;
      scrub = null;
      bar.classList.remove('seeking');
      if (resume) ignoreRejection(video.play());
      if (!stage.open && !overBar() && !overVideo()) hideAfter(LEAVE_MS);
    });
  }
  scrubber.addEventListener('keydown', (event) => {
    const step = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5 }[event.key];
    if (!step) return;
    event.preventDefault();
    seek((pendingSeek ?? video.currentTime) + step);
  });
  volume.addEventListener('input', () => {
    video.volume = Number(volume.value);
    video.muted = video.volume === 0;
  });

  // Dragging starts anywhere on the bar except the sliders; a press that doesn't move is still a click.
  bar.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || event.target instanceof HTMLInputElement) return;
    drag = { pointer: event.pointerId, startX: event.clientX, startY: event.clientY, fromX: 0, fromY: 0, moving: false, byButton: at.side !== 0 };
    trail = [];
    // On the window, because a quick flick leaves the bar before the drag threshold is reached.
    window.addEventListener('pointermove', moveDrag, true);
    window.addEventListener('pointerup', endDrag, true);
    window.addEventListener('pointercancel', endDrag, true);
    window.addEventListener('dragstart', preventNativeDrag, true);
  });

  function moveDrag(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (!drag.moving) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < DRAG_THRESHOLD) return;
      // Start from here, not from the press, so the bar doesn't jump by the threshold.
      const room = free();
      drag.startX = event.clientX;
      drag.startY = event.clientY;
      drag.fromX = at.x * room.x + offset.x;
      drag.fromY = at.y * room.y + offset.y;
      drag.moving = true;
      if (seekFrame) restLine();
      bar.setPointerCapture(event.pointerId);
      bar.classList.add('dragging');
      place(toPosition(drag.fromX, drag.fromY, at.side));
    }
    trail = [...trail.filter((p) => event.timeStamp - p.t < 80), { x: event.clientX, y: event.clientY, t: event.timeStamp }];
    let x = drag.fromX + event.clientX - drag.startX;
    const y = drag.fromY + event.clientY - drag.startY;
    if (at.side && drag.byButton) {
      const bounds = area.getBoundingClientRect();
      const pointer = event.clientX - bounds.left;
      if ((at.side < 0 ? pointer : bounds.width - pointer) < UNDOCK_PX) return rest(toPosition(x, y, at.side));
      // Open around the pointer: held by its left end coming off the left side, by its right end off the right.
      const held = Math.min(BAR_WIDTH, bounds.width) - BAR_HEIGHT / 2;
      drag.byButton = false;
      drag.fromX += pointer - (at.side < 0 ? BAR_HEIGHT / 2 : held) - x;
      x = drag.fromX + event.clientX - drag.startX;
      return springTo(toPosition(x, y, 0), 0, 0);
    }
    // Folded during this drag: the pointer may be far from the button, so go by where the open bar would be.
    if (at.side && sideAt(x, 0) === at.side) return rest(toPosition(x, y, at.side));
    const side = sideAt(x, DOCK_PUSH_PX);
    if (side || at.side) springTo(toPosition(x, y, side), 0, 0);
    else rest(toPosition(x, y, 0));
  }

  const sideAt = (x: number, past: number) => (x < -past ? -1 : x > freeOpen().x + past ? 1 : 0);

  function toPosition(x: number, y: number, side: Position['side']): Position {
    const room = freeOpen();
    return {
      x: side ? (side + 1) / 2 : room.x ? clamp(x / room.x) : 0.5,
      y: room.y ? clamp(y / room.y) : at.y,
      side,
    };
  }

  function endDrag(event: PointerEvent) {
    if (!drag || event.pointerId !== drag.pointer) return;
    const { moving, fromX, startX } = drag;
    drag = null;
    window.removeEventListener('pointermove', moveDrag, true);
    window.removeEventListener('pointerup', endDrag, true);
    window.removeEventListener('pointercancel', endDrag, true);
    window.removeEventListener('dragstart', preventNativeDrag, true);
    if (!moving) return;
    bar.classList.remove('dragging');
    const spot = play.getBoundingClientRect();
    const onPlay = event.clientX >= spot.left && event.clientX <= spot.right && event.clientY >= spot.top && event.clientY <= spot.bottom;
    if (!onPlay) clearGrip();
    const recent = trail.filter((p) => event.timeStamp - p.t < 80);
    const seconds = recent.length > 1 ? (recent[recent.length - 1].t - recent[0].t) / 1000 : 0;
    const vx = seconds ? (recent[recent.length - 1].x - recent[0].x) / seconds : 0;
    const vy = seconds ? (recent[recent.length - 1].y - recent[0].y) / seconds : 0;
    const room = freeOpen();
    const x = fromX + event.clientX - startX + vx * THROW_SECONDS;
    const thrownTo = !at.side && Math.abs(vx) > DOCK_THROW_SPEED ? sideAt(x, DOCK_THROW_PX) : at.side;
    const landing = toPosition(x, at.y * room.y + vy * THROW_SECONDS, thrownTo);
    if (!landing.side && Math.abs(landing.x - 0.5) * room.x < CENTER_SNAP_PX) landing.x = 0.5;
    settle(landing, vx, vy);
    if (!stage.open && !overBar() && !overVideo()) hideAfter(LEAVE_MS);
  }

  /** Remembers the spot and brings every other bar on the page along. */
  function settle(next: Position, vx = 0, vy = 0) {
    position = next;
    savePosition(next);
    springTo(next, vx, vy);
    for (const other of document.querySelectorAll<HTMLVideoElement>(`video[${MARK}]`)) {
      if (other !== video) controls.get(other)?.springTo(next);
    }
  }

  bar.addEventListener('dblclick', (event) => {
    if (event.target instanceof Element && event.target.closest('button, input')) return;
    settle(DEFAULT_POSITION);
  });

  play.addEventListener('pointerenter', armGrip);
  play.addEventListener('pointerleave', () => {
    if (!drag) clearGrip();
  });

  bar.addEventListener('focusin', show);
  bar.addEventListener('focusout', () => hideAfter(IDLE_MS));
  for (const target of [video, bar]) {
    target.addEventListener('pointerenter', show);
    target.addEventListener('pointermove', show);
    target.addEventListener('pointerleave', () => hideAfter(stage.open ? IDLE_MS : LEAVE_MS));
  }
  // Chromium's own click-to-play goes away with its overlay.
  video.addEventListener('click', (event) => {
    if (video.controls && !event.defaultPrevented) togglePlay();
  });

  function holdSpeed(clientX: number) {
    const [slowest, fastest] = HOLD_SPEEDS;
    const rate = clamp(slowest + (clientX - hold!.startX) / HOLD_PX_PER_SPEED, slowest, fastest);
    video.playbackRate = Math.round(rate * 10) / 10;
    chipSpeed.textContent = `${video.playbackRate.toFixed(1)}×`;
    for (const animation of arrowAnimations) animation.updatePlaybackRate(video.playbackRate / slowest);
  }

  function startHold() {
    if (!hold) return;
    hold.before = { rate: video.playbackRate, paused: video.paused };
    if (!reducedMotion.matches) {
      arrowAnimations = [...arrows.children].map((arrow, i) =>
        arrow.animate({ opacity: [0.25, 1, 0.25, 0.25] }, { duration: 1000, delay: i * 150, iterations: Infinity, fill: 'backwards' }),
      );
    }
    holdSpeed(hold.startX);
    if (video.paused) ignoreRejection(video.play());
    bar.classList.add('speeding');
    show();
  }

  function moveHold(event: PointerEvent) {
    if (!hold || event.pointerId !== hold.pointer) return;
    if (hold.before) holdSpeed(event.clientX);
    else if (Math.abs(event.clientX - hold.startX) > DRAG_THRESHOLD * 2) endHold();
  }

  function endHold() {
    if (!hold) return;
    const { before, timer } = hold;
    hold = null;
    clearTimeout(timer);
    window.removeEventListener('pointermove', moveHold, true);
    window.removeEventListener('pointerup', endHold, true);
    window.removeEventListener('pointercancel', endHold, true);
    window.removeEventListener('blur', endHold);
    window.removeEventListener('dragstart', preventNativeDrag, true);
    if (!before) return;
    // The release also produces a click, which must not toggle play or follow a link around the video.
    window.addEventListener('click', swallowClick, true);
    setTimeout(() => window.removeEventListener('click', swallowClick, true));
    video.playbackRate = before.rate;
    if (before.paused) video.pause();
    bar.classList.remove('speeding');
    for (const animation of arrowAnimations) animation.cancel();
    arrowAnimations = [];
    if (stage.open || overVideo()) show();
    else hideAfter(LEAVE_MS);
  }

  for (const target of [video, stage] as HTMLElement[]) {
    target.addEventListener('pointerdown', (event) => {
      const onPicture = event.target === video || event.target === stage || event.target === area;
      if (!onPicture || event.button !== 0 || event.ctrlKey || !video.controls || hold) return;
      hold = { pointer: event.pointerId, startX: event.clientX, timer: window.setTimeout(startHold, HOLD_MS), before: null };
      window.addEventListener('pointermove', moveHold, true);
      window.addEventListener('pointerup', endHold, true);
      window.addEventListener('pointercancel', endHold, true);
      window.addEventListener('blur', endHold);
      window.addEventListener('dragstart', preventNativeDrag, true);
    });
  }

  // The bar sits inside the page's DOM, so keep its input away from links and shortcuts around the video.
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'keydown', 'keyup']) {
    host.addEventListener(type, (event) => {
      event.stopPropagation();
      if (type === 'click') event.preventDefault();
    });
  }

  video.addEventListener('play', () => {
    started = true;
    hideAfter(idleMs());
    if (!frame) tick();
  });
  video.addEventListener('seeked', () => {
    if (pendingSeek === null) return;
    video.currentTime = pendingSeek;
    pendingSeek = null;
  });
  video.addEventListener('pause', () => {
    if (bar.classList.contains('tucked')) show();
  });
  for (const type of ['play', 'pause', 'volumechange', 'ratechange', 'loadedmetadata', 'durationchange', 'emptied']) {
    video.addEventListener(type, renderState);
  }
  for (const type of ['timeupdate', 'progress']) video.addEventListener(type, renderTime);
  for (const type of ['waiting', 'playing', 'canplay', 'play', 'pause', 'seeking', 'seeked', 'ended', 'error', 'emptied']) {
    video.addEventListener(type, renderLoading);
  }
  video.textTracks.addEventListener('addtrack', renderState);

  // Full screen puts the modal stage over the video, so it stands in for the video's own click and keys.
  stage.addEventListener('pointermove', show);
  stage.addEventListener('click', (event) => {
    if (event.target === stage || event.target === area) togglePlay();
  });
  stage.addEventListener('keydown', (event) => {
    if (event.target !== stage) return;
    if (event.key === ' ') togglePlay();
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      seek((pendingSeek ?? video.currentTime) + (event.key === 'ArrowLeft' ? -5 : 5));
    } else return;
    event.preventDefault();
    show();
  });
  stage.addEventListener('cancel', () => ignoreRejection(document.exitFullscreen()));

  function setFullscreen(on: boolean) {
    if (on === stage.open) return;
    place(position);
    if (on) {
      stage.showModal();
      // Otherwise the play button takes focus, and a focused button keeps the bar from hiding.
      stage.focus();
    } else stage.close();
    show();
  }

  place(position);
  renderState();
  renderLoading();
  if (!started) show();
  return { host, setFullscreen, springTo };
}

const controls = new WeakMap<HTMLVideoElement, ReturnType<typeof createControls>>();
const hosts = new WeakSet<Element>();

function attach(video: HTMLVideoElement) {
  if (!video.controls || !video.parentNode || video.getRootNode() !== document) return;
  let entry = controls.get(video);
  if (entry && video.nextSibling === entry.host) return;
  const other = video.nextElementSibling;
  if (other?.localName === TAG) {
    // Another copy of this script got here first, say an installed one on a page that brings its own.
    if (other.shadowRoot && !hosts.has(other)) return;
    // A page restored from a cloned snapshot carries an empty copy of the bar.
    other.remove();
  }
  if (!entry) {
    controls.set(video, (entry = createControls(video)));
    hosts.add(entry.host);
  }
  video.after(entry.host);
  video.setAttribute(MARK, '');
}

document.adoptedStyleSheets.push(pageSheet);
document.querySelectorAll('video').forEach(attach);
for (const type of ['loadstart', 'loadedmetadata', 'play', 'pointerover']) {
  document.addEventListener(type, (e) => e.target instanceof HTMLVideoElement && attach(e.target), true);
}

let fullscreenVideo: HTMLVideoElement | null = null;
document.addEventListener('fullscreenchange', () => {
  if (fullscreenVideo) controls.get(fullscreenVideo)?.setFullscreen(false);
  const current = document.fullscreenElement;
  fullscreenVideo = current instanceof HTMLVideoElement ? current : null;
  if (fullscreenVideo) controls.get(fullscreenVideo)?.setFullscreen(true);
});
