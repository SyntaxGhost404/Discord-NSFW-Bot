// Read-only Cloudflare account checks. Keep the token on api.cloudflare.com,
// outside the browser, build tools, Worker and public logs.
const token = process.env.CLOUDFLARE_API_TOKEN;
if (!token) throw new Error('Configure the CLOUDFLARE_API_TOKEN secret for this deployment.');

async function api(path, optional = false) {
  const response = await fetch('https://api.cloudflare.com/client/v4' + path, {
    headers: { Authorization: 'Bearer ' + token },
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  if (optional && response.status === 404) return null;
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.success !== true) {
    throw new Error(`Cloudflare account check failed (HTTP ${response.status}, code ${Number(data.errors?.[0]?.code) || 'unknown'}).`);
  }
  return data.result;
}

const configured = process.env.CLOUDFLARE_ACCOUNT_ID;
const accounts = configured ? [{ id: configured }] : await api('/accounts?per_page=2');
if (accounts.length !== 1 || !/^[a-f\d]{32}$/i.test(accounts[0]?.id)) {
  throw new Error('Specify the single target account with CLOUDFLARE_ACCOUNT_ID.');
}
const id = accounts[0].id;
const base = '/accounts/' + id + '/workers';
const { subdomain } = await api(base + '/subdomain');
if (!/^[a-z\d][a-z\d-]{0,62}$/.test(subdomain)) throw new Error('No usable workers.dev subdomain on this account.');
const current = await api(base + '/scripts/cosplay-viewer/settings', true);
console.log('Account and workers.dev access verified. Existing cosplay-viewer Worker =', Boolean(current));
if (process.argv.includes('--deployed')) {
  if (!current) throw new Error('The deployed Worker is missing.');
  const { deployments } = await api(base + '/scripts/cosplay-viewer/deployments');
  const versions = deployments[0]?.versions ?? [];
  if (versions.length !== 1 || Number(versions[0].percentage) !== 100) throw new Error('The active release is not sending all traffic to one version.');
  const active = versions[0].version_id;
  if (process.env.PUBLISHED_VERSION && process.env.PUBLISHED_VERSION !== active) throw new Error('The active version differs from the published version.');
  console.log('Active Cloudflare version', active, 'at 100% traffic.');
}
if (process.env.GITHUB_OUTPUT) {
  const { appendFileSync } = await import('node:fs');
  console.log('::add-mask::' + id);
  appendFileSync(process.env.GITHUB_OUTPUT, `account=${id}\nurl=https://cosplay-viewer.${subdomain}.workers.dev\n`);
}
