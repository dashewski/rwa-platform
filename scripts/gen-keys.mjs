#!/usr/bin/env node
/**
 * Generates a fresh key set for a CLEAN local protocol deployment.
 *
 * Prints private keys + addresses to stdout. Nothing is written to disk —
 * no files are created, no .env is touched. Copy what you need by hand.
 *
 * Usage:
 *   node scripts/gen-keys.mjs
 *
 * These keys are for a local/stand hardhat node only. Never use them for
 * a public network — they have been printed to a terminal scrollback.
 */
import { Wallet } from 'ethers';

// Must match `initialMinSignersRequired` in deploy/2000_Config.ts and the
// number of addSigner calls in deploy/1000_AddressBook.ts.
const SIGNER_COUNT = 3;

const wallets = Array.from({ length: 2 + SIGNER_COUNT }, () => Wallet.createRandom());
const deployer = wallets[0];
const signers = wallets.slice(1, 1 + SIGNER_COUNT);
const faucet = wallets[1 + SIGNER_COUNT];

// Fail loudly rather than emit a duplicate, which would let one key both
// deploy the protocol and satisfy a signature threshold — or silently make
// the faucet wallet the deployer.
const seen = new Set();
for (const w of wallets) {
  const a = w.address.toLowerCase();
  if (seen.has(a)) throw new Error(`duplicate address generated: ${w.address}`);
  seen.add(a);
}

const line = '='.repeat(66);

console.log(line);
console.log('fresh key set — clean local deployment');
console.log(line);

console.log('\n--- RWA/.env ---');
console.log(`DEPLOYER=${deployer.privateKey}`);
signers.forEach((w, i) => console.log(`SIGNER_${i + 1}=${w.privateKey}`));
console.log(`FAUCET_WALLET=${faucet.privateKey}`);

console.log('\n--- rwa-backend-new2/infrastructure/docker/.env ---');
signers.forEach((w, i) => console.log(`VALIDATOR_${i + 1}_PRIVATE_KEY=${w.privateKey}`));
console.log(`TESTNET_FAUCET_WALLET_PRIVATE_KEY=${faucet.privateKey}`);

console.log('\n--- addresses ---');
console.log(`${'DEPLOYER'.padEnd(14)} ${deployer.address}`);
signers.forEach((w, i) => console.log(`${`SIGNER_${i + 1}`.padEnd(14)} ${w.address}`));
console.log(`${'FAUCET_WALLET'.padEnd(14)} ${faucet.address}`);

console.log('\n--- sanity ---');
console.log(`signers            : ${signers.length} (minSignersRequired=3)`);
console.log(`all distinct       : true`);
console.log(`deployer != signers: ${signers.every((w) => w.address !== deployer.address)}`);
console.log(`faucet != deployer : ${faucet.address !== deployer.address}`);
console.log(`faucet != signers  : ${signers.every((w) => w.address !== faucet.address)}`);
console.log('\nNOTE: the faucet wallet is wired into hardhat.config.ts `envAccounts`,');
console.log('      so it gets DEV_ACCOUNT_BALANCE on the `node` network.');
console.log('NOTE: HoldToken now comes from `get(\'HoldToken\')` in deploy/2000_Config.ts,');
console.log('      so a rotated DEPLOYER no longer breaks allowedFeeTokens.');
