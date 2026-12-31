import { joinFit, lastPosition, unzipFit } from './fit.js';
import { byStart, findChains, pauseBetween } from './chains.js';

const KEY = 'garminApiKey';
const DAYS = 7;
const SPORTS = {
  walking: 'Chůze', hiking: 'Turistika', running: 'Běh', trail_running: 'Trailový běh', cycling: 'Kolo',
  road_biking: 'Silniční kolo', mountain_biking: 'Horské kolo', gravel_cycling: 'Gravel',
  cross_country_skiing_ws: 'Běžky', backcountry_skiing: 'Skialpy',
};

const $ = (id) => document.getElementById(id);
let token = null;
const files = new Map(); // activityId -> FIT bytes

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// --- Garmin API

async function call(path, options, unauthorized) {
  let response;
  try {
    response = await fetch(path, { cache: 'no-store', ...options });
  } catch {
    throw new Error('Nepodařilo se připojit. Zkontroluj internet.');
  }
  if (response.status === 401 || response.status === 403) {
    token = null;
    throw new Error(unauthorized);
  }
  if (response.status === 429) throw new Error('Garmin hlásí příliš mnoho dotazů. Zkus to za chvíli.');
  if (!response.ok) throw new Error(`Garmin vrátil chybu ${response.status}.`);
  return response;
}

async function garmin(path) {
  if (!token) {
    const response = await call('/api/token',
      { method: 'POST', headers: { Authorization: `ApiKey ${localStorage.getItem(KEY)}` } },
      'Garmin klíč nepřijal. Je neplatný, neúplný nebo vypršel. Smaž ho tlačítkem dole a vlož nový.');
    token = (await response.text()).trim();
  }
  return call(path, { headers: { Authorization: `Bearer ${token}` } }, 'Přihlášení ke Garminu vypršelo. Zkus to znovu.');
}

async function loadActivities() {
  const from = new Date();
  from.setDate(from.getDate() - DAYS);
  const day = new Intl.DateTimeFormat('sv-SE').format(from);
  return (await garmin(`/api/activities?startDate=${day}&limit=100`)).json();
}

async function downloadFit(id) {
  if (!files.has(id)) {
    const response = await garmin(`/api/file/${id}`);
    files.set(id, await unzipFit(new Uint8Array(await response.arrayBuffer())));
  }
  return files.get(id);
}

// Last GPS points of the activities that are followed by another one soon enough.
async function loadEnds(activities) {
  const ends = new Map();
  const sorted = byStart(activities);
  for (const [i, a] of sorted.entries()) {
    if (i + 1 === sorted.length || pauseBetween(a, sorted[i + 1]) === null) continue;
    try {
      const end = lastPosition(await downloadFit(a.activityId));
      if (end) ends.set(a.activityId, end);
    } catch (error) {
      console.warn('Cannot read the end of activity', a.activityId, error.message); // Garmin's own value is used
    }
  }
  return ends;
}

// --- formatting

const km = (meters) => ((meters ?? 0) / 1000).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' km';
const two = (n) => String(n).padStart(2, '0');

function duration(seconds) {
  const s = Math.round(seconds ?? 0);
  return `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

function pauseText(seconds) {
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const sport = (a) => SPORTS[a.activityType?.typeKey] ?? a.activityType?.typeKey ?? 'Aktivita';

function when(a) {
  const date = new Date(a.startTimeLocal.replace(' ', 'T'));
  return date.toLocaleString('cs-CZ', { weekday: 'short', day: 'numeric', month: 'numeric', hour: 'numeric', minute: '2-digit' });
}

// --- page

function setStatus(text, isError = false) {
  $('status').textContent = text;
  $('status').classList.toggle('error', isError);
}

function activityInfo(a) {
  return el('span', { className: 'info' },
    el('strong', { textContent: a.activityName ?? sport(a) }),
    el('span', { textContent: `${when(a)} · ${sport(a)}` }),
    el('span', { textContent: `${km(a.distance)} · ${duration(a.duration)}` }));
}

// Shows a link to the file in target and clicks it. The browser may block the automatic click
// (several downloads in a row, slow network), so the link stays for a manual one.
function offerFile(target, bytes, name, ...rest) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const link = el('a', { href: url, download: name, textContent: name });
  target.replaceChildren('Hotovo: ', link, ' (klepni, pokud se nestáhl sám). ', ...rest);
  link.click();
}

const fileName = (a, suffix = '') =>
  `${a.startTimeLocal.slice(0, 16).replace(' ', '_').replace(':', '')}_${a.activityType?.typeKey ?? 'activity'}${suffix}.fit`;

const stravaLink = (path, text) =>
  el('a', { href: `https://www.strava.com/${path}`, target: '_blank', rel: 'noopener', textContent: text });
const uploadLink = (text) => stravaLink('upload/select', text);

// Row with the activity and a button that saves its original file; content is the row's main part.
function activityRow(tag, a, content) {
  const button = el('button', { type: 'button', className: 'secondary', textContent: 'Stáhnout' });
  button.setAttribute('aria-label', `Stáhnout samostatně: ${a.activityName ?? sport(a)}, ${when(a)}`);
  const result = el('p', { className: 'result' });
  result.setAttribute('role', 'status');
  button.addEventListener('click', async () => {
    button.disabled = true;
    result.classList.remove('error');
    result.textContent = 'Stahuji…';
    try {
      const bytes = await downloadFit(a.activityId);
      offerFile(result, bytes, fileName(a), uploadLink('Nahrát na Stravu'));
    } catch (error) {
      result.classList.add('error');
      result.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
  return el(tag, { className: 'row' }, content, button, result);
}

function chainCard({ activities, links }) {
  const boxes = activities.map(() => el('input', { type: 'checkbox', checked: true }));
  const summary = el('p', { className: 'summary' });
  const button = el('button', { type: 'button', textContent: 'Spojit a stáhnout' });
  const result = el('p', { className: 'result' });
  result.setAttribute('role', 'status');

  const list = el('div', { className: 'parts' });
  activities.forEach((a, i) => {
    if (i > 0) {
      const { pause, distance } = links[i - 1];
      list.append(el('p', { className: 'link', textContent: `pauza ${pauseText(pause)}, posun ${Math.round(distance)} m` }));
    }
    list.append(activityRow('div', a, el('label', { className: 'activity' }, boxes[i], activityInfo(a))));
  });

  const selected = () => activities.filter((_, i) => boxes[i].checked);

  function refresh() {
    const chosen = selected();
    const first = boxes.findIndex((b) => b.checked);
    const last = boxes.findLastIndex((b) => b.checked);
    const hasGap = chosen.length > 0 && last - first + 1 !== chosen.length;
    button.disabled = chosen.length < 2 || hasGap;
    if (hasGap) summary.textContent = 'Vybrané části musí jít hned po sobě.';
    else if (chosen.length < 2) summary.textContent = 'Vyber aspoň dvě části.';
    else {
      const sum = (field) => chosen.reduce((total, a) => total + (a[field] ?? 0), 0);
      summary.textContent = `Celkem ${km(sum('distance'))} · ${duration(sum('duration'))}`;
    }
    result.replaceChildren();
  }

  async function join() {
    const chosen = selected();
    button.disabled = true;
    boxes.forEach((b) => { b.disabled = true; });
    result.classList.remove('error');
    try {
      const parts = [];
      for (const [i, a] of chosen.entries()) {
        result.textContent = `Stahuji část ${i + 1} z ${chosen.length}…`;
        parts.push(await downloadFit(a.activityId));
      }
      result.textContent = 'Spojuji…';
      const name = fileName(chosen[0], '_joined');
      offerFile(result, joinFit(parts), name, 'Nejdřív ', stravaLink('athlete/training', 'smaž ve Stravě původní části'),
        ' a pak ', uploadLink('nahraj spojený soubor'), '.');
    } catch (error) {
      result.classList.add('error');
      result.textContent = error.message;
    } finally {
      button.disabled = false;
      boxes.forEach((b) => { b.disabled = false; });
    }
  }

  boxes.forEach((b) => b.addEventListener('change', refresh));
  button.addEventListener('click', join);
  refresh();
  return el('section', { className: 'card' }, list, summary, button, result);
}

function render(activities, ends) {
  const chains = findChains(activities, ends);
  const joinable = chains.filter((c) => c.activities.length > 1);
  const single = chains.filter((c) => c.activities.length === 1);
  $('chains').replaceChildren(...joinable.map(chainCard));
  $('singles').replaceChildren(...single.map((c) => activityRow('li', c.activities[0], activityInfo(c.activities[0]))));
  $('singlesBox').hidden = single.length === 0;
  if (activities.length === 0) setStatus(`Za posledních ${DAYS} dní tu nejsou žádné aktivity.`);
  else setStatus(joinable.length ? '' : 'Žádné aktivity na sebe nenavazují.');
}

async function refreshList() {
  $('reload').disabled = true;
  $('chains').replaceChildren();
  $('singlesBox').hidden = true;
  setStatus('Načítám aktivity…');
  try {
    const activities = await loadActivities();
    render(activities, await loadEnds(activities));
  } catch (error) {
    setStatus(error.message, true);
  } finally {
    $('reload').disabled = false;
  }
}

function showPage() {
  const hasKey = Boolean(localStorage.getItem(KEY));
  $('setup').hidden = hasKey;
  $('main').hidden = !hasKey;
  if (hasKey) refreshList();
}

$('keyForm').addEventListener('submit', (event) => {
  event.preventDefault();
  const value = $('key').value.trim();
  if (!value) return;
  localStorage.setItem(KEY, value);
  $('key').value = '';
  token = null;
  showPage();
});
$('reload').addEventListener('click', refreshList);
$('forget').addEventListener('click', () => {
  localStorage.removeItem(KEY);
  token = null;
  files.clear();
  $('chains').replaceChildren();
  $('singles').replaceChildren();
  showPage();
});

showPage();
