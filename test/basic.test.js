import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Тестови раде на свом SQLite фајлу и никад не додирују живу базу.
// Без овога би подешавања из .env одвела тестове на Supabase, па би
// падали кад год се тамо нешто промени.
process.env.DATABASE_URL = '';
process.env.DB_PATH = './data/test.db';

const { toCyrillic } = await import('../src/translit.js');
const { normalize } = await import('../src/extract.js');
const { POOLS, pickMessage } = await import('../src/messages.js');
const { today, shiftDate, weekdayOf } = await import('../src/dates.js');
const { findPdfLinks } = await import('../src/scraper.js');

test('пресловљавање латинице у ћирилицу', () => {
  assert.equal(toCyrillic('pileća čorba'), 'пилећа чорба');
  assert.equal(toCyrillic('pasulj prebranac, prženi filet'), 'пасуљ пребранац, пржени филет');
  assert.equal(toCyrillic('Njegoš'), 'Његош');
  assert.equal(toCyrillic('džem'), 'џем');
});

test('текст који је већ на ћирилици остаје нетакнут', () => {
  const text = 'посл.колач (мафин)';
  assert.equal(toCyrillic(text), text);
});

test('нормализација чисти цртице и вишак размака, а не дели по зарезима', () => {
  const result = normalize({
    period_from: '2026-09-01',
    period_to: '2026-09-01',
    allergens: '',
    note: '',
    days: [{
      date: '2026-09-01',
      weekday: 'Уторак',
      dorucak: ['-чај,  млеко, јогурт', '  барене виршле, сенф '],
      rucak: ['печена пилетина, динстани пиринач, парадајз сос'],
      vecera: [''],
    }],
  });

  const day = result.days[0];
  assert.equal(day.weekday, 'уторак');
  assert.deepEqual(day.dorucak, ['чај, млеко, јогурт', 'барене виршле, сенф']);
  assert.equal(day.rucak.length, 1, 'сложено јело остаје једна ставка');
  assert.deepEqual(day.vecera, []);
});

test('нормализација одбацује дане без исправног датума и сортира хронолошки', () => {
  const result = normalize({
    period_from: 'x',
    period_to: 'y',
    allergens: '',
    note: '',
    days: [
      { date: '2026-09-05', weekday: 'субота', dorucak: ['чај'], rucak: [], vecera: [] },
      { date: '05.09.2026', weekday: 'субота', dorucak: ['чај'], rucak: [], vecera: [] },
      { date: '2026-09-02', weekday: 'среда', dorucak: ['чај'], rucak: [], vecera: [] },
    ],
  });

  assert.deepEqual(result.days.map((day) => day.date), ['2026-09-02', '2026-09-05']);
  assert.equal(result.periodFrom, '2026-09-02');
  assert.equal(result.periodTo, '2026-09-05');
});

test('ниједно обавештење не открива садржај менија', () => {
  const menu = JSON.parse(fs.readFileSync('./fixtures/jelovnik-2026-09-I.json', 'utf8'));
  const dishes = new Set();
  for (const day of menu.days) {
    for (const meal of ['dorucak', 'rucak', 'vecera']) {
      for (const item of day[meal]) {
        for (const word of item.split(/[^\p{L}]+/u)) {
          if (word.length >= 4) dishes.add(word.toLowerCase());
        }
      }
    }
  }

  // Поређење иде по целим речима: "Питаш" није помен јела "пита".
  for (const [meal, pool] of Object.entries(POOLS)) {
    for (const message of pool) {
      const words = `${message.title} ${message.body}`.toLowerCase().split(/[^\p{L}]+/u);
      for (const word of words) {
        assert.ok(!dishes.has(word), `порука за ${meal} помиње јело "${word}"`);
      }
    }
  }
});

test('избор поруке је поновљив и мења се из дана у дан', () => {
  assert.equal(pickMessage('rucak', '2026-09-03').body, pickMessage('rucak', '2026-09-03').body);

  // Пореди се цела порука, не само наслов. Наслови се понављају зато што
  // морају да стану у један ред, па разноликост носи текст испод њега.
  const week = ['01', '02', '03', '04', '05', '06', '07']
    .map((day) => {
      const message = pickMessage('rucak', `2026-09-${day}`);
      return `${message.title}|${message.body}`;
    });
  assert.equal(new Set(week).size, 7, 'кроз недељу дана не понавља се иста порука');
});

test('датумске функције раде у зони установе', () => {
  assert.match(today(), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(shiftDate('2026-09-30', 1), '2026-10-01');
  assert.equal(shiftDate('2026-01-01', -1), '2025-12-31');
  assert.equal(weekdayOf('2026-09-01'), 'уторак');
  assert.equal(weekdayOf('2026-09-06'), 'недеља');
});

test('проналажење PDF линкова издваја јеловнике и решава релативне путање', () => {
  const html = `
    <a href="/wp-content/uploads/2026/08/Jelovnik-septembar.pdf">Јеловник</a>
    <a href="https://example.rs/pravilnik.pdf">Правилник</a>
    <a href="/wp-content/uploads/2026/08/Jelovnik-septembar.pdf">исти линк</a>
  `;
  const links = findPdfLinks(html, 'https://www.ucenickicentar-bg.rs/sluzba-ishrane/');
  assert.equal(links.length, 1);
  assert.equal(links[0].url, 'https://www.ucenickicentar-bg.rs/wp-content/uploads/2026/08/Jelovnik-septembar.pdf');
});

test('када нема ниједног јеловника, враћају се сви PDF линкови', () => {
  const links = findPdfLinks('<a href="https://example.rs/a.pdf">A</a>', 'https://example.rs/');
  assert.equal(links.length, 1);
});

/* ---------- Реконструкција табеле и речник ---------- */

const { itemsFrom, assembleDays, headerColumns, trimTail } = await import('../src/table.js');
const { buildLexicon, correctItem, splitMerged } = await import('../src/dictionary.js');

const asLine = (text, top = 0, conf = 95) => ({
  text, top, left: 0, cy: top, words: [{ x: 0, y: top, w: 10, h: 30, text, conf }],
});

test('ред без цртице наставља претходну ставку', () => {
  const items = itemsFrom([
    asLine('-печена пилетина, динстани', 0),
    asLine('пиринач, парадајз сос', 30),
    asLine('-салата (купус, краставац)', 60),
  ]);
  assert.deepEqual(items, [
    'печена пилетина, динстани пиринач, парадајз сос',
    'салата (купус, краставац)',
  ]);
});

// Реч у облику у ком је враћа Tesseract, са координатама са правог скена.
const ocrWord = (text, x, y, h, conf = 93) => ({ text, x, y, w: 60, h, conf, cx: x + 30, cy: y + h / 2 });

test('ниска цртица не одваја реч иза себе у засебан ред', async () => {
  // Вечера 12.12.2026. Цртица је висока 3 тачке, па је отварала свој ред,
  // а "ланч" се лепио за њу и постајао почетак следеће ставке.
  const { toItemLines } = await import('../src/table.js');
  const words = [
    ocrWord('пакет', 1188, 1705, 18), ocrWord('(печеница', 1273, 1699, 29),
    ocrWord('слајс,', 1421, 1697, 29), ocrWord('-', 1094, 1714, 3), ocrWord('ланч', 1112, 1707, 17),
    ocrWord('крем', 1096, 1741, 23), ocrWord('сир,', 1171, 1740, 22), ocrWord('чоколадно', 1407, 1736, 21),
    ocrWord('млеко', 1096, 1775, 18), ocrWord('хлеб)', 1255, 1767, 29),
  ];
  assert.deepEqual(itemsFrom(toItemLines(words)), ['ланч пакет (печеница слајс, крем сир, чоколадно млеко хлеб)']);
});

test('реч погрешне висине иде у ред коме припада', async () => {
  // Доручак 14.12.2026. "млеко," има оквир висок 53 тачке, а "јогурт" 2,
  // па су испадали као засебан ред изнад "- чај, какао".
  const { toItemLines } = await import('../src/table.js');
  const words = [
    ocrWord('млеко,', 261, 802, 53, 95), ocrWord('јогурт', 363, 811, 2, 39),
    ocrWord('-чај,', 111, 822, 29, 74), ocrWord('какао', 177, 827, 18, 95),
    ocrWord('-фета', 111, 857, 28), ocrWord('сир', 201, 861, 23),
  ];
  assert.deepEqual(itemsFrom(toItemLines(words)), ['чај, какао млеко, јогурт', 'фета сир']);
});

test('отргнут комад линије се не лепи за ред', async () => {
  // После прве поправке редова Render је дао "воће СИ" и "пица 8": комад
  // линије табеле погрешне висине прикључио се најближем реду.
  const { toItemLines } = await import('../src/table.js');
  const words = [
    ocrWord('-воће', 112, 1129, 23), ocrWord('СИ', 200, 1135, 3, 60),
    ocrWord('-пица', 1085, 1200, 23), ocrWord('8', 1170, 1204, 4, 70),
    ocrWord('—', 1150, 1236, 2, 20), ocrWord('-јогурт', 1085, 1230, 24),
  ];
  const lines = toItemLines(words).map((line) => line.text);
  assert.ok(lines.includes('-воће'), lines.join(' / '));
  assert.ok(lines.includes('-пица'), lines.join(' / '));
  assert.ok(lines.includes('-јогурт'), lines.join(' / '));
});

test('кратка реч са превисоким оквиром остаје у свом реду', async () => {
  // Доручак 22.12. и вечера 27.12.2026. Скен је "и" и "2" прочитао сигурно
  // (97), али са оквиром високим 43 тачке, па су испадали из ставке.
  const { toItemLines } = await import('../src/table.js');
  const word = (text, x, y, w, h, conf) => ({ text, x, y, w, h, conf, cx: x + w / 2, cy: y + h / 2 });
  const dorucak = [
    word('и', 402, 1384, 15, 43, 97), word('киселих', 437, 1396, 118, 18, 96),
    word('туњевине', 255, 1398, 144, 25, 93), word('од', 211, 1400, 36, 21, 93),
    word('-намаз', 105, 1401, 96, 18, 56), word('краставаца', 106, 1434, 164, 25, 92),
  ];
  assert.deepEqual(itemsFrom(toItemLines(dorucak)), ['намаз од туњевине и киселих краставаца']);

  const vecera = [
    word('-ланч', 1092, 1665, 70, 24, 93), word('пакет', 1170, 1665, 80, 24, 93),
    word('и', 1092, 1707, 13, 17, 91), word('кифла', 1117, 1700, 85, 29, 91), word('2)', 1213, 1699, 23, 29, 96),
    word('2', 1496, 1725, 15, 43, 97), word('и', 1530, 1734, 14, 18, 97),
    word('(туњевина,', 1092, 1735, 160, 29, 93), word('мармелада', 1330, 1735, 164, 25, 92),
    word('сок,', 1264, 1738, 55, 21, 93), word('кифла)', 1093, 1764, 101, 39, 93),
  ];
  assert.deepEqual(itemsFrom(toItemLines(vecera)), ['ланч пакет и кифла 2) (туњевина, сок, мармелада 2 и кифла)']);
});

test('датум који скен није прочитао следи из редоследа дана', () => {
  const days = assembleDays([[
    { date: '2026-09-01' }, { date: null }, { date: '2026-09-03' },
  ]]);
  assert.equal(days[1].date, '2026-09-02');
  assert.equal(days[1].dateGuessed, true);
});

const { isBorderNoise } = await import('../src/ocr.js');

test('знак који носи значење не пролази као ивица табеле', () => {
  // Ивице табеле јесу шум, али коса црта раздваја понуђено, запета делове
  // ставке, а двотачка уводи састав ланч пакета. Све троје скен уме да
  // одвоји у засебну реч, и све троје мора да преживи.
  assert.equal(isBorderNoise('/'), false);
  assert.equal(isBorderNoise(','), false);
  assert.equal(isBorderNoise(':'), false);
  assert.equal(isBorderNoise('|'), true);
  assert.equal(isBorderNoise('ll'), true);
  assert.equal(isBorderNoise('_'), true);
});

test('везник на крају реда држи ставку на окупу', () => {
  // "кифла" јесте познато јело, али претходни ред се завршава везником,
  // па ставка тече даље.
  const lexicon = buildLexicon(['кифла', 'паштета']);
  const items = itemsFrom([
    asLine('-ланч: паштета, чоколадно млеко и', 0),
    asLine('кифла', 30),
  ], lexicon);
  assert.deepEqual(items, ['ланч: паштета, чоколадно млеко и кифла']);
});

test('заграду коју скен није прочитао обрада затвара', () => {
  const items = itemsFrom([asLine('-посластичарски колач (штрудла са маком', 0)]);
  assert.deepEqual(items, ['посластичарски колач (штрудла са маком)']);
});

test('велико слово усред јела враћа се у мало', () => {
  // Скен ћ понекад прочита као Ћ. Јеловник јела пише малим словом.
  const items = itemsFrom([asLine('-Ћуфта у парадајз сосу', 0)]);
  assert.deepEqual(items, ['ћуфта у парадајз сосу']);
});

test('разломак уз млеко се враћа', () => {
  // Скен ¼ прочита као "%" или "7".
  const items = itemsFrom([asLine('-ланч: нарезак, кроасан млеко % и хлеб', 0)]);
  assert.deepEqual(items, ['ланч: нарезак, кроасан млеко ¼ и хлеб']);
});

test('прескочен дан у документу не важи за несклад', () => {
  // Документ не мора да садржи непрекинут низ дана. Док је ова рупа
  // важила за несклад, цео јеловник за октобар 2026. био је одбијен.
  const days = assembleDays([[{ date: '2026-10-13' }, { date: '2026-10-15' }]]);
  assert.equal(days[1].date, '2026-10-15');
  assert.equal(days[1].dateConflict, undefined);
});

test('датум који није после претходног означава се за проверу', () => {
  // Ово значи да подела на дане више не прати документ.
  const days = assembleDays([[{ date: '2026-09-05' }, { date: '2026-09-01' }]]);
  assert.equal(days[1].dateConflict, '2026-09-05');
});

test('датум се не погађа кад низ није јединствен', () => {
  // Једно празно место, а три дана разлике: прочитан дан је могао да буде
  // и 14. и 15. Погађање би јела приписало погрешном дану, па датум остаје
  // непознат, дан испада у normalize, а рупа се пријави као упозорење.
  const days = assembleDays([[
    { date: '2026-10-13' }, { date: null }, { date: '2026-10-16' },
  ]]);
  assert.equal(days[1].date, null);
  assert.equal(days[1].dateGuessed, undefined);
});

/* ---------- Погрешно прочитан датум (новембар 2026) ---------- */

const { isRealDate } = await import('../src/dates.js');
const { dayDate } = await import('../src/table.js');

test('облик датума није довољан, дан мора да постоји у календару', () => {
  assert.equal(isRealDate('2026-11-16'), true);
  assert.equal(isRealDate('2026-11-46'), false);
  assert.equal(isRealDate('2026-02-29'), false);
  assert.equal(isRealDate('2028-02-29'), true);
  assert.equal(isRealDate('2026-13-01'), false);
  assert.equal(isRealDate(null), false);
});

test('ред са немогућим датумом и даље отвара дан, без датума', () => {
  // Скен је 16.11.2026. прочитао као 46.11.2026. Ред и даље отвара дан,
  // иначе би се његова јела прелила у претходни дан или нестала.
  const line = (text) => ({ text, words: [{ text }] });
  assert.deepEqual(dayDate(line('46.11.2026.год')), { date: null });
  assert.deepEqual(dayDate(line('17.11.2026.год.(уторак)')), { date: '2026-11-17' });
  assert.equal(dayDate(line('јунећа супа')), null);
});

test('немогућ датум на почетку јеловника изводи се из суседа', () => {
  // Тачан ток из PDF-а за другу половину новембра 2026.
  const days = assembleDays([[
    { date: '2026-11-46' }, { date: '2026-11-17' }, { date: '2026-11-18' },
  ]]);
  assert.equal(days[0].date, '2026-11-16');
  assert.equal(days[0].dateGuessed, true);
  assert.equal(days.some((day) => day.dateConflict), false);
});

test('једна погрешна цифра која квари редослед не обара цео јеловник', () => {
  // 17 прочитано као 11: датум постоји, али није после претходног. Суседи
  // међусобно јесу у реду, па је јасно да греши он.
  const days = assembleDays([[
    { date: '2026-11-16' }, { date: '2026-11-11' }, { date: '2026-11-18' },
  ]]);
  assert.equal(days[1].date, '2026-11-17');
  assert.equal(days[1].dateGuessed, true);
  assert.equal(days.some((day) => day.dateConflict), false);
});

test('погрешна цифра на почетку и крају се препознаје по двојици суседа', () => {
  const first = assembleDays([[
    { date: '2026-11-26' }, { date: '2026-11-17' }, { date: '2026-11-18' },
  ]]);
  assert.equal(first[0].date, '2026-11-16');

  const last = assembleDays([[
    { date: '2026-11-28' }, { date: '2026-11-29' }, { date: '2026-11-20' },
  ]]);
  assert.equal(last[2].date, '2026-11-30');
});

test('немогућ датум не пролази нормализацију ни проверу', async () => {
  const { acceptMenu } = await import('../src/validate.js');
  const raw = JSON.parse(fs.readFileSync('./fixtures/jelovnik-2026-09-I.json', 'utf8'));
  raw.period_from = '2026-09-46';
  raw.days[0].date = '2026-09-46';
  const menu = normalize(raw);
  assert.equal(menu.days.some((day) => day.date === '2026-09-46'), false);
  assert.equal(isRealDate(menu.periodFrom), true, 'период се изводи из правих дана');

  const verdict = acceptMenu({ ...menu, days: [...menu.days, { ...menu.days[1], date: '2026-09-46' }] });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((p) => p.includes('није стваран датум')), verdict.problems.join('; '));
});

test('средина колоне је медијана свих заглавља у документу', () => {
  // Документ не понавља заглавље уз сваки дан, па средина мора да се
  // измери на целом документу. Једно промашено читање не сме да је помери.
  const word = (text, cx) => ({ text, cx, x: cx, y: 0, w: 10, h: 30, cy: 0, conf: 95 });
  const columns = headerColumns([
    [word('ДОРУЧАК', 250), word('РУЧАК', 780), word('ВЕЧЕРА', 1250)],
    [word('ДОРУЧАК', 260), word('ВЕЧЕРА', 1260)],
    [word('ДОРУЧАК', 9000)],
  ]);
  assert.equal(columns.dorucak, 260);
  assert.equal(columns.vecera, 1260);
});

test('речник исправља реч прочитану латиницом', () => {
  const lexicon = buildLexicon(['чај, млеко, јогурт', 'салата (купус)', 'проја']);
  assert.equal(correctItem('canara (купус)', lexicon), 'салата (купус)');
  assert.equal(correctItem('npoja', lexicon), 'проја');
});

test('речник не дира кратку ћириличну реч', () => {
  // Код кратких речи једно слово разлике пречесто значи другу реч, а не
  // грешку скена.
  const lexicon = buildLexicon(['сок', 'сок', 'сос', 'сос']);
  assert.equal(correctItem('сосу', lexicon), 'сосу');
  assert.equal(correctItem('сомун', lexicon), 'сомун');
});

test('често виђена реч исправља погрешно прочитану', () => {
  // Ово је учење о коме је реч: јело које се понавља почне да исправља
  // своје погрешно прочитане облике.
  const lexicon = buildLexicon([{ label: 'хлеб', n: 12 }]);
  assert.equal(correctItem('хлаб', lexicon), 'хлеб');
  assert.equal(correctItem('Хлаб', lexicon), 'Хлеб');
});

test('крај од два сугласника није падеж, па се исправља', () => {
  // "паштетг" из 20.12.2026. Падеж на "г" стоји само иза самогласника
  // ("посног"), па је "-тг" погрешно прочитано слово.
  const lexicon = buildLexicon([
    { label: 'паштета', n: 14 }, { label: 'посног', n: 3 },
    // Погрешно прочитана ставка уђе у базу и после је позната.
    { label: 'паштетг са сиром 2', n: 1 },
  ]);
  assert.equal(correctItem('паштетг са сиром 2', lexicon), 'паштета са сиром 2');
  assert.equal(correctItem('паштетг', lexicon), 'паштета');
  // Прави падежи остају.
  assert.equal(correctItem('посног', lexicon), 'посног');
  assert.equal(correctItem('паштетом', lexicon), 'паштетом');
  // Реч виђена више пута је вероватно права, па се не дира.
  const often = buildLexicon([{ label: 'паштета', n: 14 }, { label: 'паштетг', n: 3 }]);
  assert.equal(correctItem('паштетг', often), 'паштетг');
});

test('реч виђена само једном не исправља ништа', () => {
  // Виђена једном може и сама да буде погрешно прочитана, па би исправка
  // ка њој ширила грешку.
  const lexicon = buildLexicon(['хлеб']);
  assert.equal(correctItem('хлаб', lexicon), 'хлаб');
});

test('завршетак речи се не дира', () => {
  // У српском завршетак носи падеж, а не грешку скена. Мерено на
  // октобру 2026: свака измена последњег слова покварила је исправну реч.
  const lexicon = buildLexicon([
    { label: 'месом', n: 20 }, { label: 'паприка', n: 20 }, { label: 'милерама', n: 20 },
  ]);
  assert.equal(correctItem('месо', lexicon), 'месо');
  assert.equal(correctItem('паприкаш', lexicon), 'паприкаш');
  assert.equal(correctItem('милерам', lexicon), 'милерам');
});

test('ново јело остаје како је прочитано', () => {
  // Речник је намерно непотпун, нова јела се стално појављују.
  const lexicon = buildLexicon([{ label: 'пилетина', n: 20 }]);
  assert.equal(correctItem('сарма', lexicon), 'сарма');
});

test('други падеж познате речи није грешка скена', () => {
  // Децембар 2026: скен је "јаја" прочитао тачно, са поузданошћу 92, а
  // речник ју је претворио у "јафа", јер је на једно слово од ње.
  const lexicon = buildLexicon([{ label: 'јаје на око', n: 20 }, { label: 'посл.колач (јафа)', n: 3 }]);
  assert.equal(correctItem('јаја на око (2)', lexicon), 'јаја на око (2)');
});

test('два једнако честа кандидата не разрешавају се на силу', () => {
  const lexicon = buildLexicon([{ label: 'хлеб', n: 10 }, { label: 'хлиб', n: 10 }]);
  assert.equal(correctItem('хлаб', lexicon), 'хлаб');
});

test('реп испод табеле се скида са напомене', () => {
  // Потписи и печат испод табеле, које скен прочита као кратке речи.
  assert.equal(
    trimTail('ВОДЕ МОЖЕ ДОЋИ ДО ИЗМЕНЕ ЈЕЛОВНИКА. И У И река .'),
    'ВОДЕ МОЖЕ ДОЋИ ДО ИЗМЕНЕ ЈЕЛОВНИКА.',
  );
  // Права друга реченица има дуже речи, па остаје.
  assert.equal(
    trimTail('Јеловник може да се промени. Хвала на разумевању.'),
    'Јеловник може да се промени. Хвала на разумевању.',
  );
  // Алергени немају тачку и не смеју да се скрате.
  assert.equal(trimTail('глутен, јаја, млеко, риба'), 'глутен, јаја, млеко, риба');
});

test('слепљене ставке се раздвајају само кад су оба дела позната', () => {
  const lexicon = buildLexicon(['поврће и воће', 'туњевина', 'шпагете са туњевином']);
  assert.deepEqual(
    splitMerged(['поврће и воће туњевина'], lexicon),
    ['поврће и воће', 'туњевина'],
  );
  assert.deepEqual(
    splitMerged(['шпагете са туњевином'], lexicon),
    ['шпагете са туњевином'],
  );
});

test('познато јело у реду без цртице почиње нову ставку', () => {
  // Скен је изгубио цртицу испред "туњевина", али речник зна то јело.
  const lexicon = buildLexicon(['поврће и воће', 'туњевина']);
  const items = itemsFrom([
    asLine('-поврће и воће', 0),
    asLine('туњевина', 30),
  ], lexicon);
  assert.deepEqual(items, ['поврће и воће', 'туњевина']);
});

test('зарез на крају реда чува преломљену ставку у целини', () => {
  // "фета сир" јесте познато јело, али претходни ред се завршава зарезом,
  // па реченица тече даље и ставка остаје једна.
  const lexicon = buildLexicon(['фета сир', 'кајгана']);
  const items = itemsFrom([
    asLine('-кајгана са крањском кобасицом,', 0),
    asLine('фета сир', 30),
  ], lexicon);
  assert.deepEqual(items, ['кајгана са крањском кобасицом, фета сир']);
});

test('ред слабог читања се не лепи за претходну ставку', () => {
  // Линије табеле Tesseract прочита као речи ниске поузданости.
  const items = itemsFrom([
    asLine('-воће (крушка)', 0, 95),
    asLine('не Пева ни', 30, 12),
  ]);
  assert.deepEqual(items, ['воће (крушка)']);
});

/* ---------- Периодични послови ---------- */

const { targetDate } = await import('../src/jobs.js');
const { MEALS } = await import('../src/config.js');

test('вечерња најава циља сутрашњи доручак, остале данашњи оброк', () => {
  const veče = new Date('2026-09-03T20:30:00Z'); // 22:30 по београдском
  assert.equal(targetDate('dorucak', veče), '2026-09-04');

  const podne = new Date('2026-09-04T08:30:00Z');
  assert.equal(targetDate('rucak', podne), '2026-09-04');
  assert.equal(targetDate('vecera', podne), '2026-09-04');
});

test('најава доручка прелази у наредни месец', () => {
  assert.equal(targetDate('dorucak', new Date('2026-09-30T20:00:00Z')), '2026-10-01');
});

test('распоред најава прати времена из подешавања оброка', () => {
  // Ако се време оброка промени, распоред и приказ у апликацији морају
  // да се помере заједно, јер обоје читају исти извор.
  assert.equal(MEALS.dorucak.notifyAt, '22:30');
  assert.equal(MEALS.rucak.notifyAt, '10:30');
  assert.equal(MEALS.vecera.notifyAt, '17:30');
  for (const meal of Object.values(MEALS)) {
    assert.match(meal.notifyAt, /^\d{2}:\d{2}$/);
    assert.ok(meal.accusative, `оброку ${meal.key} недостаје облик за акузатив`);
  }
});

test('дан у недељи се рачуна из датума, не чита са скена', () => {
  // Скен реч поред датума често прочита погрешно, а цифре готово никад.
  const result = normalize({
    period_from: '2026-09-01',
    period_to: '2026-09-06',
    allergens: '',
    note: '',
    days: [
      { date: '2026-09-01', weekday: 'yropak', dorucak: ['чај'], rucak: [], vecera: [] },
      { date: '2026-09-06', dorucak: ['чај'], rucak: [], vecera: [] },
    ],
  });
  assert.equal(result.days[0].weekday, 'уторак');
  assert.equal(result.days[1].weekday, 'недеља');
});

test('наслов обавештења почиње називом оброка и стаје у један ред', async () => {
  // Android наслов скраћује на један ред. Кад је оброк прва реч, чак и
  // пресечено „Ручак…" каже све што треба.
  const { TITLE_LIMIT } = await import('../src/messages.js');
  const first = { dorucak: 'Доручак', rucak: 'Ручак', vecera: 'Вечера' };

  for (const [meal, pool] of Object.entries(POOLS)) {
    for (const message of pool) {
      assert.ok(
        message.title.startsWith(first[meal]),
        `наслов за ${meal} не почиње речју "${first[meal]}": ${message.title}`,
      );
      assert.ok(
        message.title.length <= TITLE_LIMIT,
        `наслов је дуг ${message.title.length} знакова, највише ${TITLE_LIMIT}: ${message.title}`,
      );
    }
  }
});

/* ---------- Капија пред упис у базу ---------- */

const { acceptMenu } = await import('../src/validate.js');

const validMenu = () => JSON.parse(fs.readFileSync('./fixtures/jelovnik-2026-09-I.json', 'utf8'));

test('исправан јеловник пролази проверу', () => {
  const menu = normalize(validMenu());
  const verdict = acceptMenu(menu);
  assert.equal(verdict.ok, true, `одбијено без разлога: ${verdict.problems.join('; ')}`);
  assert.equal(verdict.stats.days, 15);
});

test('празан оброк зауставља упис', () => {
  // Најјаснији знак да подела на колоне више не ваља.
  const raw = validMenu();
  raw.days[3].rucak = [];
  const verdict = acceptMenu(normalize(raw));
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((p) => p.includes('празан оброк')), verdict.problems.join('; '));
});

test('све колоне слепљене у једну зауставља упис', () => {
  // Ако распоред колона у PDF-у падне, све ставке заврше у првој колони.
  const raw = validMenu();
  for (const day of raw.days) {
    day.dorucak = [...day.dorucak, ...day.rucak, ...day.vecera];
    day.rucak = [];
    day.vecera = [];
  }
  assert.equal(acceptMenu(normalize(raw)).ok, false);
});

test('премало прочитаних дана зауставља упис', () => {
  const raw = validMenu();
  raw.days = raw.days.slice(0, 3);
  const verdict = acceptMenu(normalize(raw));
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((p) => p.includes('дана')), verdict.problems.join('; '));
});

test('несклад датума зауставља упис', () => {
  const menu = normalize(validMenu());
  menu.days[5].dateConflict = '2026-09-99';
  const verdict = acceptMenu(menu);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((p) => p.includes('датум')), verdict.problems.join('; '));
});

test('прескочен дан се пријављује, али не зауставља упис', () => {
  // Јеловник коме недостаје дан бољи је од јеловника од прошлог месеца.
  const raw = validMenu();
  raw.days.splice(5, 1);
  const verdict = acceptMenu(normalize(raw));
  assert.equal(verdict.ok, true, verdict.problems.join('; '));
  assert.equal(verdict.stats.missingDays, 1);
  assert.ok(verdict.warnings.some((w) => w.includes('нема 1 дана')), verdict.warnings.join('; '));
});

test('потпуно празан резултат зауставља упис', () => {
  assert.equal(acceptMenu({ days: [] }).ok, false);
  assert.equal(acceptMenu(null).ok, false);
});

test('пробно слање не улази у дневник и не чепи прави термин', async () => {
  // Проба послата у поноћ уписивала се у дневник, па је редовна најава у
  // 10:30 видела да је за тај дан већ послато и прескочила. Тако је и
  // пропуштена најава за ручак 5. септембра.
  const source = String(fs.readFileSync('./src/push.js', 'utf8'));
  assert.match(
    source,
    /if \(!force\) await store\.logSend\(/,
    'пробно слање не сме да уписује у дневник слања',
  );
});

test('отргнуто слово са краја подножја се скида', async () => {
  // Испод табеле стоје потписи, а скен из њих отргне усамљено слово и
  // залепи га за крај напомене.
  const { parseFooter } = await import('../src/table.js');
  const line = (text, y) => text.split(' ').map((word, i) => ({
    x: i * 60, y, w: 50, h: 30, text: word, conf: 95, cx: i * 60 + 25, cy: y + 15,
  }));

  const prljavo = parseFooter([
    ...line('АЛЕРГО ИНФО: глутен, јаја, соја И', 100),
    ...line('НАПОМЕНА: МОЖЕ ДОЋИ ДО ИЗМЕНЕ ЈЕЛОВНИКА. И', 200),
  ]);
  assert.equal(prljavo.allergens, 'глутен, јаја, соја');
  assert.equal(prljavo.note, 'МОЖЕ ДОЋИ ДО ИЗМЕНЕ ЈЕЛОВНИКА.');

  // Чисто подножје се не сме окрњити.
  const cisto = parseFooter([
    ...line('АЛЕРГО ИНФО: глутен, јаја, млеко, риба, соја, конзерванси', 100),
    ...line('НАПОМЕНА: МОЖЕ ДОЋИ ДО ИЗМЕНЕ ЈЕЛОВНИКА.', 200),
  ]);
  assert.equal(cisto.allergens, 'глутен, јаја, млеко, риба, соја, конзерванси');
  assert.equal(cisto.note, 'МОЖЕ ДОЋИ ДО ИЗМЕНЕ ЈЕЛОВНИКА.');
});

test('поправка подножја мења већ уписан запис и сме да се понови', async () => {
  // Кад се обрада поправи, то важи тек за наредни јеловник. Оно што је
  // већ у бази мора да се поправи посебно, јер корисник види баш то.
  process.env.DB_PATH = './data/maintenance.db';
  const fresh = await import(`../src/db.js?t=${Date.now()}`);
  const { tidyStoredFooter } = await import(`../src/maintenance.js?t=${Date.now()}`);

  await fresh.insertSource({
    url: 'u', sha256: `x-${Date.now()}`, bytes: 1,
    periodFrom: '2026-09-01', periodTo: '2026-09-02',
    allergens: 'глутен, јаја, соја И',
    note: 'МОЖЕ ДОЋИ ДО ИЗМЕНЕ ЈЕЛОВНИКА. И',
    dayCount: 1,
  });

  const prvi = await tidyStoredFooter({ log: () => {} });
  assert.equal(prvi.changed, true);
  assert.equal(prvi.note, 'МОЖЕ ДОЋИ ДО ИЗМЕНЕ ЈЕЛОВНИКА.');
  assert.equal(prvi.allergens, 'глутен, јаја, соја');

  const drugi = await tidyStoredFooter({ log: () => {} });
  assert.equal(drugi.changed, false, 'поновно покретање не сме ништа да мења');
});

test('завршно чишћење скида шум са ивица табеле, а не дира слова', async () => {
  const { polishItem } = await import('../src/polish.js');
  // Све ово је стварно стигло у базу, из јеловника од септембра до
  // децембра 2026.
  const cases = [
    ['пилећа супа И', 'пилећа супа'],
    ['пилећа супа. — и', 'пилећа супа'],
    ['воће СИ', 'воће'],
    ['воће ___', 'воће'],
    ['чај, млеко, воћни јогурт —“|', 'чај, млеко, воћни јогурт'],
    ['бечка шницла, помфрит, кечап —', 'бечка шницла, помфрит, кечап'],
    ['чајна кобасица,', 'чајна кобасица'],
    ['маслац(маргарин), мармелада', 'маслац (маргарин), мармелада'],
    ['маслац,(маргарин),мармелада', 'маслац (маргарин), мармелада'],
    ['чај,какао млеко, јогурт', 'чај, какао млеко, јогурт'],
    ['зденка сир2', 'зденка сир 2'],
    ['мармелада 2,, хлеб', 'мармелада 2, хлеб'],
    ['пакет (печеница слајс,)', 'пакет (печеница слајс)'],
    ['печено месо „кромпир пире', 'печено месо, кромпир пире'],
    ['воће (шљива;', 'воће (шљива)'],
    ['млеко1/4 и хлеб', 'млеко ¼ и хлеб'],
    ['|___-4К__', ''],
    ['ОНА', ''],
    ['си.', ''],
  ];
  for (const [prljavo, cisto] of cases) assert.equal(polishItem(prljavo), cisto, prljavo);

  // Кратка права јела остају, као и оно што документ пише намерно.
  for (const item of ['жу жу', 'жу-жу', 'сок', 'десерт (штудлица-2)', 'воће/ -рибља паштета',
    'св.шницла у сафту', 'салата (кис. краставац)', 'чај/ какао млеко / јогурт']) {
    assert.equal(polishItem(item), item, item);
  }
});

test('ручни препис септембра пролази завршно чишћење нетакнут', async () => {
  // Еталон носи оно што у документу пише. Чишћење сме да мења само знак
  // вишка; септембар га нема ниједан, па не сме да се промени ниједна ставка.
  const { polishItem } = await import('../src/polish.js');
  const seed = JSON.parse(fs.readFileSync('./fixtures/jelovnik-2026-09-I.json', 'utf8'));
  for (const day of seed.days) {
    for (const meal of ['dorucak', 'rucak', 'vecera']) {
      for (const item of day[meal]) assert.equal(polishItem(item), item, `${day.date} ${meal}`);
    }
  }
});

test('изгубљена тачка скраћенице и изгубљен размак се враћају', () => {
  const lexicon = buildLexicon([
    { label: 'св.шницла у натур сафту', n: 3 },
    { label: 'св. крменадла', n: 2 },
    { label: 'јунећа супа', n: 5 },
    { label: 'пилећа супа', n: 5 },
  ]);
  assert.equal(correctItem('свшницла у натур сафту', lexicon), 'св.шницла у натур сафту');
  assert.equal(correctItem('јунећасупа', lexicon), 'јунећа супа');

  // Слепљена реч која је већ једном ушла у базу и даље се раздваја.
  const vec = buildLexicon([{ label: 'јунећа супа', n: 5 }, { label: 'јунећасупа са резанцима', n: 1 }]);
  assert.equal(correctItem('јунећасупа', vec), 'јунећа супа');

  // Нова реч која личи на спој двеју, али један део није поуздан, остаје.
  const malo = buildLexicon([{ label: 'јунећа', n: 5 }, { label: 'супа', n: 1 }]);
  assert.equal(correctItem('јунећасупа', malo), 'јунећасупа');
});

test('поправка ставки мења већ уписан јеловник и сме да се понови', async () => {
  const db = await import('../src/db.js');
  const { tidyStoredItems } = await import('../src/maintenance.js');

  await db.saveMenu(
    { url: 'u', sha256: `stavke-${Date.now()}`, bytes: 1, periodFrom: '2031-03-03', periodTo: '2031-03-03',
      allergens: '', note: '', dayCount: 1 },
    [{
      date: '2031-03-02',
      weekday: 'недеља',
      dorucak: ['чај'],
      rucak: ['св.шницла у сафту, кромпир пире'],
      vecera: ['сок'],
    }, {
      date: '2031-03-03',
      weekday: 'понедељак',
      dorucak: ['маслац(маргарин), мармелада', 'воће ___', 'ОНА'],
      rucak: ['пилећа супа И', 'свшницла у натур сафту', 'јунећасупа'],
      vecera: ['пица', 'сок'],
    }],
  );

  const prvi = await tidyStoredItems({ log: () => {} });
  assert.ok(prvi.changed >= 1);

  const dan = await db.getDay('2031-03-03');
  assert.deepEqual(dan.meals.dorucak, ['маслац (маргарин), мармелада', 'воће']);
  assert.deepEqual(dan.meals.rucak, ['пилећа супа', 'св.шницла у натур сафту', 'јунећа супа']);
  assert.deepEqual(dan.meals.vecera, ['пица', 'сок']);

  const drugi = await tidyStoredItems({ log: () => {} });
  assert.equal(drugi.changed, 0, 'поновно покретање не сме ништа да мења');
});

test('датум се не чита из кешираног одговора сервера', () => {
  // /api/meta стоји у кешу прегледача, па би апликација сутра и даље
  // мислила да је јуче. Датум и час се зато рачунају на самом уређају,
  // у зони установе.
  const app = fs.readFileSync('./public/app.js', 'utf8');
  assert.ok(!app.includes('state.meta.today'), 'датум не сме да долази из /api/meta');
  assert.match(app, /function nowThere\(\)/, 'мора да постоји рачунање датума у зони установе');
  assert.match(app, /timeZone: zone/, 'рачунање мора да поштује зону, не сат уређаја');
  assert.ok(!app.includes('new Date().getHours()'), 'час се не сме узимати са сата уређаја');
});

test('приказ тражи свеж податак мимо кеша одмах по отварању', () => {
  // Кеширан /api/meta умео је да остане заробљен данима, па су се виделе
  // старе вредности: прво време најаве, па отргнуто слово у напомени.
  const app = fs.readFileSync('./public/app.js', 'utf8');
  const sw = fs.readFileSync('./public/sw.js', 'utf8');
  assert.match(app, /refreshMeta\(\)/, 'мора да постоји освежавање после првог исцртавања');
  assert.match(app, /api\/meta\?svez=1/, 'освежавање мора да заобиђе кеш');
  assert.match(sw, /searchParams\.get\('svez'\) === '1'/, 'service worker мора да пропусти тај захтев на мрежу');
});

test('порука о обавештењима каже шта да се уради, за сваки уређај', async () => {
  // Пресудно је да ли је апликација на почетном екрану, не који ју је
  // прегледач тамо ставио. Провера је раније тражила Safari, па је
  // апликација додата преко Chrome-а на iPhone-у добијала поруку да мора
  // Safari, а дугме Сачувај остајало угашено. Пријављено са уређаја:
  // дугме се притисне и ништа се не деси, иако обавештења ту раде.
  const src = fs.readFileSync('./public/app.js', 'utf8');
  const telo = src.slice(src.indexOf('const isStandalone ='), src.indexOf('function openSheet'));

  const proba = (ua, { standalone = false, push = true } = {}) => {
    const nav = { userAgent: ua, platform: /iPhone/.test(ua) ? 'iPhone' : 'Linux', maxTouchPoints: 5, standalone, serviceWorker: {} };
    const win = { navigator: nav, matchMedia: () => ({ matches: standalone }) };
    if (push) win.PushManager = function () {};
    const fn = new Function('navigator', 'window', 'state', `${telo}\n; return whyNotSubscribable();`);
    return fn(nav, win, { meta: { pushEnabled: true } });
  };

  const IOS = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15';

  // Док апликација није на почетном екрану, порука мора да каже како се
  // тамо ставља, а не да упућује на други прегледач.
  for (const ua of [`${IOS} CriOS/120.0`, `${IOS} Version/17.0 Safari/604.1`]) {
    const poruka = proba(ua);
    assert.match(poruka, /почетни екран/, 'порука мора да упути на додавање на почетни екран');
    assert.ok(!/Safari/.test(poruka), 'порука не сме да тражи баш Safari');
  }

  // Инсталирана апликација ради без обзира на то одакле је додата.
  for (const ua of [`${IOS} Version/17.0 Safari/604.1`, `${IOS} CriOS/120.0`]) {
    assert.equal(proba(ua, { standalone: true }), null, 'из инсталиране апликације претплата мора да буде могућа');
  }

  assert.match(proba(`${IOS} Version/15.0 Safari/604.1`, { standalone: true, push: false }), /16\.4/, 'старији iOS мора да добије тачан разлог');
  assert.equal(proba('Mozilla/5.0 (Linux; Android 14) Chrome/120.0 Mobile'), null, 'на Android-у претплата мора да буде могућа');
});

test('звоно ради и пре него што подаци стигну', () => {
  // Render се буди и по двадесет секунди, а корисник за то време додирне
  // звоно. Читање оброка из празног стања бацало је грешку коју нико не
  // види, па је дугме деловало као да уопште не ради.
  const app = fs.readFileSync('./public/app.js', 'utf8');
  const sheet = app.slice(app.indexOf('function openSheet'), app.indexOf('async function saveSubscription'));

  assert.match(sheet, /if \(!state\.meta\)/, 'прозор мора да се отвори и без података');
  assert.ok(
    sheet.indexOf('if (!state.meta)') < sheet.indexOf('for (const meal of state.meta.meals)'),
    'провера празног стања мора да дође пре читања оброка',
  );
  assert.match(app, /catch \(error\) \{\s*el\('sheet'\)\.hidden = false;/, 'грешка при отварању мора да стигне до корисника');
});

test('оброк траје, није тренутак', async () => {
  // Апликација је у 18:40 писала да је вечера прошла, иако се служи до
  // 20:30. Свака ставка мора да има и време завршетка.
  const { MEALS } = await import('../src/config.js');

  const očekivano = {
    dorucak: ['06:30', '07:30'],
    rucak: ['11:30', '15:00'],
    vecera: ['18:30', '20:30'],
  };

  for (const [key, [start, end]] of Object.entries(očekivano)) {
    assert.equal(MEALS[key].startsAt, start, `${key} почиње у ${start}`);
    assert.equal(MEALS[key].endsAt, end, `${key} се служи до ${end}`);
    assert.ok(MEALS[key].endsAt > MEALS[key].startsAt, `${key}: крај мора да буде после почетка`);
  }

  // Најава мора да стигне пре него што служење почне.
  for (const meal of Object.values(MEALS)) {
    if (meal.targetDayOffset === 0) {
      assert.ok(meal.notifyAt < meal.startsAt, `${meal.key}: најава мора да претходи служењу`);
    }
  }
});

test('субота и недеља имају своју сатницу', async () => {
  const { SCHEDULE } = await import('../src/config.js');
  const { mealTimes, dayKind } = await import('../src/dates.js');

  assert.equal(dayKind('2026-09-11'), 'radni');
  assert.equal(dayKind('2026-09-12'), 'subota');
  assert.equal(dayKind('2026-09-13'), 'nedelja');

  // Доручак викендом креће сат касније и краће траје.
  for (const dan of ['subota', 'nedelja']) {
    assert.deepEqual(SCHEDULE[dan].dorucak, { startsAt: '07:30', endsAt: '08:15' });
  }
  assert.deepEqual(SCHEDULE.subota.rucak, { startsAt: '12:00', endsAt: '14:00' });
  assert.deepEqual(SCHEDULE.nedelja.rucak, { startsAt: '12:00', endsAt: '13:00' });

  // Викендом се вечера не служи, добија се као ланч пакет на ручку.
  assert.equal(SCHEDULE.subota.vecera, null);
  assert.equal(SCHEDULE.nedelja.vecera, null);
  assert.equal(mealTimes('vecera', '2026-09-12'), null);
  assert.equal(mealTimes('vecera', '2026-09-13'), null);

  // Радним данима важи оно што стоји уз сам оброк.
  const { MEALS } = await import('../src/config.js');
  for (const key of Object.keys(MEALS)) {
    const times = mealTimes(key, '2026-09-11');
    assert.equal(times.startsAt, MEALS[key].startsAt, `${key}: радни дан мора да прати оброк`);
    assert.equal(times.endsAt, MEALS[key].endsAt, `${key}: радни дан мора да прати оброк`);
  }

  // Свака сатница мора да се заврши после почетка.
  for (const dan of Object.values(SCHEDULE)) {
    for (const [key, times] of Object.entries(dan)) {
      if (times) assert.ok(times.endsAt > times.startsAt, `${key}: крај мора да буде после почетка`);
    }
  }
});

test('викендом нема најаве за вечеру', async () => {
  // Ланч пакет се добија на ручку, па би подсетник у пола шест увече звао
  // на оброк кога нема. Најава пада на самој сатници, пре него што уопште
  // погледа да ли мени за тај дан постоји.
  const { notifyMeal } = await import('../src/jobs.js');

  for (const dan of ['2026-09-12', '2026-09-13']) {
    const ishod = await notifyMeal('vecera', { date: dan, force: true });
    assert.match(ishod.skipped || '', /не служи по сатници/, `${dan}: вечера не сме да се најави`);
  }

  // Радним данима иде као и до сада.
  const radni = await notifyMeal('vecera', { date: '2026-09-11', force: true });
  assert.ok(!/не служи по сатници/.test(radni.skipped || ''), 'радним данима најава мора да остане');
});

test('приказ оброка чита сатницу тог дана, не оног уз оброк', () => {
  const app = fs.readFileSync('./public/app.js', 'utf8');
  assert.match(app, /function timesFor/, 'мора да постоји читање сатнице за задати дан');
  assert.ok(
    !/meal\.startsAt\}–\$\{meal\.endsAt/.test(app),
    'заглавље картице не сме да пише времена уз сам оброк',
  );
  // Оброк без сатнице се прескаче кад се рачуна шта следи, иначе би
  // апликација викендом најављивала вечеру у 18:30.
  const deo = app.slice(app.indexOf('function whatsOn'), app.indexOf('function mealState'));
  assert.match(deo, /if \(!times\) continue/, 'оброк без сатнице не улази у рачун шта следи');
});

test('пропуштена најава се надокнађује чим јеловник стигне', async () => {
  // Нови јеловник никад не изађе тачно у поноћ. Док га нема, свака најава
  // за те дане се прескаче, а прескочена се не понавља сама. Чим уђе у
  // базу, надокнађује се оно што је пропало, али само оно што још има
  // смисла: оброк који је прошао се не најављује, ручак и вечера чекају
  // свој термин, а ноћу се не шаље ништа.
  const { catchUpNotifications } = await import('../src/jobs.js');
  const store = await import('../src/db.js');
  const { ingestFixture } = await import('../src/ingest.js');
  await store.ready;
  if (!(await store.hasMenuFor('2026-09-10'))) {
    await ingestFixture(JSON.parse(fs.readFileSync('./fixtures/jelovnik-2026-09-I.json', 'utf8')));
  }

  // Београдско време иде два сата испред UTC-а у септембру.
  const uSat = (h, m = 0) => new Date(Date.UTC(2026, 8, 10, h - 2, m));
  const pokusaji = async (now) => {
    const zapis = [];
    await catchUpNotifications({ now, log: (line) => zapis.push(line) });
    return zapis.map((line) => line.match(/надокнада најаве: (\S+) за (\S+):/)).filter(Boolean)
      .map(([, obrok, dan]) => `${obrok} ${dan}`);
  };

  // У једанаест је ручак пропустио свој термин у 10:30, а још се служи.
  assert.deepEqual(await pokusaji(uSat(11)), ['Ручак 2026-09-10']);

  // У пола седам ујутру доручак се служи, а његова синоћна најава је пала.
  assert.deepEqual(await pokusaji(uSat(6, 45)), ['Доручак 2026-09-10']);

  // У два по поноћи се не буди нико.
  assert.deepEqual(await pokusaji(uSat(2)), []);

  // У једанаест увече на реду је сутрашњи доручак, данашњи је давно прошао.
  assert.deepEqual(await pokusaji(uSat(23)), ['Доручак 2026-09-11']);

  // Суботом вечере нема, па нема ни шта да се надокнади.
  const subota = new Date(Date.UTC(2026, 8, 12, 17, 0)); // 19:00 по београдском
  assert.deepEqual(await pokusaji(subota), []);
});

test('сервер враћа шта је за претплату упамћено', async () => {
  // Приказ је до сада читао само оно што стоји у прегледачу, па је човек
  // коме обавештења стижу видео искључено стање, као да ништа није
  // сачувано. Сада може да пита сервер.
  const store = await import('../src/db.js');
  await store.ready;

  const endpoint = 'https://proba.example/претплата-за-тест';
  await store.saveSubscription(
    { endpoint, keys: { p256dh: 'kljuc', auth: 'tajna' } },
    { dorucak: true, rucak: false, vecera: true },
  );

  const red = await store.subscriptionByEndpoint(endpoint);
  assert.ok(red, 'претплата мора да се нађе по адреси');
  assert.ok(red.dorucak, 'доручак је био укључен');
  assert.ok(!red.rucak, 'ручак је био искључен');
  assert.ok(red.vecera, 'вечера је била укључена');

  await store.deleteSubscription(endpoint);
  assert.equal(await store.subscriptionByEndpoint(endpoint), null, 'обрисана претплата се више не налази');
});

test('прозор за обавештења пита сервер шта је упамћено', () => {
  const app = fs.readFileSync('./public/app.js', 'utf8');
  assert.match(app, /function refreshSheetState/, 'мора да постоји читање стања са сервера');
  assert.match(app, /'\/api\/prefs'/, 'адреса претплате иде у телу захтева, не у путањи');

  const sheet = app.slice(app.indexOf('function openSheet'), app.indexOf('async function refreshSheetState'));
  assert.ok(
    sheet.indexOf('prefs.append') < sheet.indexOf('refreshSheetState'),
    'прозор се прво исцрта, па тек онда пита сервер',
  );
});

test('распон дана обухвата последњи јеловник и кад он касни', () => {
  // Кад јеловник закасни више него што трака гледа уназад, доња граница
  // упита прескочи горњу, сервер врати нула дана, а апликација остане
  // празна. Мерено у прегледачу: from 2026-09-12, to 2026-09-11, нула дана.
  const src = fs.readFileSync('./public/app.js', 'utf8');
  const telo = src.slice(src.indexOf('const shift ='), src.indexOf('const weekdayIndex ='))
    + src.slice(src.indexOf('const UNAZAD ='), src.indexOf('async function load'));
  const menuWindow = new Function(`${telo}
; return menuWindow;`)();

  // Обичан дан: последња недеља и све што следи.
  assert.deepEqual(menuWindow('2026-09-15', '2026-09-01', '2026-09-30'),
    { from: '2026-09-08', to: '2026-09-30' });

  // Јеловник касни више од недеље: прозор мора да се помери уназад до њега.
  const kasni = menuWindow('2026-09-25', '2026-09-01', '2026-09-11');
  assert.ok(kasni.from <= kasni.to, 'доња граница не сме да прескочи горњу');
  assert.equal(kasni.to, '2026-09-11', 'последњи дан који постоји мора да уђе у прозор');
  assert.equal(kasni.from, '2026-09-04');

  // Почетак месеца: не тражи се пре првог дана који уопште постоји.
  assert.equal(menuWindow('2026-09-03', '2026-09-01', '2026-09-15').from, '2026-09-01');
});

test('без данашњег јеловника отвара се последњи дан који постоји', () => {
  // Шеснаестог, док нови PDF не стигне, апликација је отварала најстарији
  // преостали дан и нигде није писало зашто.
  const app = fs.readFileSync('./public/app.js', 'utf8');
  const izbor = app.slice(app.indexOf('const postojeci ='), app.indexOf('renderStrip();'));
  assert.match(izbor, /postojeci\[postojeci\.length - 1\]/, 'бира се последњи дан, не први');
  assert.ok(!/\[\.\.\.state\.days\.keys\(\)\]\[0\]/.test(izbor), 'најстарији дан не сме да буде избор');

  const dan = app.slice(app.indexOf('function renderDay'), app.indexOf('function renderUpNext'));
  assert.match(dan, /state\.today > poslednji/, 'мора да се препозна да јеловника за данас нема');
  assert.match(dan, /још није објављен/, 'мора да пише зашто се гледа стари дан');
});

test('приказ разликује три стања оброка', () => {
  const app = fs.readFileSync('./public/app.js', 'utf8');
  assert.match(app, /function mealState/, 'мора да постоји рачунање стања оброка');
  assert.match(app, /'у току'/, 'мора да постоји стање док се оброк служи');
  assert.match(app, /endsAt/, 'стање мора да се рачуна и из времена завршетка');
});

test('приказ при отварању стаје на оброк који је у току', () => {
  const app = fs.readFileSync('./public/app.js', 'utf8');
  assert.match(app, /function focusOnMeal/, 'мора да постоји померање на оброк');
  assert.match(app, /sada\.date === state\.selected \? sada\.meal\.key : null/, 'циљ мора да буде оброк који је у току или следи');
  assert.match(app, /const vidiSe = /, 'померање мора да изостане ако се картица већ види');
});

test('нова верзија апликације стиже одмах, не из другог покушаја', () => {
  // Код се служи из кеша, па се измена виђала тек при следећем отварању, а
  // на телефону је умела да остане заглављена данима.
  const app = fs.readFileSync('./public/app.js', 'utf8');
  assert.match(app, /controllerchange/, 'нови service worker мора да покрене поновно учитавање');
  assert.match(app, /imaoKontrolora/, 'прва посета не сме да се учитава двапут');
  assert.match(app, /ucitavaSe/, 'мора да постоји брана од учитавања у круг');
});

test('прошло је прошло, без обзира на дан', () => {
  const app = fs.readFileSync('./public/app.js', 'utf8');
  assert.match(app, /\(stanje === 'прошло' \? ' past' : ''\)/, 'затамњење не сме да зависи од тога да ли је данас');
  // Ознака "било" остаје само данас: на прошлом дану су сва три прошла.
  assert.match(app, /stanje === 'прошло' && isToday/, 'ознака стоји само на данашњем дану');
});

test('тачкица уз јело седи на средини слова', () => {
  // Мерење пиксела у Chrome-у и у Gecko-у: тачкица мерена од врха реда
  // пада на средину реда, а то је два пиксела изнад средине малих слова.
  // Оба прегледача су грешила једнако. Средину слова прегледач рачуна из
  // фонта кад тачкица стоји у самом реду, као слово.
  const css = fs.readFileSync('./public/styles.css', 'utf8');
  const pravilo = css.slice(css.indexOf('.meal li::before'), css.indexOf('.meal .none'));
  assert.ok(!pravilo.includes('position: absolute'), 'тачкица не сме да буде апсолутно постављена');
  assert.ok(!pravilo.includes('margin-top'), 'тачкица не сме да се мери од врха реда');
  assert.match(pravilo, /vertical-align: middle/, 'поравнање мора да иде по средини слова');

  // Висећи увлак мора да буде тачно колико тачкица са својим размаком,
  // иначе преломљени редови беже испод тачкице.
  const red = css.slice(css.indexOf('.meal li {'), css.indexOf('.meal li::before'));
  const uvlaka = Number(red.match(/padding-left: (\d+)px/)[1]);
  assert.equal(red.match(/text-indent: -(\d+)px/)[1], String(uvlaka), 'увлак и негативни увлак морају да се поклопе');
  const sirina = Number(pravilo.match(/width: (\d+)px/)[1]);
  const razmak = Number(pravilo.match(/margin-right: (\d+)px/)[1]);
  assert.equal(uvlaka, sirina + razmak, 'увлак мора да буде ширина тачкице плус размак');
});

test('померање на оброк ради и кад анимација не може', () => {
  // Мерење у прегледачу: док је страница у позадини, requestAnimationFrame
  // не окида, а глатко клизање се не изводи. Оба ослонца су зато уклоњена
  // из обавезног пута, иначе корисник остане на врху.
  const app = fs.readFileSync('./public/app.js', 'utf8');
  const deo = app.slice(app.indexOf('function focusOnMeal'), app.indexOf('/* ---------- Приказ'));

  assert.match(deo, /document\.visibilityState === 'visible'/, 'глатко клизање само док је страница видљива');
  assert.match(deo, /prefers-reduced-motion/, 'мора да поштује захтев за мање покрета');
  assert.match(deo, /behavior: glatko \? 'smooth' : 'auto'/, 'иначе се помера одмах');
  assert.ok(
    !app.includes('requestAnimationFrame(() => focusOnMeal'),
    'померање не сме да зависи од оквира анимације',
  );
});

// Друга половина децембра 2026. Колоне су измерене на том документу.
const DEC_COLUMNS = { dorucak: 334, rucak: 825.5, vecera: 1317.5 };
const headerRow = (y) => [
  ocrWord('ДОРУЧАК', 250, y, 30, 97), ocrWord('РУЧАК', 770, y, 28, 93), ocrWord('ВЕЧЕРА', 1246, y, 28, 96),
];

test('дан отвара и заглавље колона кад датум није прочитан', async () => {
  // За 18, 22. и 30.12.2026. скен није прочитао ни слово из реда са
  // датумом. Јела та три дана завршила су у претходном дану, који је имао
  // и по двадесет ставки, а сам дан је нестао са екрана.
  const { parsePage } = await import('../src/table.js');
  const words = [
    ocrWord('17.12.2026.год.(четвртак)', 450, 780, 30, 60), ...headerRow(830),
    ocrWord('-мусли', 104, 880, 24), ocrWord('-пица', 595, 880, 24), ocrWord('-јогурт', 1085, 880, 24),
    ...headerRow(1380),
    ocrWord('-воће', 104, 1430, 24), ocrWord('-пасуљ', 595, 1430, 24), ocrWord('-сок', 1085, 1430, 24),
  ];
  const days = parsePage(words, null, DEC_COLUMNS);
  assert.deepEqual(days.map((day) => day.date), ['2026-12-17', null]);
  assert.deepEqual(days.map((day) => [day.dorucak, day.rucak, day.vecera]), [
    [['мусли'], ['пица'], ['јогурт']],
    [['воће'], ['пасуљ'], ['сок']],
  ]);
});

test('дан у недељи у свом реду отвара дан, а датум са запетом се чита', async () => {
  // 20.12.2026. је прочитан као "20,12.2026.год", а 24.12. само као
  // "четвртак)", без датума.
  const { parsePage } = await import('../src/table.js');
  const words = [
    ocrWord('20,12.2026.год', 450, 370, 40, 30), ...headerRow(420),
    ocrWord('-мусли', 104, 470, 24),
    ocrWord('четвртак)', 700, 1370, 40, 82), ...headerRow(1420),
    ocrWord('-воће', 104, 1470, 24),
  ];
  const days = parsePage(words, null, DEC_COLUMNS);
  assert.deepEqual(days.map((day) => day.date), ['2026-12-20', null]);
  assert.deepEqual(days.map((day) => day.dorucak), [['мусли'], ['воће']]);
});

test('дан који пресече страна остаје један дан', () => {
  // Датум на дну стране, заглавље и јела на врху следеће.
  const days = assembleDays([
    [{ date: '2026-12-18', dorucak: ['мусли'] }, { date: '2026-12-19', dorucak: [], rucak: [], vecera: [] }],
    [{ date: null, dorucak: ['воће'], rucak: ['пасуљ'], vecera: ['сок'] }, { date: '2026-12-20', dorucak: ['чај'] }],
  ]);
  assert.deepEqual(days.map((day) => day.date), ['2026-12-18', '2026-12-19', '2026-12-20']);
  assert.deepEqual(days[1].rucak, ['пасуљ']);
  assert.equal(days.some((day) => day.dateConflict), false);
});

test('реч чији оквир прелази границу колона иде уз ближу суседну реч', async () => {
  // Ручак 27.12.2026. Оквир речи "чорба" спојио се са линијом табеле, од
  // 468 до 691, па јој је средина пала у доручак. Доручак је добио
  // "јогурт чорба", а ручак "од поврћа посна".
  const { parsePage } = await import('../src/table.js');
  const word = (text, x, w, y = 1642) => ({ text, x, y, w, h: 30, conf: 95, cx: x + w / 2, cy: y + 15 });
  const words = [
    word('27.12.2026.год.(недеља)', 450, 200, 1530), ...headerRow(1590),
    word('-чај,', 109, 55), word('какао', 176, 72), word('млеко,', 259, 87), word('јогурт', 356, 80),
    word('чорба', 468, 223), word('од', 702, 31), word('поврћа', 744, 94), word('посна', 850, 76),
  ];
  const [day] = parsePage(words, null, DEC_COLUMNS);
  assert.deepEqual(day.dorucak, ['чај, какао млеко, јогурт']);
  assert.deepEqual(day.rucak, ['чорба од поврћа посна']);
});

test('пар речи виђен заједно не дели се на две ставке', () => {
  // Доручак 26.12.2026: "пилећа / прса" је дало ставку "прса", јер је
  // "прса" и сама у речнику.
  const lexicon = buildLexicon([
    { label: 'прженице, фета сир, пилећа прса', n: 2 }, { label: 'прса', n: 2 }, { label: 'воће', n: 30 },
  ]);
  assert.deepEqual(
    itemsFrom([asLine('-прженице, фета сир, пилећа', 0), asLine('прса', 30), asLine('-воће', 60)], lexicon),
    ['прженице, фета сир, пилећа прса', 'воће'],
  );
});

test('познато јело прочитано измешаним словима и наводник уместо цртице', () => {
  // "БВОЋе" 28.12. и "„Воће" 25.12.2026. Прво је чишћење бацало јер нема
  // три мала слова, а друго је као наставак завршило на претходној ставци.
  const lexicon = buildLexicon([{ label: 'воће', n: 30 }, { label: 'мусли тропик', n: 5 }]);
  assert.deepEqual(itemsFrom([asLine('-мусли тропик', 0), asLine('БВОЋе', 30, 20)], lexicon), ['мусли тропик', 'воће']);
  assert.deepEqual(itemsFrom([asLine('-туњевина', 0), asLine('„Воће', 30, 27)], lexicon), ['туњевина', 'воће']);
});

test('последњи сугласник сме да се исправи, падеж и даље не', () => {
  // "маслаџ" 23.12.2026. Сугласник на крају не носи падеж, па замена
  // једног другим није промена облика речи.
  const lexicon = buildLexicon([{ label: 'маслац, маргарин, мед', n: 30 }, { label: 'месом', n: 20 }]);
  assert.equal(correctItem('маслаџ, маргарин, мед', lexicon), 'маслац, маргарин, мед');
  assert.equal(correctItem('месо', lexicon), 'месо');
});

test('тачка између речи постаје запета, а тачка скраћенице остаје', () => {
  // "чај, мгеко. јогурт" 29.12.2026.
  const lexicon = buildLexicon([
    { label: 'чај, млеко, јогурт', n: 30 }, { label: 'салата (кис. краставац)', n: 5 },
  ]);
  assert.equal(correctItem('чај, мгеко. јогурт', lexicon), 'чај, млеко, јогурт');
  assert.equal(correctItem('салата (кис. краставац)', lexicon), 'салата (кис. краставац)');
});

test('изгубљена отворена заграда се враћа иза познатог почетка', () => {
  // "воће мандарина)" 23.12.2026.
  const lexicon = buildLexicon([{ label: 'воће (јабука)', n: 10 }, { label: 'ланч пакет (паштета)', n: 3 }]);
  assert.equal(correctItem('воће мандарина)', lexicon), 'воће (мандарина)');
  assert.equal(correctItem('ланч пакет паштета, сок)', lexicon), 'ланч пакет (паштета, сок)');
  assert.equal(correctItem('пита са јабукама)', lexicon), 'пита са јабукама)');
});

test('цртица сама између две речи је линија табеле', async () => {
  const { polishItem } = await import('../src/polish.js');
  assert.equal(polishItem('печена пилетина, гратинирана — боранија'), 'печена пилетина, гратинирана боранија');
  assert.equal(polishItem('чај-млеко'), 'чај-млеко');
});

test('реч одсечена у засебну ставку враћа се уз претходну', async () => {
  // Render, децембар 2026: "прженице, фета сир, пилећа" и "прса", као и
  // "пржена риба ослић, кромпир" и "салата". Зарез између речи не прави
  // пар, па "фета сир" и "ајвар" остају две ставке.
  const { mergeBroken } = await import('../src/dictionary.js');
  const lexicon = buildLexicon([
    { label: 'пилећа прса', n: 4 }, { label: 'пржени филет пастрмке, кромпир салата', n: 5 },
    { label: 'кајгана, фета сир, ајвар', n: 5 },
  ]);
  assert.deepEqual(mergeBroken(['прженице, фета сир, пилећа', 'прса', 'корнфлекс'], lexicon), ['прженице, фета сир, пилећа прса', 'корнфлекс']);
  assert.deepEqual(mergeBroken(['пржена риба ослић, кромпир', 'салата', 'салата (купус)'], lexicon), ['пржена риба ослић, кромпир салата', 'салата (купус)']);
  assert.deepEqual(mergeBroken(['фета сир', 'ајвар'], lexicon), ['фета сир', 'ајвар']);
});

test('комад слова иза затворене заграде се скида', async () => {
  const { polishItem } = await import('../src/polish.js');
  assert.equal(polishItem('воће (јабука) пи'), 'воће (јабука)');
  assert.equal(polishItem('јаје на око (2), пире од спанаћа'), 'јаје на око (2), пире од спанаћа');
});

test('освежена страница клизи на оброк као при првом отварању', () => {
  // Прегледач после освежавања сам враћа стару позицију, тек кад се
  // садржај исцрта. На телефону то стигне после клизања на оброк и
  // прекине га, па је освежена страница остајала где је корисник био.
  const app = fs.readFileSync('./public/app.js', 'utf8');
  assert.match(app, /history\.scrollRestoration = 'manual'/, 'прегледач не сме сам да враћа позицију');
  assert.ok(
    app.indexOf("scrollRestoration = 'manual'") < app.indexOf('async function load'),
    'искључење мора да важи пре првог исцртавања',
  );

  // Дан и оброк из обавештења важе само за тај долазак, иначе свако
  // касније освежавање води на њих уместо на оброк који је у току.
  const deo = app.slice(app.indexOf("const focus = params.get('obrok')"), app.indexOf('const sada = whatsOn()'));
  assert.match(deo, /history\.replaceState\(null, '', location\.pathname\)/, 'адреса мора да се очисти без новог учитавања');
  assert.ok(!/\?dan=\$\{/.test(app), 'изабран дан не сме да се упише у адресу');
});
