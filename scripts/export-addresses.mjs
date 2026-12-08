#!/usr/bin/env node
/**
 * Collects contract addresses from a rocketh deployment folder into one JSON map.
 *
 * rocketh writes three files per proxied contract:
 *
 *   AddressBook.json               <- the address you actually want (the proxy)
 *   AddressBook_Proxy.json         <- same address as above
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
 *   node scripts/export-addresses.mjs            # deployments/local -> deployments/local/addresses.json
 *   node scripts/export-addresses.mjs bscTestnet # any other network folder
 *   node scripts/export-addresses.mjs local -    # '-' writes to stdout instead of a file
 */
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, basename } from 'node:path';
import { getAddress } from 'ethers';

const network = process.argv[2] ?? 'local';
const target = process.argv[3];

const dir = join(process.cwd(), 'deployments', network);
if (!existsSync(dir)) {
  console.error(`no such deployments folder: ${dir}`);
  process.exit(1);
}

const SUFFIXES = ['_Proxy.json', '_Implementation.json'];
const isDerived = (file) => SUFFIXES.some((s) => file.endsWith(s));

// The output of a previous run lives in the same folder; skip it so re-running
// does not try to parse the generated map as a deployment record.
const OUTPUT_NAME = 'addresses.json';

const files = readdirSync(dir).filter(
  (f) => f.endsWith('.json') && !f.startsWith('.') && f !== OUTPUT_NAME && !isDerived(f),
);
if (files.length === 0) {
  console.error(`no deployment records in ${dir}`);
  process.exit(1);
}

const result = {};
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

  result[name] = address;
}

if (problems.length > 0) {
  console.error('inconsistent deployment folder:');
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}

const json = JSON.stringify(result, null, 2) + '\n';

if (target === '-') {
  process.stdout.write(json);
} else {
  const out = target ?? join(dir, 'addresses.json');
  writeFileSync(out, json, 'utf8');
  console.error(`${Object.keys(result).length} contracts -> ${out}`);
  for (const [name, address] of Object.entries(result)) {
    console.error(`  ${name.padEnd(20)} ${address}`);
  }
}
