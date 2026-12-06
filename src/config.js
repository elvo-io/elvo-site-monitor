export const config = {
  PROD: 'https://elvo.io',
  STAGING: 'https://staging.elvo.io',
  UA: 'ElvoSiteMonitor/1.0 (+https://elvo.io)',
  // '' is the English homepage at '/'; others are '/<code>'
  LOCALES: ['', 'ro', 'uk', 'ua', 'sr', 'sl', 'sk', 'pt', 'pl', 'lv', 'lt', 'it', 'hu', 'hr', 'gr', 'fr', 'et', 'es', 'de', 'cs', 'bg'],
  SENSITIVE_PATHS: [
    '/.env',
    '/staging/.env',
    '/private/',
    '/private/contact/bootstrap.php',
    '/vendor/autoload.php',
    '/.git/HEAD',
    '/composer.json',
    '/composer.lock',
    '/.ftp-deploy-sync-state.json',
  ],
  REQUIRED_FILES: [
    '/llms.txt',
    '/llms-full.txt',
    '/robots.txt',
    '/sitemap-index.xml',
    '/d429dc8f8022582a2271079a6f5c9d19.txt',
  ],
  VIEWPORTS: [
    { name: 'mobile', width: 390, height: 844 },
    { name: 'desktop', width: 1440, height: 900 },
  ],
  CONCURRENCY: 4,
  RETRY_DELAY_MS: 120000,
  TLS_MIN_DAYS: 14,
  // Checks that only make sense on production; skipped with --target staging. Staging has no HSTS,
  // no own certificate or subdomains, a contact endpoint behind Basic Auth, no paid chatbot call, and
  // the language redirect is not part of the site build.
  // Hard request cap for a smoke check of real staging (--paths): its CDN answers 429 after about 30.
  SMOKE_MAX_REQUESTS: 25,
  STAGING_SKIP: ['tls', 'subdomain', 'security_header', 'contact_api', 'chatbot', 'lang_redirect'],
};
