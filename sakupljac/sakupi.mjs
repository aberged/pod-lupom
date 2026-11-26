#!/usr/bin/env node
// Collects public procurement data from the Serbian Public Procurement Portal
// (jnportal.ujn.gov.rs) the way a person would: it opens a public search page
// with a filter and presses the portal's own JSON export button. No login and
// no hidden tokens: the page makes its own requests.
//
// Per run:
//   - procedures ("Postupci"): one export per territory, filtered on the portal
//     by the seat of the contracting authority;
//   - contracts (the contract register, "Registar ugovora"): one export for the
//     whole country of what was published or changed since the last run, split
//     into territories here by the authority's seat. A new territory first gets
//     the last three months, then its history goes back a month per window, a
//     few windows per run, in exports of up to 80 authorities each;
//   - reference lists (authorities with their seat, exemption legal bases):
//     refreshed weekly.
// The portal answers 429 after a handful of page loads in a few minutes, so
// every load waits for the configured pause after the previous one.
//
// Output (published to GitHub Pages by the workflow):
//   site/data/index.json             territories and when each was fetched
//   site/data/<slug>.json            {meta, rows}: procedures of one territory
//   site/data/<slug>-ugovori.json    {meta}: the territory's contracts; meta.meseci
//                                    lists the monthly files
//   site/data/<slug>-ugovori-YYYY-MM.json  contracts last published or changed
//                                    in that month, packed in columns (see pack)
//   site/data/sifarnici.json         reference lists, reused for a week
//   site/index.html                  a small human-readable index
//
// The workflow publishes only what this run writes, so whatever is kept from
// an earlier run is written again. When a fetch fails, the previously
// published file is kept (marked stale), so a bad day on the portal never
// wipes the data.

import { chromium } from 'playwright';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(here, '..', 'site');
const DATA = path.join(SITE, 'data');
const PORTAL = (process.env.PORTAL_URL || 'https://jnportal.ujn.gov.rs/').replace(/\/?$/, '/');
const KONTAKT = (process.env.SAKUPLJAC_KONTAKT || '').trim();
const PAGES_URL = (process.env.PAGES_URL || derivePagesUrl()).replace(/^(.+?)\/?$/, '$1/'); // '' stays ''
const CHROME_PATH = process.env.CHROME_PATH || undefined; // local testing only
const CONFIG = JSON.parse(await readFile(path.resolve(here, process.env.SAKUPLJAC_CONFIG || 'config.json'), 'utf8'));

const DAY = 864e5;
const PAUSE = (Number(CONFIG.pauzaIzmeduZahtevaSekundi ?? CONFIG.pauzaIzmeduTeritorijaSekundi) || 60) * 1000;
const UGOVORI = CONFIG.ugovori !== false;
// The archive: this calendar month and the ones before it, 12 in all by default.
const MONTHS = Math.min(Math.max(Math.round(Number(CONFIG.meseci) || 12), 1), 24);
// Monthly windows of contract history filled per run, over all territories.
const FILLS_PER_RUN = Number(CONFIG.popunjavanjaPoPokretanju ?? 2);
// A new territory first gets the months the app shows by default: this one and the two before.
const FIRST_MONTHS = 3;
const LISTS_TTL = 7 * DAY;
// Past this gap the country-wide export would be too big; the territory starts over instead.
const MAX_GAP = 7 * DAY;
// Authorities per filling export: 80 PIBs keep the filter near 6 KB in the URL, which the portal accepts.
const CHUNK = 80;

// The fields the Pod lupom app reads; anything else is dropped to keep files small.
const KEEP_P = ['Id', 'CAId', 'BusinessEntityName', 'Name', 'ReferenceNumber', 'CODECOREContractTypeId', 'TypeContract',
  'ProcedureTypeId', 'ProcedureType', 'CPVExtended', 'EstimatedValue', 'NoticePublishDate', 'Nuts', 'SubmissionDeadline',
  'TenderStatusId', 'TenderStatus', 'ComplaintExists', 'NegotiatedProcedureLegalBaseArticle', 'InsertTimestamp'];
const KEEP_C = ['Id', 'TenderId', 'ContractCAId', 'CAName', 'CAIdentificationNumber', 'TenderName', 'Cpv', 'ProcedureTypeId',
  'ContractTypeId', 'ExemptionLegalBaseId', 'FrameworkAgreementNo', 'ContractNo', 'ContractDate', 'ContractorName',
  'ContractorIdentificationNumber', 'InitialValue', 'TotalValue', 'TotalValueVat', 'TotalValueCurrencyId', 'PayedAmount', 'ContractStatusId',
  'HasAnnex', 'InitialPublishTimestamp', 'LastPublishedAt'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function derivePagesUrl() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) return '';
  const [owner, name] = repo.split('/');
  const host = `https://${owner.toLowerCase()}.github.io/`;
  return name.toLowerCase() === `${owner.toLowerCase()}.github.io` ? host : `${host}${name}/`;
}

// Latin and Cyrillic spellings of a place compare equal: "Kać", "КАЋ " and "kac".
const CY = 'АБВГДЂЕЖЗИЈКЛЉМНЊОПРСТЋУФХЦЧЏШабвгдђежзијклљмнњопрстћуфхцчџш';
const LA = 'A B V G D Đ E Ž Z I J K L Lj M N Nj O P R S T Ć U F H C Č Dž Š a b v g d đ e ž z i j k l lj m n nj o p r s t ć u f h c č dž š'.split(' ');
const TR = Object.fromEntries([...CY].map((c, i) => [c, LA[i]]));
const norm = (s) => String(s ?? '').replace(/[Ѐ-ӿ]/g, (c) => TR[c] ?? c).toLowerCase().replace(/đ/g, 'dj')
  .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const normSet = (list = []) => [...new Set(list.map(norm))].sort().join('|');

// DevExtreme filter arrays, the same ones the Pod lupom app puts in its links.
const orC = (field, terms, op = 'contains') => terms.length === 1
  ? [field, op, terms[0]]
  : terms.slice(1).reduce((acc, t) => [...acc, 'or', [field, op, t]], [[field, op, terms[0]]]);
const andC = (...conds) => {
  const cs = conds.filter(Boolean);
  return cs.length === 1 ? cs[0] : cs.reduce((acc, c, i) => (i ? [...acc, 'and', c] : [c]), []);
};
const isoDay = (d) => d.toISOString().slice(0, 10);

function filterFor(t, since) {
  // "<place>, PIB" matches the seat of the contracting authority exactly
  // (its name ends with ", <SEAT>, PIB: ..."); some names have a space before the comma.
  const places = (t.mesta || []).flatMap((p) => [`${p}, PIB`, `${p} , PIB`]);
  return andC(places.length ? orC('BusinessEntityName', places) : null, ['NoticePublishDate', '>=', isoDay(since)]);
}

// Keeps the listed fields that have a value; a row with none of them is kept whole.
const compact = (keep) => (row) => (keep.some((k) => k in row)
  ? Object.fromEntries(keep.filter((k) => row[k] != null && row[k] !== '' && row[k] !== false).map((k) => [k, row[k]]))
  : row);

// The earlier run's file on GitHub Pages, or null when it is not there (404).
// Any other failure stops the run: publishing without what was kept would
// delete it, while a failed run leaves the published site as it was.
async function previous(file) {
  if (!PAGES_URL) return null;
  for (let i = 1; ; i++) {
    try {
      // Pages' CDN keeps files up to 10 minutes and ignores no-cache from the client; a new query is a new key.
      const res = await fetch(`${PAGES_URL}data/${file}?v=${Date.now()}`, { headers: { 'cache-control': 'no-cache' } });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (i >= 3) throw new Error(`Prethodni ${file} nije učitan sa ${PAGES_URL}: ${err.message}`);
      await sleep(5000 * i);
    }
  }
}

class Blocked extends Error {}

// Waits until the page's grid has loaded its first page and returns the total.
async function gridTotal(page) {
  await page.waitForFunction(() => {
    const el = document.querySelector('.dx-datagrid');
    const dx = window.DevExpress;
    if (!el || !dx) return false;
    const inst = dx.ui.dxDataGrid.getInstance(el.closest('.dx-widget'));
    const ds = inst && inst.getDataSource();
    return !!ds && ds.isLoaded() && !ds.isLoading();
  }, null, { timeout: 90_000, polling: 500 });
  return page.evaluate(() => window.DevExpress.ui.dxDataGrid
    .getInstance(document.querySelector('.dx-datagrid').closest('.dx-widget')).getDataSource().totalCount());
}

// The portal's own "JSON" export button: one request for the whole filtered list.
async function exportJson(page) {
  const button = page.locator('.dx-datagrid-header-panel .dx-button[title="JSON"]').first();
  await button.waitFor({ state: 'visible', timeout: 30_000 });
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 180_000 }), button.click()]);
  const text = await readFile(await download.path(), 'utf8');
  const parsed = JSON.parse(text.replace(/^﻿/, ''));
  if (!Array.isArray(parsed)) throw new Error('Izvoz nije niz redova');
  return parsed;
}

// Fallback: page through the grid the way a person would, 50 rows at a time.
async function readGrid(page, maxPages) {
  return page.evaluate(async (max) => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const inst = window.DevExpress.ui.dxDataGrid.getInstance(document.querySelector('.dx-datagrid').closest('.dx-widget'));
    const ds = inst.getDataSource();
    const idle = async () => { for (let i = 0; i < 120 && ds.isLoading(); i++) await wait(500); };
    inst.option('paging.pageSize', 50);
    await wait(1500); await idle();
    const pages = Math.min(Math.ceil(ds.totalCount() / 50), max);
    const rows = [];
    for (let i = 0; i < pages; i++) {
      if (i) { inst.pageIndex(i); await wait(1500); await idle(); }
      rows.push(...ds.items());
    }
    return rows;
  }, maxPages);
}

let lastLoad = 0;
async function politely() {
  const wait = lastLoad + PAUSE - Date.now();
  if (wait > 0) await sleep(wait);
  lastLoad = Date.now();
}

// Opens one public search page with a filter and exports it. With `complete`, an
// export shorter than the grid's total is an error (no table fallback), because
// the contracts are merged by date and a silent gap would never be filled.
async function exportGrid(browser, label, where, filter, { fallbackPages = 0, complete = false } = {}) {
  await politely();
  const context = await browser.newContext({
    locale: 'sr-RS',
    timezoneId: 'Europe/Belgrade',
    acceptDownloads: true,
    extraHTTPHeaders: KONTAKT ? { From: KONTAKT } : {},
  });
  const page = await context.newPage();
  let blocked = 0;
  page.on('response', (res) => {
    if (res.url().startsWith(PORTAL) && [403, 429].includes(res.status())) blocked = res.status();
  });
  try {
    const url = PORTAL + where + (filter ? `?initFilter=${encodeURIComponent(JSON.stringify(filter))}` : '');
    const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90_000 });
    if (res && [403, 429].includes(res.status())) throw new Blocked(`Portal je vratio ${res.status()}`);
    const total = await gridTotal(page);
    if (blocked) throw new Blocked(`Portal je vratio ${blocked}`);
    log(`${label}: na portalu ${total} redova`);
    let rows, nacin = 'json-izvoz';
    if (total === 0) rows = [];
    else {
      try {
        rows = await exportJson(page);
      } catch (err) {
        if (blocked) throw new Blocked(`Portal je vratio ${blocked}`);
        if (!fallbackPages) throw err;
        log(`${label}: izvoz nije uspeo (${String(err.message).split('\n')[0]}), čitam tabelu`);
        rows = await readGrid(page, fallbackPages);
        nacin = 'tabela';
      }
    }
    if (blocked) throw new Blocked(`Portal je vratio ${blocked}`);
    if (complete && rows.length < total) throw new Error(`Izvoz je nepotpun: ${rows.length} od ${total}`);
    return { rows, total, url, nacin };
  } finally {
    await context.close();
  }
}

// Set when the portal refuses access; after that nothing else is tried in this run.
let stop = '';

async function attempt(label, fn) {
  let error = stop;
  for (let i = 1; i <= 3 && !stop; i++) {
    try {
      return { result: await fn() };
    } catch (err) {
      error = String(err.message || err).split('\n')[0];
      log(`${label}: pokušaj ${i} nije uspeo: ${error}`);
      if (err instanceof Blocked) { stop = error; break; }
      if (i < 3) await sleep(i * 30_000);
    }
  }
  return { error: error || 'nepoznata greška' };
}

/* ---------- procedures ---------- */

async function procedures(browser, since) {
  const entries = [];
  for (const t of CONFIG.teritorije) {
    const r = await attempt(t.slug, () => exportGrid(browser, `${t.slug}: postupci`, 'postupci-svi', filterFor(t, since), { fallbackPages: 60 }));
    const entry = { slug: t.slug, naziv: t.naziv, oblast: t.oblast || '', file: `data/${t.slug}.json` };
    const pointer = UGOVORI ? { ugovori: `${t.slug}-ugovori.json` } : {};
    if (r.result) {
      const doc = {
        meta: {
          slug: t.slug, naziv: t.naziv, oblast: t.oblast || '', mesta: t.mesta || [], od: isoDay(since),
          preuzeto: new Date().toISOString(), izvor: 'Portal javnih nabavki, javna pretraga „Postupci“',
          url: r.result.url, ukupnoNaPortalu: r.result.total, nacin: r.result.nacin, zastarelo: false, ...pointer,
        },
        rows: r.result.rows.map(compact(KEEP_P)),
      };
      if (r.result.total && doc.rows.length < r.result.total) log(`${t.slug}: upozorenje, preuzeto ${doc.rows.length} od ${r.result.total}`);
      await writeFile(path.join(DATA, `${t.slug}.json`), JSON.stringify(doc));
      Object.assign(entry, { ok: true, count: doc.rows.length, preuzeto: doc.meta.preuzeto });
      log(`${t.slug}: sačuvano ${doc.rows.length} postupaka (${r.result.nacin})`);
    } else {
      const old = await previous(`${t.slug}.json`);
      if (old && Array.isArray(old.rows)) {
        old.meta = { ...old.meta, ...pointer, zastarelo: true, greska: r.error };
        await writeFile(path.join(DATA, `${t.slug}.json`), JSON.stringify(old));
        Object.assign(entry, { ok: false, count: old.rows.length, preuzeto: old.meta.preuzeto, greska: r.error });
        log(`${t.slug}: zadržani stari postupci (${old.rows.length})`);
      } else {
        Object.assign(entry, { ok: false, count: 0, preuzeto: null, greska: r.error });
        log(`${t.slug}: nema ni novih ni starih postupaka`);
      }
    }
    entries.push(entry);
  }
  return entries;
}

/* ---------- reference lists ---------- */

const legalText = (b) => {
  const d = String(b.ArticleDetailed || '').replace(/\s+/g, ' ').trim();
  return [b.Article, d.length > 300 ? `${d.slice(0, 299)}…` : d].filter(Boolean).join(' – ');
};

// Contracting authorities with their seat (to tell which belong to a territory)
// and the legal bases of exemptions, reused for a week.
async function referenceLists(browser) {
  const old = await previous('sifarnici.json');
  const usable = !!old && Array.isArray(old.narucioci) && !!old.osnovi;
  if (usable && Date.now() - Date.parse(old.preuzeto) < LISTS_TTL) return old;
  let error = '';
  const n = await attempt('naručioci', () => exportGrid(browser, 'naručioci', 'contractors', null, { complete: true }));
  if (n.result) {
    const o = await attempt('pravni osnovi', () => exportGrid(browser, 'pravni osnovi', 'legal-base', null, { complete: true }));
    if (o.result) {
      return {
        preuzeto: new Date().toISOString(),
        // [Id, PIB, seat] of every contracting authority
        narucioci: n.result.rows.map((c) => [c.Id, c.IdentificationNumber || '', c.City || '']),
        osnovi: Object.fromEntries(o.result.rows.map((b) => [b.Id, legalText(b)])),
      };
    }
    error = o.error;
  } else error = n.error;
  if (usable) {
    log(`šifarnici: zadržani od ${old.preuzeto} (${error})`);
    return old;
  }
  return { error };
}

/* ---------- contracts ---------- */

// One row per contract: the newest version wins, and only the territory's
// authorities within the archive stay.
function merge(oldRows, newRows, ids, startDay) {
  const byId = new Map();
  for (const r of [...oldRows, ...newRows]) {
    const o = byId.get(r.Id);
    if (!o || String(r.LastPublishedAt || '') >= String(o.LastPublishedAt || '')) byId.set(r.Id, r);
  }
  return [...byId.values()]
    .filter((r) => ids.has(r.ContractCAId) && String(r.LastPublishedAt || '') >= startDay)
    .sort((a, b) => String(b.LastPublishedAt).localeCompare(String(a.LastPublishedAt)));
}

// Splits a list into the fewest chunks of at most `size`, all about the same length.
function chunks(list, size) {
  const n = Math.ceil(list.length / size);
  const len = Math.ceil(list.length / Math.max(n, 1));
  return Array.from({ length: n }, (_, i) => list.slice(i * len, (i + 1) * len));
}

// "2026-11-01" for `back` months before the month of `d`.
const monthStart = (d, back = 0) => isoDay(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - back, 1)));
// The first day of the month before `day`: "2026-07-29" → "2026-07-01", "2026-07-01" → "2026-06-01".
const monthBefore = (day) => monthStart(new Date(Date.parse(day) - DAY));
const later = (a, b) => (a > b ? a : b);
const monthOf = (r) => String(r.LastPublishedAt || '').slice(0, 7);

// Monthly files keep each buyer and supplier name once: rows are arrays in
// the order of `cols`, buyers are looked up by ContractCAId and supplier names
// by PIB. ContractorName stays in a row only when it differs from that PIB's
// name (joint bids) or there is no PIB. The app undoes this in its own unpack.
const PACKED = KEEP_C.filter((k) => k !== 'CAName' && k !== 'CAIdentificationNumber');
function pack(rows) {
  const narucioci = {}, dobavljaci = {};
  for (const r of rows) {
    if (r.ContractCAId != null && !narucioci[r.ContractCAId]) narucioci[r.ContractCAId] = [r.CAName ?? null, r.CAIdentificationNumber ?? null];
    const pib = r.ContractorIdentificationNumber;
    if (pib && r.ContractorName && !(pib in dobavljaci)) dobavljaci[pib] = r.ContractorName;
  }
  const cell = (r, k) => (k === 'ContractorName' && dobavljaci[r.ContractorIdentificationNumber] === r.ContractorName ? null : r[k] ?? null);
  return { cols: PACKED, narucioci, dobavljaci, rows: rows.map((r) => PACKED.map((k) => cell(r, k))) };
}
function unpack(doc) {
  if (!doc || !Array.isArray(doc.rows)) return [];
  if (!Array.isArray(doc.cols)) return doc.rows; // the single file of the earlier version
  const { cols, narucioci = {}, dobavljaci = {} } = doc;
  return doc.rows.map((a) => {
    const r = {};
    cols.forEach((k, i) => { if (a[i] != null) r[k] = a[i]; });
    const [name, pib] = narucioci[r.ContractCAId] || [];
    if (name != null) r.CAName = name;
    if (pib != null) r.CAIdentificationNumber = pib;
    if (r.ContractorName == null && dobavljaci[r.ContractorIdentificationNumber]) r.ContractorName = dobavljaci[r.ContractorIdentificationNumber];
    return r;
  });
}

// The territory's contracts as the earlier run published them: the index and
// every monthly file it lists, or the single file of the earlier version.
async function previousContracts(slug) {
  const idx = await previous(`${slug}-ugovori.json`);
  if (!idx?.meta) return null;
  if (Array.isArray(idx.rows)) return { meta: idx.meta, rows: idx.rows };
  const rows = [], osnovi = {};
  for (const m of idx.meta.meseci || []) {
    const doc = await previous(m.file);
    if (!doc) throw new Error(`Prethodni ${m.file} nedostaje, a indeks ${slug}-ugovori.json ga navodi`);
    rows.push(...unpack(doc));
    Object.assign(osnovi, doc.meta?.osnovi);
  }
  return { meta: { ...idx.meta, osnovi: { ...idx.meta.osnovi, ...osnovi } }, rows };
}

// Contracts of the territory's authorities published or changed in [from, to)
// (to = null: until now), in exports of up to 80 authorities. Rows count only
// when every export of the window succeeded.
async function fillWindow(browser, x, from, to) {
  const rows = [];
  let done = 0;
  for (const part of chunks(x.pibs, CHUNK)) {
    const label = `${x.t.slug}: ugovori od ${from}${to ? ` do ${to}` : ''}, naručioci ${done + 1}–${done + part.length} od ${x.pibs.length}`;
    const filter = andC(['LastPublishedAt', '>=', from], to ? ['LastPublishedAt', '<', to] : null, orC('CAIdentificationNumber', part, '='));
    const r = await attempt(label, () => exportGrid(browser, label, 'contracts', filter, { complete: true }));
    if (!r.result) return { rows: [], error: r.error };
    rows.push(...r.result.rows.map(compact(KEEP_C)));
    done += part.length;
  }
  return { rows, error: '' };
}

async function contracts(browser, start) {
  const lists = await referenceLists(browser);
  const terr = [];
  for (const t of CONFIG.teritorije) {
    const prev = await previousContracts(t.slug);
    const m = prev?.meta;
    const continuous = !!m && Date.now() - Date.parse(m.sinhronizovano) <= MAX_GAP && !!m.od && normSet(m.mesta) === normSet(t.mesta);
    const want = new Set((t.mesta || []).map(norm));
    const buyers = lists.narucioci ? lists.narucioci.filter((b) => want.has(norm(b[2]))) : [];
    if (lists.narucioci && !buyers.length) log(`${t.slug}: nijedan naručilac nema sedište u mestima teritorije`);
    terr.push({
      t, prev, continuous, od: continuous ? later(String(m.od), start) : null, back: [], backError: '',
      ids: new Set(buyers.map((b) => b[0])),
      pibs: [...new Set(buyers.map((b) => b[1]).filter(Boolean))],
    });
  }

  // What the whole country published or changed since the earliest territory's last sync.
  const daily = { rows: null, at: '', error: lists.error || '' };
  const starts = terr.filter((x) => x.continuous).map((x) => Date.parse(x.prev.meta.sinhronizovano));
  if (lists.narucioci && starts.length) {
    daily.at = new Date().toISOString(); // taken before the export, so the next window overlaps it
    const from = isoDay(new Date(Math.min(...starts) - DAY));
    const r = await attempt('ugovori, cela zemlja', () => exportGrid(browser, 'ugovori, cela zemlja', 'contracts', ['LastPublishedAt', '>=', from], { complete: true }));
    if (r.result) daily.rows = r.result.rows.map(compact(KEEP_C));
    else daily.error = r.error;
  }

  // A few monthly windows per run: new territories get the last months first,
  // then the others go back one month at a time, in turns.
  let budget = FILLS_PER_RUN;
  if (lists.narucioci) {
    for (const x of terr.filter((y) => !y.continuous)) {
      if (stop || budget <= 0) break;
      budget--;
      const from = later(monthStart(new Date(), FIRST_MONTHS - 1), start);
      x.fill = { at: new Date().toISOString(), from, ...await fillWindow(browser, x, from, null) };
    }
    let more = true;
    while (more && budget > 0 && !stop) {
      more = false;
      for (const x of terr) {
        if (!x.continuous || x.backError || x.od <= start || budget <= 0 || stop) continue;
        budget--;
        const from = later(monthBefore(x.od), start);
        const r = await fillWindow(browser, x, from, x.od);
        if (r.error) { x.backError = r.error; continue; }
        x.back.push(...r.rows);
        x.od = from;
        more = true;
      }
    }
  }

  const entries = [];
  for (const x of terr) {
    const { t, prev } = x;
    const file = `${t.slug}-ugovori.json`;
    // Without the reference lists the territory's authorities are unknown, so the old rows stay as they are.
    const ids = lists.narucioci ? x.ids : new Set((prev?.rows || []).map((r) => r.ContractCAId));
    let rows = null, od = null, synced = null, fresh = 0, ok = false, error = '';
    if (x.continuous) {
      const add = [...x.back];
      if (daily.rows) {
        add.push(...daily.rows.filter((r) => x.ids.has(r.ContractCAId)));
        synced = daily.at;
        ok = true;
      } else {
        synced = prev.meta.sinhronizovano;
        error = daily.error;
      }
      rows = merge(prev.rows, add, ids, start);
      fresh = add.length;
      od = x.od;
    } else if (x.fill && !x.fill.error) {
      rows = merge([], x.fill.rows, x.ids, start);
      fresh = x.fill.rows.length;
      od = x.fill.from;
      synced = x.fill.at;
      ok = true;
    } else {
      error = x.fill?.error || lists.error || stop || 'čeka na popunjavanje istorije';
      if (prev) {
        rows = merge(prev.rows, [], ids, start);
        od = later(String(prev.meta.od || start), start);
        synced = prev.meta.sinhronizovano ?? null;
      }
    }
    const popunjeno = !!od && od <= start;
    const entry = { file: `data/${file}`, ok, popunjeno };
    if (!rows) {
      entries.push({ ...entry, count: 0, preuzeto: null, greska: error });
      log(`${t.slug}: nema ni novih ni starih ugovora (${error})`);
      continue;
    }
    const allBases = lists.osnovi || prev?.meta?.osnovi || {};
    const byMonth = new Map();
    for (const r of rows) {
      const k = monthOf(r);
      if (!byMonth.has(k)) byMonth.set(k, []);
      byMonth.get(k).push(r);
    }
    const meseci = [];
    for (const [mesec, list] of [...byMonth].sort((a, b) => b[0].localeCompare(a[0]))) {
      const name = `${t.slug}-ugovori-${mesec}.json`;
      const osnovi = {};
      for (const r of list) if (r.ExemptionLegalBaseId != null && allBases[r.ExemptionLegalBaseId]) osnovi[r.ExemptionLegalBaseId] = allBases[r.ExemptionLegalBaseId];
      await writeFile(path.join(DATA, name), JSON.stringify({ meta: { slug: t.slug, mesec, count: list.length, osnovi }, ...pack(list) }));
      meseci.push({ mesec, file: name, count: list.length });
    }
    const meta = {
      slug: t.slug, naziv: t.naziv, oblast: t.oblast || '', mesta: t.mesta || [], od,
      preuzeto: ok ? new Date().toISOString() : prev?.meta?.preuzeto ?? null,
      sinhronizovano: synced, popunjeno, narucilaca: lists.narucioci ? x.ids.size : prev?.meta?.narucilaca,
      izvor: 'Portal javnih nabavki, Registar ugovora', count: rows.length, meseci,
      zastarelo: !ok, ...(ok ? {} : { greska: error }),
    };
    await writeFile(path.join(DATA, file), JSON.stringify({ meta }));
    entries.push({ ...entry, count: rows.length, preuzeto: meta.preuzeto, ...(ok ? {} : { greska: error }) });
    const notes = [`${fresh} iz ovog pokretanja`, popunjeno ? '' : `istorija od ${od}, popunjava se`, x.backError ? `popunjavanje: ${x.backError}` : '', ok ? '' : `zastarelo: ${error}`];
    const word = meseci.length % 10 === 1 && meseci.length % 100 !== 11 ? 'mesecu' : 'meseci';
    log(`${t.slug}: sačuvano ${rows.length} ugovora u ${meseci.length} ${word} (${notes.filter(Boolean).join(', ')})`);
  }
  if (lists.narucioci) await writeFile(path.join(DATA, 'sifarnici.json'), JSON.stringify(lists));
  return entries;
}

/* ---------- output ---------- */

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function indexHtml(index) {
  const state = (x) => (x.ok ? 'sveže' : esc(`zadržani stari podaci: ${x.greska || ''}`));
  const rows = index.teritorije.map((t) => `<tr><td>${esc(t.naziv)}</td><td><a href="${esc(t.file)}">${esc(t.count)}</a></td><td>${esc(t.preuzeto || '—')}</td><td>${state(t)}</td>${t.ugovori
    ? `<td><a href="${esc(t.ugovori.file)}">${esc(t.ugovori.count)}</a>${t.ugovori.popunjeno ? '' : ' (istorija se popunjava)'}</td><td>${state(t.ugovori)}</td>`
    : '<td>—</td><td></td>'}</tr>`).join('');
  return `<!DOCTYPE html><html lang="sr-Latn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Pod lupom: podaci</title>
<style>body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:960px;padding:24px;color:#17141f}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:8px;text-align:left}code{background:#f2eefc;padding:2px 5px;border-radius:4px}</style></head>
<body><h1>Pod lupom: podaci sa Portala javnih nabavki</h1>
<p>Sakupljač jednom dnevno otvara javne pretrage „Postupci“ i „Registar ugovora“ na <a href="${esc(PORTAL)}">Portalu javnih nabavki</a> i preuzima njihov JSON izvoz. Ovo nisu zvanični podaci Kancelarije za javne nabavke; uvek proveri na Portalu.</p>
<table><thead><tr><th>Teritorija</th><th>Postupaka</th><th>Preuzeto (UTC)</th><th>Stanje</th><th>Ugovora</th><th>Stanje</th></tr></thead><tbody>${rows}</tbody></table>
<p>Spisak za aplikacije: <code>data/index.json</code>. Poslednje pokretanje: ${esc(index.generated)}.</p></body></html>`;
}

async function main() {
  await mkdir(DATA, { recursive: true });
  const start = monthStart(new Date(), MONTHS - 1);
  const browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
  const index = { generated: new Date().toISOString(), portal: PORTAL, meseci: MONTHS, od: start, teritorije: [] };
  try {
    index.teritorije = await procedures(browser, new Date(start));
    if (UGOVORI) {
      const c = await contracts(browser, start);
      index.teritorije.forEach((e, i) => { e.ugovori = c[i]; });
    }
  } finally {
    await browser.close();
  }
  await writeFile(path.join(DATA, 'index.json'), JSON.stringify(index, null, 1));
  await writeFile(path.join(SITE, 'index.html'), indexHtml(index));
  if (stop) log(`Portal je odbio pristup (${stop}); ostalo nije ni pokušano.`);
  // Publish only when there is something to publish.
  if (!index.teritorije.some((t) => t.count > 0 || t.ok || t.ugovori?.count > 0)) process.exit(1);
}

await main();
