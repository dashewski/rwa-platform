// ----------------------------------------------------------------------------
// Typed Config
// ----------------------------------------------------------------------------
import type { UserConfig } from 'rocketh/types';

// we define our config and export it as "config"
export const config = {
  accounts: {
    deployer: {
      default: 0,
    },
    signer1: {
      default: 1,
    },
    signer2: {
      default: 2,
    },
    signer3: {
      default: 3,
    },
    faucetWallet: {
      default: 4,
    },
  },
  data: {},
} as const satisfies UserConfig;

// then we import each extensions we are interested in using in our deploy script or elsewhere

// this one provide a deploy function
import * as deployExtension from '@rocketh/deploy';
// this one provide read,execute functions
import * as readExecuteExtension from '@rocketh/read-execute';
// this one provides deployViaProxy
import * as proxyExtension from '@rocketh/proxy';

// and export them as a unified object
const extensions = {
  ...deployExtension,
  ...readExecuteExtension,
  ...proxyExtension,
};
export { extensions };

// then we also export the types that our config ehibit so other can use them

type Extensions = typeof extensions;
type Accounts = typeof config.accounts;
type Data = typeof config.data;

export type { Extensions, Accounts, Data };
