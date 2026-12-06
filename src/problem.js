import { createHash } from 'node:crypto';

// Email copy per check (owner-approved, 2026-12-06): verbatim, do not rephrase.
// subject: the phrase after "elvo.io: ", may use {page} (URL path) and {host} (URL host).
// gravity: mare | medie | mică. severity keeps its old meaning (broken | check) for state and tiers.
export const FIXABLE_NEXT = 'Încerc să repar automat pe site-ul de test, apoi verific tot site-ul. Primești un email cu rezultatul.';

const fix = (copy) => ({ ...copy, next: FIXABLE_NEXT, fixable: true, severity: 'broken' });
const report = (copy, severity = 'broken') => ({ ...copy, fixable: false, severity });

export const CHECKS = {
  page: fix({ subject: 'pagina {page} nu se deschide', what: 'Pagina {page} nu se deschide pentru vizitatori.', gravity: 'mare', why: 'Vizitatorii și Google dau de o eroare.' }),
  link: fix({ subject: 'un link de pe site duce la o pagină care nu există', what: 'Un link de pe site duce la o pagină de eroare.', gravity: 'medie', why: 'Vizitatorul care apasă pe link ajunge într-o fundătură.' }),
  asset: fix({ subject: 'o imagine sau un fișier de stil lipsește pe {page}', what: 'Pe {page} lipsește o imagine, un fișier de stil sau un script.', gravity: 'medie', why: 'Pagina poate arăta stricat.' }),
  anchor: fix({ subject: 'un link duce la o secțiune care nu există', what: 'Un link trimite la o secțiune care nu mai există pe pagină.', gravity: 'mică', why: 'Vizitatorul ajunge la începutul paginii în loc de secțiunea promisă.' }),
  required_file: fix({ subject: 'fișierul pentru Google și ChatGPT nu se deschide', what: 'Un fișier din care Google și asistenții AI află ce face ELVO nu se mai deschide.', gravity: 'medie', why: 'Vizitatorii nu observă nimic, dar putem apărea mai rar în căutări dacă rămâne așa câteva zile.' }),
  sensitive_path: report({ subject: 'un fișier intern al site-ului poate fi citit de oricine', what: 'Un fișier intern al site-ului se deschide public.', gravity: 'mare', why: 'Poate conține date pe care nu vrem să le vadă nimeni.', next: 'Nu repar automat, pentru că ține de setările serverului. Mă uit eu la el în prima sesiune în care lucrăm pe site.' }),
  security_header: report({ subject: 'o setare de securitate a site-ului lipsește', what: 'Site-ul nu mai trimite browserelor o setare de securitate.', gravity: 'medie', why: 'Vizitatorii nu observă nimic, dar site-ul e mai puțin protejat.', next: 'Nu repar automat, pentru că ține de setările serverului. Mă uit eu la ea în prima sesiune în care lucrăm pe site.' }),
  tls: report({ subject: 'certificatul de securitate expiră în curând', what: 'Certificatul care face site-ul „sigur” în browser expiră în curând.', gravity: 'mare', why: 'Dacă expiră, browserele afișează un avertisment și vizitatorii pleacă.', next: 'De obicei Hostinger îl reînnoiește singur. Dacă primești din nou emailul peste 3 zile, trebuie verificat în contul Hostinger.' }),
  contact_api: report({ subject: 'formularul de contact nu răspunde corect', what: 'Serverul care primește formularul de contact nu răspunde cum trebuie.', gravity: 'mare', why: 'Putem pierde cereri de la clienți.', next: 'Nu repar automat, pentru că ține de server. Verifică dacă au mai venit lead-uri azi. Mă uit eu la el în prima sesiune.' }),
  subdomain: report({ subject: '{host} nu răspunde', what: '{host} nu se deschide.', gravity: 'mare', why: 'Clienții nu pot intra în platformă sau în manual.', next: 'Ține de alt sistem decât site-ul. Anunță echipa de dezvoltare dacă nu trece într-o oră.' }),
  sitemap: report({ subject: 'lista de pagini pentru Google lipsește', what: 'Lista de pagini pe care o citește Google nu se mai deschide sau e goală.', gravity: 'medie', why: 'Paginile noi nu mai sunt găsite de Google.', next: 'Nu repar automat. Mă uit eu la ea în prima sesiune.' }),
  render_css: fix({ subject: 'pagina {page} se afișează fără design', what: 'Pagina {page} apare ca text simplu, fără design.', gravity: 'mare', why: 'Site-ul arată stricat.' }),
  render_font: fix({ subject: 'pagina {page} se afișează cu alt font', what: 'Pe {page} nu s-a încărcat fontul site-ului.', gravity: 'mică', why: 'Textul arată puțin diferit, dar se citește.' }),
  overflow: fix({ subject: 'pagina {page} iese din ecran pe telefon', what: 'Pe {page} conținutul iese din ecran și pagina se mișcă în lateral.', gravity: 'medie', why: 'Pe telefon pagina e incomodă de citit.' }),
  chrome: fix({ subject: 'meniul sau subsolul lipsește pe {page}', what: 'Pe {page} nu se văd meniul de sus sau subsolul.', gravity: 'mare', why: 'Vizitatorii nu mai pot naviga pe site.' }),
  image: fix({ subject: 'o imagine nu se încarcă pe {page}', what: 'Pe {page} o imagine nu se încarcă.', gravity: 'mică', why: 'Pagina are un gol în locul imaginii.' }),
  console: fix({ subject: 'o parte interactivă nu merge pe {page}', what: 'Pe {page} apar erori în browser, iar butoanele sau meniurile pot să nu meargă.', gravity: 'medie', why: 'Unele funcții ale paginii pot fi stricate.' }),
  lang_switcher: fix({ subject: 'schimbarea limbii nu funcționează', what: 'Vizitatorii nu pot schimba limba site-ului.', gravity: 'mare', why: 'Vizitatorii din alte țări rămân pe o limbă pe care nu o înțeleg.' }),
  country_switcher: fix({ subject: 'alegerea țării nu funcționează', what: 'Vizitatorii nu pot alege țara și moneda.', gravity: 'medie', why: 'Vizitatorii din UK nu văd prețul în lire.' }),
  lang_redirect: report({ subject: 'vizitatorii nu ajung pe limba lor', what: 'Vizitatorii nu mai sunt trimiși automat pe limba browserului lor.', gravity: 'medie', why: 'Un vizitator din România vede site-ul în engleză.', next: 'Nu repar automat. Mă uit eu la ea în prima sesiune.' }),
  faq: fix({ subject: 'întrebările frecvente nu se deschid', what: 'Întrebările frecvente nu se deschid când dai click pe ele.', gravity: 'medie', why: 'Vizitatorii nu găsesc răspunsurile.' }),
  cta: fix({ subject: 'butonul de creare cont lipsește de pe prima pagină', what: 'Butonul care duce la crearea contului în platformă lipsește.', gravity: 'mare', why: 'Pierdem clienți noi.' }),
  contact_form: report({ subject: 'formularul de contact nu se încarcă', what: 'Formularul de contact nu se pregătește corect în pagină.', gravity: 'mare', why: 'Vizitatorii nu ne pot trimite cereri.', next: 'Nu repar automat, pentru că ține de server. Mă uit eu la el în prima sesiune.' }),
  chat_widget: report({ subject: 'chatul de pe site nu se deschide', what: 'Fereastra de chat nu se deschide.', gravity: 'medie', why: 'Vizitatorii nu pot pune întrebări.', next: 'Nu repar automat. Mă uit eu la el în prima sesiune.' }),
  chatbot: report({ subject: 'chatbotul nu răspunde corect', what: 'Chatbotul nu dă prețul corect sau nu răspunde.', gravity: 'medie', why: 'Vizitatorii primesc un răspuns greșit sau niciunul.', next: 'De obicei e o problemă cu creditul sau cheia AI. Mă uit eu la el în prima sesiune.' }),
  external_link: report({ subject: 'un link către alt site e mort', what: 'Un articol are un link către o pagină de pe alt site care nu mai există.', gravity: 'mică', why: 'Cititorul ajunge pe o pagină de eroare a altui site.', next: 'Trimit linkul către partea de articole, ca să fie înlocuit.' }, 'check'),
  // Never alerted (cli.js filters it out); listed in the Sunday summary only.
  external_unverified: report({ subject: 'un link către alt site nu a putut fi verificat', what: 'Un link către alt site nu a putut fi verificat.', gravity: 'mică', why: 'Site-ul celălalt a refuzat verificarea automată, linkul poate fi în regulă.', next: 'Apare doar în rezumatul de duminică.' }, 'check'),
  staging_form: report({ subject: 'formularul de pe site-ul de test nu merge', what: 'Formularul de contact de pe site-ul de test nu mai trimite.', gravity: 'medie', why: 'Pe site-ul live merge încă, dar următoarea publicare l-ar putea strica.', next: 'Nu repar automat. Mă uit eu la el în prima sesiune.' }),
  monitor_blocked: report({ subject: 'monitorul nu a putut verifica site-ul', what: 'Protecția site-ului a blocat verificarea automată.', gravity: 'mică', why: 'Site-ul e probabil în regulă, dar verificarea de acum nu e de încredere.', next: 'Încerc din nou la următoarea verificare. Dacă primești acest email de mai multe ori la rând, mă uit eu la el.' }, 'check'),
};

// Fallback for a check that is no longer in CHECKS (e.g. an old state entry). Never used for real checks.
export const UNKNOWN_CHECK = { subject: 'o problemă pe {page}', what: 'Pe {page} ceva nu merge cum trebuie.', gravity: 'medie', why: 'Vizitatorii pot întâlni o problemă pe site.', next: 'Mă uit eu la ea în prima sesiune.', fixable: false, severity: 'broken' };

export const GRAVITY_ORDER = ['mare', 'medie', 'mică'];

export function checkDef(check) {
  return Object.hasOwn(CHECKS, check) ? CHECKS[check] : null;
}

export function pageOf(url) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    return { page: String(url ?? ''), host: String(url ?? ''), home: false };
  }
  let path = u.pathname || '/';
  try {
    path = decodeURIComponent(path);
  } catch {
    // keep the encoded path
  }
  const home = path === '/' || path === '';
  return { page: home ? 'pagina principală' : path, host: u.host, home };
}

// Fills {page} and {host}. On the home page "pagina {page}" becomes "pagina principală", not "pagina pagina principală".
export function fill(template, url) {
  const { page, host, home } = pageOf(url);
  let t = template;
  if (home) t = t.replace(/([Pp])agina \{page\}/g, '$1agina principală');
  return t.replace(/\{page\}/g, page).replace(/\{host\}/g, host);
}

export function phrase(problem) {
  const def = checkDef(problem.check);
  if (!def && problem.label) return String(problem.label);
  return fill((def || UNKNOWN_CHECK).subject, problem.url);
}

export function makeProblem({ check, url, viewport = '', expected, actual, job, foundOn, screenshot, severity }) {
  const def = CHECKS[check];
  if (!def) throw new Error(`unknown check: ${check}`);
  const id = createHash('sha256').update(`${check}|${url}|${viewport}`).digest('hex').slice(0, 12);
  const p = { id, check, url, expected, actual, severity: severity || def.severity, gravity: def.gravity, fixable: def.fixable, job };
  if (viewport) p.viewport = viewport;
  if (foundOn && foundOn.length) p.foundOn = foundOn.slice(0, 3);
  if (screenshot) p.screenshot = screenshot;
  return p;
}
