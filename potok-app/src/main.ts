import type { PotokConfigData } from './potok';

if (import.meta.env.DEV) {
  const { installDevPotok } = await import('./potok-dev');
  installDevPotok();
}

// Pod lupom as a potok app. It reads the procurement procedures that the
// collector (../sakupljac) publishes on GitHub Pages, shows the risk signals,
// upcoming deadlines, links into the official portal and letter drafts.
// The data source is kept in the app's config (`podLupom.url`), set by an
// editor; the app writes no values and starts no processes.
//
// No top-level await below this point: the build wrapper (vite.config.ts)
// runs this code inside a plain function.

type Lvl = 1 | 2 | 3;
type Sig = { k: string; l: Lvl; t: string; d: string };
type Raw = Record<string, unknown>;
type Row = {
  id: number | null; ca: number | null; buyer: string; name: string; ref: string; cpv: string; value: number | null;
  ct: 'W' | 'G' | 'S' | null; pt: number | null; ptxt: string; pub: Date | null; nuts: string; deadline: Date | null;
  st: number | null; complaint: boolean; legal: string; place: string;
  lot: string; no: string; cdate: Date | null; pib: string; supplier: string; final: number | null;
  // contract register only: status, paid so far, value with VAT, currency, exemption legal base, framework agreement, buyer's PIB
  cst: number | null; paid: number | null; vat: number | null; cur: number | null; exb: number | null; fa: string; capib: string;
  terr: boolean; // in the territory: set for the collector's contracts and for rows of an imported file
  sig: Sig[]; lvl: number; mine: boolean; fresh: boolean;
};
type Meta = {
  slug?: string; naziv?: string; oblast?: string; mesta?: string[]; od?: string; preuzeto?: string;
  url?: string; ukupnoNaPortalu?: number; zastarelo?: boolean; greska?: string;
  ugovori?: string; // procedures: the contracts index, relative to this file
  // contracts: history filled, exemption legal bases by id, authorities seated in the territory, the monthly files
  popunjeno?: boolean; osnovi?: Record<string, string>; narucilaca?: number; meseci?: MonthFile[];
};
type MonthFile = { mesec: string; file: string; count: number };
// A monthly contracts file: rows in columns, buyer and supplier names once (pack in sakupljac/sakupi.mjs).
type PackedDoc = { meta?: Meta; cols?: string[]; rows?: unknown[]; narucioci?: Record<string, [unknown, unknown]>; dobavljaci?: Record<string, string> };
type Dataset = { kind: 'p' | 'c'; rows: Row[]; meta: Meta; label: string; fromFile: boolean };
type IndexEntry = { slug: string; naziv: string; file: string; count: number; preuzeto: string | null; ok: boolean; ugovori?: { count: number } };
type Prefs = { buyers: string[]; onlyFollowed: boolean; meseci: number; me: Record<string, string>; seen: Record<string, string> };

/* ---------- helpers ---------- */
const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const $$ = <T extends HTMLElement = HTMLElement>(s: string) => [...document.querySelectorAll<T>(s)];
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const CY = 'АБВГДЂЕЖЗИЈКЛЉМНЊОПРСТЋУФХЦЧЏШабвгдђежзијклљмнњопрстћуфхцчџш';
const LA = 'A B V G D Đ E Ž Z I J K L Lj M N Nj O P R S T Ć U F H C Č Dž Š a b v g d đ e ž z i j k l lj m n nj o p r s t ć u f h c č dž š'.split(' ');
const TR: Record<string, string> = {};
[...CY].forEach((c, i) => { TR[c] = LA[i]; });
const isUp = (ch: string | undefined) => !!ch && ch !== ch.toLowerCase();
const lat = (s: unknown) => String(s ?? '').replace(/[\u0400-\u04FF]/g, (c, i: number, str: string) => {
  const t = TR[c];
  if (t === undefined) return c;
  if (t.length > 1 && isUp(c)) {
    const nx = str[i + 1], pv = str[i - 1];
    if (isUp(nx) || (!/\p{L}/u.test(nx || '') && isUp(pv))) return t.toUpperCase();
  }
  return t;
});
const norm = (s: unknown) => lat(s).toLowerCase().replace(/đ/g, 'dj').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/["„“”'«»]/g, '').replace(/\s+/g, ' ').trim();
const nkey = (s: string) => norm(s).replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const nf = new Intl.NumberFormat('sr-Latn-RS', { maximumFractionDigits: 0 });
const din = (v: number | null) => (v == null ? '—' : nf.format(v) + ' din');
const CUR: Record<number, string> = { 2: 'EUR', 3: 'USD', 4: 'GBP', 5: 'RUB', 6: 'CNY', 7: 'JPY', 8: 'CHF' };
const rsd = (r: Row) => !r.cur || r.cur === 1;
const money = (v: number | null, r: Row) => (rsd(r) ? din(v) : v == null ? '—' : `${nf.format(v)} ${CUR[r.cur!] || ''}`.trim());
// A contract's value for totals: contracts in other currencies stay out of the dinar sums.
const cval = (r: Row) => (rsd(r) ? r.final || r.value || 0 : 0);
const pct = (p: number) => (p * 100).toFixed(1).replace('.', ',') + '%';
const big = (v: number) => (v >= 1e9 ? (v / 1e9).toFixed(2).replace('.', ',') + ' mlrd' : v >= 1e6 ? (v / 1e6).toFixed(1).replace('.', ',') + ' mil.' : nf.format(v));
const dd = (d: Date | null) => (d ? d.toLocaleDateString('sr-Latn-RS', { day: 'numeric', month: 'numeric', year: 'numeric' }) : '—');
const hm = (d: Date) => d.toLocaleTimeString('sr-Latn-RS', { hour: '2-digit', minute: '2-digit' });
const dt = (d: Date | null) => (d ? `${dd(d)} ${hm(d)}` : '—');
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const day0 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const DAY = 864e5;

/* ---------- months of the period ---------- */
const MONTHS_MAX = 12;
const MESEC = ['januar', 'februar', 'mart', 'april', 'maj', 'jun', 'jul', 'avgust', 'septembar', 'oktobar', 'novembar', 'decembar'];
const MESECA = ['januara', 'februara', 'marta', 'aprila', 'maja', 'juna', 'jula', 'avgusta', 'septembra', 'oktobra', 'novembra', 'decembra'];
// The first day of the month `back` months before this one.
const monthStart = (back: number) => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth() - back, 1); };
const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const monthsWord = (n: number) => (n === 1 ? 'mesec' : n < 5 ? 'meseca' : 'meseci');
// "1 mesec (novembar 2026.)", "3 meseca (od septembra 2026.)"
function periodLabel(n: number) {
  const d = monthStart(n - 1);
  return `${n} ${monthsWord(n)} (${n === 1 ? MESEC[d.getMonth()] : 'od ' + MESECA[d.getMonth()]} ${d.getFullYear()}.)`;
}
// How many months back the data reaches: from the month of `od` to this one, at most 12.
function monthsAvail(od?: string) {
  const m = /^(\d{4})-(\d{2})/.exec(od || '');
  if (!m) return MONTHS_MAX;
  const n = new Date();
  return Math.min(Math.max((n.getFullYear() - Number(m[1])) * 12 + n.getMonth() - (Number(m[2]) - 1) + 1, 1), MONTHS_MAX);
}

function toast(msg: string) {
  const t = $('#pl-toast');
  t.textContent = msg;
  t.classList.add('on');
  window.setTimeout(() => t.classList.remove('on'), 2200);
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Kopirano');
  } catch {
    const a = document.createElement('textarea');
    a.value = text;
    document.body.appendChild(a);
    a.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    a.remove();
    toast(ok ? 'Kopirano' : 'Označi tekst i kopiraj ga ručno');
  }
}

// The frame allows downloads, so a blob link is enough.
function saveFile(name: string, text: string, type = 'text/plain') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  window.setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

/* ---------- preferences (this browser only) ---------- */
const LS = 'podlupom.potok.v1';
// `onlyFollowed` replaced `onlyMine` (territory or followed), which the collector's rows always passed.
let P: Prefs = { buyers: [], onlyFollowed: false, meseci: 3, me: {}, seen: {} };
try { P = { ...P, ...JSON.parse(localStorage.getItem(LS) || '{}') }; } catch { /* storage may be unavailable */ }
const savePrefs = () => { try { localStorage.setItem(LS, JSON.stringify(P)); } catch { /* ignore */ } };

/* ---------- portal vocabulary ---------- */
const PORTAL = 'https://jnportal.ujn.gov.rs/';
const PT: Record<number, string> = { 1: 'Otvoreni postupak', 2: 'Restriktivni postupak', 3: 'Konkurentni postupak sa pregovaranjem', 4: 'Konkurentni dijalog', 5: 'Partnerstvo za inovacije', 6: 'Pregovarački bez objavljivanja javnog poziva', 7: 'Pregovarački sa objavljivanjem javnog poziva', 11: 'Nabavka izuzeta od ZJN', 18: 'Restriktivni (informativno obaveštenje)', 19: 'Pregovarački (informativno obaveštenje)', 20: 'Otvoreni konkurs za dizajn', 21: 'Restriktivni konkurs za dizajn', 25: 'Sistem kvalifikacije', 26: 'Usluge iz Priloga 1.B', 27: 'Izmena ugovora po starom ZJN', 29: 'Ispod praga – mikro nabavke', 70: 'Istraživanje tržišta' };
const ST: Record<number, string> = { 1: 'U pripremi', 2: 'Objavljen', 3: 'Otvorene ponude', 4: 'Suspendovan (zaštita prava)', 5: 'Obustavljen', 6: 'Završen', 7: 'Poslati pozivi', 8: 'Poništen', 9: 'Odustanak' };
const CST: Record<number, string> = { 1: 'U pripremi', 2: 'Zaključen', 3: 'Izmenjen', 4: 'Izvršen', 5: 'Raskinut', 6: 'Poništen', 7: 'Jednostrano otkazan', 8: 'Nije realizovan' };
const CTN = { W: 'Radovi', G: 'Dobra', S: 'Usluge' } as const;
// Field names of the portal's exports: "Postupci", "Ugovori" and the contract register ("Registar ugovora").
const ALIAS: Record<string, string[]> = {
  id: ['Id', 'TenderId'], tid: ['TenderId'], ca: ['CAId', 'ContractCAId'], buyer: ['BusinessEntityName', 'ContractingBody', 'OfficialName', 'CAName', 'Naručilac'],
  name: ['Name', 'TenderName', 'Naziv nabavke', 'Naziv predmeta'], ref: ['ReferenceNumber', 'Ref. broj'],
  ct: ['CODECOREContractTypeId', 'TypeContract', 'ContractTypeId', 'Vrsta predmeta'], pt: ['ProcedureTypeId', 'ProcedureType', 'Vrsta postupka'],
  ptx: ['ProcedureType', 'Vrsta postupka'], cpv: ['CPVExtended', 'CPV', 'ЦПВ'],
  value: ['EstimatedValue', 'EstimatedValueRaw', 'Proc. vrednost', 'LotContractedValue', 'Ug. vrednost', 'InitialValue'],
  pub: ['NoticePublishDate', 'Datum objave', 'InitialPublishTimestamp'], nuts: ['Nuts', 'НСТЈ', 'NSTJ'], deadline: ['SubmissionDeadline', 'Rok za podnošenje'],
  st: ['TenderStatusId', 'TenderStatus', 'Status'], complaint: ['ComplaintExists'], legal: ['NegotiatedProcedureLegalBaseArticle'],
  lot: ['LotInfo', 'Predmet / partija'], no: ['ContractNo', 'Ugovor br.'], cdate: ['ContractDate', 'Zaključen'],
  pib: ['ContractorIDs', 'ContractorIdentificationNumber', 'PIB'], supplier: ['ContractorsNames', 'ContractorName', 'Ugovorna strana'],
  final: ['FinalValue', 'TotalValue', 'Ug. vred. sa izmenama'],
  cst: ['ContractStatusId'], paid: ['PayedAmount'], vat: ['TotalValueVat'], cur: ['TotalValueCurrencyId'], exb: ['ExemptionLegalBaseId'],
  fa: ['FrameworkAgreementNo'], capib: ['CAIdentificationNumber'],
};
const AL: Record<string, string[]> = {};
for (const k in ALIAS) AL[k] = ALIAS[k].map(nkey);
// Exemptions for purchases below the thresholds where the law does not apply (čl. 27 ZJN), by the
// portal's legal base id: [goods and services, works], in dinars without VAT.
const BELOW: Record<number, [number, number, string]> = { 142: [1e6, 3e6, 'čl. 27 tač. 1 ZJN'], 162: [15e6, 15e6, 'čl. 27 tač. 3 ZJN'] };
const isExempt = (r: Row) => r.exb != null || r.pt === 11;
// CPV divisions (the first two digits), named as on the portal; shown through lat() like r.cpv.
const CPV_DIV: Record<string, string> = {
  '03': 'Пољопривредни производи, производи пољопривредних газдинстава, рибарства, шумарства и сродни производи',
  '09': 'Нафтни деривати, гориво, електрична енергија и други извори енергије',
  '14': 'Рударство, основни метали и сродни производи',
  '15': 'Храна, пиће, дуван и сродни производи',
  '16': 'Пољопривредне машине',
  '18': 'Одећа, обућа, пртљаг и прибор',
  '19': 'Кожа и текстилне тканине, пластични и гумени материјали',
  '22': 'Штампани материјал и сродни производи',
  '24': 'Хемијски производи',
  '30': 'Канцеларијске и рачунарске машине, опрема и залихе осим намештаја и пакета програмске подршке',
  '31': 'Електричне машине, апарати, опрема и потрошни материјал; расвета',
  '32': 'Радио, телевизијска, комуникациона и сродна опрема',
  '33': 'Медицинска опрема, фармацеутски производи и производи за личну негу',
  '34': 'Опрема и помоћни производи за превоз',
  '35': 'Опрема за обезбеђење, гашење пожара, полицију и одбрану',
  '37': 'Музички инструменти, спортска роба, игре, играчке, производи ручног рада, уметнички материјали и прибор',
  '38': 'Лабораторијска, оптичка и прецизна опрема (осим наочара)',
  '39': 'Намештај (укључујући канцеларијски), унутрашња опрема, уређаји за домаћинство (осим расвете) и средства за чишћење',
  '41': 'Сакупљена и пречишћена вода',
  '42': 'Индустријске машине',
  '43': 'Машине за рударство, вађење камена и грађевинска опрема',
  '44': 'Грађевинске конструкције и материјали; помоћни производи у грађевинарству (изузев електричних апарата)',
  '45': 'Грађевински радови',
  '48': 'Програмски пакети и информациони системи',
  '50': 'Услуге одржавања и поправки',
  '51': 'Услуге инсталирања (осим софтвера)',
  '55': 'Услуге хотела, ресторана и трговине на мало',
  '60': 'Услуге превоза (изузев превоза отпада)',
  '63': 'Пратеће и помоћне услуге превоза; услуге превозних агенција',
  '64': 'Поштанске и телекомуникационе услуге',
  '65': 'Комуналне услуге',
  '66': 'Финансијске услуге и услуге осигурања',
  '70': 'Услуге у области некретнина',
  '71': 'Архитектонске, грађевинске, инжењерске и инспекцијске услуге',
  '72': 'Услуге информационе технологије: саветодавне услуге, израда апликација, интернет и подршка',
  '73': 'Услуге истраживања и развоја и пратеће саветодавне услуге',
  '75': 'Услуге државне управе, одбране и социјалног осигурања',
  '76': 'Услуге у вези са нафтном и гасном индустријом',
  '77': 'Услуге у области пољопривреде, шумарства, хортикултуре, аквакултуре и пчеларства',
  '79': 'Пословне услуге: право, маркетинг, саветовање, запошљавање, штампање и обезбеђење',
  '80': 'Услуге образовања и стручног оспособљавања',
  '85': 'Здравствене и социјалне услуге',
  '90': 'Услуге канализације, одношења смећа, чишћења и очувања животне средине',
  '92': 'Услуге у области рекреације, културе и спорта',
  '98': 'Остале јавне, друштвене и личне услуге',
};
// The 8-digit code, also from the "45233161-6" form of imported files.
const cpvCode = (r: Row) => (r.cpv.match(/\d{8}/) || [''])[0];
// The leading digits of the CPV field: a code prefix. A full code loses its trailing zeros
// down to the division, since "45200000" is the group "452".
function cpvPrefix(s: string) {
  const d = (s.match(/^\s*(\d{1,8})/) || ['', ''])[1];
  return d.length === 8 ? d.replace(/0+$/, '').padEnd(2, '0') : d;
}
const SIGLAB: Record<string, string> = { bez: 'Bez javnog poziva', rok: 'Rok za ponude', rep: 'Ponavljanje istog predmeta', prag: 'Tik ispod praga', praz: 'Rok preko praznika', zzp: 'Zahtev za zaštitu prava', obu: 'Obustavljen, poništen, odustanak', izm: 'Izmena ugovora', dom: 'Dominantan dobavljač', izp: 'Izuzeće ispod praga, vrednost iznad', del: 'Deljenje kroz izuzeća', izu: 'Bez postupka, po izuzeću', rea: 'Realizovano više od ugovorenog' };
const SIGINFO: [string, string, string, string][] = [
  ['Bez javnog poziva', 'Vrsta postupka je pregovarački bez objavljivanja javnog poziva.', 'Nema otvorene konkurencije; naručilac poziva koga želi.', 'čl. 61 ZJN'],
  ['Rok ispod minimuma / kratak rok', 'Dani od objave do roka za ponude u otvorenom postupku, prema vrednosti i vrsti predmeta.', 'Kratak rok odgovara onome ko je unapred znao za nabavku.', 'čl. 52 ZJN'],
  ['Ponavljanje istog predmeta', 'Tri ili više postupaka istog naručioca sa istim CPV kodom (prvih 5 cifara) u 90 dana.', 'Moguće deljenje nabavke da bi se izbegli stroži postupci.', 'ZJN, zabrana deljenja nabavke'],
  ['Tik ispod praga', 'Procenjena vrednost do 5% ispod granice koja menja minimalni rok.', 'Vrednost je možda prilagođena pragu.', 'čl. 52 ZJN'],
  ['Rok preko praznika', 'Rok za ponude obuhvata period od 30. decembra do 8. januara.', 'Manje ponuđača stigne da pripremi ponudu.', 'dobra praksa'],
  ['Zahtev za zaštitu prava', 'Postupak je suspendovan ili postoji podnet zahtev.', 'Neko od ponuđača smatra da su prekršena pravila.', 'čl. 211–214 ZJN'],
  ['Obustavljen, poništen, odustanak', 'Status postupka.', 'Ponavljana neuspela nadmetanja otvaraju put pregovaranju.', 'čl. 147, čl. 61 st. 8 ZJN'],
  ['Izmena ugovora', 'Vrednost sa izmenama veća od ugovorene (Registar ugovora ili izvoz tabele Ugovori).', 'Veliki aneksi povećavaju posao bez nadmetanja.', 'čl. 156–160 ZJN'],
  ['Dominantan dobavljač', 'Jedan dobavljač ima tri ili više ugovora i bar pola vrednosti kod istog naručioca.', 'Može ukazivati na slabu konkurenciju.', 'analitički pokazatelj'],
  ['Izuzeće ispod praga, vrednost iznad', 'Ugovor bez postupka po osnovu za nabavke ispod praga, a vrednost nije ispod praga (1 mil. din za dobra i usluge, 3 mil. za radove, 15 mil. za društvene usluge).', 'Za veće nabavke postupak je obavezan.', 'čl. 27 ZJN'],
  ['Deljenje kroz izuzeća', 'Tri ili više ugovora istog naručioca bez postupka, ispod praga, sa istim CPV kodom (prvih 5 cifara) u 90 dana, zajedno iznad praga.', 'Deljenjem nabavke na male delove izbegava se postupak.', 'ZJN, zabrana deljenja nabavke'],
  ['Bez postupka, po izuzeću', 'Ugovor iznad praga zaključen po nekom drugom osnovu za izuzeće.', 'Izuzeća važe samo za tačno navedene slučajeve.', 'čl. 11–21 ZJN'],
  ['Realizovano više od ugovorenog', 'Realizovano u Registru ugovora veće od ugovorene vrednosti sa PDV-om.', 'Plaćanje preko ugovorenog traži izmenu ugovora; može biti i greška u unosu.', 'čl. 156–160 ZJN'],
];
const EU_GS = 25897730, EU_W = 648966653;

/* ---------- parsing ---------- */
const isNull = (v: unknown) => v == null || v === '' || v === 'null' || v === 'undefined';
function num(v: unknown): number | null {
  if (isNull(v)) return null;
  if (typeof v === 'number') return v;
  let s = String(v).replace(/\s|din\.?|rsd|дин\.?/gi, '');
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}([.,]\d{3})+$/.test(s)) s = s.replace(/[.,]/g, '');
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}
function date(v: unknown): Date | null {
  if (isNull(v)) return null;
  const s = String(v).trim();
  const m = s.match(/^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})\.?(?:\s+(\d{1,2}):(\d{2}))?/);
  if (m) return new Date(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0));
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}
function ptId(v: unknown): number | null {
  if (isNull(v)) return null;
  if (typeof v === 'number' || /^\d+$/.test(String(v))) return +v!;
  const s = norm(v);
  const hit = ([['bez objavljivanja', 6], ['sa objavljivanjem', 7], ['otvoreni postupak', 1], ['restriktivni postupak', 2], ['sa pregovaranjem', 3], ['konkurentni dijalog', 4], ['izuzet', 11], ['mikro', 29]] as const).find(([k]) => s.includes(k));
  return hit ? hit[1] : null;
}
function stId(v: unknown): number | null {
  if (isNull(v)) return null;
  if (typeof v === 'number' || /^\d+$/.test(String(v))) return +v!;
  const s = norm(v);
  const hit = ([['priprem', 1], ['objavljen', 2], ['otvorene', 3], ['suspend', 4], ['obustav', 5], ['zavrsen', 6], ['poslati', 7], ['ponist', 8], ['odustan', 9]] as const).find(([k]) => s.includes(k));
  return hit ? hit[1] : null;
}
function ctId(v: unknown): Row['ct'] {
  if (isNull(v)) return null;
  if (+v! === 1) return 'W';
  if (+v! === 2) return 'G';
  if (+v! === 3) return 'S';
  const s = norm(v);
  return s.includes('radov') ? 'W' : s.includes('dobr') ? 'G' : s.includes('uslug') ? 'S' : null;
}
function seat(b: string) {
  const parts = b.split(/,\s*(?:ПИБ|PIB)\s*:/i)[0].split(',').map((x) => x.trim()).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1] : '';
}
function shortB(b: string) {
  let s = b;
  const pib = /,\s*(?:ПИБ|PIB)/i.test(s);
  s = s.split(/,\s*(?:ПИБ|PIB)/i)[0];
  if (pib) {
    const p = s.split(/\s*,\s*/);
    while (p.length > 1 && p[p.length - 1].split(/\s+/).length <= 3 && !/["„“”]/.test(p[p.length - 1])) p.pop();
    s = p.join(', ');
  }
  return lat(s).trim().slice(0, 90);
}
function followTerm(b: string) {
  const s = shortB(b);
  const q = s.match(/["„“]([^"„“”]{3,})["“”]/);
  return (q ? q[1] : s).trim();
}

function normalize(raw: Raw[], empty: 'p' | 'c' = 'p'): { kind: 'p' | 'c'; rows: Row[] } {
  if (!raw.length) return { kind: empty, rows: [] };
  // Keys from every row: the collector leaves empty fields out, so a rare one
  // (an exemption's legal base) may be missing from the first rows.
  const keys = new Set<string>();
  for (const r of raw) for (const k in r) keys.add(k);
  const keymap: Record<string, string> = {};
  keys.forEach((k) => { const n = nkey(k); if (!(n in keymap)) keymap[n] = k; });
  const has = (k: string) => AL[k].some((a) => a in keymap);
  if (!has('buyer') || !has('name')) throw new Error('Ne prepoznajem kolone. Izvezi tabelu „Postupci“ ili „Ugovori“ sa Portala.');
  const kind = has('supplier') || has('final') ? 'c' : 'p';
  // In the contract register `Id` is the contract's own id; the procedure is `TenderId` (0 for exemptions).
  const reg = 'contractcaid' in keymap;
  const pick = (r: Raw, k: string): unknown => {
    for (const a of AL[k]) if (a in keymap && !isNull(r[keymap[a]])) return r[keymap[a]];
    return null;
  };
  const rows = raw.map((r): Row => {
    const buyer = String(pick(r, 'buyer') ?? '').trim();
    return {
      id: reg ? num(pick(r, 'tid')) || null : num(pick(r, 'id')), ca: num(pick(r, 'ca')), buyer, name: String(pick(r, 'name') ?? '').trim(),
      ref: String(pick(r, 'ref') ?? ''), cpv: String(pick(r, 'cpv') ?? ''), value: num(pick(r, 'value')),
      ct: ctId(pick(r, 'ct')), pt: ptId(pick(r, 'pt')), ptxt: String(pick(r, 'ptx') ?? ''), pub: date(pick(r, 'pub')),
      nuts: String(pick(r, 'nuts') ?? ''), deadline: date(pick(r, 'deadline')), st: stId(pick(r, 'st')),
      complaint: String(pick(r, 'complaint')) === 'true', legal: String(pick(r, 'legal') ?? ''), place: reg ? '' : seat(buyer),
      lot: String(pick(r, 'lot') ?? ''), no: String(pick(r, 'no') ?? ''), cdate: date(pick(r, 'cdate')),
      pib: String(pick(r, 'pib') ?? ''), supplier: String(pick(r, 'supplier') ?? ''), final: num(pick(r, 'final')),
      cst: num(pick(r, 'cst')), paid: num(pick(r, 'paid')), vat: num(pick(r, 'vat')), cur: num(pick(r, 'cur')), exb: num(pick(r, 'exb')),
      fa: String(pick(r, 'fa') ?? ''), capib: String(pick(r, 'capib') ?? ''), terr: false,
      sig: [], lvl: 0, mine: true, fresh: false,
    };
  });
  return { kind, rows };
}

// A monthly contracts file back to rows with the portal's field names (undoes pack in sakupljac/sakupi.mjs).
function unpack(doc: PackedDoc): Raw[] {
  const list = Array.isArray(doc.rows) ? doc.rows : [];
  if (!Array.isArray(doc.cols)) return list as Raw[];
  const cols = doc.cols, nar = doc.narucioci || {}, dob = doc.dobavljaci || {};
  return list.map((a) => {
    const r: Raw = {};
    (a as unknown[]).forEach((v, i) => { if (v != null) r[cols[i]] = v; });
    const b = nar[String(r.ContractCAId)];
    if (b?.[0] != null) r.CAName = b[0];
    if (b?.[1] != null) r.CAIdentificationNumber = b[1];
    const pib = String(r.ContractorIdentificationNumber ?? '');
    if (r.ContractorName == null && pib && dob[pib]) r.ContractorName = dob[pib];
    return r;
  });
}
function parseXML(t: string): Raw[] {
  return [...t.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
    const o: Raw = {};
    for (const f of m[1].matchAll(/<(\w+)>([\s\S]*?)<\/\1>/g)) o[f[1]] = f[2].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    return o;
  });
}

/* ---------- signals ---------- */
function minRok(r: Row): { floor: number; std?: number; why: string } {
  const v = r.value, W = r.ct === 'W';
  if (v == null) return { floor: 10, why: 'procenjena vrednost nije objavljena, pa je uzet najblaži minimum' };
  if (!r.ct) return v < 3e7 ? { floor: 10, why: 'vrsta predmeta nije poznata, pa je uzet najblaži minimum' } : { floor: 15, std: 20, why: 'vrsta predmeta nije poznata; najblaži redovni minimum je 25 dana, 20 uz elektronsko podnošenje' };
  if (W && v < 3e7) return { floor: 15, why: 'radovi ispod 30 mil. din' };
  if (!W && v < 1e7) return { floor: 10, why: 'dobra ili usluge ispod 10 mil. din' };
  return (W ? v >= EU_W : v >= EU_GS)
    ? { floor: 15, std: 30, why: 'iznad evropskog praga: 35 dana, 30 uz elektronsko podnošenje' }
    : { floor: 15, std: 20, why: 'ispod evropskog praga: 25 dana, 20 uz elektronsko podnošenje' };
}
function sigP(r: Row): Sig[] {
  const s: Sig[] = [];
  if (r.pt === 6) s.push({ k: 'bez', l: 3, t: 'Bez javnog poziva', d: 'Pregovarački postupak bez objavljivanja javnog poziva dozvoljen je samo u slučajevima iz čl. 61 ZJN (npr. samo jedan mogući dobavljač, krajnja hitnost).' + (r.legal ? ` Navedeni osnov: ${lat(r.legal)}.` : ' Osnov nije naveden u podacima.') });
  if (r.pt === 1 && r.pub && r.deadline) {
    const days = Math.round((day0(r.deadline).getTime() - day0(r.pub).getTime()) / DAY), m = minRok(r);
    if (days < m.floor - 1) s.push({ k: 'rok', l: 3, t: `Rok ${days} d, ispod minimuma`, d: `Od objave do roka za ponude prošlo je ${days} dana. Za ovu nabavku (${m.why}) zakon ne dozvoljava manje od ${m.floor} dana ni uz hitnost (čl. 52 ZJN). Proveri da li je rok produžen izmenom.` });
    else if (m.std && days < m.std - 1) s.push({ k: 'rok', l: 2, t: `Kratak rok: ${days} d`, d: `Redovan minimum je ${m.std} dana (${m.why}). Kraći rok, do 15 dana, dozvoljen je samo uz obrazloženu hitnost (čl. 52 ZJN).` });
  }
  if (r.pub && r.deadline) {
    const pub = r.pub, dl = r.deadline;
    if ([...new Set([pub.getFullYear() + 1, dl.getFullYear()])].some((Y) => pub <= new Date(Y, 0, 8, 23, 59) && dl >= new Date(Y - 1, 11, 30)))
      s.push({ k: 'praz', l: 1, t: 'Rok preko praznika', d: 'Rok za ponude obuhvata novogodišnje i božićne praznike, kada se teže priprema ponuda.' });
  }
  if (r.complaint || r.st === 4) s.push({ k: 'zzp', l: 1, t: 'Zahtev za zaštitu prava', d: 'Postupak je osporen. Ishod prati u odlukama Republičke komisije na Portalu.' });
  if (r.st === 5 || r.st === 8 || r.st === 9) s.push({ k: 'obu', l: 1, t: ST[r.st], d: 'Postupak nije doveo do ugovora. Ponavljana obustavljanja istog predmeta mogu da opravdaju pregovarački postupak (čl. 61 st. 8 ZJN).' });
  if (r.value != null) {
    const v = r.value;
    const T = r.ct === 'W' ? [3e7, EU_W] : [1e7, EU_GS];
    const t = T.find((x) => v >= x * 0.95 && v < x);
    if (t) s.push({ k: 'prag', l: 1, t: 'Tik ispod praga', d: `Procenjena vrednost je manje od 5% ispod granice od ${din(t)}, iznad koje važe duži rokovi. Može biti slučajno, ali vredi proveriti kako je vrednost procenjena.` });
  }
  return s;
}
function groupSignals(rows: Row[]) {
  const g: Record<string, Row[]> = {};
  rows.forEach((r) => {
    const c = (r.cpv.match(/\d{5}/) || [])[0];
    if (!c || !r.pub) return;
    (g[`${r.ca ?? norm(r.buyer)}|${c}`] ||= []).push(r);
  });
  Object.values(g).forEach((list) => {
    if (list.length < 3) return;
    list.sort((a, b) => a.pub!.getTime() - b.pub!.getTime());
    for (let i = 0; i < list.length; i++) {
      let j = i;
      while (j + 1 < list.length && list[j + 1].pub!.getTime() - list[i].pub!.getTime() <= 90 * DAY) j++;
      if (j - i + 1 < 3) continue;
      const n = j - i + 1, c = list[i].cpv.slice(0, 8);
      for (let x = i; x <= j; x++) if (!list[x].sig.some((s) => s.k === 'rep')) list[x].sig.push({ k: 'rep', l: 2, t: `Ponavljanje: ${n}× isti predmet`, d: `Isti naručilac je za 90 dana pokrenuo ${n} postupaka sa CPV ${c}. Zakon zabranjuje deljenje nabavke radi izbegavanja primene zakona ili pravila za veće vrednosti; proveri da li su nabavke mogle biti jedna.` });
    }
  });
}
function sigC(rows: Row[]) {
  const byBuyer: Record<string, Row[]> = {};
  rows.forEach((r) => {
    r.sig = [];
    (byBuyer[norm(r.buyer)] ||= []).push(r);
    if (r.value && r.final && r.final > r.value * 1.0001) {
      const p = (r.final - r.value) / r.value;
      r.sig.push({ k: 'izm', l: p > 0.15 ? 3 : p > 0.1 ? 2 : 1, t: `Izmena ugovora +${pct(p)}`, d: `Vrednost je povećana sa ${money(r.value, r)} na ${money(r.final, r)}. Bez novog postupka izmena obima je dozvoljena do 10% (dobra i usluge) odnosno 15% (radovi) i ispod 15 / 50 mil. din (čl. 160 ZJN); dodatne isporuke i nepredviđene okolnosti do 50% uz posebne uslove (čl. 157–158).` });
    }
    // Buyers often enter the paid amount with VAT, so only more than the value with VAT counts.
    const cap = r.vat || r.final || r.value;
    if (r.paid && cap && r.paid > cap * 1.0001) {
      const p = (r.paid - cap) / cap;
      r.sig.push({ k: 'rea', l: p > 0.1 ? 2 : 1, t: `Realizovano +${pct(p)}`, d: `Prema Registru ugovora realizovano je ${money(r.paid, r)}, a ugovorena vrednost${r.vat ? ' sa PDV-om' : ''} je ${money(cap, r)}. Plaćanje preko ugovorenog traži izmenu ugovora (čl. 156–160 ZJN). Proveri da li je izmena objavljena ili je iznos pogrešno unet.` });
    }
    if (isExempt(r) && rsd(r)) {
      const v = r.final || r.value || 0, b = r.exb != null ? BELOW[r.exb] : undefined;
      if (b) {
        const lim = r.ct === 'W' ? b[1] : b[0];
        // Čl. 27 tač. 3: 15 mil. for public and 20 mil. for sectoral buyers, and the data does not say which.
        if (v >= lim) r.sig.push({ k: 'izp', l: r.exb === 162 && v < 2e7 ? 2 : 3, t: 'Izuzeće ispod praga, vrednost iznad', d: `Ugovor je zaključen bez postupka, po osnovu za nabavke ispod praga (${b[2]}), a njegova vrednost je ${din(v)}, što nije ispod praga od ${din(lim)}${r.exb === 162 ? ' (20 mil. din za sektorske naručioce)' : ''}. Prag važi za procenjenu vrednost bez PDV-a, pa proveri kako je procenjena i da li je ugovor menjan.` });
      } else if (v >= (r.ct === 'W' ? 3e6 : 1e6)) {
        r.sig.push({ k: 'izu', l: 1, t: 'Bez postupka, po izuzeću', d: `Ugovor od ${din(v)} zaključen je bez postupka javne nabavke${r.exb != null ? '' : ' (nabavka izuzeta od ZJN)'}. Izuzeća iz čl. 11–21 ZJN važe samo za tačno navedene slučajeve; proveri da li osnov odgovara predmetu.` });
      }
    }
  });
  Object.values(byBuyer).forEach((list) => {
    const tot = list.reduce((a, r) => a + cval(r), 0);
    if (!tot || list.length < 4) return;
    const bySup: Record<string, Row[]> = {};
    list.forEach((r) => { (bySup[norm(r.supplier)] ||= []).push(r); });
    Object.values(bySup).forEach((sl) => {
      const v = sl.reduce((a, r) => a + cval(r), 0), share = Math.round((v / tot) * 100);
      if (sl.length >= 3 && v / tot >= 0.5) sl.forEach((r) => r.sig.push({ k: 'dom', l: 2, t: `Dominantan dobavljač ${share}%`, d: `${lat(r.supplier)} ima ${sl.length} ugovora i ${share}% ukupne vrednosti ugovora ovog naručioca u ovim podacima.` }));
    });
  });
  splitSignals(rows);
}
// Below-threshold exemptions of one buyer for the same kind of purchase that add up past the
// threshold within 90 days. The law counts the whole year, so 90 days is the lenient measure.
function splitSignals(rows: Row[]) {
  const g: Record<string, Row[]> = {};
  rows.forEach((r) => {
    const c = (r.cpv.match(/\d{5}/) || [])[0];
    if (r.exb !== 142 || !rsd(r) || !r.cdate || !c) return;
    (g[`${r.ca ?? norm(r.buyer)}|${c}|${r.ct === 'W' ? 'W' : ''}`] ||= []).push(r);
  });
  Object.values(g).forEach((list) => {
    if (list.length < 3) return;
    list.sort((a, b) => a.cdate!.getTime() - b.cdate!.getTime());
    const lim = list[0].ct === 'W' ? 3e6 : 1e6;
    for (let i = 0; i < list.length; i++) {
      let j = i, sum = cval(list[i]);
      while (j + 1 < list.length && list[j + 1].cdate!.getTime() - list[i].cdate!.getTime() <= 90 * DAY) sum += cval(list[++j]);
      const n = j - i + 1;
      if (n < 3 || sum < lim) continue;
      const c = list[i].cpv.slice(0, 8);
      for (let x = i; x <= j; x++) if (!list[x].sig.some((s) => s.k === 'del')) list[x].sig.push({ k: 'del', l: 2, t: `Deljenje: ${n} ugovora bez postupka`, d: `Isti naručilac je za 90 dana zaključio ${n} ugovora bez postupka, po izuzeću ispod praga, sa CPV ${c}, ukupno ${din(sum)}. To je iznad praga od ${din(lim)} do kog se zakon ne primenjuje. Prag se računa za sve nabavke iste vrste u godini, a zakon zabranjuje deljenje nabavke radi izbegavanja njegove primene; proveri da li su ugovori mogli biti jedna nabavka.` });
    }
  });
}

/* ---------- state ---------- */
let CONFIG_DATA: PotokConfigData = {};
let CONFIG_REV = 0;
let CAN_MANAGE = false;
// Only members may read the app's config, so guests and non-members fall back
// to the source built into index.html (`data-izvor`).
const DEFAULT_URL = ($('#pl').dataset.izvor || '').trim();
let CONFIG_URL = ''; // the source saved in the config, '' when unset or unreadable
let CONFIG_ERR = '';
let SOURCE_URL = ''; // the source in use: CONFIG_URL || DEFAULT_URL
let SOURCE: Dataset | null = null; // procedures from the collector
let CONTRACTS: Dataset | null = null; // contracts from the collector, the chosen months, loaded when first shown
let CONTRACTS_ERR = '';
let contractsLoading: Promise<void> | null = null;
// The territory's contracts index; `rows` only in the single file of the collector's earlier version.
let CINDEX: { meta: Meta; rows?: Raw[] } | null = null;
const MONTH_CACHE = new Map<string, { rows: Raw[]; osnovi: Record<string, string> }>();
let CONTRACTS_N = 0; // months in CONTRACTS
let FILE: Dataset | null = null; // a file the viewer dropped in
let KIND: 'p' | 'c' = 'p'; // which of the collector's datasets the overview shows
let VIEW: Row[] = [];
let SHOW = 100;
let SEL: Row | null = null;
let UP: Row[] = [];
let SETUP_OPEN = false;
// `cpv`: the raw CPV field, a code prefix when it starts with digits, otherwise text in the CPV label.
type Filters = { q: string; sig: string; st: string; mine: boolean; cpv: string };
// Procedures and contracts keep their own filters; the deadlines always use the procedures' ones.
const FP: Filters = { q: '', sig: 'any', st: '', mine: P.onlyFollowed, cpv: '' };
const FC: Filters = { q: '', sig: 'any', st: '', mine: P.onlyFollowed, cpv: '' };
let F = FP;
const current = () => FILE || (KIND === 'c' ? CONTRACTS : SOURCE);
const places = () => SOURCE?.meta.mesta || [];

// The collector's rows are the territory already; only an imported file needs this check.
function inTerritory(r: Row) {
  const pl = places();
  const p = norm(r.place), b = norm(r.buyer);
  return (!!p && pl.some((x) => norm(x) === p)) || (!p && pl.some((x) => b.includes(norm(x))));
}
const followed = (r: Row) => { const b = norm(r.buyer); return P.buyers.some((x) => b.includes(norm(x))); };
// Whether the "only followed" checkbox has anything to narrow.
const canNarrow = (d: Dataset) => P.buyers.length > 0 || (d.fromFile && places().length > 0);

// The period picks months of the collector's data: procedures by publication,
// contracts by the month they were last published or changed. Not for an
// imported file or the earlier single contracts file.
const periodOn = (d: Dataset | null) => !!d && !d.fromFile && (d.kind === 'p' || (!!CINDEX && !CINDEX.rows));
const periodFor = (kind: 'p' | 'c') => Math.min(Math.max(P.meseci || 3, 1), monthsAvail(kind === 'c' ? CINDEX?.meta.od : SOURCE?.meta.od));
// Where the shown data starts: the period's first day, or later if the history starts later.
function shownFrom(d: Dataset) {
  const od = d.meta.od ? day0(new Date(d.meta.od)) : null;
  if (!periodOn(d)) return od;
  const p = monthStart(periodFor(d.kind) - 1);
  return od && od > p ? od : p;
}

// "New since the last visit" compares with the visit before this one, even
// when the contracts are prepared again for other months.
const SEEN0: Record<string, string | undefined> = {};
function prepare(kind: 'p' | 'c', rows: Row[], seenKey: string) {
  if (kind === 'p') { rows.forEach((r) => { r.sig = sigP(r); }); groupSignals(rows); } else sigC(rows);
  if (!(seenKey in SEEN0)) SEEN0[seenKey] = P.seen[seenKey];
  const seen = SEEN0[seenKey] ? new Date(SEEN0[seenKey]!) : null;
  rows.forEach((r) => {
    r.sig.sort((a, b) => b.l - a.l);
    r.lvl = r.sig.reduce((m, s) => Math.max(m, s.l), 0);
    r.mine = followed(r);
    r.fresh = !!seen && !!r.pub && r.pub > seen;
  });
}

/* ---------- config and source ---------- */
type PlConf = { url?: string };
async function loadConfig() {
  SOURCE_URL = DEFAULT_URL;
  try {
    const reply = await window.potok.getConfig();
    if (!reply.ok) return reply.error === 'not_a_member' && DEFAULT_URL ? '' : reply.message ?? reply.error;
    CONFIG_DATA = reply.config?.data ?? {};
    CONFIG_REV = reply.config?.revision ?? 0;
    CAN_MANAGE = reply.manage;
    CONFIG_URL = ((CONFIG_DATA.podLupom as PlConf | undefined)?.url || '').trim();
    SOURCE_URL = CONFIG_URL || DEFAULT_URL;
    return '';
  } catch (err) {
    return String(err);
  }
}

async function saveSource(url: string) {
  const attempt = () => window.potok.saveConfig({ ...CONFIG_DATA, podLupom: { url } }, { revision: CONFIG_REV });
  let reply = await attempt();
  if (!reply.ok && reply.error === 'conflict') { await loadConfig(); reply = await attempt(); }
  if (!reply.ok) { toast(reply.message ?? `Čuvanje nije uspelo (${reply.error})`); return false; }
  CONFIG_DATA = reply.config.data;
  CONFIG_REV = reply.config.revision;
  CONFIG_URL = SOURCE_URL = url;
  return true;
}

async function fetchJson(url: string): Promise<unknown> {
  const stamp = new Date().toISOString().slice(0, 13); // refresh at most hourly
  const res = await fetch(url + (url.includes('?') ? '&' : '?') + 'v=' + stamp, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`Adresa je vratila ${res.status}`);
  return res.json();
}

async function loadSource() {
  CONTRACTS = null;
  CONTRACTS_ERR = '';
  contractsLoading = null;
  CINDEX = null;
  CONTRACTS_N = 0;
  MONTH_CACHE.clear();
  if (!SOURCE_URL) { SOURCE = null; return; }
  try {
    const doc = await fetchJson(SOURCE_URL) as { meta?: Meta; rows?: Raw[] };
    if (!doc || !Array.isArray(doc.rows)) throw new Error('Na adresi nema podataka sakupljača.');
    const meta = doc.meta || {};
    const { kind, rows } = normalize(doc.rows);
    SOURCE = { kind, rows, meta, label: meta.naziv || 'Podaci', fromFile: false };
    const key = meta.slug || SOURCE_URL;
    prepare(kind, rows, key);
    // What was new on this visit stays marked until the next one.
    P.seen[key] = new Date().toISOString();
    savePrefs();
  } catch (err) {
    SOURCE = null;
    $('#pl-ares').innerHTML = `<div class="pl-banner err">Podaci nisu učitani sa ${esc(SOURCE_URL)}: ${esc((err as Error).message || err)}</div>`;
  }
}

// The contracts file sits next to the procedures file, which names it in its meta.
function contractsUrl() {
  const f = SOURCE?.meta.ugovori;
  if (!f) return '';
  try { return new URL(f, SOURCE_URL).href; } catch { return ''; }
}

function loadContracts() {
  const url = contractsUrl();
  if (!url) return Promise.resolve();
  if (contractsLoading) return contractsLoading;
  CONTRACTS_ERR = '';
  contractsLoading = (async () => {
    try {
      if (!CINDEX) {
        const doc = await fetchJson(url) as { meta?: Meta; rows?: Raw[] };
        if (!doc || (!doc.meta && !Array.isArray(doc.rows))) throw new Error('Na adresi nema podataka o ugovorima.');
        if (url !== contractsUrl()) return; // the source changed meanwhile
        CINDEX = { meta: doc.meta || {}, rows: Array.isArray(doc.rows) ? doc.rows : undefined };
      }
      const meta = CINDEX.meta;
      let raw: Raw[], osnovi = meta.osnovi || {}, n = 0;
      if (CINDEX.rows) raw = CINDEX.rows;
      else {
        // The chosen months that have contracts; each month is fetched once.
        n = periodFor('c');
        const want = new Set(Array.from({ length: n }, (_, i) => monthKey(monthStart(i))));
        const files = (meta.meseci || []).filter((m) => want.has(m.mesec));
        await Promise.all(files.filter((m) => !MONTH_CACHE.has(m.mesec)).map(async (m) => {
          const doc = await fetchJson(new URL(m.file, url).href) as PackedDoc;
          MONTH_CACHE.set(m.mesec, { rows: unpack(doc), osnovi: doc.meta?.osnovi || {} });
        }));
        if (url !== contractsUrl()) return;
        raw = files.flatMap((m) => MONTH_CACHE.get(m.mesec)!.rows);
        osnovi = Object.assign({}, osnovi, ...files.map((m) => MONTH_CACHE.get(m.mesec)!.osnovi));
      }
      const { rows } = normalize(raw, 'c');
      rows.forEach((r) => { r.terr = true; });
      const key = `${meta.slug || url}#ugovori`;
      prepare('c', rows, key);
      CONTRACTS = { kind: 'c', rows, meta: { ...meta, osnovi }, label: meta.naziv || 'Ugovori', fromFile: false };
      CONTRACTS_N = n;
      P.seen[key] = new Date().toISOString();
      savePrefs();
    } catch (err) {
      if (url !== contractsUrl()) return;
      const msg = String((err as Error).message || err);
      CONTRACTS_ERR = /\b404\b/.test(msg) ? 'Ugovori za ovu teritoriju još nisu preuzeti.' : `Ugovori nisu učitani: ${msg}`;
      contractsLoading = null; // the next visit to the contracts tries again
    }
  })();
  return contractsLoading;
}

function renderMeta() {
  const d = current();
  const own = d && !d.fromFile ? d : null;
  const m = (own || SOURCE)?.meta;
  const what = own?.kind === 'c' ? 'ugovori objavljeni ili izmenjeni od' : 'postupci objavljeni od';
  const from = own ? shownFrom(own) : m?.od ? new Date(m.od) : null;
  $('#pl-meta').textContent = d?.fromFile
    ? `Uvezen fajl: ${d.label} · ${nf.format(d.rows.length)} redova`
    : m ? `${m.naziv || ''} · ${what} ${dd(from)} · preuzeto ${m.preuzeto ? dt(new Date(m.preuzeto)) : '—'}`
      : SOURCE_URL ? 'Izvor podataka nije dostupan' : 'Izvor podataka nije podešen';
}

function renderSetup() {
  const box = $('#pl-setup');
  if (SOURCE_URL && !SETUP_OPEN) {
    const differs = CONFIG_URL && CONFIG_URL !== DEFAULT_URL;
    box.innerHTML = CAN_MANAGE ? `<div class="pl-row" style="margin:0 0 10px;justify-content:flex-end;align-items:center">${differs ? `<span class="pl-hint" style="flex:1">Gosti i nečlanovi grupe ne vide ovo podešavanje, pa za njih važi adresa ugrađena u aplikaciju: ${DEFAULT_URL ? `<code>${esc(DEFAULT_URL)}</code>` : 'nema je'}. Menja se u <code>data-izvor</code> u index.html i novim build-om.</span>` : ''}<button class="pl-ghost" type="button" id="pl-change">Promeni izvor podataka</button></div>` : '';
    return;
  }
  if (!CAN_MANAGE) {
    box.innerHTML = SOURCE_URL || CONFIG_ERR ? '' : '<div class="pl-empty">Urednik grupe još nije podesio izvor podataka.</div>';
    return;
  }
  box.innerHTML = `<div class="pl-setup">
    <h3>Izvor podataka</h3>
    <p class="pl-hint">Adresa GitHub Pages sajta na kome sakupljač objavljuje podatke, na primer <code>https://ime.github.io/pod-lupom/</code>, ili direktna adresa jednog <code>data/*.json</code> fajla. Podešavanje važi za sve članove grupe.</p>
    <label class="pl-f">Adresa<input type="url" id="pl-base" value="${esc(SOURCE_URL.replace(/data\/[^/]+\.json$/, ''))}" placeholder="https://…github.io/pod-lupom/"></label>
    <div class="pl-row" style="margin:0"><button class="pl-btn" type="button" id="pl-list">Učitaj teritorije</button>${SOURCE_URL ? '<button class="pl-ghost" type="button" id="pl-cancel">Otkaži</button>' : ''}</div>
    <div id="pl-terr"></div>
  </div>`;
}

async function listTerritories() {
  const base = $<HTMLInputElement>('#pl-base').value.trim();
  const out = $('#pl-terr');
  if (!/^https:\/\//.test(base) && !(import.meta.env.DEV && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(base))) { out.innerHTML = '<p class="pl-hint">Adresa mora da počinje sa https://</p>'; return; }
  if (/\.json(\?|$)/.test(base)) {
    out.innerHTML = `<div class="pl-row"><button class="pl-btn" type="button" data-use="${esc(base)}">Koristi ovaj fajl</button></div>`;
    return;
  }
  const root = base.replace(/\/?$/, '/');
  out.innerHTML = '<p class="pl-hint">Učitavam…</p>';
  try {
    const idx = await fetchJson(root + 'data/index.json') as { teritorije?: IndexEntry[] };
    const list = idx.teritorije || [];
    out.innerHTML = list.length
      ? `<div class="pl-row">${list.map((t) => `<button class="pl-ghost" type="button" data-use="${esc(root + t.file)}">${esc(t.naziv)} · ${esc(t.count)}${t.ugovori ? ` · ${esc(t.ugovori.count)} ugovora` : ''}${t.ok ? '' : ' (stari podaci)'}</button>`).join('')}</div>`
      : '<p class="pl-hint">Spisak je prazan.</p>';
  } catch (err) {
    out.innerHTML = `<p class="pl-hint">Spisak nije učitan: ${esc((err as Error).message || err)}</p>`;
  }
}

/* ---------- analysis view ---------- */
const stOf = (d: Dataset, r: Row) => (d.kind === 'p' ? r.st : r.cst);
// `period`: the procedures' months (the contracts are loaded for them already); not for the deadlines.
function filtered(d: Dataset, f: Filters = F, period = true) {
  const q = norm(f.q);
  const cp = cpvPrefix(f.cpv), ct = cp ? '' : norm(f.cpv);
  const from = period && d.kind === 'p' && periodOn(d) ? monthStart(periodFor('p') - 1) : null;
  return d.rows
    .filter((r) => (!from || !r.pub || r.pub >= from)
      && (!f.mine || !canNarrow(d) || r.mine || (d.fromFile && r.terr))
      && (!q || norm(`${r.name} ${r.buyer} ${r.supplier} ${r.cpv}`).includes(q))
      && (cp ? cpvCode(r).startsWith(cp) : !ct || norm(r.cpv).includes(ct))
      && (f.sig === 'any' || (f.sig === 'some' ? r.lvl > 0 : f.sig === 'hi' ? r.lvl === 3 : f.sig === 'new' ? r.fresh : f.sig === 'exe' ? isExempt(r) : r.sig.some((s) => s.k === f.sig)))
      && (!f.st || String(stOf(d, r)) === f.st))
    .sort((a, b) => Number(b.fresh) - Number(a.fresh) || b.lvl - a.lvl || ((b.pub || b.cdate)?.getTime() ?? 0) - ((a.pub || a.cdate)?.getTime() ?? 0));
}
function top(rows: Row[], key: (r: Row) => string, val: (r: Row) => number) {
  const m: Record<string, [number, number]> = {};
  rows.forEach((r) => { const k = key(r); if (!k) return; m[k] ||= [0, 0]; m[k][0] += val(r) || 0; m[k][1]++; });
  return Object.entries(m).map(([k, [v, c]]) => [k, v, c] as [string, number, number]).sort((a, b) => b[1] - a[1]).slice(0, 7);
}
function bars(list: [string, number, number][], fmt: (v: number, c: number) => string) {
  const max = Math.max(...list.map((x) => x[1]), 1);
  return `<div class="pl-bars">${list.map(([n, v, c]) => `<div class="pl-bar"><span>${esc(n)}</span><span>${esc(fmt(v, c))}</span><i style="width:${Math.max(2, (v / max) * 100).toFixed(1)}%"></i></div>`).join('') || '<p class="pl-hint">Nema podataka.</p>'}</div>`;
}
const cell = (label: string, html: string, cls = '') => `<td data-l="${esc(label)}"${cls ? ` class="${cls}"` : ''}>${html}</td>`;

// The frame of the overview: banner and filters, redrawn when the dataset changes.
function renderAnalysis() {
  if (KIND === 'c' && !contractsUrl()) KIND = 'p';
  const d = current();
  renderMeta();
  $('#pl-kind').hidden = !!FILE || !contractsUrl();
  $$<HTMLButtonElement>('#pl-kind button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.kind === KIND)));
  const m = d && !d.fromFile ? d.meta : null;
  $('#pl-banner').innerHTML = !d ? ''
    : d.fromFile ? `<div class="pl-banner"><span><b>${esc(d.label)}</b> · uvezen fajl, vidiš ga samo ti</span><button class="pl-ghost" type="button" id="pl-clr">Vrati podatke sakupljača</button></div>`
      : m?.zastarelo ? `<div class="pl-banner warn">Poslednje preuzimanje nije uspelo (${esc(m.greska || 'nepoznata greška')}), pa su prikazani podaci od ${esc(m.preuzeto ? dt(new Date(m.preuzeto)) : '—')}.</div>`
        : d.kind === 'c' && m?.popunjeno === false ? `<div class="pl-banner">Istorija ugovora se još popunjava: za sada su tu ugovori objavljeni ili izmenjeni od ${esc(m.od ? dd(new Date(m.od)) : 'prvog preuzimanja.')} Sakupljač svakog dana dodaje po mesec ili dva unazad.</div>` : '';
  $('#pl-flt').hidden = !d;
  if (!d) {
    if (KIND === 'c') {
      const n = CINDEX && !CINDEX.rows ? periodFor('c') : 0;
      $('#pl-ares').innerHTML = CONTRACTS_ERR ? `<div class="pl-banner err">${esc(CONTRACTS_ERR)}</div>` : `<div class="pl-empty">Učitavam ugovore${n ? ` za ${n} ${monthsWord(n)}` : ''}…</div>`;
    }
    else if (!SOURCE_URL) $('#pl-ares').innerHTML = CONFIG_ERR ? `<div class="pl-banner err">Podešavanje aplikacije nije učitano: ${esc(CONFIG_ERR)}</div>` : '';
    return;
  }
  F = d.kind === 'c' ? FC : FP;
  const present = new Set(d.rows.flatMap((r) => r.sig.map((s) => s.k)));
  const exempt = d.kind === 'c' && d.rows.some(isExempt);
  if (!['any', 'new', 'some', 'hi', ...(exempt ? ['exe'] : [])].includes(F.sig) && !present.has(F.sig)) F.sig = 'any';
  const sts = new Set(d.rows.map((r) => stOf(d, r)).filter((x) => x != null).map(String));
  if (!sts.has(F.st)) F.st = '';
  $('#fs').innerHTML = `<option value="any">Svi redovi</option><option value="new">Novo od prošle posete</option><option value="some">Bilo koji signal</option><option value="hi">Samo ozbiljni</option>${exempt ? '<option value="exe">Bez postupka (izuzeća)</option>' : ''}${Object.entries(SIGLAB).filter(([k]) => present.has(k)).map(([k, t]) => `<option value="${k}">${esc(t)}</option>`).join('')}`;
  $('#fst').innerHTML = `<option value="">Svi statusi</option>${Object.entries(d.kind === 'p' ? ST : CST).filter(([k]) => sts.has(k)).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}`;
  $('#fst-l').hidden = !sts.size;
  const per = periodOn(d);
  $('#fper-l').hidden = !per;
  if (per) {
    const avail = monthsAvail(d.kind === 'c' ? CINDEX?.meta.od : SOURCE?.meta.od);
    $('#fper').innerHTML = Array.from({ length: avail }, (_, i) => `<option value="${i + 1}">${esc(periodLabel(i + 1))}</option>`).join('');
    $<HTMLSelectElement>('#fper').value = String(periodFor(d.kind));
  }
  $<HTMLInputElement>('#fq').value = F.q;
  $<HTMLInputElement>('#fcpv').value = F.cpv;
  closeCpvList();
  $<HTMLSelectElement>('#fs').value = F.sig;
  $<HTMLSelectElement>('#fst').value = F.st;
  renderMineToggle(d);
  renderResults();
}

// Shown only when it narrows something: followed buyers, or the territory in an imported file.
function renderMineToggle(d: Dataset | null) {
  $('#fm-l').hidden = !d || !canNarrow(d);
  $('#fm-t').textContent = d?.fromFile ? 'Samo teritorija i naručioci koje pratim' : 'Samo naručioci koje pratim';
  $<HTMLInputElement>('#fm').checked = F.mine;
}

/* ---------- CPV field with suggestions ---------- */
// Counts over the rows that pass the other filters, so a suggestion says how many rows it leaves;
// labels from all the rows. Rebuilt when the dataset or those filters change, not per keystroke.
// `pre`: rows by every prefix of their code, the count the filter gives for that prefix.
// `lv`: the real levels. A code that is a level itself (45000000 is the division 45) adds only
// down to that level, so no "450" shows up for it.
type CpvIdx = { d: Dataset; key: string; codes: Map<string, number>; pre: Map<string, number>; lv: Set<string>; names: Map<string, string> };
// `code`: what the list shows, a level ("452") or a full code ("45232140"); `p`: the prefix it filters by.
type CpvOpt = { code: string; p: string; n: number; label: string; eg: string };
let CPV_IDX: CpvIdx | null = null;
let CPV_OPTS: CpvOpt[] = [];
let CPV_ACT = -1;
function cpvIndex(d: Dataset) {
  const key = JSON.stringify([F.q, F.sig, F.st, F.mine, P.buyers, d.kind === 'p' && periodOn(d) ? periodFor('p') : 0]);
  if (CPV_IDX?.d === d && CPV_IDX.key === key) return CPV_IDX;
  const codes = new Map<string, number>(), pre = new Map<string, number>(), lv = new Set<string>(), names = new Map<string, string>();
  for (const r of d.rows) {
    const c = cpvCode(r);
    if (c && !names.has(c)) names.set(c, r.cpv.replace(/^\s*\d{8}(-\d)?\s*-?\s*/, '').trim());
  }
  for (const r of filtered(d, { ...F, cpv: '' })) {
    const c = cpvCode(r);
    if (c) codes.set(c, (codes.get(c) || 0) + 1);
  }
  codes.forEach((n, c) => {
    for (let i = 1; i <= 8; i++) pre.set(c.slice(0, i), (pre.get(c.slice(0, i)) || 0) + n);
    const q = cpvPrefix(c);
    for (let i = 2; i <= q.length; i++) lv.add(c.slice(0, i));
  });
  return (CPV_IDX = { d, key, codes, pre, lv, names });
}
// A prefix's own name: the division's, or that of the code it stands for ("4523" is 45230000).
const cpvName = (x: CpvIdx, p: string) => (p.length === 2 ? CPV_DIV[p] : x.names.get(p.padEnd(8, '0'))) || '';
function cpvSuggest(d: Dataset, v: string): CpvOpt[] {
  const x = cpvIndex(d);
  const count = (p: string) => x.pre.get(p) || 0;
  const byCount = (a: [string, number], b: [string, number]) => b[1] - a[1];
  // The levels of `len` digits under p, most rows first.
  const level = (p: string, len: number) => [...x.lv].filter((k) => k.length === len && k.startsWith(p)).map((k) => [k, count(k)] as [string, number]).sort(byCount);
  // The full codes under p, by the rows each one filters (with the codes under it).
  const full = (p: string) => [...x.codes.keys()].filter((c) => c.startsWith(p)).map((c) => [c, count(cpvPrefix(c))] as [string, number]).sort(byCount);
  const out: CpvOpt[] = [];
  const add = (code: string) => {
    const p = cpvPrefix(code);
    if (out.some((o) => o.p === p)) return;
    const n = count(p);
    if (!n) return;
    const label = cpvName(x, p);
    // No row carries the code of this level, so the most common code under it is the example.
    let eg = '', most = 0;
    if (!label) x.codes.forEach((k, c) => { if (k > most && c.startsWith(p)) { most = k; eg = x.names.get(c) || ''; } });
    out.push({ code: code.length === 8 && p.length === 2 ? p : code, p, n, label, eg });
  };
  const p = cpvPrefix(v);
  if (!v.trim()) level('', 2).forEach(([k]) => add(k));
  else if (p) {
    if (p.length >= 2) add(p);
    if (p.length < 5) level(p, Math.max(p.length + 1, 2)).slice(0, p.length < 2 ? 10 : 6).forEach(([k]) => add(k));
    for (const [c] of full(p)) { if (out.length >= 12) break; add(c); }
  } else {
    const t = norm(v);
    Object.keys(CPV_DIV).filter((k) => norm(CPV_DIV[k]).includes(t)).map((k) => [k, count(k)] as [string, number]).sort(byCount).forEach(([k]) => add(k));
    full('').filter(([c]) => norm(x.names.get(c)).includes(t)).slice(0, 12).forEach(([c]) => add(c));
  }
  return out;
}
function renderCpvList() {
  const inp = $<HTMLInputElement>('#fcpv'), ul = $('#fcpv-list');
  const d = current();
  CPV_OPTS = d ? cpvSuggest(d, inp.value) : [];
  CPV_ACT = -1;
  ul.innerHTML = CPV_OPTS.map((o, i) => `<li role="option" id="fcpv-o${i}" data-i="${i}" aria-selected="false"><b>${esc(o.code)}${o.code.length < 8 ? '…' : ''}</b><span>${o.label ? esc(lat(o.label)) : o.eg ? `<i>npr. ${esc(lat(o.eg))}</i>` : ''}</span><em>${esc(nf.format(o.n))}</em></li>`).join('');
  ul.hidden = !CPV_OPTS.length;
  // The list is wider than the field; near the right edge it opens to the left.
  ul.style.left = ul.style.right = '';
  if (!ul.hidden && ul.getBoundingClientRect().right > document.documentElement.clientWidth - 8) { ul.style.left = 'auto'; ul.style.right = '0'; }
  inp.setAttribute('aria-expanded', String(!ul.hidden));
  inp.removeAttribute('aria-activedescendant');
}
function closeCpvList() {
  $('#fcpv-list').hidden = true;
  CPV_ACT = -1;
  $('#fcpv').setAttribute('aria-expanded', 'false');
  $('#fcpv').removeAttribute('aria-activedescendant');
}
function moveCpv(step: 1 | -1) {
  const n = CPV_OPTS.length;
  if (!n) return;
  CPV_ACT = CPV_ACT < 0 ? (step > 0 ? 0 : n - 1) : (CPV_ACT + step + n) % n;
  $$('#fcpv-list li').forEach((li, i) => li.setAttribute('aria-selected', String(i === CPV_ACT)));
  const li = $(`#fcpv-o${CPV_ACT}`);
  li.scrollIntoView({ block: 'nearest' });
  $('#fcpv').setAttribute('aria-activedescendant', li.id);
}
// The field keeps the name next to the code, so it says what it filters; cpvPrefix reads the code back.
const cpvValue = (p: string, label: string) => (label ? `${p} – ${lat(label)}` : p);
function pickCpv(i: number) {
  const o = CPV_OPTS[i];
  if (!o) return;
  $<HTMLInputElement>('#fcpv').value = F.cpv = cpvValue(o.code, o.label);
  closeCpvList();
  window.clearTimeout(searchTimer);
  refilter();
}

// Totals, the two breakdowns and the table, all over the rows that pass the filters.
function renderResults() {
  const box = $('#pl-ares');
  const d = current();
  if (!d) return;
  VIEW = filtered(d);
  const isP = d.kind === 'p';
  const hi = VIEW.filter((r) => r.lvl === 3).length, mid = VIEW.filter((r) => r.lvl === 2).length, fresh = VIEW.filter((r) => r.fresh).length;
  const now = Date.now(), soon = VIEW.filter((r) => r.deadline && r.deadline.getTime() >= now && r.deadline.getTime() - now < 14 * DAY).length;
  const sum = VIEW.reduce((a, r) => a + (isP ? r.value || 0 : cval(r)), 0);
  const m = d.meta;
  const hasPaid = !isP && d.rows.some((r) => r.paid != null), hasSt = !isP && d.rows.some((r) => r.cst != null);
  const exe = isP ? [] : VIEW.filter(isExempt);
  const head = isP
    ? '<th>Signali</th><th>Naručilac</th><th>Nabavka</th><th>Postupak</th><th class="n">Proc. vrednost</th><th>Objava</th><th>Rok</th><th>Status</th>'
    : `<th>Signali</th><th>Naručilac</th><th>Predmet</th><th>Dobavljač</th><th class="n">Ugovoreno</th><th class="n">Sa izmenama</th>${hasPaid ? '<th class="n">Realizovano</th>' : ''}<th>Zaključen</th>${hasSt ? '<th>Status</th>' : ''}`;
  const rowHtml = (r: Row, i: number) => {
    const dots = r.sig.length ? r.sig.map((s) => `<span class="pl-dot l${s.l}" title="${esc(s.t)}"></span>`).join('') : '<span class="pl-hint">—</span>';
    const tags = [r.fresh ? '<span class="pl-sg nov">novo</span>' : '', !isP && isExempt(r) ? '<span class="pl-sg out">bez postupka</span>' : '', ...r.sig.map((s) => `<span class="pl-sg l${s.l}">${esc(s.t)}</span>`)].join('');
    const common = cell('Signali', dots) + cell('Naručilac', esc(shortB(r.buyer))) + cell(isP ? 'Nabavka' : 'Predmet', esc(lat(r.name)) + (tags ? '<br>' + tags : ''));
    const rest = isP
      ? cell('Postupak', esc(PT[r.pt ?? 0] || lat(r.ptxt) || '—')) + cell('Proc. vrednost', esc(din(r.value)), 'n') + cell('Objava', esc(dd(r.pub)), 'd') + cell('Rok', esc(dt(r.deadline)), 'd') + cell('Status', esc(ST[r.st ?? 0] || '—'))
      : cell('Dobavljač', esc(lat(r.supplier))) + cell('Ugovoreno', esc(money(r.value, r)), 'n') + cell('Sa izmenama', esc(money(r.final, r)), 'n')
        + (hasPaid ? cell('Realizovano', esc(money(r.paid, r)), 'n') : '') + cell('Zaključen', esc(dd(r.cdate)), 'd') + (hasSt ? cell('Status', esc(CST[r.cst ?? 0] || '—')) : '');
    return `<tr data-i="${i}" tabindex="0">${common}${rest}</tr>`;
  };
  box.innerHTML = `
  <div class="pl-kpis">
    <div class="pl-kpi"><b>${nf.format(VIEW.length)}</b><span>${isP ? 'postupaka' : 'ugovora'}${VIEW.length < d.rows.length ? ` od ${nf.format(d.rows.length)}` : ''}</span></div>
    <div class="pl-kpi"><b>${big(sum)}</b><span>${isP ? 'procenjena vrednost (din)' : 'vrednost sa izmenama (din)'}</span></div>
    <div class="pl-kpi r"><b>${nf.format(hi)}</b><span>sa ozbiljnim signalom</span></div>
    <div class="pl-kpi o"><b>${nf.format(mid)}</b><span>sa signalom za proveru</span></div>
    ${isP ? `<div class="pl-kpi"><b>${nf.format(soon)}</b><span>rokova u narednih 14 dana</span></div>` : ''}
    ${exe.length ? `<div class="pl-kpi"><b>${nf.format(exe.length)}</b><span>bez postupka (izuzeća), ${big(exe.reduce((a, r) => a + cval(r), 0))} din</span></div>` : ''}
    ${fresh ? `<div class="pl-kpi"><b>${nf.format(fresh)}</b><span>novo od tvoje prošle posete</span></div>` : ''}
  </div>
  <div class="pl-two">
    <div><h3>Najveći naručioci</h3>${bars(top(VIEW, (r) => shortB(r.buyer), (r) => (isP ? r.value || 0 : cval(r))), (v, c) => `${big(v)} · ${c}`)}</div>
    <div><h3>${isP ? 'Vrste postupaka' : 'Najveći dobavljači'}</h3>${isP ? bars(top(VIEW, (r) => PT[r.pt ?? 0] || lat(r.ptxt) || 'Nepoznato', () => 1), (v) => `${v}`) : bars(top(VIEW, (r) => lat(r.supplier).slice(0, 60), cval), (v, c) => `${big(v)} · ${c}`)}</div>
  </div>
  <p class="pl-hint">${nf.format(VIEW.length)} prikazano${m.ukupnoNaPortalu != null ? ` · na Portalu u trenutku preuzimanja: ${nf.format(m.ukupnoNaPortalu)}` : ''}${m.narucilaca != null ? ` · ${nf.format(m.narucilaca)} naručilaca sa sedištem na teritoriji` : ''}</p>
  ${VIEW.length
    ? `<div class="pl-scroll"><table class="pl-table pl-stack"><thead><tr>${head}</tr></thead><tbody>${VIEW.slice(0, SHOW).map(rowHtml).join('')}</tbody></table></div>${VIEW.length > SHOW ? `<div class="pl-more"><button class="pl-ghost" type="button" id="pl-more">Prikaži još ${Math.min(100, VIEW.length - SHOW)}</button></div>` : ''}`
    : '<div class="pl-empty">Nijedan red ne odgovara filterima.</div>'}`;
}

function openDetail(r: Row) {
  SEL = r;
  const d = current()!;
  const isP = d.kind === 'p';
  const url = r.id ? `${PORTAL}tender-eo/${r.id}` : '';
  // The register has no public page per contract, so the link opens its search filtered to this one.
  const regUrl = !isP && r.capib && r.no ? `${PORTAL}contracts?initFilter=${encodeURIComponent(JSON.stringify([['CAIdentificationNumber', '=', r.capib], 'and', ['ContractNo', '=', r.no]]))}` : '';
  const facts: [string, string][] = isP
    ? [['Naručilac', lat(r.buyer)], ['Ref. broj', lat(r.ref)], ['Predmet', r.ct ? CTN[r.ct] : ''], ['Postupak', PT[r.pt ?? 0] || lat(r.ptxt)], ['Osnov (čl. 61)', lat(r.legal)], ['CPV', lat(r.cpv)], ['Proc. vrednost', din(r.value)], ['Objavljeno', dd(r.pub)], ['Rok za ponude', dt(r.deadline)], ['NSTJ', lat(r.nuts)], ['Status', ST[r.st ?? 0] || '']]
    : [['Naručilac', lat(r.buyer)], ['Partija', lat(r.lot)], ['Ugovor br.', lat(r.no)], ['Zaključen', dd(r.cdate)], ['Dobavljač', lat(r.supplier)], ['PIB', r.pib],
      ['Predmet', r.ct ? CTN[r.ct] : ''], ['Postupak', isExempt(r) ? 'Bez postupka (izuzeće od ZJN)' : PT[r.pt ?? 0] || ''], ['Osnov izuzeća', basis(d, r)],
      ['Okvirni sporazum', lat(r.fa)], ['CPV', lat(r.cpv)], ['Ugovoreno', money(r.value, r)], ['Sa izmenama', money(r.final, r)],
      ['Realizovano', r.paid != null ? money(r.paid, r) : ''], ['Status', CST[r.cst ?? 0] || '']];
  $('#pl-sheet').innerHTML = `<div class="pl-row" style="justify-content:space-between;margin:0 0 10px"><span class="pl-k">${isP ? 'Postupak' : 'Ugovor'}${r.id ? (isP ? ' · ID ' : ' · postupak ID ') + esc(r.id) : ''}</span><button class="pl-ghost" type="button" id="pl-x">Zatvori</button></div>
    <h2 id="pl-dtitle">${esc(lat(r.name))}</h2>
    ${r.sig.length ? r.sig.map((s) => `<div class="pl-sig l${s.l}"><b>${esc(s.t)}</b>${esc(s.d)}</div>`).join('') : '<p class="pl-hint">Nema automatskih signala. To ne znači da je sve u redu, samo da u objavljenim poljima nema upadljivih obrazaca.</p>'}
    <dl>${facts.filter(([, v]) => v && v !== '—').map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    <div class="pl-row">${url ? `<a class="pl-btn" href="${esc(url)}" target="_blank" rel="noopener">${isP ? 'Otvori na Portalu' : 'Postupak na Portalu'} ↗</a>` : ''}${regUrl ? `<a class="pl-ghost" href="${esc(regUrl)}" target="_blank" rel="noopener">Registar ugovora ↗</a>` : ''}<button class="pl-ghost" type="button" data-tpl="info">Zahtev za informacije</button><button class="pl-ghost" type="button" data-tpl="kjn">Obavesti Kancelariju</button><button class="pl-ghost" type="button" id="pl-follow">Prati naručioca</button>${cpvCode(r) ? '<button class="pl-ghost" type="button" id="pl-samecpv">Svi sa ovim CPV</button>' : ''}</div>`;
  $('#pl-ov').hidden = false;
  $('#pl-x').focus();
}
const closeDetail = () => { $('#pl-ov').hidden = true; };
const basis = (d: Dataset | null, r: Row) => (r.exb == null ? '' : lat(d?.meta.osnovi?.[String(r.exb)] || BELOW[r.exb]?.[2] || `osnov br. ${r.exb}`));

/* ---------- deadlines and calendar ---------- */
const icsEsc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
const icsD = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}00`;
const icsDay = (d: Date) => iso(d).replace(/-/g, '');
function ics(list: Row[]) {
  const stamp = icsD(new Date());
  let o = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Pod lupom//SR\r\nCALSCALE:GREGORIAN\r\n';
  list.forEach((r) => {
    if (!r.deadline) return;
    const url = r.id ? `${PORTAL}tender-eo/${r.id}` : PORTAL, name = lat(r.name), b = shortB(r.buyer), uid = r.id ?? Math.random().toString(36).slice(2);
    o += `BEGIN:VEVENT\r\nUID:rok-${uid}@podlupom\r\nDTSTAMP:${stamp}\r\nDTSTART:${icsD(r.deadline)}\r\nDTEND:${icsD(new Date(r.deadline.getTime() + 36e5))}\r\nSUMMARY:${icsEsc('Rok za ponude: ' + name)}\r\nDESCRIPTION:${icsEsc(b + '\n' + url)}\r\nURL:${url}\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:${icsEsc('Rok za ponude: ' + name)}\r\nTRIGGER:-P2D\r\nEND:VALARM\r\nEND:VEVENT\r\n`;
    const z = new Date(r.deadline);
    z.setDate(z.getDate() - 3);
    if (z > new Date()) {
      const z2 = new Date(z);
      z2.setDate(z2.getDate() + 1);
      o += `BEGIN:VEVENT\r\nUID:zzp-${uid}@podlupom\r\nDTSTAMP:${stamp}\r\nDTSTART;VALUE=DATE:${icsDay(z)}\r\nDTEND;VALUE=DATE:${icsDay(z2)}\r\nSUMMARY:${icsEsc('Poslednji dan za ZZP na dokumentaciju: ' + name)}\r\nDESCRIPTION:${icsEsc(b + '\nZahtev za zaštitu prava na dokumentaciju mora stići najkasnije 3 dana pre roka za ponude (čl. 214 ZJN).\n' + url)}\r\nEND:VEVENT\r\n`;
    }
  });
  return o + 'END:VCALENDAR\r\n';
}
function renderDeadlines() {
  const box = $('#pl-dlist');
  const d = FILE ? (FILE.kind === 'p' ? FILE : null) : SOURCE;
  const now = new Date();
  // The same rows as the procedures overview, so its search and filters narrow the deadlines too.
  UP = d ? filtered(d, FP, false).filter((r) => r.deadline && r.deadline > now && ![5, 6, 8, 9].includes(r.st ?? 0)).sort((a, b) => a.deadline!.getTime() - b.deadline!.getTime()) : [];
  const narrowed = !!d && (!!FP.q.trim() || !!FP.cpv.trim() || FP.sig !== 'any' || !!FP.st || (FP.mine && canNarrow(d)));
  $('#pl-dflt').textContent = narrowed ? 'Prikazani su samo postupci koji odgovaraju pretrazi i filterima postupaka sa Pregleda.' : '';
  $('#pl-icsall').hidden = !UP.length;
  if (!UP.length) { box.innerHTML = `<div class="pl-empty">${!d ? 'Još nema podataka.' : narrowed ? 'Nijedan rok koji dolazi ne odgovara filterima sa Pregleda.' : 'Nema rokova koji tek dolaze.'}</div>`; return; }
  box.innerHTML = UP.slice(0, 150).map((r, i) => {
    const z = new Date(r.deadline!);
    z.setDate(z.getDate() - 3);
    const left = Math.ceil((day0(r.deadline!).getTime() - day0(now).getTime()) / DAY);
    return `<div class="pl-dlr"><div class="when"><b>${esc(dd(r.deadline))}</b><span>${esc(hm(r.deadline!))} · za ${left} ${left === 1 ? 'dan' : 'dana'}</span></div>
      <div><b>${esc(lat(r.name))}</b><br><span class="pl-hint">${esc(shortB(r.buyer))} · ${z < day0(now) ? 'rok za ZZP na dokumentaciju je prošao' : 'ZZP na dokumentaciju do ' + esc(dd(z))}</span>${r.sig.length ? '<br>' + r.sig.map((s) => `<span class="pl-sg l${s.l}">${esc(s.t)}</span>`).join('') : ''}</div>
      <div class="pl-row" style="margin:0">${r.id ? `<a class="pl-ghost" href="${esc(PORTAL + 'tender-eo/' + r.id)}" target="_blank" rel="noopener">Portal ↗</a>` : ''}<button class="pl-ghost" type="button" data-ics="${i}">.ics</button></div></div>`;
  }).join('');
}

/* ---------- followed buyers ---------- */
function renderChips() {
  const box = $('#buyers'), inp = box.querySelector('input')!;
  box.querySelectorAll('.pl-chip').forEach((c) => c.remove());
  P.buyers.forEach((v, i) => {
    const c = document.createElement('span');
    c.className = 'pl-chip';
    c.innerHTML = '<span></span><button type="button" aria-label="Ukloni">×</button>';
    c.firstElementChild!.textContent = v;
    c.lastElementChild!.addEventListener('click', () => { P.buyers.splice(i, 1); prefsChanged(); });
    box.insertBefore(c, inp);
  });
}
function bindChips() {
  const inp = $<HTMLInputElement>('#buyers-in');
  const add = () => {
    const v = inp.value.replace(/,$/, '').trim();
    if (v && !P.buyers.some((x) => norm(x) === norm(v))) P.buyers.push(v);
    inp.value = '';
    prefsChanged();
  };
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); }
    else if (e.key === 'Backspace' && !inp.value && P.buyers.length) { P.buyers.pop(); prefsChanged(); }
  }, potok.eventListenerOptions);
  inp.addEventListener('blur', () => { if (inp.value.trim()) add(); }, potok.eventListenerOptions);
}

function prefsChanged() {
  savePrefs();
  renderChips();
  [SOURCE, CONTRACTS, FILE].forEach((d) => d?.rows.forEach((r) => { r.mine = followed(r); }));
  renderMineToggle(current());
  renderResults();
  renderDeadlines();
}

/* ---------- letters ---------- */
const DOCS = ['Odluka o pokretanju postupka', 'Izveštaj o postupku javne nabavke', 'Sve pristigle ponude', 'Zapisnik o otvaranju ponuda', 'Ugovor sa svim aneksima', 'Fakture i zapisnici o izvršenju'];
function fillGen(r: Row | null, tpl?: string) {
  if (tpl) $<HTMLSelectElement>('#tpl').value = tpl;
  if (r) {
    const d = current();
    const isP = d?.kind === 'p';
    $<HTMLInputElement>('#g-buyer').value = shortB(r.buyer);
    $<HTMLInputElement>('#g-name').value = lat(r.name);
    $<HTMLInputElement>('#g-ref').value = [lat(r.ref), r.id ? 'ID ' + r.id : ''].filter(Boolean).join(', ');
    const facts = isP
      ? [`vrsta postupka: ${PT[r.pt ?? 0] || lat(r.ptxt) || '—'}`, `procenjena vrednost: ${din(r.value)}`, `objavljeno: ${dd(r.pub)}`, `rok za ponude: ${dt(r.deadline)}`]
      : [`dobavljač: ${lat(r.supplier)}`, `ugovoreno: ${money(r.value, r)}`, `sa izmenama: ${money(r.final, r)}`,
        ...(r.paid != null ? [`realizovano: ${money(r.paid, r)}`] : []), ...(isExempt(r) ? [`bez postupka, osnov: ${basis(d, r) || 'izuzeće od ZJN'}`] : [])];
    $<HTMLTextAreaElement>('#g-sig').value = [...r.sig.map((s) => `– ${s.t}: ${s.d}`), 'Podaci sa Portala: ' + facts.join('; ') + (r.id ? `; ${PORTAL}tender-eo/${r.id}` : '')].join('\n');
  }
  gen();
}
function gen() {
  const t = $<HTMLSelectElement>('#tpl').value;
  const v = (id: string) => $<HTMLInputElement>('#' + id).value.trim();
  const today = dd(new Date());
  const buyer = v('g-buyer') || '[naziv naručioca]', name = v('g-name') || '[predmet nabavke]', ref = v('g-ref'), sig = v('g-sig');
  const me = v('g-me') || '[ime i prezime]', adr = v('g-adr') || '[adresa]', mail = v('g-mail') || '[e-pošta]', city = v('g-city') || '[mesto]';
  const docs = $$<HTMLInputElement>('#g-docs input:checked').map((x) => x.value);
  $('#g-docs').hidden = t !== 'info';
  const nab = `javnom nabavkom „${name}“${ref ? ` (${ref})` : ''}`;
  let o: string;
  if (t === 'info') o = `${buyer}\n\nPredmet: Zahtev za pristup informacijama od javnog značaja\n\nNa osnovu člana 15. stav 1. Zakona o slobodnom pristupu informacijama od javnog značaja, podnosim zahtev za pristup informacijama u vezi sa ${nab}.\n\nMolim da mi dostavite kopije sledećih dokumenata:\n${(docs.length ? docs : ['[dokument]']).map((d, i) => `${i + 1}. ${d}`).join('\n')}\n\nDokumente možete dostaviti elektronskom poštom na adresu ${mail}. Ukoliko se pojedini dokumenti ne mogu dostaviti u celosti, molim da mi dostavite delove koji nisu izuzeti od prava na pristup, uz obrazloženje.\n\nU ${city}, ${today}.\n\n${me}\n${adr}\n${mail}`;
  else if (t === 'kjn') o = `Kancelarija za javne nabavke\nBeograd\n\nPredmet: Obaveštenje o mogućim nepravilnostima u postupku javne nabavke (član 180. Zakona o javnim nabavkama)\n\nObaveštavam vas o okolnostima koje mogu ukazivati na nepravilnosti u postupku koji sprovodi ${buyer}, u vezi sa ${nab}.\n\nUočene okolnosti:\n${sig || '[opis]'}\n\nPredlažem da Kancelarija u okviru monitoringa proveri navedene okolnosti i, ukoliko oceni da je to u javnom interesu, razmotri podnošenje zahteva za zaštitu prava (član 211. Zakona o javnim nabavkama). Spreman/na sam da dostavim dodatne informacije.\n\nU ${city}, ${today}.\n\nPodnosilac:\n${me}\n${adr}\n${mail}`;
  else o = `Poštovani,\n\nobraćam vam se kao građanin/ka u vezi sa ${nab}, koju sprovodi ${buyer}.\n\n${sig || '[šta je uočeno]'}\n\nMolim da na sednici skupštine postavite odborničko pitanje: zašto je nabavka sprovedena na ovaj način, koliko je ponuda pristiglo i ko je izabran, kao i da zatražite da izveštaj o postupku i ugovor budu javno objavljeni.\n\nS poštovanjem,\n${me}\n${adr}\n${mail}`;
  $<HTMLTextAreaElement>('#g-out').value = o;
  $('#g-note').textContent = t === 'kjn'
    ? 'Kancelarija postupa samo po obaveštenju čiji je podnosilac poznat (čl. 180 ZJN). Aktuelnu adresu za prijem podnesaka proveri na sajtu ujn.gov.rs.'
    : t === 'info' ? 'Naručilac je dužan da odgovori u roku od 15 dana. Ako ne odgovori ili odbije, žalba ide Povereniku za informacije od javnog značaja.' : '';
}

/* ---------- views ---------- */
let viewName = 'pregled';
function show(view: string) {
  viewName = view;
  $$('.pl-view').forEach((s) => s.classList.toggle('on', s.id === 'v-' + view));
  $$<HTMLButtonElement>('.pl-tabs button').forEach((b) => (b.dataset.view === view ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
}

/* ---------- events ---------- */
const opts = potok.eventListenerOptions;
$('.pl-tabs').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-view]');
  if (b) show(b.dataset.view!);
}, opts);

// The filters stay in the page, so typing keeps focus; only the results below are redrawn.
const flt = $('#pl-flt');
const refilter = () => { SHOW = 100; renderResults(); renderDeadlines(); };
let searchTimer = 0;
flt.addEventListener('input', (e) => {
  const el = e.target as HTMLInputElement;
  if (el.id === 'fq') F.q = el.value;
  else if (el.id === 'fcpv') {
    F.cpv = el.value;
    // Escape and the clear button empty the field without an inputType: close the list then.
    if (el.value || (e as InputEvent).inputType) renderCpvList(); else closeCpvList();
  }
  else return;
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(refilter, 250);
}, opts);
flt.addEventListener('change', (e) => {
  const el = e.target as HTMLInputElement;
  if (el.id === 'fs') F.sig = el.value;
  else if (el.id === 'fst') F.st = el.value;
  else if (el.id === 'fm') { FP.mine = FC.mine = P.onlyFollowed = el.checked; savePrefs(); }
  else if (el.id === 'fper') {
    P.meseci = Number(el.value) || 3;
    savePrefs();
    if (KIND === 'c' && !FILE) { void setKind('c'); return; }
    SHOW = 100;
    renderMeta();
    renderResults();
    return;
  } else return;
  refilter();
}, opts);
// The CPV suggestions: open on focus or click, ↑/↓ and Enter pick, Escape closes.
const cpvIn = $<HTMLInputElement>('#fcpv'), cpvList = $('#fcpv-list');
cpvIn.addEventListener('focus', renderCpvList, opts);
cpvIn.addEventListener('click', () => { if (cpvList.hidden) renderCpvList(); }, opts);
cpvIn.addEventListener('blur', closeCpvList, opts);
cpvIn.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (cpvList.hidden) renderCpvList();
    moveCpv(e.key === 'ArrowDown' ? 1 : -1);
  } else if (e.key === 'Enter' && !cpvList.hidden) {
    e.preventDefault();
    if (CPV_ACT >= 0) { pickCpv(CPV_ACT); return; }
    closeCpvList();
    window.clearTimeout(searchTimer);
    refilter();
  } else if (e.key === 'Escape' && !cpvList.hidden) {
    // Without this, Escape in a search field also clears it.
    e.preventDefault();
    closeCpvList();
  }
}, opts);
// mousedown would move the focus out of the field and close the list before the click lands.
cpvList.addEventListener('mousedown', (e) => e.preventDefault(), opts);
cpvList.addEventListener('click', (e) => {
  const li = (e.target as HTMLElement).closest<HTMLElement>('li[data-i]');
  if (li) pickCpv(Number(li.dataset.i));
}, opts);

// The loaded contracts are for other months than the period asks for.
const contractsStale = () => !!CONTRACTS && !!CINDEX && !CINDEX.rows && CONTRACTS_N !== periodFor('c');
async function setKind(k: 'p' | 'c'): Promise<void> {
  KIND = k;
  SHOW = 100;
  if (k === 'c' && contractsStale()) { CONTRACTS = null; contractsLoading = null; }
  const loading = k === 'c' && !CONTRACTS ? loadContracts() : null;
  renderAnalysis();
  if (loading) {
    await loading;
    if (KIND !== 'c') return;
    if (contractsStale()) return setKind('c'); // the period changed while loading
    renderAnalysis();
  }
}
$('#pl-kind').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-kind]');
  if (b && b.dataset.kind !== KIND) void setKind(b.dataset.kind === 'c' ? 'c' : 'p');
}, opts);
$('#pl-banner').addEventListener('click', (e) => {
  if ((e.target as HTMLElement).id === 'pl-clr') { FILE = null; renderAnalysis(); renderDeadlines(); }
}, opts);

const ares = $('#pl-ares');
ares.addEventListener('click', (e) => {
  const el = e.target as HTMLElement;
  if (el.id === 'pl-more') { SHOW += 100; renderResults(); return; }
  const tr = el.closest<HTMLTableRowElement>('tr[data-i]');
  if (tr) openDetail(VIEW[Number(tr.dataset.i)]);
}, opts);
ares.addEventListener('keydown', (e) => {
  const tr = (e.target as HTMLElement).closest<HTMLTableRowElement>('tr[data-i]');
  if (tr && e.key === 'Enter') openDetail(VIEW[Number(tr.dataset.i)]);
}, opts);

$('#pl-ov').addEventListener('click', (e) => {
  const el = e.target as HTMLElement;
  if (el.id === 'pl-ov' || el.id === 'pl-x') { closeDetail(); return; }
  const tpl = el.closest<HTMLElement>('[data-tpl]');
  if (tpl) { fillGen(SEL, tpl.dataset.tpl); closeDetail(); show('reaguj'); return; }
  if (el.id === 'pl-follow' && SEL) {
    const b = followTerm(SEL.buyer);
    if (!P.buyers.some((x) => norm(x) === norm(b))) { P.buyers.push(b); prefsChanged(); }
    toast('Dodato u naručioce koje pratiš');
  }
  // The first five digits, the same "subject" the splitting signals group by.
  const d = current();
  if (el.id === 'pl-samecpv' && SEL && d) {
    const p = cpvCode(SEL).slice(0, 5);
    cpvIn.value = F.cpv = cpvValue(p, cpvName(cpvIndex(d), p));
    closeDetail();
    refilter();
  }
}, opts);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('#pl-ov').hidden) closeDetail(); }, opts);

$('#pl-setup').addEventListener('click', async (e) => {
  const el = e.target as HTMLElement;
  if (el.id === 'pl-change') { SETUP_OPEN = true; renderSetup(); return; }
  if (el.id === 'pl-cancel') { SETUP_OPEN = false; renderSetup(); return; }
  if (el.id === 'pl-list') { await listTerritories(); return; }
  const use = el.closest<HTMLElement>('[data-use]');
  if (use && await saveSource(use.dataset.use!)) {
    SETUP_OPEN = false;
    toast('Izvor sačuvan za celu grupu');
    await reloadSource();
  }
}, opts);

async function handleFile(f: File | undefined) {
  if (!f) return;
  const hint = $('#pl-drophint');
  hint.textContent = 'Učitavam…';
  try {
    const text = (await f.text()).replace(/^\uFEFF/, '').trim();
    let raw: Raw[];
    if (text.startsWith('<')) raw = parseXML(text);
    else {
      const j = JSON.parse(text) as unknown;
      raw = Array.isArray(j) ? j as Raw[] : ((j as { rows?: Raw[]; data?: Raw[] }).rows || (j as { data?: Raw[] }).data || []);
    }
    if (!raw.length) throw new Error('Fajl ne sadrži redove. Ovde rade JSON i XML izvoz sa Portala.');
    const { kind, rows } = normalize(raw);
    rows.forEach((r) => { r.terr = inTerritory(r); });
    prepare(kind, rows, 'fajl');
    FILE = { kind, rows, meta: {}, label: f.name, fromFile: true };
    F = kind === 'c' ? FC : FP;
    F.q = ''; F.sig = 'any'; F.st = ''; SHOW = 100;
    hint.textContent = '';
    renderAnalysis();
    renderDeadlines();
    show('pregled');
  } catch (err) {
    hint.textContent = 'Greška: ' + ((err as Error).message || err);
  }
}
$<HTMLInputElement>('#pl-file').addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement;
  void handleFile(input.files?.[0]);
  input.value = '';
}, opts);
const drop = $('#pl-drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }, opts));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }, opts));
drop.addEventListener('drop', (e) => void handleFile((e as DragEvent).dataTransfer?.files[0]), opts);

$('#pl-dlist').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-ics]');
  if (!b) return;
  const r = UP[Number(b.dataset.ics)];
  saveFile(`rok-${r.id ?? 'nabavka'}.ics`, ics([r]), 'text/calendar');
}, opts);
$('#pl-icsall').addEventListener('click', () => saveFile('rokovi-nabavke.ics', ics(UP), 'text/calendar'), opts);

bindChips();

$('.pl-docs').innerHTML = DOCS.map((d, i) => `<label class="pl-chk"><input type="checkbox" value="${esc(d)}"${i === 1 || i === 4 ? ' checked' : ''}> ${esc(d)}</label>`).join('');
(['g-me', 'g-adr', 'g-mail', 'g-city'] as const).forEach((id) => {
  const el = $<HTMLInputElement>('#' + id);
  el.value = P.me[id] || '';
  el.addEventListener('input', () => { P.me[id] = el.value; savePrefs(); }, opts);
});
const genForm = $('#pl-gen');
genForm.addEventListener('input', (e) => { if ((e.target as HTMLElement).id !== 'g-out') gen(); }, opts);
genForm.addEventListener('change', (e) => { if ((e.target as HTMLElement).id !== 'g-out') gen(); }, opts);
genForm.addEventListener('submit', (e) => e.preventDefault(), opts);
$('#g-copy').addEventListener('click', () => void copy($<HTMLTextAreaElement>('#g-out').value), opts);
$('#g-dl').addEventListener('click', () => saveFile('dopis.txt', $<HTMLTextAreaElement>('#g-out').value), opts);

$('#pl-gtab tbody').innerHTML = SIGINFO.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('');

/* ---------- start ---------- */
async function reloadSource() {
  $('#pl-meta').textContent = 'Učitavam podatke…';
  await loadSource();
  renderSetup();
  renderDeadlines();
  await setKind(KIND);
}

async function start() {
  show(viewName);
  renderChips();
  gen();
  CONFIG_ERR = await loadConfig();
  // Importing a portal export is for the app's editors; the file stays in their browser either way.
  $('#pl-import').hidden = !CAN_MANAGE;
  await reloadSource();
}

void start();
