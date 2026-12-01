'use strict';

/* =========================================================================
 * Arbre familial — application web mobile, sans dépendance ni serveur.
 *
 * Modèle de données (une personne) :
 *   { id, firstName, middleNames, lastName, sex: 'M'|'F'|'U',
 *     birthDate, birthPlace, deathDate, deathPlace,   // dates : 'AAAA', 'AAAA-MM' ou 'AAAA-MM-JJ'
 *     fatherId, motherId, spouseIds: [], notes }
 *
 * Les frères/sœurs et les enfants ne sont pas stockés : ils sont déduits
 * des liens père/mère. Les conjoints sont toujours enregistrés des deux côtés.
 * ========================================================================= */

const STORAGE_KEY = 'arbre-familial:v1';
const FORMAT_VERSION = 1;
const CONFIG = window.APP_CONFIG || {};
const SHARED = Boolean(CONFIG.firebase);

/* ----------------------------- Stockage -------------------------------- */
// Mode local : localStorage. Mode partagé : Firestore (voir cloud.js), qui garde aussi
// une copie locale pour fonctionner hors connexion.

const PHOTO_KEY = 'arbre-familial:photos';
let people = SHARED ? [] : load();
let localPhotos = SHARED ? {} : loadJson(PHOTO_KEY, {}); // mode local : { idPhoto: image en data URL }
let cloud = null; // module cloud.js en mode partagé
let account = null; // utilisateur connecté (mode partagé)
let role = SHARED ? null : 'admin'; // en mode local, on a tous les droits
// Droits : viewer = consulter ; family = modifier sa fiche, ses ancêtres et ses descendants directs
// (« sa lignée », à partir de « ma fiche ») ; editor = tout modifier ; admin = en plus gérer les membres.
const canWrite = () => ['family', 'editor', 'admin'].includes(role); // peut modifier au moins une fiche
const canEditAll = () => role === 'editor' || role === 'admin';
/** Peut modifier cette fiche ? Rôle « family » : sa fiche, ses ancêtres et ses descendants directs. */
function canEditPerson(id) {
  if (canEditAll()) return true;
  if (role !== 'family' || !meId || !id) return false;
  return id === meId || isAncestor(id, meId) || isAncestor(meId, id);
}

function loadJson(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) || fallback;
  } catch {
    return fallback;
  }
}

function load() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const data = raw ? JSON.parse(raw) : null;
    return Array.isArray(data?.people) ? data.people.map(normalize) : [];
  } catch {
    return [];
  }
}

function save() {
  if (SHARED) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: FORMAT_VERSION, people }));
    // On ne garde que les photos encore utilisées.
    const used = new Set(people.map((p) => p.photo).filter(Boolean));
    for (const id of Object.keys(localPhotos)) if (!used.has(id)) delete localPhotos[id];
    localStorage.setItem(PHOTO_KEY, JSON.stringify(localPhotos));
  } catch {
    toast('Impossible d’enregistrer : le stockage du téléphone est plein ou indisponible.');
  }
}

function normalize(p) {
  return {
    id: String(p.id || newId()),
    firstName: String(p.firstName || '').trim(),
    lastName: String(p.lastName || '').trim(),
    middleNames: String(p.middleNames || '').trim(), // autres prénoms (ex. « Pierre Daniel »)
    sex: ['M', 'F'].includes(p.sex) ? p.sex : 'U',
    birthDate: p.birthDate || '',
    birthPlace: String(p.birthPlace || '').trim(),
    // Nationalité (code pays ISO : BE, FR…). Le nom technique « birthCountry » est conservé
    // pour ne pas toucher aux données ni aux règles Firestore déjà en place.
    birthCountry: /^[A-Z]{2}$/.test(p.birthCountry || '') ? p.birthCountry : '',
    deathPlace: String(p.deathPlace || '').trim(),
    deceased: p.deceased === true, // décédé·e même sans date ni lieu connus
    deathDate: p.deathDate || '',
    occupation: String(p.occupation || '').trim(), // métier
    fatherId: p.fatherId || '',
    motherId: p.motherId || '',
    spouseIds: Array.isArray(p.spouseIds) ? [...new Set(p.spouseIds.map(String))] : [],
    // Conjoints dont la personne est séparée (sous-ensemble de spouseIds, enregistré des deux côtés).
    separatedIds: Array.isArray(p.separatedIds) ? [...new Set(p.separatedIds.map(String))] : [],
    notes: String(p.notes || ''),
    photo: String(p.photo || ''), // identifiant de la photo ('' = pas de photo)
  };
}

function newId() {
  return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

const byId = (id) => people.find((p) => p.id === id);

/**
 * Applique une modification puis l'enregistre. `apply` modifie le tableau `people` ;
 * on compare avant/après pour savoir quelles fiches ont changé. En mode partagé,
 * ces changements partent dans Firestore avec une entrée d'historique (`label`).
 */
function mutate(label, apply) {
  const before = new Map(people.map((p) => [p.id, JSON.stringify(p)]));
  apply();
  const changes = [];
  const ids = new Set([...before.keys(), ...people.map((p) => p.id)]);
  for (const id of ids) {
    const b = before.get(id) || null;
    const a = byId(id) ? JSON.stringify(byId(id)) : null;
    if (a !== b) changes.push({ id, before: b && JSON.parse(b), after: a && JSON.parse(a) });
  }
  if (!changes.length) return;
  if (cloud) cloud.commit(changes, label).catch((e) => toast(e.message));
  else save();
}

/** Remet les liens en cohérence : conjoints réciproques, plus de lien vers une fiche disparue. */
function repairLinks() {
  for (const p of people) {
    if (p.fatherId && !byId(p.fatherId)) p.fatherId = '';
    if (p.motherId && !byId(p.motherId)) p.motherId = '';
    p.spouseIds = p.spouseIds.filter((sid) => sid !== p.id && byId(sid));
    for (const sid of p.spouseIds) {
      const s = byId(sid);
      if (!s.spouseIds.includes(p.id)) s.spouseIds.push(p.id);
      if (p.separatedIds.includes(sid) && !s.separatedIds.includes(p.id)) s.separatedIds.push(p.id);
    }
    p.separatedIds = p.separatedIds.filter((sid) => p.spouseIds.includes(sid));
  }
}

/* ------------------------------ Parenté -------------------------------- */

const childrenOf = (id) => people.filter((p) => p.fatherId === id || p.motherId === id);
const parentsOf = (p) => [byId(p.fatherId), byId(p.motherId)].filter(Boolean);
const spousesOf = (p) => p.spouseIds.map(byId).filter(Boolean);

function siblingsOf(p) {
  return people.filter(
    (o) =>
      o.id !== p.id &&
      ((p.fatherId && o.fatherId === p.fatherId) || (p.motherId && o.motherId === p.motherId))
  );
}

/** Vrai si `ancestorId` est un ancêtre de la personne `id`. */
function isAncestor(ancestorId, id, seen = new Set()) {
  const p = byId(id);
  if (!p || seen.has(id)) return false;
  seen.add(id);
  return [p.fatherId, p.motherId].some(
    (pid) => pid && (pid === ancestorId || isAncestor(ancestorId, pid, seen))
  );
}

/* ------------------------------- Dates --------------------------------- */

/**
 * Accepte JJ/MM/AAAA, MM/AAAA, AAAA et AAAA-MM-JJ, avec / . - ou espace comme séparateur,
 * ou les chiffres seuls (28021974, 021974) car le clavier numérique des téléphones n'a pas toujours « / ».
 */
function parseDate(input) {
  const s = String(input || '').trim();
  if (!s) return '';
  let m;
  let y, mo, d;
  if ((m = s.match(/^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/))) [, y, mo, d] = m;
  else if ((m = s.match(/^(\d{2})(\d{2})(\d{4})$/))) [, d, mo, y] = m;
  else if ((m = s.match(/^(\d{2})(\d{4})$/))) [, mo, y] = m;
  else if ((m = s.match(/^(\d{1,2})[/.\-\s,]+(\d{1,2})[/.\-\s,]+(\d{4})$/))) [, d, mo, y] = m;
  else if ((m = s.match(/^(\d{1,2})[/.\-\s,]+(\d{4})$/))) [, mo, y] = m;
  else return null;

  if (mo && (mo < 1 || mo > 12)) return null;
  if (d) {
    const dt = new Date(Date.UTC(+y, mo - 1, +d));
    if (dt.getUTCMonth() !== mo - 1) return null; // ex. 31/02
  }
  return [y, mo && mo.padStart(2, '0'), d && d.padStart(2, '0')].filter(Boolean).join('-');
}

function formatDate(iso) {
  if (!iso) return '';
  return iso.split('-').reverse().join('/');
}

const year = (iso) => (iso ? iso.slice(0, 4) : '');

/** Décédé·e : case cochée, ou date ou lieu de décès renseigné. */
const isDeceased = (p) => Boolean(p.deceased || p.deathDate || p.deathPlace);

/** Petite croix après le nom des personnes décédées. */
const deathMark = (p) => (isDeceased(p) ? ' <span class="dagger" title="Décédé·e">†</span>' : '');

function lifespan(p) {
  const b = year(p.birthDate);
  const d = year(p.deathDate);
  if (isDeceased(p)) return b || d ? `${b || '?'} – ${d || '?'}` : '';
  return b ? `né${p.sex === 'F' ? 'e' : ''} en ${b}` : '';
}

/** Âge actuel, ou âge au décès. « ≈ » quand la date est incomplète. */
function ageText(p) {
  if (!p.birthDate) return '';
  const [by, bm, bd] = p.birthDate.split('-').map(Number);
  const end = p.deathDate || new Date().toISOString().slice(0, 10);
  const [ey, em, ed] = end.split('-').map(Number);
  let age = ey - by;
  if (bm && em && (em < bm || (em === bm && bd && ed && ed < bd))) age--;
  const approx = !bm || !em || (!bd && em === bm) ? '≈' : '';
  if (age < 0 || (!p.deathDate && (isDeceased(p) || age > 110))) return '';
  return p.deathDate ? `décédé${p.sex === 'F' ? 'e' : ''} à ${approx}${age} ans` : `${approx}${age} ans`;
}

/* -------------------------------- Pays ---------------------------------- */
// Codes ISO 3166 ; noms en français fournis par le navigateur. Le drapeau est un emoji
// (affiché sur Android, iPhone et Mac ; Windows montre les deux lettres à la place).
const COUNTRY_CODES = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'.split(' ');
let regionNames = null;
try { regionNames = new Intl.DisplayNames(['fr'], { type: 'region' }); } catch { /* navigateur ancien */ }
const countryName = (code) => (code && regionNames?.of(code)) || code || '';
const flag = (code) => (code ? String.fromCodePoint(...[...code].map((c) => 0x1f1a5 + c.charCodeAt(0))) : '');

/* ------------------------------ Utilitaires ----------------------------- */

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );
}

const fullName = (p) => `${p.firstName} ${p.lastName}`.trim();
/** Nom complet avec tous les prénoms, pour la fiche et les infobulles. */
const completeName = (p) => [p.firstName, p.middleNames, p.lastName].filter(Boolean).join(' ');
const initials = (p) => ((p.firstName[0] || '') + (p.lastName[0] || '')).toUpperCase();

function sortPeople(list) {
  return [...list].sort(
    (a, b) =>
      a.lastName.localeCompare(b.lastName, 'fr') ||
      a.firstName.localeCompare(b.firstName, 'fr') ||
      (a.birthDate || '').localeCompare(b.birthDate || '')
  );
}

/** Recherche insensible à la casse et aux accents. */
const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * Recherche rapide par début de nom ou de prénom : chaque mot tapé doit être le début
 * d'un des prénoms ou noms (« jea dup » trouve Jean Dupont, « pi » trouve Jean-Pierre).
 * Renvoie null si la recherche est vide.
 */
function nameMatcher(query) {
  const words = fold(query).split(/[\s\-'’.,]+/).filter(Boolean);
  if (!words.length) return null;
  return (p) => {
    const parts = fold(`${p.firstName} ${p.middleNames} ${p.lastName}`).split(/[\s\-'’.,]+/).filter(Boolean);
    return words.every((w) => parts.some((x) => x.startsWith(w)));
  };
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2800);
}

/* -------------------------------- Photos -------------------------------- */
// Chaque photo a un identifiant ; la fiche de la personne ne garde que cet identifiant.
// Mode local : photos dans localStorage. Mode partagé : collection « photos » de Firestore,
// chargées seulement quand elles sont affichées.

const photoCache = new Map(); // idPhoto -> Promise<data URL | ''>

function loadPhoto(id) {
  if (!photoCache.has(id)) {
    photoCache.set(
      id,
      cloud ? cloud.getPhoto(id).catch(() => '') : Promise.resolve(localPhotos[id] || '')
    );
  }
  return photoCache.get(id);
}

/** Avatar rond : la photo si elle existe, sinon les initiales. */
function avatarHtml(p, cls = 'avatar') {
  const img = p.photo ? `<img data-photo="${esc(p.photo)}" alt="">` : '';
  return `<span class="${cls} ${p.sex}">${img}<span class="initials">${esc(initials(p))}</span></span>`;
}

/** Remplit les <img data-photo> d'un bloc une fois les photos chargées. */
function hydratePhotos(root) {
  for (const img of root.querySelectorAll('img[data-photo]:not([src])')) {
    loadPhoto(img.dataset.photo).then((url) => {
      if (url) img.src = url;
    });
  }
}

/** Recadre en carré et réduit la photo (≈ 20 Ko) pour qu'elle reste légère à stocker et à charger. */
function resizePhoto(file, size = 320) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      canvas.getContext('2d').drawImage(
        img,
        (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side,
        0, 0, size, size
      );
      URL.revokeObjectURL(img.src);
      resolve(canvas.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => reject(new Error('Image illisible.'));
    img.src = URL.createObjectURL(file);
  });
}

async function setPhoto(personId, file) {
  const p = byId(personId);
  if (!p || !canEditPerson(personId)) return;
  let url;
  try {
    url = await resizePhoto(file);
  } catch (e) {
    return toast(e.message);
  }
  const photoId = 'ph' + newId().slice(1);
  photoCache.set(photoId, Promise.resolve(url));
  if (cloud) cloud.savePhoto(photoId, url, personId).catch((e) => toast(e.message));
  else localPhotos[photoId] = url;
  mutate(`Photo de ${fullName(p)}`, () => (p.photo = photoId));
  toast('Photo enregistrée');
  route(true);
}

// Téléphone ou tablette : on propose aussi l'appareil photo (capture), en plus de la galerie.
const hasCamera = matchMedia('(pointer: coarse)').matches;
/** Boutons « Prendre une photo » (si écran tactile) et « Choisir une image » ; `attr` = attribut de l'input. */
function photoButtons(attr, hasPhoto) {
  return `${hasCamera ? `<label class="btn small-btn">📷 Prendre une photo
      <input type="file" accept="image/*" capture="environment" ${attr} hidden></label>` : ''}
    <label class="btn small-btn">🖼️ ${hasPhoto ? 'Changer d’image' : 'Choisir une image'}
      <input type="file" accept="image/*" ${attr} hidden></label>`;
}

function removePhoto(personId) {
  const p = byId(personId);
  if (!p || !canEditPerson(personId)) return;
  if (!confirm(`Retirer la photo de ${fullName(p)} ?`)) return;
  mutate(`Photo retirée : ${fullName(p)}`, () => (p.photo = ''));
  route(true);
}

/* ------------------------------ Navigation ------------------------------ */
// L'URL (#/liste, #/arbre, #/personne/<id>) permet au bouton « retour » du téléphone de fonctionner.

function route(keepScroll = false) {
  document.body.classList.toggle('can-edit', canWrite());
  document.body.classList.toggle('can-edit-all', canEditAll());
  document.body.classList.toggle('is-admin', role === 'admin');
  document.body.classList.toggle('shared', SHARED);
  // Mode partagé : tant qu'on n'est pas connecté avec un accès, on montre l'écran de connexion.
  const locked = SHARED && !role;
  document.body.classList.toggle('locked', locked);
  if (locked) return showView('login', null, keepScroll);

  const [, view, id] = location.hash.split('/');
  if (view === 'personne' && byId(id)) showView('person', id, keepScroll);
  else if (view === 'arbre') showView('tree', null, keepScroll);
  else if (view === 'historique' && SHARED) showView('history', null, keepScroll);
  else showView('list', null, keepScroll);
}

function showView(name, id, keepScroll) {
  $$('.view').forEach((v) => v.classList.remove('active'));
  $(`#view-${name}`).classList.add('active');
  document.body.dataset.view = name;
  $$('.tab').forEach((t) =>
    t.classList.toggle('active', t.dataset.view === (name === 'tree' ? 'tree' : 'list'))
  );
  if (name !== 'history') stopHistory();
  if (name === 'login') renderLogin();
  if (name === 'list') renderList();
  if (name === 'person') renderPerson(id);
  if (name === 'tree') renderTree();
  if (name === 'history') startHistory();
  if (!keepScroll) window.scrollTo(0, 0);
}

const go = (hash) => (location.hash = hash);

/* ------------------------------- Rendu ---------------------------------- */

function renderList() {
  const q = fold($('#search').value.trim());
  const list = sortPeople(people).filter(
    (p) => !q || fold(`${p.firstName} ${p.middleNames} ${p.lastName} ${p.birthPlace} ${countryName(p.birthCountry)} ${p.deathPlace} ${p.occupation}`).includes(q)
  );
  $('#personList').innerHTML = list
    .map(
      (p) => `
      <li class="person-item" data-id="${esc(p.id)}">
        ${avatarHtml(p)}
        <span>
          <span class="name">${esc(fullName(p))}${deathMark(p)}</span><br>
          <span class="meta">${esc([lifespan(p), p.birthPlace, flag(p.birthCountry)].filter(Boolean).join(' · '))}</span>
        </span>
      </li>`
    )
    .join('');
  $('#emptyMsg').hidden = people.length > 0;
  $('#count').textContent = people.length
    ? `${list.length} personne${list.length > 1 ? 's' : ''}${q ? ' trouvée' + (list.length > 1 ? 's' : '') : ''}`
    : '';
  hydratePhotos($('#personList'));
}

function chips(list, note = () => '') {
  if (!list.length) return '<span class="muted">—</span>';
  return `<div class="chips">${sortPeople(list)
    .map((p) => `<button class="chip" data-goto="${esc(p.id)}">${esc(fullName(p))}${deathMark(p)}${note(p) ? ` <span class="muted">· ${note(p)}</span>` : ''}</button>`)
    .join('')}</div>`;
}

/** État d'une union, vu depuis la fiche de p : séparés, ou veuf / veuve. */
function unionNote(p, s) {
  if (p.separatedIds.includes(s.id)) return 'séparés';
  if (isDeceased(s) && !isDeceased(p)) return p.sex === 'F' ? 'veuve' : p.sex === 'M' ? 'veuf' : 'veuvage';
  return '';
}

function meButton(p) {
  // Rôle « sa lignée » : la fiche choisie fixe ce qu'on peut modifier ; seul l'administrateur peut la changer.
  if (role === 'family' && meId) return p.id === meId ? '<span class="btn me-on" aria-disabled="true">★ Ma fiche</span>' : '';
  return `<button class="btn${p.id === meId ? ' me-on' : ''}" data-me="${esc(p.id)}" title="L’application s’ouvrira sur cette fiche">${p.id === meId ? '★ Ma fiche (retirer)' : '☆ C’est moi'}</button>`;
}

function renderPerson(id) {
  const p = byId(id);
  const facts = [
    ['Naissance', [formatDate(p.birthDate), p.birthPlace].filter(Boolean).join(' à ')],
    ['Nationalité', p.birthCountry ? `${flag(p.birthCountry)} ${countryName(p.birthCountry)}` : ''],
    ['Décès', [formatDate(p.deathDate), p.deathPlace].filter(Boolean).join(' à ') || (p.deceased ? 'date inconnue' : '')],
    ['Âge', ageText(p)],
    ['Métier', p.occupation],
    ['Sexe', { M: 'Homme', F: 'Femme' }[p.sex] || ''],
  ].filter(([, v]) => v);

  $('#view-person').innerHTML = `
    <button class="back" data-back>← Retour</button>
    <div class="card person-head">
      ${avatarHtml(p, 'avatar big')}
      <h2>${esc(completeName(p))}${deathMark(p)}</h2>
      ${canEditPerson(p.id) ? `<div class="photo-actions">${photoButtons(`data-photo-input="${esc(p.id)}"`, p.photo)}
        ${p.photo ? `<button class="btn small-btn" data-photo-remove="${esc(p.id)}">Retirer</button>` : ''}
      </div>` : ''}
      ${facts.length ? `<dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
      ${p.notes ? `<p>${esc(p.notes).replace(/\n/g, '<br>')}</p>` : ''}
    </div>
    <div class="card"><h3>Parents</h3>${chips(parentsOf(p))}</div>
    <div class="card"><h3>Conjoint(s)</h3>${chips(spousesOf(p), (s) => unionNote(p, s))}</div>
    <div class="card"><h3>Enfants</h3>${chips(childrenOf(p.id))}</div>
    <div class="card"><h3>Frères et sœurs</h3>${chips(siblingsOf(p))}</div>
    <div class="actions">
      ${canEditPerson(p.id) ? `<button class="btn primary" data-edit="${esc(p.id)}">Modifier</button>
      <button class="btn" data-add-child="${esc(p.id)}">+ Ajouter un enfant</button>` : ''}
      <button class="btn" data-show-tree="${esc(p.id)}">Voir dans l’arbre</button>
      ${meButton(p)}
      ${canEditAll() ? `<button class="btn danger" data-delete="${esc(p.id)}">Supprimer</button>` : ''}
    </div>`;
  hydratePhotos($('#view-person'));
}

/* -------------------------------- Arbre --------------------------------- */

const sortByBirth = (list) =>
  [...list].sort((a, b) => (a.birthDate || '9999').localeCompare(b.birthDate || '9999'));

// Réglages d'affichage de l'arbre, mémorisés sur ce téléphone.
const PREFS_KEY = 'arbre-familial:affichage';
const FIELD_LABELS = { photo: 'Photo', flag: 'Drapeau de la nationalité', cross: 'Croix † des personnes décédées', years: 'Années', birth: 'Date de naissance', place: 'Lieu de naissance', deathPlace: 'Lieu de décès', age: 'Âge', job: 'Métier' };
const prefs = { depth: 2, mode: 'all', fields: ['photo', 'flag', 'cross', 'years'], ...loadJson(PREFS_KEY, {}) };
// Réglages enregistrés avant l'ajout d'une option affichée par défaut : on l'active une fois.
if (!prefs.v) { prefs.v = 2; if (!prefs.fields.includes('flag')) prefs.fields.push('flag'); }
if (prefs.v < 3) { prefs.v = 3; if (!prefs.fields.includes('cross')) prefs.fields.push('cross'); }
const savePrefs = () => {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* préférence non mémorisée */ }
};

let treeRootId = '';
let treeView = null;

// « Ma fiche » : la personne de l'arbre qui représente l'utilisateur. L'application s'ouvre
// sur l'arbre centré sur elle. Mode partagé : enregistrée sur le compte (fiche membre), donc
// valable sur tous ses appareils ; copie locale pour l'ouverture hors ligne. Mode local : ce téléphone.
const ME_KEY = 'arbre-familial:moi';
let meId = loadJson(ME_KEY, '');
let treeRootAuto = true; // la personne centrale n'a pas encore été choisie par l'utilisateur

function applyMe(id) {
  meId = id || '';
  try { localStorage.setItem(ME_KEY, JSON.stringify(meId)); } catch { /* non mémorisé */ }
  if (meId && treeRootAuto && byId(meId)) {
    treeRootId = meId;
    // Ouverture de l'application (aucune page demandée) : on va sur l'arbre centré sur « ma fiche ».
    if (!location.hash.replace(/^#\/?/, '')) {
      history.replaceState(null, '', '#/arbre');
      route(true);
    } else if (document.body.dataset.view === 'tree') renderTree();
  }
}

function setMe(id, { quiet = false } = {}) {
  const next = meId === id ? '' : id;
  applyMe(next);
  if (cloud) cloud.setMyPerson(next).catch((e) => toast(e.message));
  if (cloud) updatePresence();
  if (!quiet) toast(next ? 'C’est noté : l’application s’ouvrira sur votre fiche' : 'Ce n’est plus votre fiche de départ');
  route(true);
}

function treeCardHtml(p, fields) {
  const lines = [];
  if (fields.has('years')) lines.push(lifespan(p));
  if (fields.has('birth')) lines.push(p.birthDate ? `° ${formatDate(p.birthDate)}` : '');
  if (fields.has('place')) lines.push(p.birthPlace);
  if (fields.has('deathPlace')) lines.push(p.deathPlace ? `† ${p.deathPlace}` : '');
  if (fields.has('age')) lines.push(ageText(p));
  if (fields.has('job')) lines.push(p.occupation);
  return `
    ${fields.has('cross') && isDeceased(p) ? `<span class="card-cross" title="Décédé${p.sex === 'F' ? 'e' : ''}">†</span>` : ''}
    ${fields.has('flag') && p.birthCountry ? `<span class="card-flag" title="Nationalité : ${esc(countryName(p.birthCountry))}">${flag(p.birthCountry)}</span>` : ''}
    ${fields.has('photo') ? avatarHtml(p, 'avatar card-photo') : ''}
    <span class="card-first">${esc(p.firstName)}</span>
    <span class="card-last">${esc(p.lastName)}</span>
    ${lines.map((l) => `<span class="card-line">${esc(l) || '&nbsp;'}</span>`).join('')}`;
}

function cardTitle(p) {
  return [completeName(p), lifespan(p), p.birthPlace].filter(Boolean).join(' · ');
}

function initTree() {
  treeView = createTreeView($('#treeViewport'), {
    people: () => people,
    depth: () => prefs.depth,
    mode: () => prefs.mode,
    fields: () => new Set(prefs.fields),
    cardHtml: treeCardHtml,
    title: cardTitle,
    afterRender: hydratePhotos,
    onFocus: (id) => focusTree(id),
    onOpen: (id) => go(`#/personne/${id}`),
  });

  // Boîte à outils
  $('#toolsBtn').addEventListener('click', () => {
    const panel = $('#toolsPanel');
    panel.hidden = !panel.hidden;
    $('#toolsBtn').setAttribute('aria-expanded', String(!panel.hidden));
  });
  $('#depthRange').addEventListener('input', (e) => {
    prefs.depth = +e.target.value;
    savePrefs();
    renderToolbox();
    treeView.show(treeRootId, { recenter: false });
    updateTreeInfo();
  });
  $('#modeSeg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    prefs.mode = b.dataset.mode;
    savePrefs();
    renderToolbox();
    treeView.show(treeRootId, { recenter: false });
    updateTreeInfo();
  });
  $('#fieldToggles').addEventListener('change', (e) => {
    const f = e.target.value;
    prefs.fields = e.target.checked ? [...new Set([...prefs.fields, f])] : prefs.fields.filter((x) => x !== f);
    savePrefs();
    treeView.refresh();
  });
  $('.tree-zoom').addEventListener('click', (e) => {
    const a = e.target.closest('[data-zoom]')?.dataset.zoom;
    if (a === 'back' && treeView.previous) focusTree(treeView.previous, { back: true });
    if (a === 'in') treeView.zoom(1.25);
    if (a === 'out') treeView.zoom(0.8);
    if (a === 'fit') treeView.fit();
    if (a === 'center') treeView.center();
  });
  $('#treeRoot').addEventListener('change', (e) => focusTree(e.target.value));
  // Recherche rapide : les cartes qui ne correspondent pas disparaissent au fil de la frappe.
  $('#treeSearch').addEventListener('input', applyTreeSearch);
  $('#treeSearch').addEventListener('focus', updateTreeInfo);
  $('#treeSearch').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.target.value = ''; applyTreeSearch(); }
  });
  $('#treeSuggest').addEventListener('click', (e) => {
    const id = e.target.closest('[data-suggest]')?.dataset.suggest;
    if (id) focusTree(id);
  });
  // Toucher l'arbre referme la boîte à outils ; l'aide disparaît après la première utilisation.
  $('#treeViewport').addEventListener('pointerdown', () => {
    if (!$('#toolsPanel').hidden) $('#toolsBtn').click();
    $('#treeSuggest').hidden = true;
    $('.tree-hint').classList.add('seen');
  });
  renderToolbox();
}

const DEPTH_HELP = {
  all: ['la personne seule', 'conjoints, parents, frères et sœurs, enfants', '+ grands-parents, oncles et tantes, petits-enfants, neveux…'],
  anc: ['la personne seule', 'ses parents', 'ses grands-parents'],
  desc: ['la personne et ses conjoints', 'ses enfants', 'ses petits-enfants'],
};

function renderToolbox() {
  $('#depthRange').value = prefs.depth;
  $('#depthValue').textContent = prefs.depth;
  const help = DEPTH_HELP[prefs.mode];
  $('#depthHelp').textContent = help[prefs.depth] || `${prefs.depth} générations / liens autour de la personne`;
  $$('#modeSeg [data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === prefs.mode));
  $('#fieldToggles').innerHTML = Object.entries(FIELD_LABELS)
    .map(([k, v]) => `<label class="toggle"><input type="checkbox" value="${k}"${prefs.fields.includes(k) ? ' checked' : ''}><span>${v}</span></label>`)
    .join('');
}

/** Centre l'arbre sur une personne (toucher une carte, liste déroulante, suggestion, retour). */
function focusTree(id, { back = false } = {}) {
  treeRootId = id;
  treeRootAuto = false;
  $('#treeRoot').value = id;
  treeView.show(id, { back });
  updateTreeInfo();
}

function applyTreeSearch() {
  if (!treeView) return;
  treeView.setFilter(nameMatcher($('#treeSearch').value));
  updateTreeInfo();
}

function updateTreeInfo() {
  const n = treeView.count;
  const match = nameMatcher($('#treeSearch').value);
  if (match) {
    const k = treeView.matchCount;
    $('#treeInfo').textContent = `${k} sur ${n} personne${n > 1 ? 's' : ''} affichée${n > 1 ? 's' : ''}`;
    // Personnes qui correspondent mais ne sont pas dans la partie affichée : on propose de les centrer.
    const others = sortPeople(people.filter((p) => match(p) && !treeView.has(p.id)));
    $('#treeSuggest').innerHTML = others.length
      ? `<li class="suggest-title">${k ? 'Ailleurs dans l’arbre' : 'Pas dans l’affichage — centrer sur :'}</li>` +
        others.slice(0, 6).map((p) => `<li><button type="button" data-suggest="${esc(p.id)}">${esc(sortName(p))}<span class="muted"> ${esc(lifespan(p))}</span></button></li>`).join('') +
        (others.length > 6 ? `<li class="suggest-title">… et ${others.length - 6} autre${others.length > 7 ? 's' : ''} — précisez</li>` : '')
      : '';
    $('#treeSuggest').hidden = !others.length;
  } else {
    $('#treeInfo').textContent = n > 1 ? `${n} personnes affichées` : '';
    $('#treeSuggest').hidden = true;
  }
  $('#treeBackBtn').disabled = !treeView.previous;
}

function renderTree() {
  if (!treeView) initTree();
  if (!byId(treeRootId)) {
    // Par défaut : « ma fiche », sinon la personne la plus ancienne sans parents connus.
    const roots = sortByBirth(people.filter((p) => !parentsOf(p).length));
    treeRootId = byId(meId) ? meId : (roots[0] || people[0] || {}).id || '';
  }
  $('#treeRoot').innerHTML = sortPeople(people)
    .map((p) => `<option value="${esc(p.id)}"${p.id === treeRootId ? ' selected' : ''}>${esc(sortName(p))}</option>`)
    .join('');
  $('#treeEmpty').hidden = Boolean(treeRootId);
  // La vue doit être visible pour mesurer l'écran : on attend l'affichage.
  requestAnimationFrame(() => {
    treeView.show(treeRootId, { recenter: treeView.focusId !== treeRootId });
    updateTreeInfo();
  });
}

/* ----------------------------- Formulaire ------------------------------- */

const dialog = $('#personDialog');
const form = $('#personForm');

/** Liste des pays : ceux déjà utilisés dans l'arbre en premier, puis tous par ordre alphabétique. */
// Photo choisie dans le formulaire : enregistrée après la fiche (il faut son identifiant).
let formPhotoFile = null;
function renderFormPhoto(person) {
  const preview = formPhotoFile
    ? `<span class="avatar"><img src="${URL.createObjectURL(formPhotoFile)}" alt=""></span>`
    : person ? avatarHtml(person) : '<span class="avatar">?</span>';
  $('#formPhoto').innerHTML = `${preview}<span class="form-photo-btns">${photoButtons('data-form-photo', formPhotoFile || person?.photo)}</span>`;
  if (!formPhotoFile && person) hydratePhotos($('#formPhoto'));
}
$('#formPhoto').addEventListener('change', (e) => {
  if (!('formPhoto' in e.target.dataset) || !e.target.files[0]) return;
  formPhotoFile = e.target.files[0];
  renderFormPhoto(byId(form.personId.value));
});

function fillCountries(selected) {
  const opt = (c) => `<option value="${c}"${c === selected ? ' selected' : ''}>${flag(c)} ${esc(countryName(c))}</option>`;
  const byName = (a, b) => countryName(a).localeCompare(countryName(b), 'fr');
  const used = [...new Set(people.map((p) => p.birthCountry).filter(Boolean))].sort(byName);
  form.birthCountry.innerHTML =
    '<option value="">— nationalité —</option>' +
    (used.length ? `<optgroup label="Déjà dans l’arbre">${used.map(opt).join('')}</optgroup>` : '') +
    `<optgroup label="Tous les pays">${[...COUNTRY_CODES].sort(byName).map(opt).join('')}</optgroup>`;
}

/** « Nom Prénom » : les listes de choix sont classées par nom de famille. */
const sortName = (p) => `${p.lastName} ${p.firstName}`.trim();

function fillSelect(select, candidates, selected, emptyLabel) {
  const sel = new Set([].concat(selected || []));
  select.innerHTML =
    (emptyLabel ? `<option value="">${emptyLabel}</option>` : '') +
    sortPeople(candidates)
      .map((p) => {
        const y = year(p.birthDate);
        return `<option value="${esc(p.id)}"${sel.has(p.id) ? ' selected' : ''}>${esc(sortName(p))}${y ? ` (${y})` : ''}</option>`;
      })
      .join('');
}

/* Liens possibles : on ne propose pas les personnes qui ne peuvent pas être le père, la mère
   ou le conjoint de la personne en cours de saisie. Les dates ne servent que si elles sont connues. */
const yearNum = (iso) => (iso ? +iso.slice(0, 4) : 0);
const MIN_PARENT_AGE = 12;

function canBeParent(o, child, role) {
  if (o.id === child.id) return false;
  if (role === 'father' ? o.sex === 'F' : o.sex === 'M') return false;
  if (child.id && isAncestor(child.id, o.id)) return false; // un descendant ne peut pas être un parent
  if (child.spouseIds.includes(o.id)) return false;
  if ((child.fatherId && o.fatherId === child.fatherId) || (child.motherId && o.motherId === child.motherId)) return false; // frère ou sœur
  const cb = yearNum(child.birthDate);
  const ob = yearNum(o.birthDate);
  if (cb && ob && cb - ob < MIN_PARENT_AGE) return false; // trop jeune, ou né après l'enfant
  const od = yearNum(o.deathDate);
  if (cb && od && od < cb - (role === 'father' ? 1 : 0)) return false; // décédé avant la naissance
  return true;
}

function canBeSpouse(o, p) {
  if (o.id === p.id) return false;
  if (p.id && (isAncestor(o.id, p.id) || isAncestor(p.id, o.id))) return false;
  if (o.id === p.fatherId || o.id === p.motherId) return false;
  if ((p.fatherId && o.fatherId === p.fatherId) || (p.motherId && o.motherId === p.motherId)) return false; // frère ou sœur
  const [pb, pd, ob, od] = [p.birthDate, p.deathDate, o.birthDate, o.deathDate].map(yearNum);
  if ((pd && ob && ob > pd) || (od && pb && pb > od)) return false; // pas contemporains
  return true;
}

/** État de la personne tel qu'il est en train d'être saisi dans le formulaire. */
function formPerson() {
  return {
    id: form.personId.value,
    sex: form.sex.value,
    birthDate: parseDate(form.birthDate.value) || '',
    deathDate: parseDate(form.deathDate.value) || '',
    fatherId: form.fatherId.value,
    motherId: form.motherId.value,
    spouseIds: formSpouses,
  };
}

/** Remplit les listes Père / Mère / Conjoint ; une personne déjà choisie reste toujours proposée. */
function fillRelationLists(current = formPerson()) {
  const ok = (o, test, selected) => o.id === selected || test(o);
  fillSelect(form.fatherId, people.filter((o) => ok(o, (x) => canBeParent(x, current, 'father'), current.fatherId)), current.fatherId, '— inconnu —');
  fillSelect(form.motherId, people.filter((o) => ok(o, (x) => canBeParent(x, current, 'mother'), current.motherId)), current.motherId, '— inconnue —');
  renderSpouses();
}

function openForm(person = null, preset = {}) {
  if (person && !canEditPerson(person.id)) return toast('Vous ne pouvez modifier que votre fiche, vos ancêtres et vos descendants.');
  const p = person || normalize({ id: '', ...preset });
  form.reset();
  $('#formError').hidden = true;
  $('#formTitle').textContent = person ? 'Modifier' : 'Nouvelle personne';
  $('#formContactBtn').hidden = !canPickContacts || Boolean(person);
  form.personId.value = person ? p.id : '';
  form.firstName.value = p.firstName;
  form.middleNames.value = p.middleNames;
  form.lastName.value = p.lastName;
  form.sex.value = p.sex;
  form.birthDate.value = formatDate(p.birthDate);
  form.birthPlace.value = p.birthPlace;
  fillCountries(p.birthCountry);
  form.deathPlace.value = p.deathPlace;
  form.deceased.checked = isDeceased(p);
  form.deathDate.value = formatDate(p.deathDate);
  form.occupation.value = p.occupation;
  form.notes.value = p.notes;
  formPhotoFile = null;
  renderFormPhoto(person);

  formSpouses = [...p.spouseIds];
  formSeparated = new Set(p.separatedIds);
  fillRelationLists({ ...p, id: person ? p.id : '' });
  dialog.showModal();
}

// Conjoints : une ligne par conjoint (case « séparés », ✕ pour le retirer) et une liste pour en ajouter.
let formSpouses = [];
let formSeparated = new Set();

function renderSpouses() {
  $('#spouseChips').innerHTML = formSpouses.length
    ? formSpouses
        .map(byId)
        .filter(Boolean)
        .map(
          (s) => `
          <div class="spouse-row">
            <span class="spouse-name">${esc(fullName(s))}${deathMark(s)}</span>
            <label class="check small"><input type="checkbox" data-spouse-sep="${esc(s.id)}"${formSeparated.has(s.id) ? ' checked' : ''}> séparés</label>
            <button type="button" class="icon-btn small" data-spouse-remove="${esc(s.id)}" aria-label="Retirer ${esc(fullName(s))}">✕</button>
          </div>`
        )
        .join('')
    : '<span class="muted small">Aucun</span>';
  const current = formPerson();
  fillSelect($('#spouseAdd'), people.filter((o) => !formSpouses.includes(o.id) && canBeSpouse(o, current)), [], '+ Ajouter un conjoint…');
}

$('#spouseChips').addEventListener('click', (e) => {
  const id = e.target.closest('[data-spouse-remove]')?.dataset.spouseRemove;
  if (!id) return;
  formSpouses = formSpouses.filter((x) => x !== id);
  formSeparated.delete(id);
  renderSpouses();
});
$('#spouseChips').addEventListener('change', (e) => {
  const id = e.target.dataset.spouseSep;
  if (!id) return;
  if (e.target.checked) formSeparated.add(id);
  else formSeparated.delete(id);
});
$('#spouseAdd').addEventListener('change', (e) => {
  if (e.target.value) formSpouses.push(e.target.value);
  renderSpouses();
});

function formError(msg) {
  const e = $('#formError');
  e.textContent = msg;
  e.hidden = false;
}

form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const birthDate = parseDate(form.birthDate.value);
  const deathDate = parseDate(form.deathDate.value);
  if (birthDate === null) return formError('Date de naissance invalide (ex. 24051952, 24/05/1952 ou 1952).');
  if (deathDate === null) return formError('Date de décès invalide (ex. 24051952, 24/05/1952 ou 1952).');
  if (birthDate && deathDate && deathDate < birthDate) return formError('Le décès est antérieur à la naissance.');

  const id = form.personId.value || newId();
  const fatherId = form.fatherId.value;
  const motherId = form.motherId.value;
  if (fatherId && fatherId === motherId) return formError('Le père et la mère doivent être différents.');
  const spouseIds = [...formSpouses];
  const separatedIds = spouseIds.filter((sid) => formSeparated.has(sid));

  const data = normalize({
    id,
    firstName: form.firstName.value,
    middleNames: form.middleNames.value,
    lastName: form.lastName.value,
    sex: form.sex.value,
    birthDate,
    birthPlace: form.birthPlace.value,
    birthCountry: form.birthCountry.value,
    deathPlace: form.deathPlace.value,
    // Une date ou un lieu de décès suffit ; la case sert quand on ne connaît ni l'un ni l'autre.
    deceased: form.deceased.checked && !form.deathDate.value.trim() && !form.deathPlace.value.trim(),
    deathDate,
    occupation: form.occupation.value,
    fatherId,
    motherId,
    spouseIds,
    separatedIds,
    notes: form.notes.value,
    // La photo se gère depuis la fiche, pas dans ce formulaire : on garde celle qui existe.
    photo: byId(id)?.photo || '',
  });
  if (!data.firstName || !data.lastName) return formError('Le prénom et le nom sont obligatoires.');

  const existing = byId(id);
  mutate(`${existing ? 'Modification' : 'Ajout'} de ${fullName(data)}`, () => {
    const oldSpouses = existing ? existing.spouseIds : [];
    if (existing) Object.assign(existing, data);
    else people.push(data);

    // Conjoints : on garde le lien des deux côtés.
    for (const sid of oldSpouses) if (!spouseIds.includes(sid)) {
      const s = byId(sid);
      if (s) {
        s.spouseIds = s.spouseIds.filter((x) => x !== id);
        s.separatedIds = s.separatedIds.filter((x) => x !== id);
      }
    }
    for (const sid of spouseIds) {
      const s = byId(sid);
      if (!s) continue;
      if (!s.spouseIds.includes(id)) s.spouseIds.push(id);
      // « Séparés » est le même fait vu des deux côtés.
      const sep = separatedIds.includes(sid);
      if (sep && !s.separatedIds.includes(id)) s.separatedIds.push(id);
      if (!sep) s.separatedIds = s.separatedIds.filter((x) => x !== id);
    }
  });
  dialog.close();
  toast(existing ? 'Modifications enregistrées' : 'Personne ajoutée');
  if (formPhotoFile) setPhoto(id, formPhotoFile);
  formPhotoFile = null;
  if (location.hash === `#/personne/${id}`) route();
  else go(`#/personne/${id}`);
});

$('#cancelBtn').addEventListener('click', () => dialog.close());
// Saisir une date ou un lieu de décès coche « Décédé(e) ».
for (const field of [form.deathDate, form.deathPlace]) {
  field.addEventListener('input', () => {
    if (field.value.trim()) form.deceased.checked = true;
  });
}

// Affiche la date telle qu'elle a été comprise (28021974 → 28/02/1974),
// puis met à jour les personnes proposées comme parents ou conjoints.
for (const field of [form.birthDate, form.deathDate]) {
  field.addEventListener('blur', () => {
    const iso = parseDate(field.value);
    if (iso) field.value = formatDate(iso);
    fillRelationLists();
  });
}
form.sex.addEventListener('change', () => fillRelationLists());
form.fatherId.addEventListener('change', () => fillRelationLists());
form.motherId.addEventListener('change', () => fillRelationLists());
// Des mises à jour d'autres membres ont pu arriver pendant la saisie.
dialog.addEventListener('close', () => SHARED && refresh());

function deletePerson(id) {
  const p = byId(id);
  if (!canEditAll()) return;
  if (!p || !confirm(`Supprimer ${fullName(p)} ? Les liens avec cette personne seront retirés.`)) return;
  mutate(`Suppression de ${fullName(p)}`, () => {
    people = people.filter((o) => o.id !== id);
    repairLinks();
  });
  toast('Personne supprimée');
  go('#/liste');
}

/* -------------------------- Export / import ----------------------------- */

function download(filename, text, type) {
  const blob = new Blob([text], { type });
  const file = new File([blob], filename, { type });
  // Sur téléphone : ouvre le menu de partage (WhatsApp, e-mail…) si possible.
  if (navigator.canShare?.({ files: [file] })) {
    // Si le partage est refusé (ex. trop de temps depuis l'appui), on télécharge le fichier.
    return navigator.share({ files: [file], title: 'Arbre familial' })
      .catch((e) => e.name !== 'AbortError' && saveFile(blob, filename));
  }
  saveFile(blob, filename);
}

function saveFile(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const stamp = () => new Date().toISOString().slice(0, 10);

async function exportJson() {
  // Les photos sont incluses pour que le fichier soit une sauvegarde complète.
  const photos = {};
  for (const id of new Set(people.map((p) => p.photo).filter(Boolean))) {
    const url = await loadPhoto(id);
    if (url) photos[id] = url;
  }
  const json = JSON.stringify({ app: 'arbre-familial', version: FORMAT_VERSION, exported: new Date().toISOString(), people, photos }, null, 2);
  download(`arbre-familial-${stamp()}.json`, json, 'application/json');
}

const GED_MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const GED_REFN_TYPE = 'ARBRE_FAMILIAL'; // marque nos identifiants de fiche dans le fichier GEDCOM

/** Export GEDCOM 5.5.1, le format d'échange standard entre logiciels de généalogie. */
function toGedcom() {
  const MONTHS = GED_MONTHS;
  const gedDate = (iso) => {
    const [y, m, d] = iso.split('-');
    return [d && String(+d), m && MONTHS[m - 1], y].filter(Boolean).join(' ');
  };
  const clean = (s) => String(s).replace(/[\r\n]+/g, ' ');
  const indi = new Map(people.map((p, i) => [p.id, `@I${i + 1}@`]));

  // Une « famille » GEDCOM = un couple (ou un parent seul) et ses enfants.
  const fams = new Map();
  const famKey = (a, b) => [a || '', b || ''].join('|');
  const getFam = (husb, wife) => {
    const k = famKey(husb, wife);
    if (!fams.has(k)) fams.set(k, { id: `@F${fams.size + 1}@`, husb, wife, children: [] });
    return fams.get(k);
  };
  for (const p of people) {
    if (p.fatherId || p.motherId) getFam(byId(p.fatherId) && p.fatherId, byId(p.motherId) && p.motherId).children.push(p.id);
  }
  for (const p of people) {
    for (const sid of p.spouseIds) {
      const s = byId(sid);
      if (!s || p.id > sid) continue; // chaque couple une seule fois
      const [h, w] = p.sex === 'F' || s.sex === 'M' ? [sid, p.id] : [p.id, sid];
      if (!fams.has(famKey(h, w)) && !fams.has(famKey(w, h))) getFam(h, w);
    }
  }

  const out = ['0 HEAD', '1 SOUR ARBRE_FAMILIAL', '1 GEDC', '2 VERS 5.5.1', '2 FORM LINEAGE-LINKED', '1 CHAR UTF-8'];
  for (const p of people) {
    const given = clean([p.firstName, p.middleNames].filter(Boolean).join(' '));
    out.push(`0 ${indi.get(p.id)} INDI`, `1 NAME ${given} /${clean(p.lastName)}/`);
    out.push(`2 GIVN ${given}`, `2 SURN ${clean(p.lastName)}`);
    // Identifiant de la fiche : permet de la retrouver quand on réimporte le fichier.
    out.push(`1 REFN ${p.id}`, `2 TYPE ${GED_REFN_TYPE}`);
    if (p.sex !== 'U') out.push(`1 SEX ${p.sex}`);
    if (p.birthCountry) out.push(`1 NATI ${clean(countryName(p.birthCountry))}`);
    if (p.occupation) out.push(`1 OCCU ${clean(p.occupation)}`);
    if (p.birthDate || p.birthPlace) {
      out.push('1 BIRT');
      if (p.birthDate) out.push(`2 DATE ${gedDate(p.birthDate)}`);
      if (p.birthPlace) out.push(`2 PLAC ${clean(p.birthPlace)}`);
    }
    if (p.deceased && !p.deathDate && !p.deathPlace) out.push('1 DEAT Y'); // décès sans date ni lieu
    if (p.deathDate || p.deathPlace) {
      out.push('1 DEAT');
      if (p.deathDate) out.push(`2 DATE ${gedDate(p.deathDate)}`);
      if (p.deathPlace) out.push(`2 PLAC ${clean(p.deathPlace)}`);
    }
    for (const f of fams.values()) {
      if (f.children.includes(p.id)) out.push(`1 FAMC ${f.id}`);
      if (f.husb === p.id || f.wife === p.id) out.push(`1 FAMS ${f.id}`);
    }
    if (p.notes) {
      const [first, ...rest] = p.notes.split(/\r?\n/);
      out.push(`1 NOTE ${first}`, ...rest.map((l) => `2 CONT ${l}`));
    }
  }
  for (const f of fams.values()) {
    out.push(`0 ${f.id} FAM`);
    if (f.husb) out.push(`1 HUSB ${indi.get(f.husb)}`);
    if (f.wife) out.push(`1 WIFE ${indi.get(f.wife)}`);
    if (f.husb && f.wife && byId(f.husb)?.separatedIds.includes(f.wife)) out.push('1 DIV Y');
    for (const c of f.children) out.push(`1 CHIL ${indi.get(c)}`);
  }
  out.push('0 TRLR');
  return out.join('\r\n') + '\r\n';
}

function importJson(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      const incoming = (Array.isArray(data) ? data : data.people || []).map(normalize);
      if (!incoming.length) throw new Error('vide');
      for (const [id, url] of Object.entries(data.photos || {})) {
        if (typeof url !== 'string' || !url.startsWith('data:image/')) continue;
        photoCache.set(id, Promise.resolve(url));
        // Mode partagé : une photo déjà présente ne peut pas être remplacée (refus attendu, ignoré).
        if (cloud) cloud.savePhoto(id, url, '').catch(() => {});
        else localPhotos[id] = url;
      }
      // Fusion : les fiches de même identifiant sont mises à jour, les autres ajoutées.
      let added = 0;
      let updated = 0;
      mutate(`Import de ${incoming.length} personne(s)`, () => {
        for (const p of incoming) {
          const existing = byId(p.id);
          if (existing) { Object.assign(existing, p); updated++; }
          else { people.push(p); added++; }
        }
        repairLinks();
      });
      $('#menuDialog').close();
      toast(`Import : ${added} ajoutée(s), ${updated} mise(s) à jour`);
      route();
    } catch {
      toast('Fichier non reconnu.');
    }
  };
  reader.readAsText(file);
}

/** Choisit l'import selon le contenu : GEDCOM (commence par « 0 HEAD ») ou JSON. */
function importFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    const text = String(reader.result).replace(/^﻿/, '');
    if (/^\s*0\s+HEAD/.test(text)) importGedcom(text);
    else importJson(file);
  };
  reader.readAsText(file);
}

/* --------------------------- Import GEDCOM ------------------------------ */

/** Lit un fichier GEDCOM en arbre de lignes : { tag, xref, value, children }. */
function parseGedcomTree(text) {
  const root = { children: [] };
  const stack = [root];
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const m = raw.match(/^\s*(\d+)\s+(?:(@[^@]+@)\s+)?(\S+)(?: (.*))?$/);
    if (!m) continue;
    const level = +m[1];
    const node = { tag: m[3].toUpperCase(), xref: m[2] || '', value: m[4] ?? '', children: [] };
    stack.length = Math.min(stack.length, level + 1);
    (stack[level] || stack[stack.length - 1]).children.push(node);
    stack[level + 1] = node;
  }
  return root.children;
}

const gedChild = (node, tag) => node?.children.find((c) => c.tag === tag);
const gedChildren = (node, tag) => node?.children.filter((c) => c.tag === tag) || [];

/** Texte d'une ligne avec ses suites CONT (nouvelle ligne) et CONC (même ligne). */
function gedText(node) {
  let s = node.value;
  for (const c of node.children) {
    if (c.tag === 'CONT') s += '\n' + c.value;
    else if (c.tag === 'CONC') s += c.value;
  }
  return s;
}

/**
 * Date GEDCOM → format de l'application ('AAAA', 'AAAA-MM' ou 'AAAA-MM-JJ').
 * « ABT 1834 », « BEF 1900 », « BET 1830 AND 1835 » donnent l'année seule.
 */
function gedDateToIso(s) {
  const t = String(s || '').toUpperCase().replace(/@#D[^@]*@/g, ' ').replace(/\(.*?\)/g, ' ').trim();
  const m = t.match(/(?:(\d{1,2})\s+)?(?:([A-Z]{3})\s+)?(\d{3,4})(?!\d)/);
  if (!m) return '';
  const y = m[3].padStart(4, '0');
  const mo = m[2] ? GED_MONTHS.indexOf(m[2]) + 1 : 0;
  if (!mo) return y;
  const mm = String(mo).padStart(2, '0');
  return m[1] && +m[1] >= 1 && +m[1] <= 31 ? `${y}-${mm}-${m[1].padStart(2, '0')}` : `${y}-${mm}`;
}

/** Nationalité écrite en toutes lettres (« Belgique », « Belgium ») ou en code (« BE ») → code. */
let countryByName = null;
function countryCode(name) {
  if (!countryByName) {
    countryByName = new Map();
    let en = null;
    try { en = new Intl.DisplayNames(['en'], { type: 'region' }); } catch { /* navigateur ancien */ }
    for (const c of COUNTRY_CODES) {
      countryByName.set(fold(c), c);
      if (regionNames) countryByName.set(fold(regionNames.of(c)), c);
      if (en) countryByName.set(fold(en.of(c)), c);
    }
  }
  return countryByName.get(fold(String(name || '').trim())) || '';
}

const NOTES_MAX = 5000; // limite des règles Firestore

/** Personnes et familles d'un fichier GEDCOM, dans un format proche de l'application. */
function readGedcom(text) {
  const top = parseGedcomTree(text);
  const head = top.find((n) => n.tag === 'HEAD');
  const fromThisApp = gedChild(head, 'SOUR')?.value.trim() === GED_REFN_TYPE;
  const noteRecords = new Map(top.filter((n) => n.tag === 'NOTE' && n.xref).map((n) => [n.xref, gedText(n)]));
  const indis = top.filter((n) => n.tag === 'INDI' && n.xref).map((n) => {
    const nameNode = gedChildren(n, 'NAME').find((x) => !gedChild(x, 'TYPE')) || gedChild(n, 'NAME');
    const nameValue = nameNode?.value || '';
    const slash = nameValue.match(/^(.*?)\/(.*?)\/(.*)$/);
    const given = (gedChild(nameNode, 'GIVN')?.value ?? (slash ? slash[1] : nameValue)).trim().replace(/\s+/g, ' ');
    const surname = (gedChild(nameNode, 'SURN')?.value ?? (slash ? slash[2] : '')).trim().replace(/\s+/g, ' ');
    const birt = gedChild(n, 'BIRT');
    const deat = gedChild(n, 'DEAT');
    const refn = gedChildren(n, 'REFN').find((r) => gedChild(r, 'TYPE')?.value.trim() === GED_REFN_TYPE)?.value.trim() || '';
    const notes = gedChildren(n, 'NOTE')
      .map((x) => (noteRecords.has(x.value.trim()) ? noteRecords.get(x.value.trim()) : gedText(x)))
      .filter((s) => s.trim()).join('\n');
    const sex = (gedChild(n, 'SEX')?.value || '').trim().toUpperCase();
    return {
      xref: n.xref,
      refn,
      given,
      surname,
      sex: ['M', 'F'].includes(sex) ? sex : '',
      birthDate: gedDateToIso(gedChild(birt, 'DATE')?.value),
      birthPlace: (gedChild(birt, 'PLAC')?.value || '').trim(),
      deathDate: gedDateToIso(gedChild(deat, 'DATE')?.value),
      deathPlace: (gedChild(deat, 'PLAC')?.value || '').trim(),
      deceased: Boolean(deat),
      occupation: gedChildren(n, 'OCCU').map((x) => x.value.trim()).filter(Boolean).join(', '),
      birthCountry: countryCode(gedChild(n, 'NATI')?.value),
      notes,
    };
  });
  const fams = top.filter((n) => n.tag === 'FAM').map((n) => ({
    husb: gedChild(n, 'HUSB')?.value.trim() || '',
    wife: gedChild(n, 'WIFE')?.value.trim() || '',
    children: gedChildren(n, 'CHIL').map((c) => c.value.trim()),
    divorced: Boolean(gedChild(n, 'DIV')),
  }));
  return { fromThisApp, indis, fams };
}

/**
 * Retrouve, pour chaque personne du fichier, la fiche existante qui lui correspond :
 * 1. par l'identifiant de fiche (REFN, écrit par nos exports) ;
 * 2. pour un fichier exporté par l'application sans REFN : par le numéro @In@, qui suit l'ordre
 *    des fiches à l'export, à condition que le prénom, ou le nom et la date de naissance, concordent ;
 * 3. sinon par prénom + nom + date de naissance, si une seule fiche correspond.
 * Les personnes sans correspondance seront créées.
 */
function matchGedcomPeople(data) {
  const claimed = new Set();
  const match = new Map(); // xref → id existant
  const firstWord = (s) => fold(String(s || '').split(' ')[0]);
  const same = (g, p) =>
    firstWord(g.given) === firstWord(p.firstName) ||
    (fold(g.surname) === fold(p.lastName) && g.birthDate && g.birthDate === p.birthDate);
  const take = (g, p) => { match.set(g.xref, p.id); claimed.add(p.id); };
  for (const g of data.indis) {
    const p = g.refn && byId(g.refn);
    if (p && !claimed.has(p.id)) take(g, p);
  }
  if (data.fromThisApp) {
    for (const g of data.indis) {
      if (match.has(g.xref)) continue;
      const n = g.xref.match(/^@I(\d+)@$/);
      const p = n && people[+n[1] - 1];
      if (p && !claimed.has(p.id) && same(g, p)) take(g, p);
    }
  }
  for (const g of data.indis) {
    if (match.has(g.xref)) continue;
    const found = people.filter((p) => !claimed.has(p.id)
      && fold(`${p.firstName} ${p.middleNames}`.trim()) === fold(g.given)
      && fold(p.lastName) === fold(g.surname)
      && (p.birthDate || '') === g.birthDate);
    if (found.length === 1) take(g, found[0]);
  }
  return match;
}

/**
 * Import d'un fichier GEDCOM. Les personnes reconnues sont mises à jour avec les informations
 * du fichier (une information absente du fichier ne vide pas la fiche) ; les autres sont ajoutées.
 * Les liens (parents, conjoints, séparations) du fichier sont ajoutés ; aucun lien n'est retiré.
 */
function importGedcom(text) {
  if (!canEditAll()) return;
  let data;
  try { data = readGedcom(text); } catch { data = null; }
  if (!data?.indis.length) return toast('Fichier GEDCOM non reconnu ou vide.');
  const match = matchGedcomPeople(data);
  const nbNew = data.indis.length - match.size;
  if (!confirm(`Fichier GEDCOM : ${data.indis.length} personne(s).\n`
    + `• ${match.size} correspondent à des fiches existantes, qui seront mises à jour ;\n`
    + `• ${nbNew} nouvelle(s) fiche(s) seront créées.\n\n`
    + 'Une information absente du fichier ne sera pas effacée. Continuer ?')) return;

  let truncated = 0;
  const before = new Map(people.map((p) => [p.id, JSON.stringify(p)]));
  const idOf = new Map(); // xref → id
  mutate(`Import GEDCOM de ${data.indis.length} personne(s)`, () => {
    for (const g of data.indis) {
      let p = match.has(g.xref) && byId(match.get(g.xref));
      if (!p) {
        p = normalize({});
        people.push(p);
      }
      idOf.set(g.xref, p.id);
      // Prénoms : on garde la répartition prénom / autres prénoms de la fiche si elle donne le même texte.
      if (g.given && fold(`${p.firstName} ${p.middleNames}`.trim()) !== fold(g.given)) {
        const [first, ...rest] = g.given.split(' ');
        p.firstName = first;
        p.middleNames = rest.join(' ');
      }
      if (g.surname) p.lastName = g.surname;
      if (!p.firstName) p.firstName = '?'; // nom et prénom sont obligatoires
      if (!p.lastName) p.lastName = '?';
      if (g.sex) p.sex = g.sex;
      for (const k of ['birthDate', 'birthPlace', 'deathDate', 'deathPlace', 'occupation', 'birthCountry']) {
        if (g[k]) p[k] = g[k];
      }
      if (g.deceased) p.deceased = true;
      if (g.notes) {
        p.notes = g.notes.length > NOTES_MAX ? g.notes.slice(0, NOTES_MAX - 1) + '…' : g.notes;
        if (g.notes.length > NOTES_MAX) truncated++;
      }
    }
    for (const f of data.fams) {
      const h = byId(idOf.get(f.husb));
      const w = byId(idOf.get(f.wife));
      if (h && w && h !== w) {
        if (!h.spouseIds.includes(w.id)) h.spouseIds.push(w.id);
        if (!w.spouseIds.includes(h.id)) w.spouseIds.push(h.id);
        if (f.divorced) {
          if (!h.separatedIds.includes(w.id)) h.separatedIds.push(w.id);
          if (!w.separatedIds.includes(h.id)) w.separatedIds.push(h.id);
        }
      }
      for (const cx of f.children) {
        const c = byId(idOf.get(cx));
        if (!c) continue;
        if (h && h !== c) c.fatherId = h.id;
        if (w && w !== c) c.motherId = w.id;
      }
    }
    repairLinks();
  });
  let added = 0;
  let updated = 0;
  for (const p of people) {
    if (!before.has(p.id)) added++;
    else if (before.get(p.id) !== JSON.stringify(p)) updated++;
  }
  $('#menuDialog').close();
  toast(`Import GEDCOM : ${added} ajoutée(s), ${updated} modifiée(s)`
    + (truncated ? ` ; ${truncated} note(s) raccourcie(s) à ${NOTES_MAX} caractères` : ''));
  route();
}

function loadDemo() {
  if (people.length && !confirm('Ajouter la famille d’exemple aux données existantes ?')) return;
  const d = (id, firstName, lastName, sex, birthDate, extra = {}) =>
    normalize({ id, firstName, lastName, sex, birthDate, ...extra });
  people.push(
    d('demo1', 'Jean', 'Martin', 'M', '1930-04-12', { birthPlace: 'Lyon', deathDate: '2010-01-03', spouseIds: ['demo2'] }),
    d('demo2', 'Marie', 'Dupont', 'F', '1933-09-30', { birthPlace: 'Mâcon', spouseIds: ['demo1'] }),
    d('demo3', 'Pierre', 'Martin', 'M', '1958-06-21', { fatherId: 'demo1', motherId: 'demo2', spouseIds: ['demo4'] }),
    d('demo4', 'Sophie', 'Bernard', 'F', '1960', { spouseIds: ['demo3'] }),
    d('demo5', 'Claire', 'Martin', 'F', '1962-02', { fatherId: 'demo1', motherId: 'demo2' }),
    d('demo6', 'Lucas', 'Martin', 'M', '1988-11-05', { fatherId: 'demo3', motherId: 'demo4' }),
    d('demo7', 'Emma', 'Martin', 'F', '1991-03-17', { fatherId: 'demo3', motherId: 'demo4' })
  );
  people = people.filter((p, i, a) => a.findIndex((o) => o.id === p.id) === i);
  save();
  $('#menuDialog').close();
  toast('Exemple chargé');
  route();
}

/* ------------------------------ Événements ------------------------------ */

$('#addBtn').addEventListener('click', () => openForm());
$('#search').addEventListener('input', renderList);
$$('.tab').forEach((t) =>
  t.addEventListener('click', () => go(t.dataset.view === 'tree' ? '#/arbre' : '#/liste'))
);

// Délégation : un seul écouteur pour tous les boutons générés dynamiquement.
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-id],[data-goto],[data-edit],[data-add-child],[data-show-tree],[data-me],[data-delete],[data-back]');
  if (!el) return;
  const ds = el.dataset;
  if (ds.id || ds.goto) go(`#/personne/${ds.id || ds.goto}`);
  else if (ds.edit) openForm(byId(ds.edit));
  else if (ds.addChild) {
    const parent = byId(ds.addChild);
    if (!canEditPerson(parent.id)) return;
    const spouse = spousesOf(parent)[0];
    const other = spouse && spousesOf(parent).length === 1 ? spouse.id : '';
    openForm(null, {
      lastName: parent.sex === 'F' && spouse ? spouse.lastName : parent.lastName,
      fatherId: parent.sex === 'F' ? other : parent.id,
      motherId: parent.sex === 'F' ? parent.id : other,
    });
  } else if (ds.showTree) { treeRootId = ds.showTree; treeRootAuto = false; go('#/arbre'); }
  else if (ds.me) setMe(ds.me);
  else if (ds.delete) deletePerson(ds.delete);
  else if ('back' in ds) history.length > 1 ? history.back() : go('#/liste');
});

$('#menuBtn').addEventListener('click', () => $('#menuDialog').showModal());
$('#closeMenuBtn').addEventListener('click', () => $('#menuDialog').close());
$('#exportJsonBtn').addEventListener('click', () => (people.length ? exportJson() : toast('Rien à exporter.')));
$('#exportGedBtn').addEventListener('click', () =>
  people.length ? download(`arbre-familial-${stamp()}.ged`, toGedcom(), 'text/plain') : toast('Rien à exporter.')
);
$('#importInput').addEventListener('change', (e) => {
  if (e.target.files[0]) importFile(e.target.files[0]);
  e.target.value = '';
});
$('#demoBtn').addEventListener('click', loadDemo);
$('#clearBtn').addEventListener('click', () => {
  if (!people.length || !confirm('Effacer toutes les personnes de ce téléphone ? Pensez à exporter avant.')) return;
  people = [];
  save();
  $('#menuDialog').close();
  go('#/liste');
  route();
});

/* ---------------------- Mode partagé : connexion ------------------------ */

let authState = 'loading'; // loading | signed-out | no-access | error
let authError = '';

function renderLogin() {
  const box = $('#view-login');
  if (authState === 'loading') {
    box.innerHTML = '<p class="empty">Connexion…</p>';
    return;
  }
  if (authState === 'no-access') {
    box.innerHTML = `
      <div class="card">
        <h2>Accès en attente</h2>
        <p>Vous êtes connecté·e avec <strong>${esc(account.email)}</strong>, mais cette adresse n’a pas encore accès à l’arbre.</p>
        <p class="muted">Une demande d’accès a été envoyée à l’administrateur de la famille. La page s’ouvrira automatiquement dès qu’il l’aura acceptée.</p>
        <button class="btn" data-signout>Changer de compte</button>
      </div>`;
    return;
  }
  box.innerHTML = `
    <div class="card">
      <h2>Bienvenue</h2>
      <p class="muted">Cet arbre est réservé à la famille. Connectez-vous pour le consulter.</p>
      <button class="btn primary wide" id="googleBtn">Continuer avec Google</button>
      <p class="or">ou, sans compte Google</p>
      <form id="emailForm">
        <label>Votre adresse e-mail
          <input type="email" name="email" required autocomplete="email" inputmode="email">
        </label>
        <button class="btn wide" type="submit">Recevoir un lien de connexion</button>
      </form>
      <p id="loginMsg" class="${authError ? 'error' : 'muted'}">${esc(authError)}</p>
    </div>`;
  $('#googleBtn').addEventListener('click', () =>
    cloud.signInGoogle().catch((e) => showLoginMsg(e.message, true))
  );
  $('#emailForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = e.target.email.value.trim();
    showLoginMsg('Envoi…');
    try {
      await cloud.sendEmailLink(email);
      showLoginMsg(`Un lien a été envoyé à ${email}. Ouvrez-le sur ce téléphone pour vous connecter (pensez à regarder dans les indésirables).`);
    } catch (err) {
      showLoginMsg(err.message, true);
    }
  });
}

function showLoginMsg(msg, isError = false) {
  authError = isError ? msg : '';
  const el = $('#loginMsg');
  if (!el) return;
  el.textContent = msg;
  el.className = isError ? 'error' : 'muted';
}

const ROLE_LABELS = { viewer: 'Lecture seule', family: 'Modifie sa lignée', editor: 'Modifie tout', admin: 'Administrateur' };

function renderAccount() {
  $('#accountInfo').innerHTML = account
    ? `Connecté·e : <strong>${esc(account.email)}</strong><br>${esc(ROLE_LABELS[role] || 'sans accès')}`
    : '';
}

async function startShared() {
  route();
  try {
    cloud = await import('./cloud.js');
  } catch {
    authState = 'error';
    $('#view-login').innerHTML = '<p class="empty error">Impossible de charger le module en ligne. Vérifiez la connexion Internet puis rechargez la page.</p>';
    return;
  }
  await cloud.start(CONFIG, {
    user(u) {
      account = u;
      if (!u) { role = null; people = []; authState = 'signed-out'; updatePresence(); }
      else authState = 'loading';
      renderAccount();
      route();
    },
    role(r, personId, fromCache) {
      role = ROLE_LABELS[r] ? r : null;
      authState = role ? 'ok' : 'no-access';
      if (role) {
        applyMe(personId);
        memberLoaded = memberLoaded || !fromCache;
        askWhoAmI();
      }
      watchRequestsIfAdmin();
      updatePresence();
      renderAccount();
      route(true);
    },
    people(list) {
      people = list.map(normalize);
      if (!dialog.open) refresh();
      if (meId && treeRootAuto && byId(meId) && treeRootId !== meId) applyMe(meId);
      askWhoAmI();
      updatePresence();
      renderOnline();
    },
    error(msg) {
      authError = msg;
      toast(msg);
      if (!role) route();
    },
  });
}

/** Ré-affiche la vue courante après une mise à jour venue d'un autre membre, sans remonter en haut. */
function refresh() {
  if (!$('#view-history').classList.contains('active')) route(true);
}

/* ----------------- Mode partagé : « qui êtes-vous ? » ------------------- */
// À la première connexion, on propose à la personne de dire quelle fiche la représente :
// d'abord une fiche devinée d'après le nom du compte Google (ou l'adresse e-mail), à confirmer ;
// sinon un choix parmi les fiches de personnes qui peuvent être en vie.

let memberLoaded = false; // fiche membre lue sur le serveur (et pas seulement dans le cache)
let sessionAsked = false; // « plus tard » : on ne redemande pas avant la prochaine ouverture
const ASKED_KEY = 'arbre-familial:qui-demande';
const MAX_AGE = 105;

/** Année de naissance, ou estimée d'après la famille proche (≈ 25 ans par génération). */
function estimatedBirthYear(p) {
  if (p.birthDate) return yearNum(p.birthDate);
  const est = [
    ...parentsOf(p).filter((x) => x.birthDate).map((x) => yearNum(x.birthDate) + 25),
    ...childrenOf(p.id).filter((x) => x.birthDate).map((x) => yearNum(x.birthDate) - 25),
    ...spousesOf(p).filter((x) => x.birthDate).map((x) => yearNum(x.birthDate)),
    ...siblingsOf(p).filter((x) => x.birthDate).map((x) => yearNum(x.birthDate)),
  ];
  return est.length ? Math.round(est.reduce((a, b) => a + b, 0) / est.length) : 0;
}

/** Peut être en vie : pas décédé·e, et pas née (ou estimée née) il y a plus de 105 ans. */
function maybeAlive(p) {
  if (isDeceased(p)) return false;
  const y = estimatedBirthYear(p);
  return !y || y > new Date().getFullYear() - MAX_AGE;
}

/** Fiche correspondant au nom du compte Google, sinon à l'adresse e-mail (ex. denis.martin@…), si une seule correspond. */
function guessMe(candidates) {
  const sources = [account?.displayName || '', (account?.email || '').split('@')[0].replace(/[._+\-\d]+/g, ' ')];
  for (const src of sources) {
    const words = fold(src).split(/\s+/).filter((w) => w.length > 1);
    if (words.length < 2) continue;
    const compact = words.join('');
    const found = candidates.filter((p) => {
      const first = fold(p.firstName).split(/[\s-]+/)[0];
      const last = fold(p.lastName).replace(/[\s'-]+/g, '');
      return first && last && words.includes(first) && compact.includes(last);
    });
    if (found.length === 1) return found[0];
  }
  return null;
}

function askedKey() { return `${ASKED_KEY}:${(account?.email || '').toLowerCase()}`; }

function askWhoAmI() {
  if (!SHARED || !role || !memberLoaded || meId || !people.length || meDialog.open) return;
  if (sessionAsked || loadJson(askedKey(), false)) return; // « plus tard » (cette fois-ci) ou « pas dans l'arbre »
  const candidates = people.filter(maybeAlive);
  const guess = guessMe(candidates);
  renderWhoAmI(guess, candidates);
  meDialog.showModal();
}

const meDialog = $('#meDialog');

function renderWhoAmI(guess, candidates) {
  const label = (p) => [year(p.birthDate), p.birthPlace].filter(Boolean).join(', ');
  if (guess) {
    $('#meBox').innerHTML = `
      <h2>Bienvenue !</h2>
      <p>Êtes-vous <strong>${esc(completeName(guess))}</strong>${label(guess) ? ` <span class="muted">(${esc(label(guess))})</span>` : ''} ?</p>
      <p class="muted small">L’application s’ouvrira sur votre fiche, sur tous vos appareils.</p>
      <div class="form-actions">
        <button class="btn" data-me-choose>Non, choisir</button>
        <button class="btn primary" data-me-pick="${esc(guess.id)}">Oui, c’est moi</button>
      </div>`;
    return;
  }
  $('#meBox').innerHTML = `
    <h2>Qui êtes-vous dans l’arbre ?</h2>
    <p class="muted small">Choisissez votre fiche : l’application s’ouvrira sur elle, sur tous vos appareils.
      Seules les personnes qui peuvent être en vie sont proposées.</p>
    <select id="meSelect" aria-label="Votre fiche"></select>
    <div class="form-actions">
      <button class="btn primary" data-me-pick="">Valider</button>
    </div>
    <div class="form-actions">
      <button class="btn" data-me-skip="later">Plus tard</button>
      <button class="btn" data-me-skip="never">Je ne suis pas dans l’arbre</button>
    </div>
    <p class="muted small">Vous pourrez aussi le faire plus tard avec « ☆ C’est moi » sur votre fiche.</p>`;
  fillSelect($('#meSelect'), candidates, [], '— choisir —');
}

meDialog.addEventListener('click', (e) => {
  const ds = e.target.closest('button')?.dataset;
  if (!ds) return;
  if ('meChoose' in ds) renderWhoAmI(null, people.filter(maybeAlive));
  else if ('mePick' in ds) {
    const id = ds.mePick || $('#meSelect')?.value;
    if (!id) return toast('Choisissez votre fiche dans la liste.');
    meDialog.close();
    treeRootAuto = true;
    setMe(id, { quiet: true });
    toast('Merci ! L’application s’ouvrira sur votre fiche.');
    go('#/arbre');
  } else if (ds.meSkip) {
    // « Plus tard » : on redemandera à la prochaine ouverture ; « pas dans l'arbre » : plus sur ce téléphone.
    if (ds.meSkip === 'never') try { localStorage.setItem(askedKey(), 'true'); } catch { /* */ }
    else sessionAsked = true;
    meDialog.close();
  }
});
meDialog.addEventListener('cancel', () => { sessionAsked = true; });

/* ---------------------- Mode partagé : historique ----------------------- */

let historyUnsub = null;
let historyEntries = [];

function startHistory() {
  if (historyUnsub) return renderHistory();
  $('#historyList').innerHTML = '<p class="muted">Chargement…</p>';
  historyUnsub = cloud.watchHistory(
    (entries) => { historyEntries = entries; renderHistory(); },
    (msg) => toast(msg)
  );
}

function stopHistory() {
  if (historyUnsub) historyUnsub();
  historyUnsub = null;
}

const dateTime = (d) =>
  d.toLocaleString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function renderHistory() {
  $('#historyList').innerHTML = historyEntries.length
    ? historyEntries
        .map(
          (h) => `
      <li class="card history-item">
        <div><strong>${esc(h.label)}</strong></div>
        <div class="muted small">${esc(h.byName || h.byEmail)} · ${esc(dateTime(h.at))}</div>
        ${h.changes.length > 1 ? `<div class="muted small">${h.changes.length} fiches concernées</div>` : ''}
        <button class="btn small-btn edit-all-only" data-undo="${esc(h.id)}">Annuler cette modification</button>
      </li>`
        )
        .join('')
    : '<p class="empty">Aucune modification pour l’instant.</p>';
}

/** Annule une action : chaque fiche concernée reprend son état d'avant. */
function undo(entryId) {
  const h = historyEntries.find((x) => x.id === entryId);
  if (!h) return;
  const later = historyEntries.filter(
    (x) => x.at > h.at && x.changes.some((c) => h.changes.some((d) => d.id === c.id))
  );
  const warn = later.length
    ? `\n\nAttention : ${later.length} modification(s) plus récente(s) touchent les mêmes personnes et seront écrasées.`
    : '';
  if (!confirm(`Annuler « ${h.label} » ?${warn}`)) return;
  mutate(`Annulation : ${h.label}`, () => {
    for (const c of h.changes) {
      people = people.filter((p) => p.id !== c.id);
      if (c.before) people.push(normalize({ ...c.before, id: c.id }));
    }
    repairLinks();
  });
  toast('Modification annulée');
}

/* ----------------------- Mode partagé : membres ------------------------- */

let membersUnsub = null;
let memberEmails = new Set();
let requests = [];
let requestsUnsub = null;

// L'administrateur suit les demandes d'accès en permanence : un point s'affiche sur le menu ⋮.
function watchRequestsIfAdmin() {
  if (role === 'admin' && !requestsUnsub) {
    requestsUnsub = cloud.watchRequests((list) => { requests = list; renderRequests(); }, () => {});
    membersUnsub = cloud.watchMembers(renderMembers, (msg) => toast(msg));
  } else if (role !== 'admin' && requestsUnsub) {
    requestsUnsub();
    membersUnsub();
    requestsUnsub = membersUnsub = null;
    requests = [];
    renderRequests();
  }
}

function renderRequests() {
  // Une demande d'une personne déjà membre est périmée : on la supprime.
  const stale = requests.filter((r) => memberEmails.has(r.email));
  stale.forEach((r) => cloud.removeRequest(r.email));
  const pending = requests.filter((r) => !memberEmails.has(r.email)).sort((a, b) => b.at - a.at);
  $('#menuDot').hidden = !pending.length;
  $('#requestsCount').hidden = !pending.length;
  $('#requestsCount').textContent = pending.length;
  $('#requestsBox').hidden = !pending.length;
  $('#requestsList').innerHTML = pending
    .map(
      (r) => `
      <li class="request">
        <span class="member-email">${r.name ? `<strong>${esc(r.name)}</strong><br>` : ''}${esc(r.email)}</span>
        <span class="request-actions">
          <button class="btn small-btn" data-grant="viewer" data-email="${esc(r.email)}">Lecture seule</button>
          <button class="btn small-btn" data-grant="family" data-email="${esc(r.email)}">Sa lignée</button>
          <button class="btn small-btn primary" data-grant="editor" data-email="${esc(r.email)}">Tout</button>
          <button class="icon-btn small" data-refuse="${esc(r.email)}" aria-label="Refuser">✕</button>
        </span>
      </li>`
    )
    .join('');
}

$('#requestsList').addEventListener('click', (e) => {
  const grant = e.target.closest('[data-grant]');
  if (grant) {
    const { email } = grant.dataset;
    cloud.setMember(email, grant.dataset.grant).then(
      () => toast(`Accès accordé à ${email}`),
      (err) => toast(err.message)
    );
  }
  const refuse = e.target.closest('[data-refuse]')?.dataset.refuse;
  if (refuse && confirm(`Refuser la demande de ${refuse} ?\n(Si cette personne se reconnecte, une nouvelle demande apparaîtra.)`)) {
    cloud.removeRequest(refuse);
  }
});

function openMembers() {
  $('#menuDialog').close();
  $('#membersDialog').showModal();
}

/** Fiche choisie par le membre (« c'est moi ») ; l'administrateur peut l'effacer pour qu'il la choisisse à nouveau. */
function memberPersonLabel(m) {
  const p = byId(m.personId);
  if (!p) return m.role === 'family' ? '<br><span class="muted small">⚠️ fiche pas encore choisie</span>' : '';
  return `<br><span class="muted small">Fiche : ${esc(fullName(p))}</span>
    <button class="link-btn small" data-member-reset="${esc(m.email)}" title="Le membre choisira à nouveau sa fiche">changer</button>`;
}

function renderMembers(list) {
  memberEmails = new Set(list.map((m) => m.email));
  renderRequests();
  const mine = account.email.toLowerCase();
  $('#membersList').innerHTML = list
    .sort((a, b) => a.email.localeCompare(b.email))
    .map(
      (m) => `
      <li class="member">
        <span class="member-email">${esc(m.email)}${memberPersonLabel(m)}</span>
        <select data-member-role="${esc(m.email)}"${m.email === mine ? ' disabled' : ''}>
          ${Object.entries(ROLE_LABELS).map(([k, v]) => `<option value="${k}"${k === m.role ? ' selected' : ''}>${v}</option>`).join('')}
        </select>
        ${m.email === mine ? '' : `<button class="icon-btn small" data-member-remove="${esc(m.email)}" aria-label="Retirer">✕</button>`}
      </li>`
    )
    .join('');
}

$('#closeMembersBtn').addEventListener('click', () => $('#membersDialog').close());

/* ------------------ Mode partagé : personnes connectées ----------------- */
// Chaque membre connecté signale sa présence (voir cloud.js). On affiche dans l'en-tête le nombre
// de personnes qui ont l'application ouverte ; un appui ouvre la liste.

let presence = [];
let presenceUnsub = null;
let presenceTick = null;

/** Nom montré aux autres : celui de « ma fiche », sinon celui du compte Google. */
function presenceName() {
  const me = meId && byId(meId);
  return me ? fullName(me) : account?.displayName || '';
}

function updatePresence() {
  if (!cloud) return;
  if (role && account) {
    cloud.startPresence({ name: presenceName().slice(0, 200), personId: meId && byId(meId) ? meId : '' });
    if (!presenceUnsub) {
      presenceUnsub = cloud.watchPresence((list) => { presence = list; renderOnline(); });
      presenceTick = setInterval(renderOnline, 30 * 1000); // fait disparaître ceux qui sont partis
    }
  } else if (presenceUnsub) {
    cloud.stopPresence();
    presenceUnsub();
    clearInterval(presenceTick);
    presenceUnsub = presenceTick = null;
    presence = [];
    renderOnline();
  }
}

function onlineNow() {
  const since = Date.now() - cloud.PRESENCE_TTL;
  const list = presence.filter((x) => x.me || x.at.getTime() > since);
  if (role && account && !list.some((x) => x.me)) list.push({ uid: account.uid, name: presenceName(), personId: meId, me: true });
  const label = (x) => (x.personId && byId(x.personId) ? fullName(byId(x.personId)) : x.name) || 'Membre de la famille';
  return list
    .map((x) => ({ ...x, label: label(x) }))
    .sort((a, b) => (b.me - a.me) || a.label.localeCompare(b.label, 'fr'));
}

function renderOnline() {
  const btn = $('#onlineBtn');
  if (!cloud || !role || !account) { btn.hidden = true; return; }
  const list = onlineNow();
  const others = list.length - 1;
  btn.hidden = false;
  $('#onlineCount').textContent = list.length;
  btn.setAttribute('aria-label', others ? `${list.length} personnes connectées` : 'Vous êtes seul·e connecté·e');
  btn.title = others ? `${list.length} connectés : ${list.map((x) => x.label).join(', ')}` : 'Personne d’autre n’est connecté';
  $('#onlineList').innerHTML = list
    .map((x) => `
      <li>
        <span class="online-dot" aria-hidden="true"></span>
        <span class="online-name">${esc(x.label)}${x.me ? ' <span class="muted">(vous)</span>' : ''}</span>
        ${x.personId && byId(x.personId) ? `<button class="chip" data-online-goto="${esc(x.personId)}">Fiche</button>` : ''}
      </li>`)
    .join('') + (others ? '' : '<li class="muted">Personne d’autre pour l’instant.</li>');
}

$('#onlineBtn').addEventListener('click', () => { renderOnline(); $('#onlineDialog').showModal(); });
$('#closeOnlineBtn').addEventListener('click', () => $('#onlineDialog').close());
$('#onlineList').addEventListener('click', (e) => {
  const id = e.target.closest('[data-online-goto]')?.dataset.onlineGoto;
  if (id) { $('#onlineDialog').close(); go(`#/personne/${id}`); }
});

/* --------------------- Carnet d'adresses du téléphone --------------------- */
// API « Contact Picker » : Chrome sur Android uniquement. Ailleurs, les boutons restent cachés.
// Seul le contact choisi est transmis à la page ; rien n'est envoyé ailleurs.
const canPickContacts = 'contacts' in navigator && 'ContactsManager' in window;

async function pickContact(props) {
  try {
    const [c] = await navigator.contacts.select(props, { multiple: false });
    return c || null;
  } catch {
    return null;
  }
}

$('#memberContactBtn').hidden = !canPickContacts;
$('#memberContactBtn').addEventListener('click', async () => {
  const c = await pickContact(['email', 'name']);
  if (!c) return;
  if (c.email?.[0]) $('#addMemberForm').email.value = c.email[0];
  else toast(`${c.name?.[0] || 'Ce contact'} n’a pas d’adresse e-mail.`);
});

$('#formContactBtn').addEventListener('click', async () => {
  const c = await pickContact(['name']);
  const name = c?.name?.[0]?.trim();
  if (!name) return;
  // « Prénom Nom » : le premier mot est le prénom, le reste le nom (à corriger si besoin).
  const [first, ...rest] = name.split(/\s+/);
  form.firstName.value = first;
  if (rest.length) form.lastName.value = rest.join(' ');
});
$('#addMemberForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = e.target.email;
  const email = input.value.trim();
  input.value = '';
  try {
    await cloud.setMember(email, e.target.role.value);
    toast(`${email} ajouté·e. Envoyez-lui l’adresse du site.`);
  } catch (err) {
    input.value = email;
    toast(err.message);
  }
});
$('#membersList').addEventListener('change', (e) => {
  const email = e.target.dataset.memberRole;
  if (email) cloud.setMember(email, e.target.value).then(() => toast('Droits modifiés'), (err) => toast(err.message));
});
$('#membersList').addEventListener('click', (e) => {
  const reset = e.target.closest('[data-member-reset]')?.dataset.memberReset;
  if (reset && confirm(`Effacer la fiche choisie par ${reset} ? Il la choisira à nouveau à sa prochaine ouverture.`)) {
    cloud.resetMemberPerson(reset).then(() => toast('Fiche effacée'), (err) => toast(err.message));
  }
  const email = e.target.closest('[data-member-remove]')?.dataset.memberRemove;
  if (email && confirm(`Retirer l’accès de ${email} ?`)) {
    cloud.removeMember(email).then(() => toast('Accès retiré'), (err) => toast(err.message));
  }
});

// Thème : clair (par défaut), sombre, ou automatique (suit l'appareil) ; mémorisé sur cet appareil.
const THEME_KEY = 'arbre-familial:theme';
const THEMES = { '': '🌓 Thème : automatique', light: '☀️ Thème : clair', dark: '🌙 Thème : sombre' };
let theme = loadJson(THEME_KEY, 'light');
function applyTheme() {
  if (theme) document.documentElement.dataset.theme = theme;
  else delete document.documentElement.dataset.theme;
  $('#themeBtn').textContent = THEMES[theme] ?? THEMES.light;
}
$('#themeBtn').addEventListener('click', () => {
  theme = { light: 'dark', dark: '', '': 'light' }[theme] ?? 'light';
  try { localStorage.setItem(THEME_KEY, JSON.stringify(theme)); } catch { /* non mémorisé */ }
  applyTheme();
});
applyTheme();

$('#historyBtn').addEventListener('click', () => { $('#menuDialog').close(); go('#/historique'); });
$('#membersBtn').addEventListener('click', openMembers);
$('#signOutBtn').addEventListener('click', () => { $('#menuDialog').close(); cloud.signOut(); });
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-signout]')) cloud.signOut();
  const undoId = e.target.closest('[data-undo]')?.dataset.undo;
  if (undoId) undo(undoId);
});

document.addEventListener('change', (e) => {
  const id = e.target.dataset?.photoInput;
  if (id && e.target.files[0]) setPhoto(id, e.target.files[0]);
});
document.addEventListener('click', (e) => {
  const id = e.target.closest('[data-photo-remove]')?.dataset.photoRemove;
  if (id) removePhoto(id);
});

// Hauteur de l'en-tête + onglets : la vue arbre occupe tout l'espace en dessous.
function measureChrome() {
  const h = $('.topbar').offsetHeight + $('.tabs').offsetHeight;
  document.documentElement.style.setProperty('--chrome-h', `${h}px`);
}
measureChrome();
window.addEventListener('resize', measureChrome);

window.addEventListener('hashchange', () => route());
// Ouverture de l'application (sans adresse de page précise) : l'arbre, centré sur « ma fiche ».
if (meId && !location.hash.replace(/^#\/?/, '')) history.replaceState(null, '', '#/arbre');
if (SHARED) startShared();
else route();

// Mode hors ligne / installation sur l'écran d'accueil (nécessite HTTPS ou localhost).
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  // Mise à jour : quand une nouvelle version du site est installée, on recharge la page une fois
  // pour l'afficher tout de suite (sinon il fallait fermer et rouvrir l'application).
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloading) return;
    // Pas de rechargement au milieu d'une saisie : la nouvelle version s'affichera à la prochaine ouverture.
    if (document.querySelector('dialog[open]')) return;
    reloading = true;
    location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    // Application installée sur le téléphone : on vérifie les mises à jour à chaque retour dessus.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') reg.update().catch(() => {});
    });
  }).catch(() => {});
}
