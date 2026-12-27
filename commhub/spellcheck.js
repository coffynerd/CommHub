'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const { execFileSync, spawnSync } = require('child_process');

const DICTIONARIES_DIR = path.join(os.homedir(), '.config', 'commhub', 'dictionaries');
const SYSTEM_DICT_DIRS = ['/usr/share/hunspell', '/usr/share/myspell'];
const PL_AFF_URL = 'https://raw.githubusercontent.com/wooorm/dictionaries/main/dictionaries/pl/index.aff';
const PL_DIC_URL = 'https://raw.githubusercontent.com/wooorm/dictionaries/main/dictionaries/pl/index.dic';

const MAX_TEXT_LEN = 1500;
const MAX_ISSUES = 8;
const MAX_SUGGESTIONS = 5;

const WORD_RE = /[A-Za-zÀ-ÖØ-öø-ÿĄąĆćĘęŁłŃńÓóŚśŹźŻż]+/g;
const URL_EMAIL_RE = /https?:\/\/[^\s<>"'`]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|@[A-Za-z0-9_.-]+|#[A-Za-z0-9_.-]+/gi;

// High-frequency Polish orthography, typo & missing-diacritic map (offline fallback)
const BUILTIN_PL_TYPOS = {
  sprubuj: ['spróbuj'],
  sprubuje: ['spróbuję', 'spróbuje'],
  sprubowac: ['spróbować'],
  sprubować: ['spróbować'],
  prubuj: ['próbuj'],
  prubuje: ['próbuję', 'próbuje'],
  pruba: ['próba'],
  pruby: ['próby'],
  prube: ['próbę'],
  prubę: ['próbę'],
  morzliwosc: ['możliwość'],
  morzliwość: ['możliwość'],
  mozliwosc: ['możliwość'],
  mozliwość: ['możliwość'],
  morzliwe: ['możliwe'],
  mozliwe: ['możliwe'],
  mozna: ['można'],
  morzna: ['można'],
  klawiatóra: ['klawiatura', 'klawiaturą'],
  klawiatóre: ['klawiaturę'],
  klawiatore: ['klawiaturę'],
  klawiature: ['klawiaturę'],
  ktury: ['który'],
  ktory: ['który'],
  ktura: ['która'],
  ktora: ['która'],
  kture: ['które'],
  ktore: ['które'],
  kturych: ['których'],
  ktorych: ['których'],
  kturyś: ['któryś'],
  ktorys: ['któryś'],
  kturej: ['której'],
  ktorej: ['której'],
  napewno: ['na pewno'],
  wogole: ['w ogóle'],
  wogóle: ['w ogóle'],
  wogule: ['w ogóle'],
  narazie: ['na razie'],
  niewiem: ['nie wiem'],
  niemoge: ['nie mogę'],
  niemogę: ['nie mogę'],
  niema: ['nie ma'],
  czesc: ['cześć'],
  cześć: ['cześć'],
  dzieki: ['dzięki'],
  dzięki: ['dzięki'],
  dziekuje: ['dziękuję'],
  dziękuje: ['dziękuję'],
  pozniej: ['później'],
  puzniej: ['później'],
  później: ['później'],
  puzno: ['późno'],
  pozno: ['późno'],
  wlasnie: ['właśnie'],
  właśnie: ['właśnie'],
  wlasciwie: ['właściwie'],
  bede: ['będę'],
  bedziesz: ['będziesz'],
  bedzie: ['będzie'],
  bedziemy: ['będziemy'],
  beda: ['będą'],
  będą: ['będą'],
  juz: ['już'],
  cos: ['coś'],
  kiedys: ['kiedyś'],
  ktos: ['ktoś'],
  gdzies: ['gdzieś'],
  czegos: ['czegoś'],
  komus: ['komuś'],
  jakis: ['jakiś'],
  jakas: ['jakaś'],
  jakies: ['jakieś'],
  zrobic: ['zrobić'],
  zrobil: ['zrobił'],
  zrobilem: ['zrobiłem'],
  zrobilam: ['zrobiłam'],
  chwilke: ['chwilkę'],
  chwileczke: ['chwileczkę'],
  glosowy: ['głosowy'],
  glosowa: ['głosowa'],
  glosowe: ['głosowe'],
  glosniej: ['głośniej'],
  głosniej: ['głośniej'],
  glosnik: ['głośnik'],
  wiadomosc: ['wiadomość'],
  wiadomosci: ['wiadomości'],
  wiadoomość: ['wiadomość'],
  polaczenie: ['połączenie'],
  polaczenia: ['połączenia'],
  połaczenie: ['połączenie'],
  dolaczyc: ['dołączyć'],
  dolanczyc: ['dołączyć'],
  dolanczam: ['dołączam'],
  dołanczać: ['dołączać'],
  dołanczam: ['dołączam'],
  dołanczanie: ['dołączanie'],
  dołancz: ['dołącz'],
  dolacz: ['dołącz'],
  dolacze: ['dołączę'],
  sluchawki: ['słuchawki'],
  slucham: ['słucham'],
  slychac: ['słychać'],
  dzwiek: ['dźwięk'],
  dzwięk: ['dźwięk'],
  dźwiek: ['dźwięk'],
  dziala: ['działa'],
  dzialaja: ['działają'],
  dzialanie: ['działanie'],
  swietnie: ['świetnie'],
  swietny: ['świetny'],
  swietna: ['świetna'],
  duzo: ['dużo'],
  malo: ['mało'],
  wchodze: ['wchodzę'],
  wychodze: ['wychodzę'],
  wracam: ['wracam'],
  sprawdzic: ['sprawdzić'],
  sprawdze: ['sprawdzę'],
  wyslac: ['wysłać'],
  wysle: ['wyślę'],
  wysylam: ['wysyłam'],
  wlaczyc: ['włączyć'],
  wylaczyc: ['wyłączyć'],
  wlacz: ['włącz'],
  wylacz: ['wyłącz'],
  wycisz: ['wycisz'],
  prosze: ['proszę'],
  poprosze: ['poproszę'],
  ogulnie: ['ogólnie'],
  ogolnie: ['ogólnie'],
  surzycie: ['zużycie'],
  zalerznosci: ['zależności'],
  zalerzności: ['zależności'],
  posrud: ['pośród'],
  pośrud: ['pośród'],
  mugl: ['mógł'],
  mugł: ['mógł'],
  mogl: ['mógł'],
  moge: ['mogę'],
  chaslo: ['hasło'],
  chasło: ['hasło'],
  chasla: ['hasła'],
  chasła: ['hasła'],
  kludka: ['kłódka'],
  kłudka: ['kłódka'],
  kludki: ['kłódki'],
  kłudki: ['kłódki'],
  swierzo: ['świeżo'],
  świerzo: ['świeżo'],
  oprucz: ['oprócz'],
  oprocz: ['oprócz'],
  rzadko: ['rzadko'],
  rzeczywiscie: ['rzeczywiście'],
  odpisze: ['odpiszę'],
  napisze: ['napiszę'],
  zadzwon: ['zadzwoń'],
  odrzuc: ['odrzuć'],
  przelacz: ['przełącz'],
  przelaczyc: ['przełączyć'],
  pobierz: ['pobierz'],
  pobrac: ['pobrać'],
  zainstalowac: ['zainstalować'],
  usunac: ['usunąć'],
  otworzyc: ['otworzyć'],
  otwurz: ['otwórz'],
  zamknac: ['zamknąć'],
  przycisk: ['przycisk'],
  ekranu: ['ekranu'],
  ekranowa: ['ekranowa'],
  rozmowe: ['rozmowę'],
  rozmowa: ['rozmowa'],
  grupe: ['grupę'],
  powiadomien: ['powiadomień'],
  ustawien: ['ustawień'],
  aktualizacje: ['aktualizację', 'aktualizacje'],
  czegos: ['czegoś'],
  wszystko: ['wszystko'],
  wszysko: ['wszystko'],
  wszystkie: ['wszystkie'],
  wszyskie: ['wszystkie'],
  troche: ['trochę'],
  bardzo: ['bardzo'],
  bardoz: ['bardzo'],
  czyli: ['czyli'],
  dopiero: ['dopiero'],
  poniewaz: ['ponieważ'],
  zeby: ['żeby'],
  moze: ['może'],
  morze: ['może', 'morze'],
  zawsze: ['zawsze'],
  nigdy: ['nigdy'],
  teraz: ['teraz'],
  tutaj: ['tutaj'],
  tam: ['tam'],
  gdzie: ['gdzie'],
  dlaczego: ['dlaczego'],
  czemu: ['czemu'],
  kiedy: ['kiedy'],
  jaki: ['jaki'],
  zobacz: ['zobacz'],
  zobacze: ['zobaczę'],
  pokaz: ['pokaż'],
  pomoc: ['pomoc', 'pomóc'],
  pomoz: ['pomóż'],
  chce: ['chcę'],
  musze: ['muszę'],
  widze: ['widzę'],
  slysze: ['słyszę'],
  kupie: ['kupię'],
  ide: ['idę'],
  jeszcze: ['jeszcze'],
  jescze: ['jeszcze'],
  jezeli: ['jeżeli'],
  jesli: ['jeśli'],
  rowniez: ['również'],
  równiez: ['również'],
  wiecej: ['więcej'],
  mniej: ['mniej'],
  dobrze: ['dobrze'],
  dobre: ['dobre'],
  zly: ['zły'],
  zle: ['źle'],
  ladnie: ['ładnie'],
  sliczne: ['śliczne'],
  mily: ['miły'],
  dzien: ['dzień'],
  noc: ['noc'],
  rano: ['rano'],
  wieczor: ['wieczór'],
  tydzien: ['tydzień'],
  miesiac: ['miesiąc'],
  rok: ['rok'],
  dzis: ['dziś'],
  wczoraj: ['wczoraj'],
  jutro: ['jutro'],
  skrot: ['skrót'],
  blad: ['błąd'],
  bledy: ['błędy'],
  problem: ['problem'],
  rozwiazanie: ['rozwiązanie'],
  rozpoczac: ['rozpocząć'],
  zakonczyc: ['zakończyć'],
  wyszukaj: ['wyszukaj'],
  wyglada: ['wygląda'],
  pamietaj: ['pamiętaj'],
  zapomnialem: ['zapomniałem'],
  rozumiem: ['rozumiem'],
  wspaniale: ['wspaniale'],
  ciezko: ['ciężko'],
  latwo: ['łatwo'],
  wazne: ['ważne'],
  potrzebuje: ['potrzebuję'],
  uzywaj: ['używaj'],
  uzywa: ['używa'],
  korzystac: ['korzystać'],
  wyswietla: ['wyświetla'],
  wyswietl: ['wyświetl'],
  napisz: ['napisz'],
  odpowiedz: ['odpowiedź', 'odpowiedz'],
  przeciez: ['przecież'],
  wlasny: ['własny'],
  wlasna: ['własna'],
  zaczekaj: ['zaczekaj'],
  sprobuj: ['spróbuj'],
  spróbój: ['spróbuj'],
  wogóle: ['w ogóle'],
  nareszcie: ['nareszcie'],
  zrodlo: ['źródło'],
  źrudło: ['źródło'],
  zrudlo: ['źródło'],
  zrudłowego: ['źródłowego'],
  źrudłowego: ['źródłowego'],
  którą: ['którą'],
  ktura: ['która'],
  można: ['można'],
  pisownie: ['pisownię', 'pisownie'],
  jezyku: ['języku'],
  polskim: ['polskim'],
  klawiature: ['klawiaturę'],
  zaktualizuj: ['zaktualizuj'],
  uruchom: ['uruchom'],
  wylaczony: ['wyłączony'],
  wlaczony: ['włączony'],
  przeczytane: ['przeczytane'],
  nieprzeczytane: ['nieprzeczytane']
};

// Remove identity mappings where key === single suggestion (avoid flagging valid words)
for (const [k, list] of Object.entries(BUILTIN_PL_TYPOS)) {
  if (list.length === 1 && list[0] === k) {
    delete BUILTIN_PL_TYPOS[k];
  }
}

const CORE_PL_VOCAB = Array.from(new Set([
  'cześć', 'dzięki', 'dziękuję', 'proszę', 'przepraszam', 'dzisiaj', 'jutro', 'wczoraj',
  'wszystko', 'dobrze', 'świetnie', 'można', 'możliwość', 'wiadomość', 'wiadomości',
  'połączenie', 'połączenia', 'rozmowa', 'rozmowę', 'głosowy', 'głosowa', 'mikrofon',
  'słuchawki', 'dźwięk', 'głośniej', 'ciszej', 'klawiatura', 'klawiaturę', 'ustawienia',
  'aktualizacja', 'aktualizację', 'spróbuj', 'sprawdź', 'sprawdzić', 'wyślij', 'wysłać',
  'dołącz', 'dołączyć', 'rozłącz', 'odrzuć', 'odbierz', 'zadzwoń', 'wycisz', 'włącz',
  'wyłącz', 'później', 'chwilkę', 'chwileczkę', 'zaraz', 'wracam', 'odpiszę', 'jestem',
  'będzie', 'będziesz', 'możemy', 'muszę', 'musimy', 'właśnie', 'jeszcze', 'już', 'też',
  'tylko', 'bardzo', 'trochę', 'tutaj', 'zawsze', 'nigdy', 'dlaczego', 'kiedy', 'gdzie',
  'który', 'która', 'które', 'których', 'ponieważ', 'jeżeli', 'również', 'więcej', 'mniej',
  'ekran', 'ekranu', 'udostępnij', 'transmisja', 'transmisję', 'kamera', 'zapisz', 'otwórz',
  'zamknij', 'usuń', 'dodaj', 'problem', 'błąd', 'hasło', 'kłódka', 'źródło', 'pisownia',
  'pisownię', 'język', 'polski', 'angielski', 'słownik', 'przycisk', 'folder', 'profil',
  'tryb', 'bateria', 'ładowarka', 'wydajność', 'serwer', 'kanał', 'czat', 'czaty',
  'powiadomienia', 'przeczytane', 'wyciszone', 'zrzut', 'zdjęcie', 'film', 'gra', 'gram'
]));

function foldPolish(word) {
  return String(word || '')
    .toLowerCase()
    .replace(/ó/g, 'u')
    .replace(/rz/g, 'z')
    .replace(/ż/g, 'z')
    .replace(/ź/g, 'z')
    .replace(/ch/g, 'h')
    .replace(/ą/g, 'a')
    .replace(/ć/g, 'c')
    .replace(/ę/g, 'e')
    .replace(/ł/g, 'l')
    .replace(/ń/g, 'n')
    .replace(/ś/g, 's');
}

function damerauLevenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 2) return 3;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
    }
  }
  return dp[m][n];
}

function preserveCase(original, suggestion) {
  if (!original || !suggestion) return suggestion;
  if (original[0] === original[0].toUpperCase() && original[0] !== original[0].toLowerCase()) {
    return suggestion[0].toUpperCase() + suggestion.slice(1);
  }
  return suggestion;
}

const CORE_PL_VOCAB_SET = new Set(CORE_PL_VOCAB);
const CORE_BY_FOLDED = new Map();
for (const w of CORE_PL_VOCAB) {
  const fk = foldPolish(w);
  if (!CORE_BY_FOLDED.has(fk)) CORE_BY_FOLDED.set(fk, []);
  CORE_BY_FOLDED.get(fk).push(w);
}

function maskNonWordSpans(text) {
  return String(text || '').replace(URL_EMAIL_RE, (m) => ' '.repeat(m.length));
}

function isAcronymOrShort(word) {
  if (!word || word.length < 3) return true;
  if (word.length <= 5 && word === word.toUpperCase() && word !== word.toLowerCase()) return true;
  return false;
}

function checkWithBuiltinPolish(text, customSet = new Set()) {
  const masked = maskNonWordSpans(text);
  const issues = [];
  WORD_RE.lastIndex = 0;
  let match;
  while ((match = WORD_RE.exec(masked)) !== null) {
    if (issues.length >= MAX_ISSUES) break;
    const word = match[0];
    const offset = match.index;
    if (isAcronymOrShort(word)) continue;
    const lower = word.toLowerCase();
    if (customSet.has(lower)) continue;
    if (CORE_PL_VOCAB_SET.has(lower)) continue;

    if (Object.prototype.hasOwnProperty.call(BUILTIN_PL_TYPOS, lower)) {
      const suggs = BUILTIN_PL_TYPOS[lower]
        .filter((s) => s.toLowerCase() !== lower)
        .slice(0, MAX_SUGGESTIONS)
        .map((s) => preserveCase(word, s));
      if (suggs.length > 0) {
        issues.push({ word, offset, length: word.length, suggestions: suggs });
      }
      continue;
    }

    const folded = foldPolish(lower);
    const exactFolded = CORE_BY_FOLDED.get(folded);
    if (exactFolded && !exactFolded.includes(lower)) {
      issues.push({
        word,
        offset,
        length: word.length,
        suggestions: exactFolded.slice(0, MAX_SUGGESTIONS).map((s) => preserveCase(word, s))
      });
      continue;
    }

    // Only suggest edit distance 1 for words >= 5 chars to avoid false positives on inflections/slang
    if (lower.length >= 5) {
      const near = [];
      for (const vocabWord of CORE_PL_VOCAB) {
        if (Math.abs(vocabWord.length - lower.length) > 1) continue;
        if (vocabWord[0] !== lower[0] && foldPolish(vocabWord[0]) !== foldPolish(lower[0])) continue;
        if (damerauLevenshtein(lower, vocabWord) === 1) {
          near.push(preserveCase(word, vocabWord));
          if (near.length >= 3) break;
        }
      }
      if (near.length > 0) {
        issues.push({ word, offset, length: word.length, suggestions: near });
      }
    }
  }
  return issues;
}

function parseHunspellPipeOutput(stdout, originalLine = '') {
  if (!stdout || typeof stdout !== 'string') return [];
  const line = String(originalLine || '');
  const issues = [];
  let cursor = 0;

  for (const rawRow of stdout.split(/\r?\n/)) {
    if (issues.length >= MAX_ISSUES) break;
    const row = rawRow.trim();
    if (!row || row.startsWith('@') || row === '*' || row.startsWith('+') || row.startsWith('-')) {
      continue;
    }
    let word = '';
    let rawOffset = -1;
    let suggestions = [];

    if (row.startsWith('& ')) {
      const m = row.match(/^&\s+(\S+)\s+\d+\s+(\d+):\s*(.*)$/);
      if (!m) continue;
      word = m[1];
      rawOffset = Number.parseInt(m[2], 10);
      suggestions = m[3]
        ? m[3].split(',').map((s) => s.trim()).filter(Boolean).slice(0, MAX_SUGGESTIONS)
        : [];
    } else if (row.startsWith('# ')) {
      const m = row.match(/^#\s+(\S+)\s+(\d+)$/);
      if (!m) continue;
      word = m[1];
      rawOffset = Number.parseInt(m[2], 10);
    } else {
      continue;
    }

    if (!word) continue;
    let offset = -1;
    if (line) {
      // With '^' prefix hunspell reports 1-based offset; handle both 0-based and 1-based cleanly
      const candidates = [];
      if (Number.isInteger(rawOffset)) {
        candidates.push(Math.max(0, rawOffset - 1));
        candidates.push(Math.max(0, rawOffset));
      }
      for (const c of candidates) {
        if (line.slice(c, c + word.length) === word) {
          offset = c;
          break;
        }
      }
      if (offset === -1) {
        const found = line.indexOf(word, cursor);
        if (found !== -1) offset = found;
        else offset = line.indexOf(word);
      }
    } else {
      offset = Math.max(0, rawOffset - 1);
    }

    if (offset >= 0) {
      cursor = offset + word.length;
    }
    issues.push({
      word,
      offset: offset >= 0 ? offset : 0,
      length: word.length,
      suggestions
    });
  }
  return issues;
}

let cachedHunspellAvail = null;
function isHunspellBinaryAvailable() {
  if (cachedHunspellAvail !== null) return cachedHunspellAvail;
  try {
    execFileSync('which', ['hunspell'], { stdio: 'ignore', timeout: 1000 });
    cachedHunspellAvail = true;
  } catch {
    cachedHunspellAvail = false;
  }
  return cachedHunspellAvail;
}

function findDictBase(dirs, names) {
  for (const dir of dirs) {
    for (const name of names) {
      const dicPath = path.join(dir, `${name}.dic`);
      const affPath = path.join(dir, `${name}.aff`);
      if (fs.existsSync(dicPath) && fs.existsSync(affPath)) {
        return path.join(dir, name);
      }
    }
  }
  return '';
}

function findHunspellDicts({ includeEnglish = true, customDirs = [] } = {}) {
  const hunspellAvailable = isHunspellBinaryAvailable();
  const dirs = [...customDirs, DICTIONARIES_DIR, ...SYSTEM_DICT_DIRS];
  const plDictPath = findDictBase(dirs, ['pl_PL', 'pl']);
  const enDictPath = includeEnglish ? findDictBase(dirs, ['en_US', 'en_GB']) : '';
  const dicts = [];
  if (plDictPath) dicts.push(plDictPath);
  if (enDictPath) dicts.push(enDictPath);
  return {
    hunspellAvailable,
    plDictPath,
    enDictPath,
    dictArg: dicts.join(',')
  };
}

function getSpellcheckEngineInfo() {
  const d = findHunspellDicts({ includeEnglish: true });
  return {
    hunspellAvailable: d.hunspellAvailable,
    hasPolishDict: Boolean(d.plDictPath),
    hasEnglishDict: Boolean(d.enDictPath),
    engine: d.hunspellAvailable && d.plDictPath ? 'hunspell' : 'builtin',
    dictionariesDir: DICTIONARIES_DIR
  };
}

function downloadFileAtomic(url, destPath) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const tmpPath = `${destPath}.tmp`;
    const req = https.get(url, { timeout: 15000, headers: { 'User-Agent': 'CommHub-Spellcheck/2.2' } }, (res) => {
      if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        downloadFileAtomic(res.headers.location, destPath).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        return;
      }
      const ws = fs.createWriteStream(tmpPath);
      res.pipe(ws);
      ws.on('finish', () => {
        ws.close(() => {
          try {
            fs.renameSync(tmpPath, destPath);
            resolve(destPath);
          } catch (err) {
            reject(err);
          }
        });
      });
      ws.on('error', (err) => {
        try { fs.unlinkSync(tmpPath); } catch {}
        reject(err);
      });
    });
    req.on('error', (err) => {
      try { fs.unlinkSync(tmpPath); } catch {}
      reject(err);
    });
    req.on('timeout', () => {
      req.destroy(new Error('Dictionary download timeout'));
    });
  });
}

let dictDownloadPromise = null;
function ensurePolishDictionaryAsync() {
  if (dictDownloadPromise) return dictDownloadPromise;
  const info = findHunspellDicts({ includeEnglish: false });
  if (!info.hunspellAvailable || info.plDictPath) {
    dictDownloadPromise = Promise.resolve({ ok: true, skipped: true, hasPolishDict: Boolean(info.plDictPath) });
    return dictDownloadPromise;
  }
  dictDownloadPromise = (async () => {
    try {
      await downloadFileAtomic(PL_AFF_URL, path.join(DICTIONARIES_DIR, 'pl_PL.aff'));
      await downloadFileAtomic(PL_DIC_URL, path.join(DICTIONARIES_DIR, 'pl_PL.dic'));
      return { ok: true, downloaded: true, path: DICTIONARIES_DIR };
    } catch (err) {
      dictDownloadPromise = null;
      return { ok: false, error: (err && err.message) || 'Download failed' };
    }
  })();
  return dictDownloadPromise;
}

function checkPolishText(text, { languages = ['pl', 'en-US'], customWords = [], forceBuiltin = false } = {}) {
  const raw = String(text || '').slice(0, MAX_TEXT_LEN);
  if (!raw || raw.trim().length < 2) {
    return { ok: true, engine: 'none', issues: [] };
  }
  const customSet = new Set(
    (Array.isArray(customWords) ? customWords : [])
      .map((w) => String(w || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const includeEnglish = Array.isArray(languages) && languages.some((l) => /^en/i.test(String(l)));

  if (!forceBuiltin) {
    const info = findHunspellDicts({ includeEnglish });
    if (info.hunspellAvailable && info.plDictPath && info.dictArg) {
      try {
        const masked = maskNonWordSpans(raw);
        const lines = masked.split(/\r?\n/);
        const origLines = raw.split(/\r?\n/);
        const issues = [];
        let lineBaseOffset = 0;

        for (let i = 0; i < lines.length && issues.length < MAX_ISSUES; i += 1) {
          const mLine = lines[i];
          const oLine = origLines[i] || mLine;
          if (mLine.trim().length >= 2) {
            const res = spawnSync('hunspell', ['-i', 'UTF-8', '-d', info.dictArg, '-a'], {
              input: `^${mLine}\n`,
              encoding: 'utf8',
              timeout: 1800,
              maxBuffer: 256 * 1024
            });
            if (res.status === 0 && typeof res.stdout === 'string') {
              const parsed = parseHunspellPipeOutput(res.stdout, mLine);
              for (const item of parsed) {
                if (issues.length >= MAX_ISSUES) break;
                if (isAcronymOrShort(item.word)) continue;
                if (customSet.has(item.word.toLowerCase())) continue;
                issues.push({
                  word: item.word,
                  offset: lineBaseOffset + item.offset,
                  length: item.length,
                  suggestions: item.suggestions
                });
              }
            }
          }
          lineBaseOffset += oLine.length + 1;
        }
        return { ok: true, engine: 'hunspell', issues };
      } catch {
        // Fall through to built-in Polish checker
      }
    }
  }

  const fallbackIssues = checkWithBuiltinPolish(raw, customSet);
  return { ok: true, engine: 'builtin', issues: fallbackIssues };
}

function applySpellcheckFix(text, offset, length, replacement) {
  const src = String(text || '');
  const rep = String(replacement || '');
  const start = Number(offset);
  const len = Number(length);
  if (!Number.isFinite(start) || !Number.isFinite(len) || start < 0 || len < 0 || start + len > src.length) {
    return src;
  }
  return src.slice(0, start) + rep + src.slice(start + len);
}

function applyAllSpellcheckFixes(text, issues) {
  let out = String(text || '');
  if (!Array.isArray(issues) || issues.length === 0) return out;
  const sorted = issues
    .filter((it) => it && Array.isArray(it.suggestions) && it.suggestions.length > 0 && Number.isFinite(it.offset) && Number.isFinite(it.length))
    .slice()
    .sort((a, b) => b.offset - a.offset);
  for (const it of sorted) {
    out = applySpellcheckFix(out, it.offset, it.length, it.suggestions[0]);
  }
  return out;
}

module.exports = {
  DICTIONARIES_DIR,
  BUILTIN_PL_TYPOS,
  CORE_PL_VOCAB,
  parseHunspellPipeOutput,
  findHunspellDicts,
  getSpellcheckEngineInfo,
  ensurePolishDictionaryAsync,
  checkWithBuiltinPolish,
  checkPolishText,
  applySpellcheckFix,
  applyAllSpellcheckFixes
};
