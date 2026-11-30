import test from 'node:test'; import assert from 'node:assert/strict';
import { officialText, vehicleOf, officialCandidates, placeOf, otherPlace, NHTSA_RECALLS } from '../src/read/official-data.mjs';

// Synthetic NHTSA-shaped answer (field names as the public API uses them; the records are invented).
const api = 'https://api.nhtsa.gov/recalls/recallsByVehicle?make=ACME&model=X5&modelYear=2022';
const body = JSON.stringify({ Count: 3, results: [
  { NHTSACampaignNumber: '22V100000', ReportReceivedDate: '05/02/2022', Component: 'STEERING', Summary: 'Acme is recalling certain 2022 X5 vehicles.  The steering bolt may loosen. ' + 'More detail follows here. '.repeat(20) },
  { NHTSACampaignNumber: '23V200000', ReportReceivedDate: '17/11/2023', Component: 'POWER TRAIN:AXLE', Summary: 'Acme is recalling certain 2021-2023 X5 vehicles.  The rear axle hub bolt may fracture.' },
  { NHTSACampaignNumber: '22V050000', ReportReceivedDate: '01/01/2022', Component: '', Summary: '' },
] });

test('NHTSA recall JSON becomes one short block per recall, newest first, in NHTSA\'s words', () => {
  assert.ok(NHTSA_RECALLS.test(api));
  const o = officialText(api, body);
  assert.equal(o.title, 'NHTSA recalls: ACME X5 2022');
  const blocks = o.text.split('\n\n');
  assert.equal(blocks[0], 'NHTSA recalls for ACME X5 2022: 3 campaigns (newest first).');
  assert.match(blocks[1], /^Campaign 23V200000 \(reported 2023-11-17\) - POWER TRAIN:AXLE\nAcme is recalling certain 2021-2023 X5 vehicles\./);
  assert.match(blocks[2], /^Campaign 22V100000 \(reported 2022-02-05\) - STEERING\n/);
  assert.ok(blocks[2].length < 330, 'long summaries are cut at a sentence end');
  assert.ok(blocks[2].includes('The steering bolt may loosen.'));
  assert.match(blocks[3], /component not given/);
  assert.equal(officialText(api, 'not json'), null);
  assert.equal(officialText('https://www.nhtsa.gov/recalls', body), null, 'only the API answer is reshaped');
  assert.equal(officialText(api, body).text, o.text, 'the same answer always gives the same text (live re-checks find the same quote)');
});

test('a vehicle-recall question that names make, model and years gets direct NHTSA reads (at most three years)', () => {
  const obj = 'Buying a used 2021–2023 Acme X5 Touring with the Trail package in Springfield, Illinois: which recalls apply to these years?';
  assert.equal(vehicleOf(obj), null, 'Acme is not a known make');
  const ford = 'Buying a used 2021–2023 Ford F-150 Lariat in Sarasota, Florida: which recalls apply to these years?';
  assert.deepEqual(vehicleOf(ford), { make: 'Ford', model: 'F-150', years: [2021, 2022, 2023] });
  assert.deepEqual(officialCandidates(ford).map(c => c.url), [2021, 2022, 2023].map(y => `https://api.nhtsa.gov/recalls/recallsByVehicle?make=FORD&model=F-150&modelYear=${y}`));
  assert.equal(officialCandidates(ford)[0].discovery.engine, 'official_data');
  assert.equal(vehicleOf('Which 2022 Ford F-150 trims have heated seats?'), null, 'not a recall question');
  assert.equal(vehicleOf('Which Ford recalls were announced?'), null, 'no model year');
  assert.equal(vehicleOf('Which recalls apply to the Toyota Tacoma 2015 to 2024?').years.length, 3, 'capped at three years');
});

test('listing pages for another city than the question names are recognised', () => {
  const place = placeOf('Buying a used truck in Sarasota, Florida: what do dealers ask?');
  assert.deepEqual(place, { city: 'sarasota', state: 'fl' });
  assert.deepEqual(placeOf('used trucks near Sarasota, FL'), { city: 'sarasota', state: 'fl' });
  assert.equal(placeOf('What changed between model years?'), null);
  for (const u of ['https://www.carfax.example/Used-Cars-in-Hudson-FL_c6095', 'https://www.autotrader.example/cars-for-sale/hudson-fl',
    'https://www.carfax.example/Used-Cars-in-Machesney-Park-IL_c333', 'https://www.autotrader.example/cars-for-sale/ford/f150/fx4/pittsburgh-pa',
    'https://www.carfax.example/Used-Cars-in-Atlanta-GA_c16158', 'https://www.dealer.example/used-inventory/columbus-oh', 'https://www.dealer.example/denver-co/used-trucks'])
    assert.equal(otherPlace(u, place), true, u);
  for (const u of ['https://www.autotrader.example/cars-for-sale/ford/f150/lariat/sarasota-fl', 'https://www.cars.example/shopping/ford-f_150-lariat/north_sarasota-fl/',
    'https://www.carfax.example/Used-Ford-F-150-Sarasota-FL_w236', 'https://example.org/sign-in', 'https://example.org/used-trucks-near-me', 'https://example.org/check-in', 'https://example.org/opt-in/newsletter', 'https://example.org/drive-in-specials', 'https://example.org/la-la-land', 'https://www.ford.example/trucks/f150/'])
    assert.equal(otherPlace(u, place), false, u);
  assert.equal(otherPlace('https://x.example/hudson-fl', null), false, 'no place named: nothing skipped');
});

test('research job: NHTSA recall data is read first, and listings for another city are skipped (both recorded)', async () => {
  const { createResearchJobs, jobSchemas } = await import('../src/research-jobs/jobs.mjs');
  const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const reads = [];
  const call = async (client, tool, args) => {
    if (tool === 'plan_research') return { status: 'ok', planner: 'local', queries: ['used Ford F-150 for sale Sarasota FL'], limitations: [] };
    if (tool === 'research_search') return { status: 'ok', results: [
      { url: 'https://www.listings.example/used-cars-in-hudson-fl', title: 'Used Ford F-150 for sale in Hudson FL' },
      { url: 'https://www.listings.example/ford/f150/sarasota-fl', title: 'Used Ford F-150 for sale in Sarasota FL' } ] };
    if (tool === 'read_page') { reads.push(args.url); return { status: 'ok', final_url: args.url, title: 'P', text: 'Synthetic page text. '.repeat(40), coverage: { truncated: false }, content_hash: 'h' + reads.length, next_char: null, limitations: [] }; }
    return { status: 'unknown_tool', error: true };
  };
  const jobs = createResearchJobs({ env: { RESEARCH_WARC: 'off' }, call, stateDir: mkdtempSync(join(tmpdir(), 'off-')) });
  const s = await jobs.handle('c1', 'research_start', jobSchemas.research_start.parse({ objective: 'Buying a used 2022 Ford F-150 in Sarasota, Florida: which recalls apply and what do dealers ask?', depth: 1 }));
  await jobs.wait(s.job_id);
  assert.equal(reads[0], 'https://api.nhtsa.gov/recalls/recallsByVehicle?make=FORD&model=F-150&modelYear=2022', 'official data first');
  const readSet = new Set(reads);
  assert.equal(readSet.has('https://www.listings.example/ford/f150/sarasota-fl'), true);
  assert.equal(readSet.has('https://www.listings.example/used-cars-in-hudson-fl'), false, 'the other city is not read');
  const st = await jobs.handle('c1', 'research_progress', { job_id: s.job_id });
  assert.ok((st.warnings || []).includes('skipped_other_place:1'));
  jobs.close();
});

test('the reshaping also works when a fallback reader returned the JSON as text in a code fence (no raw body)', async () => {
  const { officialFromRead } = await import('../src/read/official-data.mjs');
  const fenced = '```json\n' + body + '\n```';
  const o = officialFromRead(api, null, fenced);
  assert.equal(o.title, 'NHTSA recalls: ACME X5 2022');
  assert.deepEqual(o, officialFromRead(api, Buffer.from(body), 'ignored when the raw body parses'));
  assert.equal(officialFromRead(api, null, 'not json at all'), null);
  assert.equal(officialFromRead('https://example.org/x', null, fenced), null);
});
