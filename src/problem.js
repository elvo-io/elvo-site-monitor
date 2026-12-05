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
  monitor_blocked: { label: 'Monitorul a fost blocat, rezultatele nu sunt de incredere', fixable: false, severity: 'check' },
};

export function makeProblem({ check, url, viewport = '', expected, actual, job, foundOn, screenshot }) {
  const def = CHECKS[check];
  if (!def) throw new Error(`unknown check: ${check}`);
  const id = createHash('sha256').update(`${check}|${url}|${viewport}`).digest('hex').slice(0, 12);
  const p = { id, check, label: def.label, url, expected, actual, severity: def.severity, fixable: def.fixable, job };
  if (viewport) p.viewport = viewport;
  if (foundOn && foundOn.length) p.foundOn = foundOn.slice(0, 3);
  if (screenshot) p.screenshot = screenshot;
  return p;
}
