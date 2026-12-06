import { createHash } from 'node:crypto';

export const CHECKS = {
  page: { label: 'Pagina nu se deschide', fixable: true, severity: 'broken' },
  link: { label: 'Link intern mort', fixable: true, severity: 'broken' },
  asset: { label: 'Fisier de stil, script sau imagine lipsa', fixable: true, severity: 'broken' },
  anchor: { label: 'Link catre o sectiune care nu exista', fixable: true, severity: 'broken' },
  required_file: { label: 'Fisier public obligatoriu lipseste', fixable: true, severity: 'broken' },
  sensitive_path: { label: 'Fisier intern accesibil public', fixable: false, severity: 'broken' },
  security_header: { label: 'Antet de securitate gresit', fixable: false, severity: 'broken' },
  tls: { label: 'Certificatul de securitate expira curand', fixable: false, severity: 'broken' },
  contact_api: { label: 'Formularul de contact nu raspunde corect', fixable: false, severity: 'broken' },
  subdomain: { label: 'Subdomeniu care nu raspunde', fixable: false, severity: 'broken' },
  sitemap: { label: 'Lista de pagini (sitemap) lipseste sau e goala', fixable: false, severity: 'broken' },
  render_css: { label: 'Pagina se afiseaza fara stiluri', fixable: true, severity: 'broken' },
  render_font: { label: 'Fontul Inter nu s-a incarcat', fixable: true, severity: 'broken' },
  overflow: { label: 'Pagina iese in lateral (scroll orizontal)', fixable: true, severity: 'broken' },
  chrome: { label: 'Antetul sau subsolul nu se vad', fixable: true, severity: 'broken' },
  image: { label: 'Imagine care nu se incarca', fixable: true, severity: 'broken' },
  console: { label: 'Erori in browser la deschiderea paginii', fixable: true, severity: 'broken' },
  lang_switcher: { label: 'Selectorul de limba nu functioneaza', fixable: true, severity: 'broken' },
  country_switcher: { label: 'Selectorul de tara nu functioneaza', fixable: true, severity: 'broken' },
  lang_redirect: { label: 'Redirectionarea dupa limba browserului nu functioneaza', fixable: false, severity: 'broken' },
  faq: { label: 'Intrebarile frecvente nu se deschid', fixable: true, severity: 'broken' },
  cta: { label: 'Butonul catre platforma lipseste', fixable: true, severity: 'broken' },
  contact_form: { label: 'Formularul de contact nu se incarca', fixable: false, severity: 'broken' },
  chat_widget: { label: 'Chatul nu se deschide', fixable: false, severity: 'broken' },
  chatbot: { label: 'Chatbotul nu raspunde corect', fixable: false, severity: 'broken' },
  external_link: { label: 'Link extern care pare mort', fixable: false, severity: 'check' },
  external_unverified: { label: 'Link extern care nu a putut fi verificat', fixable: false, severity: 'check' },
  staging_form: { label: 'Formularul de pe site-ul de test nu merge', fixable: false, severity: 'broken' },
  monitor_blocked: { label: 'Monitorul a fost blocat, rezultatele nu sunt de incredere', fixable: false, severity: 'check' },
};

export function makeProblem({ check, url, viewport = '', expected, actual, job, foundOn, screenshot, severity }) {
  const def = CHECKS[check];
  if (!def) throw new Error(`unknown check: ${check}`);
  const id = createHash('sha256').update(`${check}|${url}|${viewport}`).digest('hex').slice(0, 12);
  const p = { id, check, label: def.label, url, expected, actual, severity: severity || def.severity, fixable: def.fixable, job };
  if (viewport) p.viewport = viewport;
  if (foundOn && foundOn.length) p.foundOn = foundOn.slice(0, 3);
  if (screenshot) p.screenshot = screenshot;
  return p;
}
