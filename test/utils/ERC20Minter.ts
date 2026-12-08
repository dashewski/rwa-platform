import { HoldToken__factory } from '../../typechain-types/index.js';

type MintDeps = {
  ethers: any;
  networkHelpers: any;
};

/**
 * Funds a test account with an ERC20 token that already exists on the chain.
 *
 * The holder is read from the token itself (`owner()`), which for the protocol's
 * HoldToken is the account the deployment minted the supply to. Reading it from
 * the contract means no address of the deployment is hardcoded here, and a
 * rotated deployer key does not break the tests.
 *
 * This does not mint. It impersonates the holder and transfers.
 */
export default class ERC20Minter {
  public static async mint(
    { ethers, networkHelpers }: MintDeps,
    tokenAddress: string,
    recipient: string,
    maxAmountFormated?: number,
  ): Promise<bigint> {
    if (tokenAddress == ethers.ZeroAddress) {
      const amount = ethers.parseUnits(`${maxAmountFormated}`, 18)
      await networkHelpers.setBalance(recipient, amount)
      return amount
    }

    const token = HoldToken__factory.connect(tokenAddress, ethers.provider)

    // HoldToken mints its whole supply to the deployer in the constructor and is
    // Ownable, so owner() is always the account holding it.
    const holderAddress: string = await token.owner()

    await networkHelpers.impersonateAccount(holderAddress)
    const holder = await ethers.getSigner(holderAddress)

    await networkHelpers.setBalance(holderAddress, ethers.parseEther('0.1'))

    const tokenDecimals = await token.decimals()
    const amount = ethers.parseUnits(`${maxAmountFormated}`, tokenDecimals)

    const holderBalance = await token.balanceOf(holderAddress)

    const balanceBefore = await token.balanceOf(recipient)

    if (holderBalance < amount) {
      throw `ERC20Minter low balance: holder ${holderAddress} has ${holderBalance}, needs ${amount}`
    }

    await (await token.connect(holder).transfer(recipient, amount)).wait()

    const balanceAfter = await token.balanceOf(recipient)

    return balanceAfter - balanceBefore
  }
}
