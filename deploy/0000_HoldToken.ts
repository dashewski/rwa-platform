import { deployScript, artifacts } from '../rocketh/deploy.js';

export default deployScript(
  async ({ deploy, execute, get, getOrNull, namedAccounts }) => {
    if (getOrNull('HoldToken')) return;

    const { deployer, faucetWallet } = namedAccounts;

    await deploy('HoldToken', {
      account: deployer,
      artifact: artifacts.HoldToken,
      args: [],
    });

    const holdToken = get('HoldToken');

    await execute(holdToken, {
      functionName: 'transfer',
      args: [faucetWallet, 500_000_000_000_000n * 10n ** 18n],
      account: deployer,
    });
  },
  { tags: ['HoldToken'] },
);
