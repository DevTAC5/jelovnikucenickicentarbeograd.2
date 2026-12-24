// Обрада јеловника из PDF-а, без иједног плаћеног сервиса.
//
// Ток: PDF -> слике страна -> Tesseract -> реконструкција табеле из
// координата -> исправка помоћу речника већ виђених јела -> провера.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toPageImages, cleanup } from './pdf-pages.js';
import { readWords } from './ocr.js';
import { parsePage, parseFooter, assembleDays, headerColumns } from './table.js';
import { buildLexicon, correctDay } from './dictionary.js';
import { toCyrillic } from './translit.js';
import { weekdayOf, isRealDate } from './dates.js';
import { acceptMenu } from './validate.js';
import { polishList } from './polish.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SEED = path.join(here, '..', 'fixtures', 'jelovnik-2026-09-I.json');

const MEALS = ['dorucak', 'rucak', 'vecera'];

/**
 * Издање обраде. Иде уз отисак PDF-а, па се јеловник који је обрадило
 * старије издање обради још једном, а не прескочи као већ виђен.
 *
 * Повећати кад промена у читању треба да стигне и до јеловника који је
 * већ у бази. Тај PDF је обично још на сајту, па нова обрада прође кроз
 * исту проверу као и свака друга: ако је не прође, база остаје каква је.
 *
 * 2: редови у колони отпорни на речи погрешне висине, речник не дира
 *    други падеж познате речи (децембар 2026).
 * 3: реду се прикључују само цртица и права реч, не и отргнут комад
 *    линије ("воће СИ", "пица 8" на Render-у после издања 2).
 * 4: дан отвара и заглавље колона и дан у недељи, не само прочитан
 *    датум. У другој половини децембра 2026. пет дана није имало
 *    прочитан датум, па су се њихова јела прелила у претходни дан.
 * 5: реч одсечена у засебну ставку враћа се уз претходну ("пилећа" и
 *    "прса" на Render-у после издања 4).
 * 6: кратка сигурна реч са превисоким оквиром остаје у реду ("туњевине
 *    и киселих", "мармелада 2 и"), а крај од два сугласника се исправља
 *    ("паштетг" у "паштета").
 */
export const PIPELINE_VERSION = 6;

/** Ставке из ручног преписа, почетни речник кад база је још празна. */
export function seedItems() {
  try {
    const seed = JSON.parse(fs.readFileSync(SEED, 'utf8'));
    return seed.days.flatMap((day) => MEALS.flatMap((meal) => day[meal] || []));
  } catch {
    return [];
  }
}

function cleanItem(text) {
  return toCyrillic(
    String(text)
      .replace(/\s+/g, ' ')
      .replace(/^[-–—•\s]+/, '')
      .trim(),
  );
}

/**
 * Чисти списак ставки једног оброка. Исти пролаз ради и над ставкама које
 * су већ у бази, у `src/maintenance.js`, па мора да буде безопасан за
 * поновно покретање.
 */
export function cleanList(list) {
  const cleaned = polishList((Array.isArray(list) ? list : []).map(cleanItem));
  return cleaned.filter((item, index) => item !== cleaned[index - 1]);
}

/** Провера и чишћење пре уписа у базу. */
export function normalize(parsed) {
  // Само дани који постоје у календару. Облик "YYYY-MM-DD" није довољан:
  // "2026-11-46" га има, а Postgres такав датум одбија и упис пада.
  const days = (parsed.days || [])
    .filter((day) => isRealDate(day.date))
    .map((day) => ({
      date: day.date,
      // Несклад датума мора да преживи нормализацију, јер је то један од
      // знакова да обрада више не прати документ.
      ...(day.dateConflict ? { dateConflict: day.dateConflict } : {}),
      // Изведен датум такође, да провера стигне да га пријави. Без овога
      // упозорење „датум није прочитан” никад није стизало до /health.
      ...(day.dateGuessed ? { dateGuessed: true } : {}),
      // Дан у недељи се рачуна из датума, а не чита са скена. Датум је
      // поуздан јер су то само цифре, док реч поред њега скен често
      // прочита погрешно.
      weekday: weekdayOf(day.date),
      dorucak: cleanList(day.dorucak),
      rucak: cleanList(day.rucak),
      vecera: cleanList(day.vecera),
    }))
    .filter((day) => day.dorucak.length + day.rucak.length + day.vecera.length > 0)
    .sort((a, b) => a.date.localeCompare(b.date));

  const seen = new Set();
  const unique = days.filter((day) => !seen.has(day.date) && seen.add(day.date));

  return {
    periodFrom: isRealDate(parsed.period_from) ? parsed.period_from : unique[0]?.date ?? null,
    periodTo: isRealDate(parsed.period_to) ? parsed.period_to : unique.at(-1)?.date ?? null,
    allergens: toCyrillic(String(parsed.allergens || '').trim()),
    note: toCyrillic(String(parsed.note || '').trim()),
    days: unique,
  };
}

/**
 * Обрађује PDF и враћа структуриран јеловник.
 *
 * @param {Buffer} pdfBytes
 * @param {object} options
 *   `knownItems` ставке из базе, које проширују речник за исправку
 */
export async function extractMenu(pdfBytes, { knownItems = [] } = {}) {
  const { files, dir, method } = await toPageImages(pdfBytes);

  try {
    // Речник се гради пре читања, јер помаже већ при подели на ставке.
    const lexicon = buildLexicon([...seedItems(), ...knownItems]);

    // Све стране се прво прочитају, па тек онда деле на дане. Средине
    // колона морају да се измере на целом документу, јер дан који своје
    // заглавље нема нема одакле да их узме.
    const perPage = [];
    for (const file of files) perPage.push(await readWords(file));

    const columns = headerColumns(perPage);
    const pages = perPage.map((words) => parsePage(words, lexicon, columns));

    // Алерго подаци и напомена стоје на последњој страни, испод табеле.
    const footer = parseFooter(perPage.at(-1) ?? []);
    const days = assembleDays(pages);
    const corrected = days.map((day) => correctDay(day, lexicon));

    // Период се не узима из првог и последњег блока по редоследу у
    // документу, него га normalize изведе из сређених дана. Тако је увек
    // у складу са оним што се стварно уписује.
    const menu = normalize({
      allergens: footer.allergens,
      note: footer.note,
      days: corrected,
    });

    const accepted = acceptMenu(menu);

    return {
      menu,
      accepted,
      warnings: accepted.warnings,
      stats: { pages: files.length, method, lexicon: lexicon.words.size, ...accepted.stats },
    };
  } finally {
    cleanup(dir);
  }
}
