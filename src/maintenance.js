// Поправке над подацима који су већ у бази.
//
// Кад се обрада поправи, то важи тек за наредни јеловник. Оно што је већ
// уписано остаје какво је било, а корисник на екрану види баш то. Зато
// поправка мора да стигне и до постојећег записа.
//
// Све овде мора да буде безопасно за поновно покретање: изврши се при
// сваком подизању, а мења само оно што се стварно разликује.

import { trimTail } from './table.js';
import { buildLexicon, mergeBroken, unglueItem } from './dictionary.js';
import { cleanList, seedItems } from './extract.js';
import * as store from './db.js';

const MEALS = ['dorucak', 'rucak', 'vecera'];

/**
 * Иста завршна обрада коју добија нов јеловник, примењена на ставке које
 * су већ у бази: знакови са ивица табеле, отргнута слова, изгубљени
 * размаци и тачке ("пилећа супа И", "воће ___", "свшницла").
 *
 * Без овога би поправка стигла тек са следећим PDF-ом, јер се већ
 * обрађен PDF по отиску прескаче. Дира само дане који се стварно мењају.
 */
export async function tidyStoredItems({ log = console.log } = {}) {
  const range = await store.dayRange();
  if (!range?.first) return { changed: 0 };

  const days = await store.listDays(range.first, range.last);
  const lexicon = buildLexicon([...seedItems(), ...(await store.itemCounts())]);
  let changed = 0;

  for (const day of days) {
    const meals = {};
    let differs = false;
    for (const meal of MEALS) {
      const before = day.meals?.[meal] ?? [];
      const after = cleanList(mergeBroken(before.map((item) => unglueItem(item, lexicon)), lexicon));
      meals[meal] = after;
      if (after.length !== before.length || after.some((item, i) => item !== before[i])) differs = true;
    }
    if (!differs) continue;

    await store.replaceItems(day.date, meals);
    changed += 1;
  }

  if (changed > 0) log(`Ставке исправљене у ${changed} дана.`);
  return { changed };
}

/**
 * Скида отргнуто слово са краја алерго података и напомене.
 *
 * Скен из потписа испод табеле понекад отргне усамљено слово и залепи га
 * за крај подножја, па је напомена гласила "...ДО ИЗМЕНЕ ЈЕЛОВНИКА. И".
 */
export async function tidyStoredFooter({ log = console.log } = {}) {
  const source = await store.latestSource();
  if (!source) return { changed: false, reason: 'нема ниједног извора' };

  const allergens = trimTail(String(source.allergens ?? ''));
  const note = trimTail(String(source.note ?? ''));

  if (allergens === source.allergens && note === source.note) {
    return { changed: false, reason: 'подножје је већ чисто' };
  }

  await store.updateSourceFooter(source.id, { allergens, note });
  log(`Подножје исправљено: ${JSON.stringify(source.note)} -> ${JSON.stringify(note)}`);
  return { changed: true, allergens, note };
}
