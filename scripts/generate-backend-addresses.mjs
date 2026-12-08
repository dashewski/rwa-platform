#!/usr/bin/env node
/**
 * Turns a rocketh deployment folder into a TypeScript module the backend can import.
 *
 * Reads  <RWA>/deployments/<network>/*.json
 * Writes <backend>/tests/utils/localAddresses.ts  exporting LOCAL_DEPLOYMENT_ADDRESSES
 *
 * rocketh writes three files per proxied contract:
 *
 *   AddressBook.json                <- the address you actually want (the proxy)
 *   AddressBook_Proxy.json          <- same address as above
 *   AddressBook_Implementation.json <- the implementation behind the proxy
 *
 * Contracts deployed without a proxy only get the bare file. A few contracts
 * legitimately have "Implementation" in their NAME (PoolImplementation,
 * RWAImplementation) — those are bare files and must be kept.
 *
 * So the rule is by suffix, not by substring: drop `_Proxy` and `_Implementation`
 * files, keep everything else.
 *
 * Usage:
 *   node scripts/generate-backend-addresses.mjs                  # deployments/local -> backend
 *   node scripts/generate-backend-addresses.mjs bscTestnet       # another network folder
 *   node scripts/generate-backend-addresses.mjs local --check    # verify, do not write
 */
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, basename, resolve } from 'node:path';
import { getAddress } from 'ethers';

const network = process.argv[2] ?? 'local';
const checkOnly = process.argv.includes('--check');

const deploymentsRoot = resolve(process.cwd(), 'deployments');
const dir = join(deploymentsRoot, network);
const outFile = resolve(process.cwd(), '..', 'rwa-backend-new2', 'tests', 'utils', 'localAddresses.ts');

if (!existsSync(dir)) {
  console.error(`no such deployments folder: ${dir}`);
  process.exit(1);
}

const SUFFIXES = ['_Proxy.json', '_Implementation.json'];
const isDerived = (file) => SUFFIXES.some((s) => file.endsWith(s));
const OUTPUT_NAME = 'addresses.json';

const files = readdirSync(dir).filter(
  (f) => f.endsWith('.json') && !f.startsWith('.') && f !== OUTPUT_NAME && !isDerived(f),
);
if (files.length === 0) {
  console.error(`no deployment records in ${dir}`);
  process.exit(1);
}

const addresses = {};
const problems = [];

for (const file of files.sort()) {
  const name = basename(file, '.json');
  const record = JSON.parse(readFileSync(join(dir, file), 'utf8'));

  if (typeof record.address !== 'string' || record.address.length === 0) {
    problems.push(`${file}: no "address" field`);
    continue;
  }

  let address;
  try {
    address = getAddress(record.address); // checksums and rejects garbage
  } catch {
    problems.push(`${file}: address is not valid hex: ${record.address}`);
    continue;
  }

  // For a proxied contract the bare file must agree with its _Proxy sibling.
  // They diverge only if the folder was hand-edited or half-copied.
  const proxyFile = join(dir, `${name}_Proxy.json`);
  if (existsSync(proxyFile)) {
    const proxy = JSON.parse(readFileSync(proxyFile, 'utf8'));
    if (getAddress(proxy.address) !== address) {
      problems.push(`${file}: address ${address} != ${name}_Proxy.json ${getAddress(proxy.address)}`);
    }
  }

  addresses[name] = address;
}

if (problems.length > 0) {
  console.error('inconsistent deployment folder:');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}

const names = Object.keys(addresses).sort();
const width = Math.max(...names.map((n) => n.length));

const body = names
  .map((name) => `  ${name.padEnd(width)}: '${addresses[name]}',`)
  .join('\n');

const content = `/**
 * Addresses of the locally deployed protocol.
 *
 * GENERATED FILE — do not edit by hand.
 * Regenerate with:  node scripts/generate-backend-addresses.mjs ${network}
 * in the RWA contracts repository (source: deployments/${network}).
 *
 * Signers on that deployment are the ones listed in the RWA repo .env
 * (DEPLOYER, SIGNER_1..3); their private keys live in
 * infrastructure/docker/.env of this repo as VALIDATOR_1..3_PRIVATE_KEY.
 *
 * Addresses change on every fresh deployment — never commit a stale copy
 * expecting it to match a running node.
 */
export const LOCAL_DEPLOYMENT_ADDRESSES = {
${body}
} as const;

/** Names of every contract present in the local deployment. */
export type LocalContractName = keyof typeof LOCAL_DEPLOYMENT_ADDRESSES;
`;

if (checkOnly) {
  const existing = existsSync(outFile) ? readFileSync(outFile, 'utf8') : '';
  if (existing !== content) {
    console.error(`${outFile} is stale — regenerate it`);
    process.exit(1);
  }
  console.error(`${outFile} is up to date (${names.length} contracts)`);
  process.exit(0);
}

writeFileSync(outFile, content, 'utf8');
console.error(`${names.length} contracts -> ${outFile}`);
for (const name of names) console.error(`  ${name.padEnd(width)}  ${addresses[name]}`);
