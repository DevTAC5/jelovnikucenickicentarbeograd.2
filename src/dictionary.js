// Исправка OCR грешака помоћу речника већ виђених јела.
//
// Јеловник понавља исти мали скуп јела из циклуса у циклус, па речник
// расте сам од себе и тачност се с временом побољшава. Због тога овде
// нема ниједног тврдо уписаног списка јела: почетни речник је ручни
// препис, а све касније допуњује оно што је већ уписано у базу.

/**
 * Облик слова. Ћирилица и латиница деле низ знакова који се на скену не
 * разликују, па се и једно и друго своди на исти облик. Поређење по
 * облику је оно што спаја "canara" са "салата" и "uaj" са "чај".
 */
const SHAPE = new Map(Object.entries({
  // латиница која се на скену појави уместо ћирилице
  a: 'a', c: 'c', e: 'e', j: 'j', o: 'o', p: 'p', x: 'x', y: 'y',
  u: 'u', n: 'n', r: 't', b: 'b', h: 'h', k: 'k', m: 'm', t: 't', i: 'i',
  // ћирилица
  а: 'a', с: 'c', е: 'e', ј: 'j', о: 'o', р: 'p', х: 'x', у: 'y',
  ч: 'u', п: 'n', л: 'n', т: 't', в: 'b', н: 'h', к: 'k', м: 'm', и: 'i',
  г: 'g', д: 'd', ж: 'z', з: 'z', б: 'b', ф: 'f', ц: 'c', ш: 'w',
  љ: 'nb', њ: 'hb', ђ: 'd', ћ: 'h', џ: 'u',
}));

/** Своди реч на облик, тако да се слична слова изједначе. */
function shapeOf(word) {
  let out = '';
  for (const ch of word.toLowerCase()) out += SHAPE.get(ch) ?? ch;
  return out;
}

const WORD = /[\p{L}\p{N}]+/gu;

function wordsIn(text) {
  return String(text).toLowerCase().match(WORD) || [];
}

/**
 * Гради речник из познатих ставки.
 *
 * Уз сваку реч се памти и колико је пута виђена. То је оно што речнику
 * даје поверење: јело које се понавља из циклуса у циклус види се
 * десетинама пута, док се реч коју је скен једном погрешно прочитао и
 * унео у базу види једном. Исправка се ослања само на често виђене речи,
 * па речник с временом сам постаје чистији.
 *
 * @param {Array<string|{label: string, n: number}>} items ставке из ручног
 *   преписа и из базе. Уз `n` се ставка рачуна као виђена толико пута.
 */
export function buildLexicon(items) {
  const words = new Set();
  const phrases = new Set();
  const byShape = new Map();
  const counts = new Map();
  const abbreviations = new Map();
  const pairs = new Map();
  const openers = new Set();

  for (const item of items) {
    const plain = typeof item === 'string';
    const text = String(plain ? item : item?.label ?? '').trim();
    if (!text) continue;
    const times = plain ? 1 : Math.max(1, Number(item.n) || 1);

    phrases.add(text.toLowerCase());
    for (const [, stem] of text.toLowerCase().matchAll(ABBREVIATION)) {
      abbreviations.set(stem, (abbreviations.get(stem) ?? 0) + times);
    }
    const opener = text.toLowerCase().match(/^([^()]+?) \(/);
    if (opener) openers.add(opener[1]);
    // Пар су две речи између којих стоји само размак. "сир, ајвар" није
    // пар: зарез каже да су то два јела.
    for (const [, left, right] of text.toLowerCase().matchAll(PAIR)) {
      const pair = `${left} ${right}`;
      pairs.set(pair, (pairs.get(pair) ?? 0) + times);
    }
    for (const word of wordsIn(text)) {
      if (word.length < 3) continue;
      words.add(word);
      counts.set(word, (counts.get(word) ?? 0) + times);
      const shape = shapeOf(word);
      if (!byShape.has(shape)) byShape.set(shape, new Set());
      byShape.get(shape).add(word);
    }
  }

  return { words, phrases, byShape, counts, abbreviations, pairs, openers };
}

// Скраћеница уз јело: "св.шницла", "кис. краставац", "посл.колач",
// "динст. пиринач". Кратак низ слова, тачка, па одмах реч.
const ABBREVIATION = /(?:^|[^\p{L}])(\p{L}{1,6})\.\s*(?=\p{L})/gu;

// Најкраћи део који сме да се одвоји од слепљене речи.
const PART_MIN = 3;

/**
 * Враћа тачку или размак које је скен изгубио између две познате речи.
 *
 * Скен понекад не види размак ("јунећасупа") или тачку скраћенице
 * ("свшницла"). Таква реч није ни у једном облику у речнику, па је
 * исправка слова не дира. Раздваја се само кад је подела јединствена и
 * кад су оба дела речи виђене више пута, односно скраћеница која се у
 * јеловнику стварно користи.
 *
 * Проба над целим речником, свих 1735 ставки из базе и оба ручна преписа:
 * правило раздваја тачно те две речи и ниједну другу.
 */
export function unglue(lower, lexicon) {
  const trusted = (word) => (lexicon.counts?.get(word) ?? 0) >= TRUST_MIN;
  if (!/^\p{L}+$/u.test(lower)) return null;

  for (const [stem, seen] of lexicon.abbreviations ?? []) {
    if (seen < TRUST_MIN || !lower.startsWith(stem)) continue;
    const rest = lower.slice(stem.length);
    if (rest.length >= PART_MIN && trusted(rest)) return `${stem}.${rest}`;
  }

  const splits = [];
  for (let cut = PART_MIN; cut <= lower.length - PART_MIN; cut += 1) {
    const head = lower.slice(0, cut);
    const tail = lower.slice(cut);
    if (trusted(head) && trusted(tail)) splits.push(`${head} ${tail}`);
  }
  return splits.length === 1 ? splits[0] : null;
}

/**
 * Само раздвајање слепљених речи, без исправке слова. Служи за поправку
 * ставки које су већ у бази: тамо је свака реч већ "виђена", па пуна
 * исправка не би дирала ништа.
 */
export function unglueItem(text, lexicon) {
  return String(text).replace(WORD, (word) => {
    const lower = word.toLowerCase();
    if ((lexicon.counts?.get(lower) ?? 0) >= TRUST_MIN) return word;
    const parts = unglue(lower, lexicon);
    return parts ? matchCase(word, parts) : word;
  });
}

/** Растојање измене, прекинуто чим пређе дозвољену границу. */
function editDistance(a, b, limit = 1) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);

  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let best = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      best = Math.min(best, current[j]);
    }
    if (best > limit) return limit + 1;
    previous = current;
  }
  return previous[b.length];
}

const PAIR = /(\p{L}+)\s+(?=(\p{L}+))/gu;

// Сугласници који у српском не носе падеж на крају речи. Падеж носе
// самогласници и м, х, г, ј ("месом", "рибљих", "посног", "супој").
const FIXED_END = /[бвдђжзклљнњпрстћфцчџш]/u;

const onlyOne = (set) => (set && set.size === 1 ? [...set][0] : null);

const HAS_LATIN = /[A-Za-z]/;

// Колико пута реч мора да буде виђена да би смела да исправља другу.
// Виђена једном може и сама да буде погрешно прочитана, па би исправка
// ка њој ширила грешку.
const TRUST_MIN = 2;

// Најкраћа ћирилична реч која се сме исправљати. Код кратких речи једно
// слово разлике пречесто значи другу реч ("сок" и "сос"), а не грешку.
const CYRILLIC_MIN = 4;

// Колико пута чешћи кандидат мора да буде да би решио нерешено. "јајс" је
// на једно слово и од "јаје" и од "јаја", па одлучује оно што јеловник
// стварно чешће пише.
const CLEAR_WIN = 2;

/**
 * Бира исправку међу кандидатима на једно слово разлике.
 *
 * Један кандидат се узима. Кад их је више, узима се онај који је виђен
 * изразито чешће, јер честа реч јесте оно што јеловник пише. Кад су
 * близу, не дира се ништа: боље непоправљена реч него погрешно поправљена.
 */
function pickByCount(candidates, counts) {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0];

  const sorted = [...candidates].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0));
  const best = counts.get(sorted[0]) ?? 0;
  const next = counts.get(sorted[1]) ?? 0;
  return best >= next * CLEAR_WIN ? sorted[0] : null;
}

/**
 * Крај који српска реч не може да има.
 *
 * Падеж се на м, х, г и ј завршава само иза самогласника ("месом",
 * "посног", "рибљих", "супој"). Ако испред таквог слова стоји сугласник,
 * крај није падеж него погрешно прочитано слово: "паштетг" је "паштета".
 * Р се изузима, јер у "врх" носи слог.
 *
 * Гледа се и реч која је већ у бази, ако је виђена само једном: тако је
 * "паштетг" из децембра 2026. ушао у речник и после тога се сматрао
 * познатим. Реч виђена више пута остаје, јер је вероватно права.
 */
function impossibleEnding(word, lower, lexicon) {
  if (lower.length < CYRILLIC_MIN || HAS_LATIN.test(lower)) return null;
  if ((lexicon.counts?.get(lower) ?? 0) >= TRUST_MIN) return null;
  if (!/[мхгј]/u.test(lower.at(-1)) || !/[бвгдђжзклљмнњпстћфхцчџш]/u.test(lower.at(-2))) return null;

  const stem = lower.slice(0, -1);
  const vowelEnd = [...lexicon.words].filter(
    (other) => other.length === lower.length
      && other.startsWith(stem)
      && /[аеиоу]/u.test(other.at(-1))
      && (lexicon.counts?.get(other) ?? 0) >= TRUST_MIN,
  );
  const swap = pickByCount(vowelEnd, lexicon.counts ?? new Map());
  return swap ? matchCase(word, swap) : null;
}

/**
 * Исправља једну реч.
 *
 * Реч у којој се појавила латиница скен је сигурно поквaрио, па се она
 * гледа и по облику слова и по једном промашеном слову.
 *
 * Чиста ћирилична реч се дира много уздржаније. Речник је по природи
 * непотпун, нова јела се појављују стално, па би слободна замена
 * непознате речи сличном познатом чешће квaрила него поправљала. Зато се
 * таква реч мења само кад се све сложи: довољно је дуга, разлика је једно
 * слово унутар речи, завршетак је исти, а познат облик је виђен више пута.
 *
 * Завршетак се не дира зато што у српском он носи падеж, а не грешку.
 * Мерење на јеловнику за октобар 2026: од десет измена које допушта
 * правило без тог услова, седам је покварило исправну реч, и свих седам
 * је мењало последње слово ("месо" у "месом", "паприкаш" у "паприка",
 * "милерам" у "милерама"). Преостале три су биле праве исправке и ниједна
 * није дирала завршетак ("хлаб" у "хлеб", "кромпр" у "кромпир",
 * "мармелаада" у "мармелада"). Зато се поправља само унутрашњост речи.
 */
function correctWord(word, lexicon) {
  const lower = word.toLowerCase();
  if (lower.length < 3) return word;

  // Слепљена реч може већ да стоји у бази, из ранијег јеловника, па се
  // гледа пре провере да ли је позната. Једном виђена није доказ.
  if ((lexicon.counts?.get(lower) ?? 0) < TRUST_MIN) {
    const parts = unglue(lower, lexicon);
    if (parts) return matchCase(word, parts);
  }

  const impossible = impossibleEnding(word, lower, lexicon);
  if (impossible) return impossible;

  if (lexicon.words.has(lower)) return word;

  if (HAS_LATIN.test(lower)) {
    // Прво: иста реч, само прочитана погрешним писмом.
    const byShape = onlyOne(lexicon.byShape.get(shapeOf(lower)));
    if (byShape) return matchCase(word, byShape);

    // Затим: писмо погрешно и уз то једно слово промашено.
    const near = [...lexicon.words].filter((candidate) => editDistance(shapeOf(lower), shapeOf(candidate)) <= 1);
    if (near.length === 1) return matchCase(word, near[0]);

    return word;
  }

  if (lower.length < CYRILLIC_MIN) return word;

  // Последњи сугласник који не носи падеж сме да се замени другим таквим:
  // "маслаџ" је "маслац". Иначе завршетак остаје, види испод. Проба над
  // целим речником: ниједан пар правих речи не разликује се само тако.
  const stem = lower.slice(0, -1);
  if (FIXED_END.test(lower.at(-1))) {
    const swaps = [...lexicon.words].filter(
      (other) => other !== lower
        && other.length === lower.length
        && other.startsWith(stem)
        && FIXED_END.test(other.at(-1))
        && (lexicon.counts?.get(other) ?? 0) >= TRUST_MIN,
    );
    const swap = pickByCount(swaps, lexicon.counts ?? new Map());
    if (swap) return matchCase(word, swap);
  }

  // Други падеж познате речи није грешка. "јаја" се не види често, али
  // "јаје" да, па "јаја" јесте исправна реч. Без овога ју је исправка у
  // децембру 2026. претворила у "јафа", која је на једно слово, а скен
  // је "јаја" прочитао са поузданошћу 92.
  const inflected = [...lexicon.words].some(
    (other) => other !== lower
      && other.length === lower.length
      && other.startsWith(stem)
      && (lexicon.counts?.get(other) ?? 0) >= TRUST_MIN,
  );
  if (inflected) return word;

  const trusted = [...lexicon.words].filter(
    (candidate) => (lexicon.counts?.get(candidate) ?? 0) >= TRUST_MIN
      && candidate.length >= CYRILLIC_MIN
      && candidate.at(-1) === lower.at(-1)
      && Math.abs(candidate.length - lower.length) <= 1
      && editDistance(lower, candidate) <= 1,
  );

  const pick = pickByCount(trusted, lexicon.counts ?? new Map());
  return pick ? matchCase(word, pick) : word;
}

/** Задржава велико почетно слово оригинала. */
function matchCase(original, replacement) {
  const first = original[0];
  if (first === first.toUpperCase() && first !== first.toLowerCase()) {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

/**
 * Тачка иза пуне речи, испред наредне, јесте запета коју је скен видео
 * као тачку: "чај, млеко. јогурт". Тачка иза скраћенице остаје
 * ("динст. пиринач"), а скраћеница је оно што речник види као такво.
 */
function strayPeriods(text, lexicon) {
  return String(text).replace(/(\p{L}+)\.\s+(?=\p{Ll})/gu, (match, word) => {
    const lower = word.toLowerCase();
    if ((lexicon.abbreviations?.get(lower) ?? 0) >= TRUST_MIN) return match;
    if ((lexicon.counts?.get(lower) ?? 0) < TRUST_MIN) return match;
    return `${word}, `;
  });
}

/**
 * Враћа отворену заграду коју скен није прочитао: "воће мандарина)" је
 * "воће (мандарина)". Заграда се враћа само иза почетка који је у речнику
 * већ виђен испред заграде, као "воће", "салата" или "посл.колач", јер
 * само тада се зна где је стајала.
 */
function reopenParen(text, lexicon) {
  if (!lexicon.openers || text.includes('(') || !text.trimEnd().endsWith(')')) return text;
  const lower = text.toLowerCase();
  const head = [...lexicon.openers]
    .filter((opener) => lower.startsWith(`${opener} `))
    .sort((a, b) => b.length - a.length)[0];
  if (!head) return text;
  return `${text.slice(0, head.length)} (${text.slice(head.length + 1)}`;
}

/** Исправља целу ставку, реч по реч, чувајући знакове интерпункције. */
export function correctItem(text, lexicon) {
  const clean = reopenParen(String(text), lexicon);
  // Позната ставка се не дира, осим речи чији крај српска реч не може да
  // има. Погрешно прочитана ставка уђе у базу и после тога је позната.
  if (lexicon.phrases.has(clean.trim().toLowerCase())) {
    return clean.replace(WORD, (word) => impossibleEnding(word, word.toLowerCase(), lexicon) ?? word);
  }
  // Тачка се гледа тек кад су речи исправљене: у "мгеко. јогурт" реч испред
  // тачке тек после исправке постаје позната.
  return strayPeriods(clean.replace(WORD, (word) => correctWord(word, lexicon)), lexicon);
}

/**
 * Раздваја ставке које су се слепиле зато што је скен изгубио цртицу.
 * Дели само када су оба дела позната јела, што спречава да се исправна
 * сложена ставка погрешно расече.
 */
export function splitMerged(items, lexicon) {
  const out = [];

  for (const item of items) {
    const lower = item.toLowerCase();
    if (lexicon.phrases.has(lower) || !lower.includes(' ')) {
      out.push(item);
      continue;
    }

    const parts = item.split(' ');
    let split = null;

    for (let cut = 1; cut < parts.length && !split; cut += 1) {
      const head = parts.slice(0, cut).join(' ');
      if (!lexicon.phrases.has(head.toLowerCase())) continue;

      const tail = parts.slice(cut).join(' ');
      if (lexicon.phrases.has(tail.toLowerCase())) {
        split = [head, tail];
        continue;
      }

      // Скен понекад прочита цртицу као слово и залепи је за прву реч
      // наредне ставке, па "качкаваљ" постане "скачкаваљ". Ако уклањање
      // тог првог слова даје познато јело, ту је била граница ставке.
      const trimmed = tail.slice(1);
      if (tail.length > 3 && lexicon.phrases.has(trimmed.toLowerCase())) {
        split = [head, trimmed];
      }
    }

    if (split) out.push(...split);
    else out.push(item);
  }

  return out;
}

/**
 * Враћа реч која је као засебна ставка одсечена од претходне.
 *
 * Ставка од једне речи иде назад уз претходну кад су последња реч
 * претходне и она већ виђене једна уз другу, без знака између. На Render-у
 * је тако доручак 26.12.2026. имао "прженице, фета сир, пилећа" и "прса",
 * а ручак 25.12. "пржена риба ослић, кромпир" и "салата". У свим ранијим
 * јеловницима правило би дирнуло само један дан, 27.11.2026, и то исту
 * грешку: "кајгана пилећа" и "прса".
 */
export function mergeBroken(items, lexicon) {
  const out = [];
  for (const item of items) {
    const previous = out.at(-1);
    const last = previous?.toLowerCase().match(/(\p{L}+)$/u)?.[1];
    const single = /^\p{L}+$/u.test(item);
    if (single && last && (lexicon.pairs?.get(`${last} ${item.toLowerCase()}`) ?? 0) >= TRUST_MIN) {
      out[out.length - 1] = `${previous} ${item}`;
      continue;
    }
    out.push(item);
  }
  return out;
}

/** Цео пролаз исправке над једним даном. */
export function correctDay(day, lexicon) {
  const fixed = { ...day };
  for (const meal of ['dorucak', 'rucak', 'vecera']) {
    const corrected = (day[meal] || []).map((item) => correctItem(item, lexicon));
    fixed[meal] = splitMerged(mergeBroken(corrected, lexicon), lexicon);
  }
  return fixed;
}
