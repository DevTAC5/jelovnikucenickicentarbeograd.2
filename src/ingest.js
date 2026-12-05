import { discoverMenus, downloadPdf } from './scraper.js';
import { extractMenu, normalize, PIPELINE_VERSION } from './extract.js';
import { acceptMenu } from './validate.js';
import * as store from './db.js';

/** Исход последње провере извора, за преглед преко /health. */
let lastRun = { at: null, status: 'још није покренуто', problems: [] };

/** Провера која је управо у току, да се две не преклопе. */
let running = null;

export function lastIngest() {
  return lastRun;
}

/**
 * Уписује већ структуриран јеловник у базу, извор и дане заједно.
 *
 * Све иде у једној трансакцији: или уђе цео јеловник, или ништа. Отисак
 * PDF-а зато никад не остане у бази уз јеловник коме фале дани.
 */
export async function storeMenu({ url, sha256, bytes, menu }) {
  return store.saveMenu(
    {
      url,
      sha256,
      bytes,
      periodFrom: menu.periodFrom,
      periodTo: menu.periodTo,
      allergens: menu.allergens,
      note: menu.note,
      dayCount: menu.days.length,
    },
    menu.days,
  );
}

/**
 * Проверава сајт, обрађује сваки нови PDF и уписује га у базу.
 *
 * PDF који је већ обрађен препознаје се по SHA-256 отиску и прескаче, па
 * поновно покретање ништа не кошта.
 *
 * Обрада која не прође проверу **не дира базу**. То је најважније правило
 * овде: ако установа промени распоред колона у PDF-у, обрада ће и даље
 * радити и вратити празан или поломљен јеловник, а он би прегазио
 * исправан. Отисак се тада намерно не памти, па се покушај понавља при
 * следећој провери и сам се поправи ако је квар био пролазан.
 *
 * Исход се бележи увек, и кад обрада пукне. Раније се бележио само на
 * крају успешне провере, па је грешка остајала у дневнику сервера, а
 * /health је данима показивао последњу успешну проверу. Тако је јеловник
 * за другу половину новембра 2026. дванаест дана падао при упису сваког
 * сата, а споља је све изгледало у реду.
 *
 * Две провере не раде у исти мах. На бесплатном хостингу обрада скена
 * траје минутима, а распоред зове сваког сата, па би се друга провера
 * закачила на прву и обе би се бориле за исти процесор. Друга се зато
 * одмах враћа са ознаком `busy`.
 */
export async function runIngest(options = {}) {
  if (running) {
    (options.log ?? console.log)('Провера извора је већ у току, ова се прескаче.');
    return { processed: [], skipped: [], rejected: [], failed: [], busy: true };
  }
  running = ingestOnce(options);
  try {
    return await running;
  } finally {
    running = null;
  }
}

async function ingestOnce({ log = console.log } = {}) {
  const startedAt = Date.now();
  const processed = [];
  const skipped = [];
  const rejected = [];
  const failed = [];

  try {
    const links = await discoverMenus();
    log(`Пронађено PDF линкова: ${links.length}`);

    for (const link of links) {
      // Сваки PDF за себе, да квар једног не заустави остале.
      try {
        const download = await downloadPdf(link.url);
        const { bytes } = download;
        // Отисак носи и издање обраде, да побољшано читање стигне и до
        // јеловника који је већ у бази. Види PIPELINE_VERSION.
        const sha256 = `${download.sha256}:${PIPELINE_VERSION}`;
        if (await store.findSourceByHash(sha256)) {
          skipped.push(link.readable);
          log(`Прескачем, већ обрађено: ${link.readable}`);
          continue;
        }

        log(`Обрађујем: ${link.readable} (${bytes.length} B)`);

        // Речник за исправку расте са сваким обрађеним јеловником, јер се
        // иста јела понављају из циклуса у циклус.
        const { menu, accepted, stats } = await extractMenu(bytes, { knownItems: await store.itemCounts() });

        if (!accepted.ok) {
          rejected.push({ url: link.readable, problems: accepted.problems, stats: accepted.stats });
          log(`ОДБИЈЕНО, база није дирана: ${link.readable}`);
          for (const problem of accepted.problems) log(`  ${problem}`);
          continue;
        }

        await storeMenu({ url: link.url, sha256, bytes: bytes.length, menu });
        processed.push({ url: link.readable, days: menu.days.length, stats, warnings: accepted.warnings });
        log(`Уписано дана: ${menu.days.length} (${menu.periodFrom} - ${menu.periodTo}), речник ${stats.lexicon} речи`);
        for (const warning of accepted.warnings) log(`  провери: ${warning}`);
      } catch (error) {
        failed.push({ url: link.readable, error: error.message });
        console.error(`ГРЕШКА при обради ${link.readable}: ${error.message}`);
      }
    }
  } catch (error) {
    failed.push({ url: 'страница са јеловницима', error: error.message });
    console.error(`ГРЕШКА: страница са јеловницима није прочитана: ${error.message}`);
  }

  lastRun = {
    at: new Date().toISOString(),
    status: failed.length > 0 ? 'грешка' : rejected.length > 0 ? 'одбијено' : 'у реду',
    durationMs: Date.now() - startedAt,
    processed: processed.length,
    skipped: skipped.length,
    problems: rejected.flatMap((entry) => entry.problems),
    errors: failed.map((entry) => `${entry.url}: ${entry.error}`),
    // Налази који нису зауставили упис. Јеловник је у бази, али вреди
    // погледати: обично значе да обрада није нашла један дан.
    warnings: processed.flatMap((entry) => entry.warnings ?? []),
  };

  return { processed, skipped, rejected, failed };
}

/** Уписује ручно припремљен JSON, за демо и за тестове без обраде PDF-а. */
export async function ingestFixture(raw, { url = 'fixture://', sha256 = `fixture-${Date.now()}` } = {}) {
  const menu = normalize(raw);
  const accepted = acceptMenu(menu);
  if (!accepted.ok) {
    throw new Error(`Јеловник није прошао проверу: ${accepted.problems.join('; ')}`);
  }
  await storeMenu({ url, sha256, bytes: 0, menu });
  return menu;
}
