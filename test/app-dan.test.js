// Који дан апликација отвара и на који оброк клизи, у зависности од сата.
//
// Прави public/app.js се покреће у засебном процесу, са лажним DOM-ом и
// лажним сатом (test/helpers/app-u-vreme.mjs). Провера по тексту кода не би
// ухватила грешку у самом израчуну, а у прегледачу се сат не помера.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HELPER = fileURLToPath(new URL('./helpers/app-u-vreme.mjs', import.meta.url));

const VIKEND = { dorucak: { startsAt: '07:30', endsAt: '08:15' }, rucak: { startsAt: '12:00', endsAt: '14:00' }, vecera: null };
const meta = {
  timezone: 'Europe/Belgrade',
  pushEnabled: false,
  range: { first: '2026-12-16', last: '2026-12-30' },
  meals: [
    { key: 'dorucak', label: 'Доручак', startsAt: '06:30', endsAt: '07:30' },
    { key: 'rucak', label: 'Ручак', startsAt: '11:30', endsAt: '15:00' },
    { key: 'vecera', label: 'Вечера', startsAt: '18:30', endsAt: '20:30' },
  ],
  schedule: {
    radni: {
      dorucak: { startsAt: '06:30', endsAt: '07:30' },
      rucak: { startsAt: '11:30', endsAt: '15:00' },
      vecera: { startsAt: '18:30', endsAt: '20:30' },
    },
    subota: VIKEND,
    nedelja: VIKEND,
  },
};

const dan = (date) => ({ date, meals: { dorucak: ['чај, млеко, јогурт'], rucak: ['пилећа супа'], vecera: ['пица'] } });
const menu = { days: ['2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27', '2026-12-30'].map(dan) };

/** Отвара апликацију у датом тренутку (UTC) и враћа шта је приказала. */
function openAt(time, search = '', steps = []) {
  const out = execFileSync(process.execPath, [HELPER, JSON.stringify({ time, meta, menu, search, steps })], {
    encoding: 'utf8',
    timeout: 30000,
  });
  return JSON.parse(out);
}

test('пре подне се отвара данас и клизи на ручак', () => {
  // Четвртак 24.12.2026. у 10:45 по Београду.
  const shown = openAt('2026-12-24T09:45:00Z');
  assert.match(shown.head, /^Данас, 24\. децембар/);
  assert.deepEqual(shown.scrolled, ['meal-rucak']);
  assert.equal(shown.restoration, 'manual');
});

test('после вечере се отвара сутра и клизи на доручак', () => {
  // 21:30: вечера је готова од 20:30, следећи оброк је сутрашњи доручак.
  const shown = openAt('2026-12-24T20:30:00Z');
  assert.match(shown.head, /^Сутра, 25\. децембар/);
  assert.deepEqual(shown.scrolled, ['meal-dorucak']);
});

test('у суботу после ручка се отвара недеља, јер вечере нема', () => {
  // Ланч пакет се добија уз ручак, па у 15:00 данас нема шта да се чека.
  const shown = openAt('2026-12-26T14:00:00Z');
  assert.match(shown.head, /^Сутра, 27\. децембар/);
});

test('после вечере остаје данас кад сутрашњег јеловника нема', () => {
  const shown = openAt('2026-12-30T20:30:00Z');
  assert.match(shown.head, /^Данас, 30\. децембар/);
  assert.deepEqual(shown.scrolled, []);
});

test('дан из обавештења важи и после вечере', () => {
  const shown = openAt('2026-12-24T20:30:00Z', '?dan=2026-12-24');
  assert.match(shown.head, /^Данас, 24\. децембар/);
});

test('обавештење отвара свој дан и оброк, а адреса се чисти', () => {
  // Без чишћења би свако касније освежавање водило на дан из обавештења.
  const shown = openAt('2026-12-24T09:45:00Z', '?dan=2026-12-27&obrok=rucak');
  assert.match(shown.head, /^недеља, 27\. децембар/);
  assert.deepEqual(shown.scrolled, ['meal-rucak']);
  assert.ok(shown.log.includes('адреса /'), shown.log.join(' / '));
});

test('изабран дан се не памти у адреси, па освежавање враћа на данас', () => {
  // Корисник погледа шта је за шест дана. Адреса остаје "/", па освежена
  // страница отвара данас, као што је отворила и први пут.
  const shown = openAt('2026-12-24T09:45:00Z', '', [{ click: '2026-12-30' }]);
  assert.match(shown.head, /^среда, 30\. децембар/);
  assert.deepEqual(shown.log.filter((line) => line.startsWith('адреса')), []);
});

test('изабран дан остаје кад се корисник врати у апликацију', () => {
  // Повратак после два минута освежи податке, али не сме да врати на данас
  // човека који је у сред гледања.
  const shown = openAt('2026-12-24T09:45:00Z', '', [{ click: '2026-12-30' }, { minutes: 3 }, { back: true }]);
  assert.match(shown.head, /^среда, 30\. децембар/);
});

test('у поноћ изабран дан уступа место новом дану', () => {
  // 23:50, па петнаест минута касније повратак у апликацију.
  const shown = openAt('2026-12-24T22:50:00Z', '', [{ click: '2026-12-30' }, { minutes: 15 }, { back: true }]);
  assert.match(shown.head, /^Данас, 25\. децембар/);
});
