// Покреће public/app.js у Node-у, са лажним DOM-ом и лажним сатом.
// Аргумент је JSON: { time, meta, menu, search }. Свака провера иде у свом
// процесу, јер app.js при учитавању покреће тајмере и мења глобалне објекте.
// Исписује JSON: наслов дана, промене адресе и картице на које је клизио.
const { time: fakeIso, meta, menu, search = '' } = JSON.parse(process.argv[2]);

const Real = Date;
const fake = new Real(fakeIso).getTime();
const started = Real.now();
const now = () => fake + (Real.now() - started);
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
function stub(name) {
  const props = {};
  const fn = function () {};
  return new Proxy(fn, {
    get(_, key) {
      if (key in props) return props[key];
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
  createElement: (tag) => stub(`<${tag}>`),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: () => {},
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

const head = String(byId.get('dayHead')?.innerHTML ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const scrolled = log.filter((line) => line.startsWith('скрол на ')).map((line) => line.split(' ')[2]);
process.stdout.write(JSON.stringify({ head, scrolled, log, restoration: history.scrollRestoration }));
process.exit(0);
