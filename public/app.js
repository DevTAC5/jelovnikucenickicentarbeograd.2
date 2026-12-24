const ICONS = { dorucak: '☕', rucak: '\u{1F35D}', vecera: '\u{1F319}' };
const WEEK_SHORT = ['нед', 'пон', 'уто', 'сре', 'чет', 'пет', 'суб'];
const WEEK_LONG = ['недеља', 'понедељак', 'уторак', 'среда', 'четвртак', 'петак', 'субота'];
const MONTHS = ['јануар', 'фебруар', 'март', 'април', 'мај', 'јун', 'јул', 'август', 'септембар', 'октобар', 'новембар', 'децембар'];

const TZ_FALLBACK = 'Europe/Belgrade';

const el = (id) => document.getElementById(id);

// Прегледач после освежавања сам врати страницу где је била, и то тек кад
// се садржај исцрта. На телефону то стиже после клизања на оброк и
// прекине га, па освежена страница остане где је корисник био. Без
// враћања свако учитавање креће од врха, као прво отварање, и клизање на
// оброк ради исто и после освежавања.
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
const state = { meta: null, days: new Map(), selected: null, picked: false, prefs: { dorucak: true, rucak: true, vecera: true } };

/* ---------- Помоћне функције за датуме ---------- */

const shift = (iso, n) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};

const weekdayIndex = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

const human = (iso) => {
  const [, m, d] = iso.split('-').map(Number);
  return `${d}. ${MONTHS[m - 1]}`;
};

/**
 * Тренутни датум и час у зони установе.
 *
 * Не сме да се узима из /api/meta, јер тај одговор стоји у кешу, па би
 * апликација сутра и даље мислила да је јуче. Ни сат телефона не ваља,
 * јер уређај може да буде у другој зони, а оброци се служе по београдском
 * времену.
 */
function nowThere() {
  const zone = state.meta?.timezone || TZ_FALLBACK;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date());

  const at = (type) => parts.find((part) => part.type === type).value;
  return {
    date: `${at('year')}-${at('month')}-${at('day')}`,
    minutes: Number(at('hour')) * 60 + Number(at('minute')),
  };
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

/* ---------- Учитавање података ---------- */

/** Колико дана уназад трака показује. Даље од тога човек ретко гледа. */
const UNAZAD = 7;

/**
 * Распон дана који се тражи од сервера.
 *
 * Обично је то последња недеља и све што следи. Али кад нови јеловник
 * касни, последњи дан који постоји је старији и од тога, па доња граница
 * мора да се помери уназад до њега. Без тога доња граница прескочи горњу,
 * упит врати нула дана и апликација остане празна.
 */
function menuWindow(today, first, last) {
  const to = last || shift(today, 14);
  const prag = shift(today, -UNAZAD);
  const donja = prag < to ? prag : shift(to, -UNAZAD);
  return { from: first && first > donja ? first : donja, to };
}

/**
 * Дан који се отвара кад корисник није сам изабрао неки.
 *
 * То је дан следећег оброка. Кад су данашњи оброци прошли, после вечере,
 * а викендом већ после ручка, јер се ланч пакет добија уз ручак, следећи
 * оброк је сутрашњи доручак, па се отвара сутра и приказ стаје на њега.
 * Раније се и тада отварао данашњи дан, на коме више нема шта да се чека.
 *
 * Кад данашњег дана нема у бази, отвара се последњи који постоји, не
 * први. Између два јеловника то је најближи дан који има смисла
 * показати. Раније се отварао најстарији од преосталих, па је човек
 * шеснаестог видео тринаести и нигде није писало зашто.
 */
function defaultDay() {
  const sledeci = whatsOn().date;
  if (sledeci !== state.today && state.days.has(sledeci)) return sledeci;
  if (state.days.has(state.today)) return state.today;
  const postojeci = [...state.days.keys()];
  return postojeci[postojeci.length - 1] || state.today;
}

async function load({ meta } = {}) {
  const isRefresh = Boolean(state.meta);
  const keepScroll = window.scrollY;
  const juce = state.today;

  // Кад позивалац већ држи свеж опис, не тражи се поново. Тако освежавање
  // мимо кеша не заврши тако што дане узме по старом опсегу из кеша.
  state.meta = meta || await (await fetch('/api/meta')).json();
  state.today = nowThere().date;
  const { from, to } = menuWindow(state.today, state.meta.range?.first, state.meta.range?.last);

  const data = await (await fetch(`/api/menu?from=${from}&to=${to}`)).json();
  state.days = new Map(data.days.map((day) => [day.date, day]));

  // Сервер јавља кад служи последње успешно прочитане податке зато што
  // база тренутно не одговара. Корисник то мора да зна, али без панике:
  // јеловник се мења двапут месечно, па је то готово увек тачан податак.
  state.stale = Boolean(state.meta.stale || data.stale);
  state.staleSince = state.meta.staleSince || data.staleSince || null;

  // Дан и оброк у адреси долазе само из обавештења и важе само за тај
  // долазак. Адреса се одмах чисти, па освежавање враћа на дан који се
  // отвара сам, а не на дан из обавештења.
  const params = new URLSearchParams(location.search);
  const requested = params.get('dan');
  const focus = params.get('obrok');
  if (requested || focus) history.replaceState(null, '', location.pathname);

  // Дан који је корисник изабрао руком остаје док је страница отворена,
  // и кад се подаци освеже при повратку у апликацију. Освежавање странице
  // и нов дан у поноћ враћају на дан који се отвара сам: ко је погледао
  // шта је за пет дана, после освежавања види данас или сутра.
  const zadrzi = isRefresh && state.picked && juce === state.today && state.days.has(state.selected);
  if (!zadrzi) {
    state.picked = state.days.has(requested);
    state.selected = state.picked ? requested : defaultDay();
  }

  renderStrip();
  renderDay();
  renderFooter();
  renderUpNext();
  load.lastAt = Date.now();

  // Освежавање не сме да помери страницу под прстом корисника.
  if (isRefresh) {
    window.scrollTo(0, keepScroll);
    return;
  }

  // Први приказ иде из кеша, да се апликација отвори одмах док се сервер
  // буди. Одмах затим се тражи свеж податак, мимо кеша, и ако се разликује
  // приказ се тихо поправи. Без овога је кеширан одговор умео да остане
  // заробљен данима, па су се виделе старе вредности.
  const osvezavanje = refreshMeta();

  // Долазак из обавештења води на тражени оброк. Иначе, при отварању
  // приказ сам стаје на оброк који је у току, или на први наредни, да се
  // не тражи руком усред служења.
  const sada = whatsOn();
  const cilj = focus || (sada.date === state.selected ? sada.meal.key : null);
  if (!cilj) return;

  // Клизање креће тек кад се приказ слегне. Освежавање мимо кеша уме да
  // поново исцрта картице, а то би клизање у току прекинуло. Чека се
  // најдуже пола секунде, да спора мрежа не задржи померање.
  // Не преко requestAnimationFrame: он у позадинској картици не окида, па
  // се померање не би десило ни кад корисник погледа страницу.
  await Promise.race([osvezavanje, new Promise((resolve) => setTimeout(resolve, 500))]);
  setTimeout(() => focusOnMeal(cilj, { uvek: Boolean(focus) }), 0);
}

/**
 * Помера приказ на картицу оброка.
 *
 * Кад корисник сам отвори апликацију, померање има смисла само ако се
 * картица не види. Ујутру је доручак ионако први на екрану, па би
 * померање само склонило траку дана без разлога.
 */
function focusOnMeal(key, { uvek = false } = {}) {
  const card = el(`meal-${key}`);
  if (!card) return;

  if (!uvek) {
    const kartica = card.getBoundingClientRect();
    const ispodZaglavlja = el('strip').getBoundingClientRect().bottom;
    const vidiSe = kartica.top >= ispodZaglavlja && kartica.bottom <= window.innerHeight;
    if (vidiSe) return;
  }

  // Глатко клизање, али не увек.
  //
  // Прегледач анимацију не изводи док је страница у позадини, па би
  // тражење глатког клизања тада значило да померања нема уопште и да
  // корисник остане на врху. Мерење то и показује: без анимације иде на
  // 378, са анимацијом остаје на нули док је картица скривена.
  //
  // Исто важи и кад корисник у подешавањима система тражи мање покрета.
  const glatko = document.visibilityState === 'visible'
    && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  card.scrollIntoView({ block: 'center', behavior: glatko ? 'smooth' : 'auto' });
}

/** Тражи свеж /api/meta мимо кеша и поправља приказ ако се разликује. */
async function refreshMeta() {
  try {
    const fresh = await (await fetch('/api/meta?svez=1')).json();
    if (JSON.stringify(fresh) === JSON.stringify(state.meta)) return;

    // Нов јеловник помера опсег дана, а дани стоје у кешу под адресом са
    // старим опсегом, па их освежавање самог описа не дотиче. Трака се
    // тада црта из старих дана и шеснаестог и даље стаје на петнаести,
    // иако сервер одавно има нов јеловник. Зато се, чим се тражени распон
    // промени, учита све испочетка, свежим описом у руци.
    const pre = menuWindow(state.today, state.meta?.range?.first, state.meta?.range?.last);
    const posle = menuWindow(state.today, fresh.range?.first, fresh.range?.last);
    if (pre.from !== posle.from || pre.to !== posle.to) {
      await load({ meta: fresh });
      return;
    }

    // Поновно исцртавање не сме да помери страницу под прстом корисника.
    const zadrzi = window.scrollY;
    state.meta = fresh;
    state.today = nowThere().date;
    renderStrip();
    renderDay();
    renderFooter();
    renderUpNext();
    window.scrollTo(0, zadrzi);
  } catch {
    // Нема мреже: остаје оно из кеша, што је и сврха кеша.
  }
}

/* ---------- Приказ ---------- */

function renderStrip() {
  const strip = el('strip');
  strip.replaceChildren();
  for (const date of state.days.keys()) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip' + (date === state.today ? ' today' : '');
    chip.setAttribute('aria-selected', String(date === state.selected));
    chip.innerHTML = `<small>${WEEK_SHORT[weekdayIndex(date)]}</small><strong>${Number(date.slice(8))}</strong>`;
    chip.addEventListener('click', () => {
      // Избор се памти само у страници, не у адреси, па га освежавање
      // странице заборави. Повратак у апликацију га не дира.
      state.selected = date;
      state.picked = true;
      renderStrip();
      renderDay();
      renderUpNext();
    });
    strip.append(chip);
  }
  // Трака се помера само водоравно. scrollIntoView би овде повукао и целу
  // страницу навише, што квари долазак из обавештења на одређени оброк.
  //
  // Рачуна се двапут: одмах, и после исцртавања. При првом позиву трака
  // још нема ширину, па би израчун одгурао изабрани дан ван видљивог дела.
  // Мере се стварни положаји, не offsetLeft. Он се рачуна у односу на
  // најближег позиционираног претка, па на широком екрану, где је садржај
  // центриран, укључи и леву маргину и израчун промаши за пола екрана.
  const centre = () => {
    const active = strip.querySelector('[aria-selected="true"]');
    if (!active || strip.clientWidth === 0) return;
    const box = strip.getBoundingClientRect();
    const chip = active.getBoundingClientRect();
    const offset = (chip.left - box.left) - (strip.clientWidth - chip.width) / 2;
    strip.scrollLeft = Math.max(0, strip.scrollLeft + offset);
  };
  centre();
  requestAnimationFrame(centre);
}

/**
 * Следећи оброк који тек предстоји. Кад се данашњи дан заврши,
 * прелази на сутрашњи доручак, исто као што ради и вечерње обавештење.
 */
const toMinutes = (time) => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + m;
};

const dayKind = (iso) => {
  const index = weekdayIndex(iso);
  if (index === 6) return 'subota';
  if (index === 0) return 'nedelja';
  return 'radni';
};

/**
 * Сатница оброка за задати дан, или `null` кад се тог дана не служи по
 * сатници. Викендом је то вечера: добија се као ланч пакет на ручку.
 *
 * Апликација која је остала у кешу не зна за сатницу по данима. Ако је
 * нема у одговору, важи оно што стоји уз сам оброк, а то је радна сатница.
 */
function timesFor(key, dateStr) {
  const schedule = state.meta?.schedule;
  if (!schedule) {
    const meal = state.meta?.meals.find((item) => item.key === key);
    return meal ? { startsAt: meal.startsAt, endsAt: meal.endsAt } : null;
  }
  return schedule[dayKind(dateStr)]?.[key] || null;
}

/**
 * Шта се управо служи, или шта следи.
 *
 * Оброк траје, није тренутак. Без времена завршетка апликација је већ у
 * 18:40 писала да је вечера прошла, иако се служи до 20:30.
 *
 * Оброк без сатнице се прескаче. Викендом се вечера не служи, па не сме
 * ни да се најави као следећа.
 *
 * Враћа `у току` док траје служење, иначе `следи` за први наредни оброк.
 */
function whatsOn() {
  const { date, minutes } = nowThere();

  for (const meal of state.meta.meals) {
    const times = timesFor(meal.key, date);
    if (!times) continue;
    const start = toMinutes(times.startsAt);
    const end = toMinutes(times.endsAt || times.startsAt);
    if (minutes < start) return { kind: 'следи', date, meal, times, minutes: start - minutes };
    if (minutes < end) return { kind: 'у току', date, meal, times, minutes: end - minutes };
  }

  // Данашњи оброци су прошли. Сутрашњи први има своју сатницу, јер петак
  // и субота не почињу у исти сат.
  const sutra = shift(date, 1);
  const first = state.meta.meals.find((meal) => timesFor(meal.key, sutra)) || state.meta.meals[0];
  const times = timesFor(first.key, sutra) || { startsAt: first.startsAt, endsAt: first.endsAt };
  return {
    kind: 'следи',
    date: sutra,
    meal: first,
    times,
    minutes: 24 * 60 - minutes + toMinutes(times.startsAt),
  };
}

/** Стање једног оброка на изабраном дану. */
function mealState(meal, dateStr) {
  const { date, minutes } = nowThere();
  if (dateStr !== date) return dateStr < date ? 'прошло' : 'тек следи';

  const times = timesFor(meal.key, dateStr);
  // Ланч пакет се добија на ручку, па прелази у прошло кад се ручак заврши.
  // У току не буде никада, да се два оброка не служе у исти мах.
  if (!times) {
    const rucak = timesFor('rucak', dateStr);
    return rucak && minutes >= toMinutes(rucak.endsAt) ? 'прошло' : 'тек следи';
  }

  const start = toMinutes(times.startsAt);
  const end = toMinutes(times.endsAt || times.startsAt);
  if (minutes < start) return 'тек следи';
  if (minutes < end) return 'у току';
  return 'прошло';
}

function renderDay() {
  const day = state.days.get(state.selected);
  const isToday = state.selected === state.today;
  // После вечере се сам отвара сутрашњи дан, па наслов мора да каже да
  // је то сутра, а не данас.
  const isTomorrow = state.selected === shift(state.today, 1);

  const stale = state.stale
    ? `<p class="stale">Приказ од ${state.staleSince ? new Date(state.staleSince).toLocaleString('sr-RS') : 'раније'}. `
      + 'Веза са базом тренутно не ради, па подаци можда нису најновији.</p>'
    : '';

  // Нови јеловник излази двапут месечно и никад тачно у поноћ. Између два
  // изласка апликација показује последњи дан који постоји, а овај ред
  // каже зашто, да човек не помисли да гледа данашњи јеловник.
  const poslednji = [...state.days.keys()].pop();
  const ceka = poslednji && state.today > poslednji
    ? `<p class="ceka">Јеловник за данас још није објављен. Ово је последњи дан који постоји, `
      + `${human(poslednji)}. Нови излази на почетку и средином месеца, а апликација га покупи сама.</p>`
    : '';

  const naslov = isToday ? 'Данас' : isTomorrow ? 'Сутра' : WEEK_LONG[weekdayIndex(state.selected)];
  el('dayHead').innerHTML = `<h2>${naslov}, ${human(state.selected)}</h2>
    <p>${isToday || isTomorrow ? WEEK_LONG[weekdayIndex(state.selected)] : ''}</p>${ceka}${stale}`;

  el('empty').hidden = Boolean(day);
  const container = el('meals');
  container.replaceChildren();
  if (!day) return;

  const trenutno = whatsOn();

  for (const meal of state.meta.meals) {
    const items = day.meals[meal.key] || [];
    const stanje = mealState(meal, state.selected);
    const istaknut = trenutno.date === state.selected && trenutno.meal.key === meal.key;

    const card = document.createElement('section');
    // Прошло је прошло, без обзира да ли је данас или пре три дана.
    card.className = 'meal'
      + (istaknut ? ' next' : '')
      + (stanje === 'у току' ? ' active' : '')
      + (stanje === 'прошло' ? ' past' : '');
    card.id = `meal-${meal.key}`;

    // Викендом вечера нема своју сатницу. У заглављу стоји ланч пакет, а
    // испод јела пише где се добија, да нико не чека трпезарију увече.
    const times = timesFor(meal.key, state.selected);
    const when = times ? `${times.startsAt}–${times.endsAt}` : 'ланч пакет';

    const list = items.length
      ? `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
      : '<p class="none">Није предвиђено.</p>';
    const paket = times ? '' : '<p class="paket">Добија се на ручку, не служи се увече.</p>';

    // Ознака поред наслова говори у ком је стању оброк, да се не мора
    // рачунати из сата. Одбројавање прати исти откуцај као трака изнад.
    let mark = '';
    if (stanje === 'у току') {
      mark = `<span class="mark active" data-countdown="${meal.key}">служи се још ${leftText(trenutno.minutes)}</span>`;
    } else if (istaknut) {
      mark = `<span class="mark next" data-countdown="${meal.key}">${untilText(trenutno.minutes)}</span>`;
    } else if (stanje === 'прошло' && isToday) {
      // Ознака стоји само данас, где раздваја оброке међусобно. На прошлом
      // дану су сва три прошла, па би три исте ознаке биле само бука.
      mark = '<span class="mark past">било</span>';
    }

    card.innerHTML = `<div class="meal-head"><span class="ico" aria-hidden="true">${ICONS[meal.key]}</span>`
      + `<h3>${meal.label}</h3>${mark}<span class="time">${when}</span></div>${list}${paket}`;
    container.append(card);
  }
}

/** "1 ч 20 мин", без предлога. */
function leftText(minutes) {
  const safe = Math.max(0, minutes);
  const hours = Math.floor(safe / 60);
  return `${hours > 0 ? `${hours} ч ` : ''}${safe % 60} мин`;
}

/** "за 1 ч 20 мин", или "сада" кад је време стигло. */
function untilText(minutes) {
  if (minutes <= 0) return 'сада';
  return `за ${leftText(minutes)}`;
}

function renderUpNext() {
  const box = el('upNext');
  clearInterval(renderUpNext.timer);

  const tick = () => {
    // Понoћ затиче апликацију отворену, па дан мора сам да се преврне.
    if (nowThere().date !== state.today) {
      load().catch(() => {});
      return;
    }
    const sada = whatsOn();
    if (!state.days.has(sada.date)) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    state.next = sada;

    if (sada.kind === 'у току') {
      box.innerHTML = `<span><b>${sada.meal.label}</b> се служи, до ${sada.times.endsAt}</span>`
        + `<span class="cd">још ${leftText(sada.minutes)}</span>`;
    } else {
      const when = sada.date === state.today ? '' : 'сутра ';
      box.innerHTML = `<span>Следећи оброк: <b>${sada.meal.label}</b> ${when}у ${sada.times.startsAt}</span>`
        + `<span class="cd">${untilText(sada.minutes)}</span>`;
    }

    // Одбројавање на самој картици прати исти откуцај.
    const badge = document.querySelector(`.mark[data-countdown="${sada.meal.key}"]`);
    if (badge) {
      badge.textContent = sada.kind === 'у току'
        ? `служи се још ${leftText(sada.minutes)}`
        : untilText(sada.minutes);
    }
  };

  tick();
  renderUpNext.timer = setInterval(tick, 30000);
}

function renderFooter() {
  const source = state.meta.source;
  const foot = el('foot');
  if (!source) {
    foot.replaceChildren();
    return;
  }
  const parts = [];
  if (source.allergens) parts.push(`<div><b>Алерго инфо:</b> ${escapeHtml(source.allergens)}</div>`);
  if (source.note) parts.push(`<div>${escapeHtml(source.note)}</div>`);
  if (source.url && source.url.startsWith('http')) {
    parts.push(`<div>Извор: <a href="${escapeHtml(source.url)}" rel="noopener">званични PDF јеловник</a></div>`);
  }
  if (source.fetchedAt) {
    parts.push(`<div>Ажурирано ${new Date(source.fetchedAt).toLocaleDateString('sr-RS')}</div>`);
  }
  foot.innerHTML = parts.join('');
}

/* ---------- Обавештења ---------- */

function urlBase64ToUint8Array(base64) {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  return Uint8Array.from([...raw].map((ch) => ch.charCodeAt(0)));
}

const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent)
  // iPad од новијих издања пријављује се као Mac, али има додир на екрану.
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/**
 * Зашто претплата тренутно није могућа, ако није.
 *
 * Пресудно је да ли је апликација на почетном екрану, не који ју је
 * прегледач тамо ставио. Провера је раније гледала назив прегледача и
 * тражила Safari, па је апликација додата преко Chrome-а на iPhone-у
 * добијала поруку да мора Safari, а дугме Сачувај остајало угашено. Човек
 * га притисне и ништа се не деси, иако обавештења ту раде.
 *
 * На iPhone-у сваки прегледач ради на Apple-овом мотору, па инсталирана
 * апликација има исте могућности без обзира одакле је додата.
 */
function whyNotSubscribable() {
  if (!state.meta.pushEnabled) return 'Обавештења тренутно нису подешена на серверу.';

  if (isIos() && !isStandalone()) {
    return 'На iPhone-у обавештења раде тек из апликације на почетном екрану. Додирни дугме Подели, '
      + 'изабери „Додај на почетни екран”, отвори је одатле, па се претплати.';
  }

  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    return isIos()
      ? 'Овај iPhone има старије издање система. Обавештења траже iOS 16.4 или новији.'
      : 'Овај прегледач не подржава обавештења.';
  }
  return null;
}

/**
 * Отвара прозор за обавештења.
 *
 * Мора да ради и пре него што подаци стигну. Бесплатан хостинг се буди и
 * по двадесет секунди, а корисник за то време додирне звоно. Раније би
 * читање оброка из празног стања бацило грешку, коју нико не види, па је
 * дугме деловало као да уопште не ради.
 */
function openSheet() {
  const note = el('sheetNote');
  const save = el('sheetSave');
  el('sheet').hidden = false;

  if (!state.meta) {
    el('prefs').replaceChildren();
    note.hidden = false;
    note.textContent = 'Подаци се још учитавају. Сачекај који тренутак, па пробај поново.';
    save.disabled = true;
    return;
  }

  const prefs = el('prefs');
  prefs.replaceChildren();
  for (const meal of state.meta.meals) {
    const li = document.createElement('li');
    const id = `pref-${meal.key}`;
    // Оброк који се неког дана не служи се тог дана и не најављује, па
    // то мора да пише ту где се обавештење укључује.
    const svaki = !state.meta.schedule
      || Object.values(state.meta.schedule).every((dan) => dan[meal.key]);
    const kada = `обавештење у ${meal.notifyAt}${svaki ? '' : ', радним данима'}`;
    li.innerHTML = `<input type="checkbox" id="${id}" ${state.prefs[meal.key] ? 'checked' : ''}>`
      + `<label for="${id}">${meal.label}<div class="when">${kada}</div></label>`;
    prefs.append(li);
  }

  const prepreka = whyNotSubscribable();
  note.hidden = !prepreka;
  if (prepreka) note.textContent = prepreka;
  save.disabled = Boolean(prepreka);
  if (!prepreka) refreshSheetState().catch(() => {});
}

/**
 * Дописује шта сервер зна о овом уређају.
 *
 * Прозор се до сада пунио само из прегледача, па је човек коме
 * обавештења већ стижу видео исти екран као неко ко још није укључио
 * ништа, са дугметом Сачувај, као да ништа није било сачувано.
 *
 * Читање иде после исцртавања, никад пре. Бесплатан хостинг се буди и по
 * двадесет секунди, а прозор мора да се отвори одмах.
 */
async function refreshSheetState() {
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  const note = el('sheetNote');
  const otvoren = () => !el('sheet').hidden;

  if (!subscription) {
    if (!otvoren()) return;
    note.textContent = 'Обавештења још нису укључена на овом уређају.';
    note.hidden = false;
    return;
  }

  const odgovor = await fetch('/api/prefs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint: subscription.endpoint }),
  });
  if (!odgovor.ok) return;
  const upamceno = await odgovor.json();
  if (!otvoren()) return;

  if (!upamceno.subscribed) {
    note.textContent = 'Овај уређај више није уписан на серверу. Притисни Сачувај да се обавештења поново укључе.';
    note.hidden = false;
    return;
  }

  // Оно што стоји на серверу је мерило, не оно што је остало у прегледачу.
  state.prefs = upamceno.prefs;
  remember(upamceno.prefs);
  for (const meal of state.meta.meals) {
    const box = el(`pref-${meal.key}`);
    if (box) box.checked = Boolean(upamceno.prefs[meal.key]);
  }
  const ukljuceni = state.meta.meals.filter((meal) => upamceno.prefs[meal.key]);
  note.textContent = ukljuceni.length
    ? `Обавештења су укључена на овом уређају: ${ukljuceni.map((meal) => meal.label.toLowerCase()).join(', ')}. `
      + 'Измене важе тек кад притиснеш Сачувај.'
    : 'Овај уређај је уписан, али ниједан оброк није изабран, па обавештења не стижу.';
  note.hidden = false;
}

/**
 * Тражи дозволу за обавештења.
 * Старији прегледачи враћају резултат кроз позивну функцију уместо кроз
 * обећање, па су покривена оба облика.
 */
function askPermission() {
  return new Promise((resolve) => {
    try {
      const maybe = Notification.requestPermission((result) => resolve(result));
      if (maybe && typeof maybe.then === 'function') maybe.then(resolve, () => resolve('denied'));
    } catch {
      resolve('denied');
    }
  });
}

function remember(prefs) {
  try {
    localStorage.setItem('prefs', JSON.stringify(prefs));
  } catch {
    // Safari у приватном режиму одбија упис. Подешавања се тада не памте,
    // али претплата и даље мора да прође.
  }
}

async function saveSubscription() {
  const prefs = Object.fromEntries(state.meta.meals.map((meal) => [meal.key, el(`pref-${meal.key}`).checked]));
  state.prefs = prefs;
  const noneSelected = Object.values(prefs).every((value) => !value);

  // Дозвола се тражи пре свега осталог, док кориснички додир још важи.
  // Safari на iPhone-у одбија захтев који стигне после чекања на нешто
  // друго, па би иза два await-а тихо пропао.
  const permissionAsked = noneSelected ? null : askPermission();

  remember(prefs);
  const registration = await navigator.serviceWorker.ready;

  if (noneSelected) {
    const existing = await registration.pushManager.getSubscription();
    if (existing) {
      await fetch('/api/unsubscribe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ endpoint: existing.endpoint }),
      });
      await existing.unsubscribe();
    }
    el('bellDot').hidden = true;
    return 'Обавештења су искључена.';
  }

  const permission = await permissionAsked;
  if (permission !== 'granted') return 'Дозвола за обавештења није дата.';

  const subscription =
    (await registration.pushManager.getSubscription()) ||
    (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(state.meta.vapidPublicKey),
    }));

  await fetch('/api/subscribe', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ subscription: subscription.toJSON(), prefs }),
  });
  el('bellDot').hidden = false;
  return 'Спремно. Јавићемо ти пред сваки оброк.';
}

/* ---------- Повезивање ---------- */

// Грешка у руковаоцу додира нигде се не види, па дугме делује као да не
// ради. Овако бар стигне до корисника.
el('bell').addEventListener('click', () => {
  try {
    openSheet();
  } catch (error) {
    el('sheet').hidden = false;
    el('prefs').replaceChildren();
    const note = el('sheetNote');
    note.hidden = false;
    note.textContent = `Дошло је до грешке: ${error.message}`;
    el('sheetSave').disabled = true;
  }
});

// Трака „следећи оброк” води право на тај дан и оброк.
el('upNext').addEventListener('click', () => {
  const next = state.next;
  if (!next || !state.days.has(next.date)) return;
  state.selected = next.date;
  state.picked = true;
  renderStrip();
  renderDay();
  el(`meal-${next.meal.key}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
});

el('sheetClose').addEventListener('click', () => { el('sheet').hidden = true; });
el('sheet').addEventListener('click', (event) => {
  if (event.target === el('sheet')) el('sheet').hidden = true;
});
el('sheetSave').addEventListener('click', async () => {
  const save = el('sheetSave');
  const note = el('sheetNote');
  save.disabled = true;
  try {
    note.textContent = await saveSubscription();
  } catch (error) {
    note.textContent = `Није успело: ${error.message}`;
  }
  note.hidden = false;
  save.disabled = false;
});

try {
  const stored = JSON.parse(localStorage.getItem('prefs') || 'null');
  if (stored) state.prefs = stored;
} catch {
  /* нема сачуваних подешавања */
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((error) => console.warn('SW:', error.message));

  /**
   * Нова верзија апликације стиже одмах, не при следећем отварању.
   *
   * Сам код се служи из кеша, па се измена виђала тек из другог покушаја,
   * а на телефону је умела да остане заглављена данима. Кад нови service
   * worker преузме страницу, овде се учита изнова, па корисник добије нову
   * верзију без затварања апликације.
   *
   * Услов да је контролор већ постојао спречава непотребно поновно
   * учитавање при самој првој посети, кад се service worker тек уводи.
   */
  const imaoKontrolora = Boolean(navigator.serviceWorker.controller);
  let ucitavaSe = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!imaoKontrolora || ucitavaSe) return;
    ucitavaSe = true;
    location.reload();
  });

  // Приказ креће из кеша, па сервер стигне са свежијим подацима касније.
  // Тада service worker јави, а приказ се тихо освежи.
  navigator.serviceWorker.addEventListener('message', (event) => {
    if (event.data?.type === 'menu-updated') load().catch(() => {});
  });
  navigator.serviceWorker.ready
    .then((registration) => registration.pushManager.getSubscription())
    .then((subscription) => { el('bellDot').hidden = !subscription; })
    .catch(() => {});
}

// Освежи податке кад се корисник врати у апликацију, али не на сваки повратак:
// јеловник се мења двапут месечно, па је довољно на два минута.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  if (load.lastAt && Date.now() - load.lastAt < 120000) return;
  load().catch(() => {});
});

// При првој посети нема шта да се покаже из кеша, а буђење успаваног
// сервера уме да потраје, па корисник мора да зна да се нешто дешава.
el('empty').hidden = false;
el('empty').innerHTML = '<p>Учитавање јеловника…</p><p class="muted">Сервер се буди, то уме да потраје и двадесетак секунди.</p>';

load().catch((error) => {
  el('empty').hidden = false;
  el('empty').innerHTML = `<p>Подаци тренутно нису доступни.</p><p class="muted">${escapeHtml(error.message)}</p>`;
});
