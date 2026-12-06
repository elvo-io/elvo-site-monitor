import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHECKS, makeProblem, phrase, FIXABLE_NEXT } from '../src/problem.js';

const DASH = /[\u2013\u2014]/;
const CEDILLA = /[\u0163\u015f\u0162\u015e]/;
const GRAVITY = new Set(['mare', 'medie', 'mică']);

test('every check has subject, what, gravity, why, next and no label', () => {
  assert.equal(Object.keys(CHECKS).length, 29);
  for (const [k, v] of Object.entries(CHECKS)) {
    for (const f of ['subject', 'what', 'why', 'next']) {
      assert.equal(typeof v[f], 'string', `${k}.${f}`);
      assert.ok(v[f].length > 0, `${k}.${f}`);
      assert.ok(!DASH.test(v[f]), `${k}.${f} has a dash`);
      assert.ok(!CEDILLA.test(v[f]), `${k}.${f} has a cedilla letter`);
    }
    assert.ok(GRAVITY.has(v.gravity), `${k}.gravity`);
    assert.ok(['broken', 'check'].includes(v.severity), `${k}.severity`);
    assert.equal(typeof v.fixable, 'boolean', `${k}.fixable`);
    assert.ok(!('label' in v), `${k} still has label`);
    if (v.fixable) assert.equal(v.next, FIXABLE_NEXT, `${k}.next`);
  }
});

test('fixable set is unchanged', () => {
  const fixable = Object.keys(CHECKS).filter((k) => CHECKS[k].fixable).sort();
  assert.deepEqual(fixable, ['anchor', 'asset', 'chrome', 'console', 'country_switcher', 'cta', 'faq', 'image', 'lang_switcher', 'link', 'overflow', 'page', 'render_css', 'render_font', 'required_file'].sort());
});

test('copy is verbatim from the owner-approved table (spot checks)', () => {
  assert.equal(FIXABLE_NEXT, 'Încerc să repar automat pe site-ul de test, apoi verific tot site-ul. Primești un email cu rezultatul.');
  assert.deepEqual(
    { ...CHECKS.page, fixable: undefined, severity: undefined },
    { subject: 'pagina {page} nu se deschide', what: 'Pagina {page} nu se deschide pentru vizitatori.', gravity: 'mare', why: 'Vizitatorii și Google dau de o eroare.', next: FIXABLE_NEXT, fixable: undefined, severity: undefined },
  );
  assert.equal(CHECKS.tls.what, 'Certificatul care face site-ul „sigur” în browser expiră în curând.');
  assert.equal(CHECKS.monitor_blocked.next, 'Încerc din nou la următoarea verificare. Dacă primești acest email de mai multe ori la rând, mă uit eu la el.');
  assert.equal(CHECKS.subdomain.subject, '{host} nu răspunde');
  assert.equal(CHECKS.external_link.gravity, 'mică');
  assert.equal(CHECKS.contact_api.next, 'Nu repar automat, pentru că ține de server. Verifică dacă au mai venit lead-uri azi. Mă uit eu la el în prima sesiune.');
});

test('severity keeps its old meaning', () => {
  for (const k of ['external_link', 'external_unverified', 'monitor_blocked']) assert.equal(CHECKS[k].severity, 'check', k);
  assert.equal(CHECKS.page.severity, 'broken');
});

test('makeProblem adds gravity and no label', () => {
  const p = makeProblem({ check: 'image', url: 'https://elvo.io/ro/', expected: 'e', actual: 'a', job: 'tier2' });
  assert.equal(p.gravity, 'mică');
  assert.equal(p.severity, 'broken');
  assert.equal(p.fixable, true);
  assert.ok(!('label' in p));
});

test('phrase fills {page} with the URL path', () => {
  assert.equal(phrase({ check: 'page', url: 'https://elvo.io/partners' }), 'pagina /partners nu se deschide');
  assert.equal(phrase({ check: 'chrome', url: 'https://elvo.io/ro/despre-noi' }), 'meniul sau subsolul lipsește pe /ro/despre-noi');
  assert.equal(phrase({ check: 'link', url: 'https://elvo.io/gone' }), 'un link de pe site duce la o pagină care nu există');
});

test('phrase maps / to pagina principală without doubling the word', () => {
  assert.equal(phrase({ check: 'chrome', url: 'https://elvo.io/' }), 'meniul sau subsolul lipsește pe pagina principală');
  assert.equal(phrase({ check: 'page', url: 'https://elvo.io/' }), 'pagina principală nu se deschide');
  assert.equal(phrase({ check: 'render_css', url: 'https://elvo.io' }), 'pagina principală se afișează fără design');
});

test('phrase decodes non-latin paths and fills {host}', () => {
  assert.equal(phrase({ check: 'image', url: 'https://elvo.io/bg/%D0%B7%D0%B0-%D0%BD%D0%B0%D1%81' }), 'o imagine nu se încarcă pe /bg/за-нас');
  assert.equal(phrase({ check: 'subdomain', url: 'https://my.elvo.io/' }), 'my.elvo.io nu răspunde');
});

test('phrase survives a bad URL, an unknown check and an old state entry with only a label', () => {
  assert.equal(typeof phrase({ check: 'page', url: 'not a url' }), 'string');
  assert.ok(phrase({ check: 'page', url: 'not a url' }).length > 0);
  assert.equal(phrase({ check: 'gone_check', label: 'Ceva vechi', url: 'https://elvo.io/x' }), 'Ceva vechi');
  assert.ok(phrase({ check: 'gone_check', url: 'https://elvo.io/x' }).length > 0);
});
