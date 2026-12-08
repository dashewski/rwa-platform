import { network } from 'hardhat';
import { loadAndExecuteDeploymentsFromFiles } from '../../rocketh/environment.js';

/**
 * Creates an isolated fixture for one test file.
 *
 * Every call builds its own `network.create()` connection, so each test file
 * gets its own simulated chain. The previous shape exported a single shared
 * connection, which meant all files shared one chain and had to coordinate
 * through manual evm_snapshot/evm_revert ids — those ids collided between
 * suites and intermittently reverted balances a neighbour test had just funded.
 */
export async function createFixture() {
  const connection = await network.create();
  const { ethers, networkHelpers, provider } = connection;

  let currentEnv: any = null;
  let deploymentPromise: Promise<any> | null = null;

  // hardhat-deploy v1 compatible surface used by the tests
  const deployments = {
    async get(name: string): Promise<{ address: string; abi: any }> {
      if (currentEnv === null) {
        throw new Error(`deployments.get('${name}') called before the deployment fixture was loaded`);
      }
      const deployment = currentEnv.get(name);
      return { address: ethers.getAddress(deployment.address), abi: deployment.abi };
    },
  };

  const deployAll = async () => {
    if (deploymentPromise === null) {
      deploymentPromise = loadAndExecuteDeploymentsFromFiles({ provider }).then((env) => {
        currentEnv = env;
        return env;
      });
    }

    return deploymentPromise;
  };

  return { ethers, networkHelpers, deployments, deployAll, provider };
}
