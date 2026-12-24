// Покреће public/app.js у Node-у, са лажним DOM-ом и лажним сатом.
// Аргумент је JSON: { time, meta, menu, search }. Свака провера иде у свом
// процесу, јер app.js при учитавању покреће тајмере и мења глобалне објекте.
// Исписује JSON: наслов дана, промене адресе и картице на које је клизио.
//
// Уз `steps` се после учитавања изводе кораци, редом:
//   { click: 'YYYY-MM-DD' }  додир на дан у траци
//   { minutes: n }           сат иде n минута унапред
//   { back: true }           повратак у апликацију (visibilitychange)
const { time: fakeIso, meta, menu, search = '', steps = [] } = JSON.parse(process.argv[2]);

const Real = Date;
const fake = new Real(fakeIso).getTime();
const started = Real.now();
let skip = 0;
const now = () => fake + skip + (Real.now() - started);
globalThis.Date = class extends Real {
  constructor(...args) { super(...(args.length ? args : [now()])); }
  static now() { return now(); }
};

const log = [];
const rects = (name) => {
  if (name.startsWith('meal-')) return { top: 900, bottom: 1100, left: 0, width: 100 };
  if (name === 'strip') return { top: 0, bottom: 100, left: 0, width: 400 };
  return { top: 0, bottom: 0, left: 0, width: 0 };
};

// Елемент који прима све: свако својство је опет елемент, сваки позив враћа елемент.
const created = [];
const docListeners = [];

function stub(name) {
  const props = {};
  const listeners = [];
  const fn = function () {};
  return new Proxy(fn, {
    get(_, key) {
      if (key in props) return props[key];
      if (key === 'addEventListener') return (type, handler) => listeners.push([type, handler]);
      if (key === '__fire') return (type) => listeners.filter(([t]) => t === type).forEach(([, h]) => h({}));
      if (key === Symbol.toPrimitive) return () => '';
      if (key === Symbol.iterator) return function* () {};
      if (key === 'then') return undefined;
      if (key === 'getBoundingClientRect') return () => rects(name);
      if (key === 'scrollIntoView') return (opts) => log.push(`скрол на ${name} ${JSON.stringify(opts)}`);
      if (key === 'clientWidth') return 400;
      props[key] = stub(`${name}.${String(key)}`);
      return props[key];
    },
    set(_, key, value) { props[key] = value; return true; },
    apply() { return stub(`${name}()`); },
  });
}

const byId = new Map();
globalThis.window = globalThis;
globalThis.document = {
  getElementById: (id) => { if (!byId.has(id)) byId.set(id, stub(id)); return byId.get(id); },
  createElement: (tag) => { const element = stub(`<${tag}>`); created.push(element); return element; },
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: (type, handler) => docListeners.push([type, handler]),
  visibilityState: 'visible',
  hidden: false,
};
globalThis.history = {
  scrollRestoration: 'auto',
  replaceState: (_, __, url) => log.push(`адреса ${url}`),
};
globalThis.location = { search, pathname: '/', reload: () => log.push('reload') };
globalThis.scrollY = 0;
globalThis.innerHeight = 800;
globalThis.scrollTo = (x, y) => log.push(`scrollTo ${y}`);
globalThis.matchMedia = () => ({ matches: false });
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
globalThis.localStorage = { getItem: () => null, setItem: () => {} };
globalThis.fetch = async (url) => {
  const body = String(url).startsWith('/api/meta') ? meta : String(url).startsWith('/api/menu') ? menu : {};
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
};

await import(new URL('../../public/app.js', import.meta.url).href);
await new Promise((resolve) => setTimeout(resolve, 1500));

for (const step of steps) {
  if (step.click) {
    const day = Number(step.click.slice(8));
    const chip = [...created].reverse().find((element) => String(element.innerHTML ?? '').includes(`<strong>${day}</strong>`));
    if (!chip) throw new Error(`нема дана ${step.click} у траци`);
    chip.__fire('click');
  }
  if (step.minutes) skip += step.minutes * 60000;
  if (step.back) docListeners.filter(([type]) => type === 'visibilitychange').forEach(([, handler]) => handler());
  await new Promise((resolve) => setTimeout(resolve, 300));
}

const text = (html) => String(html ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const head = text(byId.get('dayHead')?.innerHTML);
const upNext = text(byId.get('upNext')?.innerHTML);
const foot = text(byId.get('foot')?.innerHTML);
// Ознаке на картицама последњег приказаног дана, по оброку.
const marks = {};
for (const card of created) {
  const id = String(card.id ?? '');
  if (!id.startsWith('meal-')) continue;
  const mark = String(card.innerHTML ?? '').match(/<span class="mark[^"]*"[^>]*>([^<]*)<\/span>/);
  marks[id.slice(5)] = mark ? mark[1] : '';
}
const scrolled = log.filter((line) => line.startsWith('скрол на ')).map((line) => line.split(' ')[2]);
process.stdout.write(JSON.stringify({ head, upNext, foot, marks, scrolled, log, restoration: history.scrollRestoration }));
process.exit(0);
