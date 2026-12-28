// Small SVG charts. A chart gets { x, y, label } points and knows nothing about training.

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs, ...children) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
};
const text = (x, y, anchor, value) => svg('text', { x, y, 'text-anchor': anchor }, value);

// About three round numbers that cover the range.
function ticks(min, max) {
  const rough = (max - min) / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((n) => n * power).find((n) => n >= rough);
  const list = [];
  for (let v = Math.floor(min / step) * step; v < max + step * 0.999; v += step) list.push(+v.toFixed(6));
  return list;
}

const extent = (values) => [Math.min(...values), Math.max(...values)];

// Dots with a trend line, or bars. Slide a finger along it to read a value.
export function chart({ title, points, line, domain, bars = false, format, tick = String, minSpan = 1, ends }) {
  const W = 343, H = 150, left = 40, right = 12, top = 10, bottom = 22;
  let [lo, hi] = extent([...points.map((p) => p.y),
    ...(line ? [line.at(points[0].x), line.at(points.at(-1).x)] : [])]);
  if (bars) lo = 0;
  if (hi - lo < minSpan) {
    if (!bars) lo -= (minSpan - (hi - lo)) / 2;
    hi = lo + minSpan;
  }
  const marks = ticks(lo, hi);
  const [y0, y1] = [marks[0], marks.at(-1)];
  const [x0, x1] = domain;
  const pad = bars ? (W - left - right) / (x1 - x0 + 1) / 2 : 6;
  const X = (x) => left + pad + ((x - x0) / (x1 - x0 || 1)) * (W - left - right - 2 * pad);
  const Y = (y) => top + (1 - (y - y0) / (y1 - y0)) * (H - top - bottom);

  const root = svg('svg', {
    viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', tabindex: 0,
    'aria-label': `${title}. Latest: ${format(points.at(-1).y)}, ${points.at(-1).label}`,
  });
  for (const v of marks) {
    root.append(svg('line', { class: 'grid', x1: left, x2: W - right, y1: Y(v), y2: Y(v) }),
      text(left - 6, Y(v) + 4, 'end', tick(v)));
  }
  root.append(text(left, H - 5, 'start', ends[0]), text(W - right, H - 5, 'end', ends[1]));

  const guide = svg('line', { class: 'guide', y1: top, y2: H - bottom, visibility: 'hidden' });
  root.append(guide);
  const drawn = points.map((p) => {
    if (!bars) return svg('circle', { class: 'dot', cx: X(p.x), cy: Y(p.y), r: 4 });
    const w = Math.min(24, 2 * pad - 2), x = X(p.x) - w / 2, r = Math.min(4, w / 2);
    const y = Math.min(Y(p.y), Y(0) - r);
    return svg('path', { class: 'bar', d: `M${x} ${Y(0)}V${y + r}q0 ${-r} ${r} ${-r}h${w - 2 * r}q${r} 0 ${r} ${r}V${Y(0)}z` });
  });
  if (line) {
    const [a, b] = [points[0].x, points.at(-1).x];
    root.append(...drawn, svg('line', { class: 'trend', x1: X(a), y1: Y(line.at(a)), x2: X(b), y2: Y(line.at(b)) }));
  } else root.append(...drawn);

  const readout = document.createElement('p');
  readout.className = 'readout num';
  let at = points.length - 1;
  const show = (i, touched) => {
    at = i;
    const value = document.createElement('strong');
    value.textContent = format(points[i].y);
    readout.replaceChildren(value, ` · ${points[i].note ? points[i].note + ' · ' : ''}${points[i].label}`);
    guide.setAttribute('visibility', touched ? 'visible' : 'hidden');
    guide.setAttribute('x1', X(points[i].x));
    guide.setAttribute('x2', X(points[i].x));
    drawn.forEach((el, j) => el.classList.toggle('picked', touched && i === j));
  };
  const point = (e) => {
    const box = root.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * W;
    show(points.reduce((best, p, i) =>
      (Math.abs(X(p.x) - x) < Math.abs(X(points[best].x) - x) ? i : best), 0), true);
  };
  root.addEventListener('pointerdown', point);
  root.addEventListener('pointermove', point);
  root.addEventListener('keydown', (e) => {
    const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (move) show(Math.min(points.length - 1, Math.max(0, at + move)), true);
  });
  show(at, false);
  return [readout, root];
}

// The same shape at thumbnail size, for a list row.
export function sparkline(points, line, domain) {
  const W = 72, H = 28, p = 4;
  const [lo, hi] = extent(points.map((q) => q.y));
  const X = (x) => p + ((x - domain[0]) / (domain[1] - domain[0] || 1)) * (W - 2 * p);
  const Y = (y) => (hi === lo ? H / 2 : p + (1 - (y - lo) / (hi - lo)) * (H - 2 * p));
  const [a, b] = [points[0].x, points.at(-1).x];
  return svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'spark', 'aria-hidden': 'true' },
    ...points.map((q) => svg('circle', { class: 'dot', cx: X(q.x), cy: Y(q.y), r: 2 })),
    ...(line ? [svg('line', { class: 'trend', x1: X(a), y1: Y(line.at(a)), x2: X(b), y2: Y(line.at(b)) })] : []));
}
