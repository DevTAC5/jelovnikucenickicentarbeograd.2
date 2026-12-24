// Реконструкција табеле јеловника из координата речи.
//
// Ослања се на три особине документа, све проверене на правом скену:
// дан почиње редом који отвара датум, заглавља ДОРУЧАК, РУЧАК и ВЕЧЕРА
// стоје на истим x координатама кроз цео документ, а нова ставка увек
// почиње цртицом. Увлачење не помаже, јер наставак преломљеног реда
// почиње на истој x координати као и ставка.
//
// Дан се тражи по датуму, а не по заглављу колона, зато што документ то
// заглавље не понавља уз сваки дан. У јеловнику за октобар 2026. дани
// 02.10. и 14.10. немају своје заглавље: испод датума одмах почињу јела.
// Док су се блокови тражили по заглављима, та два дана нису постојала, а
// њихова јела су се прелила у претходни дан.

import { isRealDate } from './dates.js';

const MEALS = ['dorucak', 'rucak', 'vecera'];
const HEADERS = { ДОРУЧАК: 'dorucak', РУЧАК: 'rucak', ВЕЧЕРА: 'vecera' };
// Тачку скен понекад прочита као запету: "20,12.2026".
const DATE = /(\d{2})[.,](\d{2})[.,](\d{4})/;
const FOOTER = /Верзија|Страница|примене|АЛЕРГО|НАПОМЕНА|састав/i;
// Цртицу на почетку реда скен понекад прочита као доњи наводник: "„Воће".
const DASH = /^[-–—„]/;

// Крај реда после кога ставка сигурно тече даље: зарез, или везник
// који сам за себе не може да затвори ставку.
const CONTINUES = /(?:,|(?:^|\s)(?:и|са|од|у))\s*$/u;

// Подножје стране почиње одмах испод табеле, па се блок последњег дана
// затвара на њему. Израз је у висинама реда, да не зависи од DPI-ја.
const FOOTER_GAP = 0.3;

/** Групише речи у визуелне редове по вертикалном положају. */
export function toLines(words) {
  const lines = [];
  for (const word of [...words].sort((a, b) => a.cy - b.cy)) {
    const last = lines.at(-1);
    if (last && Math.abs(word.cy - last.cy) < word.h * 0.6) {
      last.words.push(word);
      last.cy = last.words.reduce((sum, w) => sum + w.cy, 0) / last.words.length;
    } else {
      lines.push({ cy: word.cy, words: [word] });
    }
  }
  return finishLines(lines);
}

function finishLines(lines) {
  for (const line of lines) {
    line.words.sort((a, b) => a.x - b.x);
    line.text = line.words.map((w) => w.text).join(' ');
    line.left = line.words[0].x;
    line.top = Math.min(...line.words.map((w) => w.y));
  }
  return lines;
}

// Колико висина речи сме да одступа од уобичајене па да се њеном положају
// још верује. Мерено на јеловнику за децембар 2026: реч прочитана са
// поузданошћу 90 и више обично је висока 24 тачке, док цртица има 3, а
// реч коју је скен спојио са линијом табеле 53 или само 1 и 2. Висока реч
// и даље стиже у свој ред, само по најближем суседу уместо по себи.
const STEADY_MIN = 0.5;
const STEADY_MAX = 1.6;

// Колико далеко, у висинама реда, реч непоузданог положаја сме да стоји
// од реда коме се прикључује.
const ATTACH_REACH = 1.2;

// Цртица се прикључује само кад ју је скен видео довољно сигурно. Права
// цртица пред "ланч" има 54, а црта коју скен види у линији табеле 0 до 35.
const DASH_MIN_CONF = 40;

function attachable(word) {
  if (/^[-–—]/.test(word.text) && word.conf >= DASH_MIN_CONF) return true;
  return /\p{Ll}{2}/u.test(word.text);
}

// Кратка реч која у јеловнику стварно стоји: везник или предлог од једног
// слова ("туњевине и киселих") и број комада ("мармелада 2 и", "2)").
const SHORT_WORD = /^(?:[иуаско]|\(?\d{1,2}[),]*)$/u;

// Колико сигуран мора да буде скен да би се кратка реч прикључила.
// Отргнути комади линије имају 60 и 70, а права слова 97.
const SHORT_MIN_CONF = 90;

/**
 * Да ли кратка реч погрешне висине припада реду до кога стоји.
 *
 * Скен понекад споји слово са линијом табеле, па "и" или "2" добије оквир
 * висок 43 тачке уместо 24. Таква реч нема два мала слова, па је као
 * отргнут комад остајала сама и испадала. У децембру 2026. тако је
 * нестало "и" из "намаз од туњевине и киселих краставаца" и "2" из
 * "мармелада 2 и кифла".
 *
 * Отргнут комад линије је, напротив, пљоснат (висок 2 до 4 тачке) и
 * несигуран. Зато се кратка реч прикључује само кад је сигурна, није
 * пљосната и стоји одмах уз реч тог реда, као што стоји реч у реченици.
 */
function shortWordFits(word, line, unit) {
  if (!SHORT_WORD.test(word.text) || word.conf < SHORT_MIN_CONF || word.h < unit * STEADY_MIN) return false;
  return line.words.some((other) => {
    const before = word.x - (other.x + other.w);
    const after = other.x - (word.x + word.w);
    return (before >= -unit / 2 && before <= unit) || (after >= -unit / 2 && after <= unit);
  });
}

/**
 * Редови унутар једне колоне, отпорни на речи чија висина не ваља.
 *
 * `toLines` пореди реч са последњим редом, уз праг из висине саме речи.
 * Цртица висока 3 тачке зато не може да уђе ни у један ред, па отвори
 * свој, а реч иза ње се залепи за њу. Тако је "- ланч пакет (печеница
 * слајс," постало "пакет (печеница слајс," и "ланч" као почетак следеће
 * ставке. Реч са погрешном висином има и погрешно средиште, па је
 * "млеко, јогурт" из реда "- чај, какао млеко, јогурт" испадало као
 * засебан ред изнад њега.
 *
 * Редови се зато граде само од речи уобичајене висине, а остале се
 * прикључују најближем реду. Реч која нема ред у близини остаје сама,
 * као и до сада.
 */
export function toItemLines(words) {
  if (words.length === 0) return [];
  const unit = lineHeight(words);
  const steady = (w) => w.h >= unit * STEADY_MIN && w.h <= unit * STEADY_MAX;

  const lines = toLines(words.filter(steady)).map((line) => ({ cy: line.cy, words: line.words }));
  const loose = [];

  for (const word of words.filter((w) => !steady(w))) {
    let best = null;
    for (const line of lines) {
      const distance = Math.abs(word.cy - line.cy);
      if (distance <= unit * ATTACH_REACH && (!best || distance < best.distance)) best = { line, distance };
    }
    // Прикључује се само оно што носи смисао: цртица која отвара ставку,
    // права реч или кратка реч која стоји уз свој ред. Отргнут комад линије
    // ("СИ", "8", "ш") остаје сам и испада као и до сада; кад се
    // прикључивао, на Render-у је испадало "воће СИ" и "пица 8".
    if (best && (attachable(word) || shortWordFits(word, best.line, unit))) best.line.words.push(word);
    else loose.push(word);
  }

  const all = [...lines, ...toLines(loose).map((line) => ({ cy: line.cy, words: line.words }))];
  return finishLines(all.sort((a, b) => a.cy - b.cy));
}

/** Типична висина реда на страни, основа за сва растојања. */
function lineHeight(words) {
  const heights = words.map((w) => w.h).sort((a, b) => a - b);
  return heights[Math.floor(heights.length / 2)] || 30;
}

/** Удео ћирилице међу словима реда. */
function cyrillicShare(text) {
  const letters = text.match(/\p{L}/gu) || [];
  if (letters.length === 0) return 0;
  return letters.filter((ch) => /[Ѐ-ӿ]/.test(ch)).length / letters.length;
}

/** Просечна поузданост читања реда, коју Tesseract сам пријављује. */
function meanConfidence(line) {
  const values = line.words.map((w) => w.conf).filter((v) => Number.isFinite(v));
  if (values.length === 0) return 0;
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

// Мерење на правом скену: линије табеле Tesseract прочита као речи са
// поузданошћу испод 36, док прави текст стоји изнад 90. Праг на средини
// раздваја то двоје без дирања садржаја.
const CONTINUATION_MIN_CONF = 60;

/**
 * Ако ред јесте познато јело, враћа га у исправном облику.
 * Проверава и облик без првог слова, јер скен уме да прочита цртицу као
 * слово и залепи је за реч, па "качкаваљ" постане "скачкаваљ".
 */
function knownDish(text, lexicon) {
  if (!lexicon) return null;
  if (lexicon.phrases.has(text.toLowerCase())) return caseOf(text);
  const trimmed = text.slice(1);
  if (text.length > 3 && lexicon.phrases.has(trimmed.toLowerCase())) return caseOf(trimmed);
  return null;
}

/**
 * Познато јело прочитано измешаним великим и малим словима, као "ВОЋе"
 * 28.12.2026, пише се малим, како га пише јеловник. Иначе га чишћење
 * баци, јер у њему нема три мала слова.
 */
function caseOf(text) {
  return /\p{Lu}/u.test(text.slice(1)) ? text.toLowerCase() : text;
}

/** Да ли су крај претходне ставке и почетак реда већ виђени као пар речи. */
function seenTogether(previous, text, lexicon) {
  if (!lexicon?.pairs || !previous) return false;
  const last = previous.toLowerCase().match(/\p{L}+/gu)?.at(-1);
  const first = text.toLowerCase().match(/\p{L}+/u)?.[0];
  return Boolean(last && first && lexicon.pairs.has(`${last} ${first}`));
}

/**
 * Спаја редове у ставке. Цртица на почетку реда отвара нову ставку.
 *
 * Ред без цртице је обично наставак претходне ставке, али не увек: скен
 * понекад изгуби цртицу, а понекад линију табеле прочита као реч. Ниска
 * поузданост читања не раздваја то двоје, јер је има у оба случаја, па
 * одлуку доноси речник већ виђених јела.
 */
export function itemsFrom(lines, lexicon = null) {
  const usable = lines.filter((line) => line.text.replace(/[^\p{L}\d]/gu, '').length >= 2);
  const items = [];

  for (const line of usable) {
    const starts = DASH.test(line.text);
    const text = line.text.replace(DASH, '').trim();

    if (starts || items.length === 0) {
      items.push(text);
      continue;
    }

    // Зарез или везник на крају претходног реда значи да реченица тече
    // даље. Без зареза би се "кајгана са крањском кобасицом, / фета сир"
    // расекло надвоје, јер је "фета сир" и само за себе познато јело. Без
    // везника исто тако "...чоколадно млеко и / кифла", јер је и "кифла"
    // познато јело.
    //
    // Исто важи кад су последња реч претходног реда и прва реч овог већ
    // виђене заједно: "пилећа / прса", "кромпир / салата". И "прса" и
    // "салата" стоје у речнику као засебна јела, па су отварале нову ставку.
    const continues = CONTINUES.test(items.at(-1) ?? '') || seenTogether(items.at(-1), text, lexicon);

    const dish = continues ? null : knownDish(text, lexicon);
    if (dish) {
      items.push(dish);
    } else if (cyrillicShare(text) >= 0.6 && meanConfidence(line) >= CONTINUATION_MIN_CONF) {
      items[items.length - 1] += ` ${text}`;
    }
  }

  return items.map(tidy).filter(Boolean);
}

// Јеловник пише јела малим словом, без изузетка: у два ручно преписана
// циклуса, 390 ставки, нема ниједног великог слова. Скен ипак понекад
// прочита ћ као Ћ, па испадне "Ћуфта". Велико слово иза кога иде мало
// враћа се у мало. Реч у целости великим словима остаје како јесте.
const BIG_LETTER = /\p{Lu}(?=\p{Ll})/gu;

// Разломак ¼ скен не прочита, него врати "%" или "7". У овом документу
// стоји само уз млеко у ланч пакету ("млеко ¼ и кифла"), па се ту враћа.
const QUARTER = /(млеко)\s+[%7]\s+(и)(?=\s|$)/giu;

function tidy(text) {
  return text
    .replace(QUARTER, '$1 ¼ $2')
    .replace(/^["'`«»]+/, '')
    .replace(/\s+([,.)])/g, '$1')
    .replace(/\(\s+/g, '(')
    .replace(/\s{2,}/g, ' ')
    .replace(/^(.*\([^()]*)$/u, '$1)')
    .replace(BIG_LETTER, (letter) => letter.toLowerCase())
    .trim();
}

// Заглавље стране носи период, дакле и датум: "Од 01.10. до 15.10.2026.г.".
// Непун датум у њему, без године, служи да се то заглавље препозна.
const PART_DATE = /\d{2}\.\d{2}\./;

// Дан у недељи стоји уз датум, у загради. Кад га скен одвоји у свој ред,
// тај ред падне у претходни дан и залепи се за његову последњу ставку, па
// је испадало "...(жито са шлагом- жито) (субота)". Ред који носи само дан
// у недељи не припада ниједном оброку.
const WEEKDAY = /(понедељак|уторак|среда|четвртак|петак|субота|недеља)/i;

function isDayLabel(line) {
  if (!WEEKDAY.test(line.text)) return false;
  const rest = line.text.replace(WEEKDAY, '').match(/\p{L}/gu) || [];
  return rest.length <= 3;
}

// Колико слова сме да стоји лево од датума пре него што ред престане да
// буде дан. Скен уз неке дане добаци отргнуто слово од ивице табеле
// ("И", "С"), а то је једно слово. У заглављу стране пре датума стоје
// речи "Од" и "до" уз још текста, дакле пет слова и више.
const NOISE_LETTERS = 2;

/**
 * Датум дана, ако ред почиње датумом.
 *
 * Датум сам по себи не означава дан, јер га носи и заглавље стране. Дан се
 * познаје по положају: његов датум отвара ред, а лево од датума сме да
 * стоји само оно што је скен добацио од линија табеле.
 *
 * Враћа `{ date }` за ред који отвара дан, иначе `null`. Ред јесте дан и
 * кад датум у њему не постоји у календару: скен је 16.11. прочитао као
 * 46.11. Тада је `date` празан, а `assembleDays` га изведе из суседа.
 * Без овога се јела тог дана прелију у претходни, или нестану.
 */
export function dayDate(line) {
  let letters = 0;

  for (const word of line.words) {
    const hit = word.text.match(DATE);
    if (hit) {
      if (letters > NOISE_LETTERS) return null;
      const iso = `${hit[3]}-${hit[2]}-${hit[1]}`;
      return { date: isRealDate(iso) ? iso : null };
    }

    if (PART_DATE.test(word.text)) return null;
    letters += (word.text.match(/\p{L}/gu) || []).length;
    if (letters > NOISE_LETTERS) return null;
  }

  return null;
}

/**
 * Средишта трију колона, из свих заглавља у целом документу.
 *
 * Заглавља стоје на истим x координатама у сваком блоку, али их документ
 * не понавља уз сваки дан. Зато се средина колоне узима из свих страна
 * одједном, као медијана прочитаних заглавља, и важи и за дан који своје
 * заглавље нема. Медијана, а не просек, да једно промашено читање не
 * помери границу.
 */
export function headerColumns(pages) {
  const found = { dorucak: [], rucak: [], vecera: [] };
  for (const words of pages) {
    for (const word of words) {
      const meal = HEADERS[word.text];
      if (meal) found[meal].push(word.cx);
    }
  }

  const columns = {};
  for (const [meal, list] of Object.entries(found)) {
    if (list.length === 0) continue;
    const sorted = [...list].sort((a, b) => a - b);
    columns[meal] = sorted[Math.floor(sorted.length / 2)];
  }
  return columns;
}

/** Ред са заглављем колона: бар два од ДОРУЧАК, РУЧАК и ВЕЧЕРА. */
function isHeaderRow(line) {
  return line.words.filter((word) => HEADERS[word.text]).length >= 2;
}

/**
 * Ред који носи дан у недељи уз заграду, као "(четвртак)" или
 * "(понедељак". Заграда је услов, да реч из јела не отвори дан.
 */
function isWeekdayRow(line) {
  return line.words.some((word) => WEEKDAY.test(word.text) && /[()]/.test(word.text));
}

// Колико далеко, у висинама реда, стоје редови који заједно отварају
// један дан: датум, дан у недељи и заглавље колона. У децембру 2026.
// заглавље стоји 45 до 55 тачака испод датума, а прва ставка дана још
// толико ниже. Два дана су увек више стотина тачака један од другог.
const DAY_ROW_REACH = 3;

/**
 * Редови који отварају дан, по реду на страни.
 *
 * Дан отвара ред са датумом. Ред са датумом је на скену затамњен и чита
 * се лоше: у јеловнику за другу половину децембра 2026. "20,12.2026" има
 * запету уместо тачке, 24.12. је прочитан као "рала202елод четвртак)", а
 * за 18, 22. и 30. није прочитано ништа. Њихова јела су се прелила у
 * претходни дан, који је имао и по двадесет ставки, а дан је нестао.
 *
 * Зато дан отвара и заглавље колона, које се чита скоро без грешке, и ред
 * са даном у недељи. Редови који стоје близу један другом, као датум и
 * заглавље испод њега, чине један почетак дана. Датум остаје празан ако
 * није прочитан, па га `assembleDays` изведе из суседа.
 *
 * Враћа `{ start, end, date }`: први и последњи ред почетка дана.
 */
export function dayAnchors(lines, unit) {
  const anchors = [];
  lines.forEach((line, index) => {
    const opens = dayDate(line);
    if (!opens && !isHeaderRow(line) && !isWeekdayRow(line)) return;

    const last = anchors.at(-1);
    if (last && line.cy - lines[last.end].cy <= unit * DAY_ROW_REACH) {
      last.end = index;
      if (opens && !last.dated) Object.assign(last, { date: opens.date, dated: true });
      return;
    }
    anchors.push({ start: index, end: index, date: opens?.date ?? null, dated: Boolean(opens) });
  });
  return anchors.map(({ start, end, date }) => ({ start, end, date }));
}

/**
 * Издваја дневне блокове са једне стране.
 *
 * `columns` су средишта колона измерена на целом документу. Ако их нема,
 * мере се на самој страни, што је довољно за страну која има бар једно
 * заглавље.
 */
export function parsePage(allWords, lexicon = null, columns = null) {
  if (allWords.length === 0) return [];

  const unit = lineHeight(allWords);

  // Подножје стране и потписи не припадају ниједном дану.
  const footerTops = allWords.filter((w) => FOOTER.test(w.text)).map((w) => w.y);
  const footerY = footerTops.length ? Math.min(...footerTops) - unit * FOOTER_GAP : Infinity;
  const words = allWords.filter((w) => w.y < footerY);

  const columnX = columns ?? headerColumns([words]);
  const lines = toLines(words);

  const anchors = dayAnchors(lines, unit);

  return anchors.map((anchor, order) => {
    const next = anchors[order + 1];
    const body = lines
      .slice(anchor.end + 1, next ? next.start : lines.length)
      .filter((line) => !isDayLabel(line))
      .flatMap((line) => line.words)
      // Заглавље колона није јело. Избацује се по имену, па не мора да се
      // погађа који је ред заглавље: уз неке дане оно стоји у истом реду
      // са датумом, уз неке у свом, а уз неке га нема.
      .filter((word) => !HEADERS[word.text]);

    const byColumn = splitColumns(body, columnX);
    const day = { date: anchor.date };
    for (const meal of MEALS) day[meal] = itemsFrom(toItemLines(byColumn[meal]), lexicon);
    return day;
  });
}

/** Дели речи у три колоне по средини између заглавља. */
function splitColumns(words, headerX) {
  const first = headerX.dorucak;
  const second = headerX.rucak;
  const third = headerX.vecera;

  // Ако неко заглавље није прочитано, границе се изводе из ширине текста.
  const spread = words.length ? Math.max(...words.map((w) => w.cx)) : 1;
  const left = first ?? spread * 0.2;
  const middle = second ?? spread * 0.5;
  const right = third ?? spread * 0.8;

  const boundary1 = (left + middle) / 2;
  const boundary2 = (middle + right) / 2;

  const letterWidth = typicalLetterWidth(words);
  const columns = { dorucak: [], rucak: [], vecera: [] };
  for (const word of words) {
    let meal = word.cx < boundary1 ? 'dorucak' : word.cx < boundary2 ? 'rucak' : 'vecera';
    if (inflated(word, letterWidth)) {
      if (straddles(word, boundary1)) meal = nearerSide(word, words, 'dorucak', 'rucak') ?? meal;
      else if (straddles(word, boundary2)) meal = nearerSide(word, words, 'rucak', 'vecera') ?? meal;
    }
    columns[meal].push(word);
  }
  return columns;
}

const straddles = (word, boundary) => word.x < boundary && word.x + word.w > boundary;

// Колико пута шире од уобичајеног слово мора да буде да би оквир важио за
// надуван. "чорба" 27.12.2026. има 45 тачака по слову, а речи око ње 13 до 16.
const INFLATED = 2;

/** Медијана ширине по слову, мерена на речима од бар три слова. */
function typicalLetterWidth(words) {
  const widths = words
    .filter((word) => word.text.length >= 3 && word.w > 0)
    .map((word) => word.w / word.text.length)
    .sort((a, b) => a - b);
  return widths.length ? widths[Math.floor(widths.length / 2)] : Infinity;
}

// Само надуван оквир сме да се помера. Права реч уз саму ивицу колоне
// иначе остаје где јој је средина.
const inflated = (word, letterWidth) => word.w / Math.max(1, word.text.length) > letterWidth * INFLATED;

/**
 * Колона за реч чији оквир прелази границу колона.
 *
 * Скен уме да споји реч са линијом табеле, па оквир буде много шири од
 * речи. "чорба" у ручку 27.12.2026. имала је оквир од 468 до 691, са
 * средином четврт тачке лево од границе, па је завршила у доручку, а у
 * ручку је остало "од поврћа посна". Таква реч иде уз ону суседну реч у
 * истом реду која јој је ближа; кад су подједнако далеко, одлучује средина.
 */
function nearerSide(word, words, leftMeal, rightMeal) {
  const row = words.filter((other) => other !== word && Math.abs(other.cy - word.cy) < Math.max(other.h, word.h) * 0.6);
  const left = Math.min(Infinity, ...row.filter((o) => o.x + o.w <= word.x + 1).map((o) => word.x - (o.x + o.w)));
  const right = Math.min(Infinity, ...row.filter((o) => o.x >= word.x + word.w - 1).map((o) => o.x - (word.x + word.w)));
  if (left === right) return null;
  return right < left ? rightMeal : leftMeal;
}

/**
 * Извлачи алерго податке и напомену са дна документа.
 * Обе линије почињу ознаком иза које следи двотачка.
 */
const NEXT_LABEL = /^(АЛЕРГО|НАПОМЕНА|ЈЕЛОВНИК|Јеловник|Верзија|Страница)/i;

/**
 * Скида реп који је скен добацио испод табеле.
 *
 * Испод табеле стоје потписи, печат и линије за потпис. Скен их прочита
 * као неколико кратких речи и залепи их за крај напомене, па је испадало
 * "...ДО ИЗМЕНЕ ЈЕЛОВНИКА. И У И река .".
 *
 * Реп се познаје по томе што стоји иза завршене реченице и што су му све
 * речи кратке. Права друга реченица има бар једну реч од пет или више
 * слова, па се не дира. Исто важи за алергене, који уопште немају тачку.
 */
// До шест речи од највише четири слова иза завршене реченице, уз тачку
// или две које скен добаци за њима.
const TAIL = /([.!?])(?:\s+\p{L}{1,4}){1,6}[\s.!?]*$/u;

export function trimTail(text) {
  return String(text)
    .replace(TAIL, '$1')
    .replace(/([.!?])\s+\p{L}{1,2}\s*$/u, '$1')
    .replace(/\s+\p{L}\s*$/u, '')
    .replace(/[\s,;:]+$/u, '')
    .trim();
}

export function parseFooter(allWords) {
  const lines = toLines(allWords);

  const grab = (label) => {
    const start = lines.findIndex((line) => label.test(line.text));
    if (start === -1) return '';

    let text = lines[start].text;
    const unit = lines[start].words[0].h;

    // Оба податка се често преламају у следећи ред, који нема своју ознаку.
    //
    // Испод напомене стоје потписи и печат. Њих скен чита слабо, са
    // поузданошћу дубоко испод прага, док прави текст стоји изнад 90. Тај
    // праг их одваја, па реп и не настане. Исти праг важи и за наставак
    // ставке у табели, из истог разлога.
    for (let i = start + 1; i < lines.length; i += 1) {
      if (NEXT_LABEL.test(lines[i].text)) break;
      if (lines[i].top - lines[start].top > unit * 3.5) break;
      if (meanConfidence(lines[i]) < CONTINUATION_MIN_CONF) break;
      text += ` ${lines[i].text}`;
    }

    return trimTail(
      text
        .replace(label, '')
        .replace(/^\s*:?\s*/, '')
        .replace(/\s{2,}/g, ' ')
        .trim(),
    );
  };

  return {
    allergens: grab(/АЛЕРГО\s*ИНФО/i),
    note: grab(/НАПОМЕНА/i),
  };
}

const DAY_MS = 86400000;
const asTime = (iso) => Date.parse(`${iso}T00:00:00Z`);
const asIso = (time) => new Date(time).toISOString().slice(0, 10);

/**
 * Брише датуме који не могу да буду тачни, па их попуњавање третира као
 * непрочитане.
 *
 * Скен уме да погреши цифру: 16 постане 46, 17 постане 11. Први датум не
 * постоји у календару, други постоји али квари редослед. Пре овога је
 * први срушио упис у базу, а други би обележио несклад и зауставио цео
 * јеловник, иако је погрешна била једна цифра једног дана.
 *
 * Датум који квари редослед проглашава се погрешним само кад његови
 * суседи међусобно јесу у реду, јер је тада јасно да греши он, а не они.
 * Кад се то не може рећи, датум остаје, а несклад се пријави као и до
 * сада. Попуњавање после овога важи и даље само кад је низ јединствен.
 */
function dropMisreadDates(days) {
  const at = (i) => asTime(days[i].date);
  const known = [];
  for (let i = 0; i < days.length; i += 1) {
    if (days[i].date && !isRealDate(days[i].date)) days[i].date = null;
    if (days[i].date) known.push(i);
  }

  const wrong = [];
  for (let k = 0; k < known.length; k += 1) {
    const i = known[k];
    const prev = known[k - 1];
    const next = known[k + 1];
    if (prev !== undefined && next !== undefined) {
      if (at(prev) < at(next) && !(at(prev) < at(i) && at(i) < at(next))) wrong.push(i);
    } else if (next !== undefined) {
      const next2 = known[k + 2];
      if (next2 !== undefined && at(next) < at(next2) && at(i) >= at(next)) wrong.push(i);
    } else if (prev !== undefined) {
      const prev2 = known[k - 2];
      if (prev2 !== undefined && at(prev2) < at(prev) && at(i) <= at(prev)) wrong.push(i);
    }
  }
  for (const i of wrong) days[i].date = null;
}

const isEmptyDay = (day) => MEALS.every((meal) => !day[meal]?.length);

/**
 * Дан који страна пресече: ред са датумом на дну једне стране, а
 * заглавље колона и јела на врху следеће, или заглавље на дну а датум на
 * врху. Откад заглавље отвара дан, то су два блока, од којих је онај на
 * дну стране празан. Спајају се у један, иначе би празан блок добио свој
 * дан и сви дани иза њега би се померили.
 */
function joinAcrossPages(pages) {
  const days = [];
  for (const page of pages) {
    page.forEach((source, index) => {
      const day = { ...source };
      const previous = days.at(-1);
      if (index === 0 && previous && isEmptyDay(previous) && Boolean(previous.date) !== Boolean(day.date)) {
        days[days.length - 1] = { ...day, date: day.date ?? previous.date };
        return;
      }
      days.push(day);
    });
  }
  return days;
}

/**
 * Спаја стране у један јеловник и попуњава датуме који нису прочитани.
 *
 * Прочитан датум је извор истине. Раније се датум изводио из редног броја
 * блока, уз претпоставку да блокови иду као узастопни дани. Та
 * претпоставка је пала на јеловнику за октобар 2026: документ прескаче
 * дан, а скен уз то изгуби блок, па је сваки дан испао померен за један и
 * цео јеловник је био одбијен иако су сви датуми прочитани тачно.
 *
 * Сад из редоследа следи само онај датум који скен није прочитао, и то из
 * растојања између суседа који јесу прочитани. Означава се једино прекид
 * монотоности, јер датум који није после претходног значи да подела на
 * дане више не прати документ.
 */
export function assembleDays(pages) {
  const days = joinAcrossPages(pages);
  dropMisreadDates(days);
  if (!days.some((day) => day.date)) return days;

  for (let i = 0; i < days.length; i += 1) {
    if (days[i].date) continue;

    let before = i - 1;
    while (before >= 0 && !days[before].date) before -= 1;
    let after = i + 1;
    while (after < days.length && !days[after].date) after += 1;

    const known = before >= 0 ? days[before].date : null;
    const later = after < days.length ? days[after].date : null;

    if (known && later) {
      // Датум се изводи само кад је низ јединствен, дакле кад на свако
      // празно место дође тачно један дан. Ако је растојање веће, документ
      // је уз непрочитан датум прескочио и дан, па се не зна који је од
      // прескочених ово. Погађање би јела приписало погрешном дану, а то је
      // горе од дана који недостаје, па датум остаје непознат и дан испада
      // у `normalize`. Рупа се потом сама пријави као упозорење.
      const span = (asTime(later) - asTime(known)) / DAY_MS;
      if (span !== after - before) continue;
      days[i].date = asIso(asTime(known) + (i - before) * DAY_MS);
    } else if (known) {
      days[i].date = asIso(asTime(known) + (i - before) * DAY_MS);
    } else {
      days[i].date = asIso(asTime(later) - (after - i) * DAY_MS);
    }
    days[i].dateGuessed = true;
  }

  for (let i = 1; i < days.length; i += 1) {
    if (asTime(days[i].date) <= asTime(days[i - 1].date)) {
      days[i].dateConflict = days[i - 1].date;
    }
  }

  return days;
}
