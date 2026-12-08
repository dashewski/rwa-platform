import { HardhatEthersSigner } from '@nomicfoundation/hardhat-ethers/types'
import { Factory } from '../../typechain-types/index.js'
import { RWA } from '../../typechain-types/index.js'
import { BigNumberish } from 'ethers'

type SignDeps = {
  ethers: any
  networkHelpers: any
}

export interface SignatureData {
  expired: number
  signatures: string[]
  signers: string[]
}

export default class SignaturesUtils {
  public static async signRWADeployment(params: {
    deps: SignDeps
    entityId: string
    entityOwnerId: string
    entityOwnerType: string
    owner: HardhatEthersSigner
    feeToken: string
    createRWAFee: bigint
    chainId?: number
    factory: Factory
    user: HardhatEthersSigner
    signers: HardhatEthersSigner[]
    expireIn?: number
  }): Promise<SignatureData> {
    const {
      deps: { ethers, networkHelpers },
      factory,
      user,
      entityId,
      signers,
      entityOwnerId,
      entityOwnerType,
      owner,
      expireIn = 3600
    } = params

    const chainId = params.chainId ?? await ethers.provider.getNetwork().then((n: any) => n.chainId)

    const expired = (await networkHelpers.time.latest()) + expireIn

    const messageHash = ethers.solidityPackedKeccak256(
      ['uint256', 'address', 'address', 'string', 'address', 'uint256', 'string', 'string', 'string', 'address', 'uint256'],
      [
        chainId,
        await factory.getAddress(),
        user.address,
        'deployRWA',
        params.feeToken,
        params.createRWAFee,
        entityId,
        entityOwnerId,
        entityOwnerType,
        owner.address,
        expired
      ]
    )

    const signatures = await Promise.all(
      signers.map(signer => signer.signMessage(ethers.getBytes(messageHash)))
    )

    return {
      expired,
      signatures,
      signers: signers.map(s => s.address)
    }
  }

  public static async signPoolDeployment(params: {
    deps: SignDeps
    chainId?: number
    factory: Factory
    user: HardhatEthersSigner
    signers: HardhatEthersSigner[]
    expireIn?: number
    holdToken: string
    createPoolFeeRatio: bigint
    entityId: string
    rwa: RWA
    expectedHoldAmount: bigint
    expectedRwaAmount: bigint
    priceImpactPercent: bigint
    rewardPercent: bigint
    entryPeriodStart: bigint
    entryPeriodExpired: bigint
    completionPeriodExpired: bigint
    entryFeePercent: bigint
    exitFeePercent: bigint
    fixedSell: boolean
    allowEntryBurn: boolean
    awaitCompletionExpired: boolean
    floatingOutTranchesTimestamps: boolean
    outgoingTranches: BigNumberish[]
    outgoingTranchTimestamps: BigNumberish[]
    incomingTranches: BigNumberish[]
    incomingTrancheExpired: BigNumberish[]
  }): Promise<SignatureData> {
    const {
      deps: { ethers, networkHelpers },
      factory,
      user,
      entityId,
      rwa,
      expectedHoldAmount,
      expectedRwaAmount,
      priceImpactPercent,
      rewardPercent,
      entryPeriodStart,
      entryPeriodExpired,
      completionPeriodExpired,
      fixedSell,
      allowEntryBurn,
      awaitCompletionExpired,
      floatingOutTranchesTimestamps,
      outgoingTranches,
      outgoingTranchTimestamps,
      incomingTranches,
      incomingTrancheExpired,
      signers,
      expireIn = 3600
    } = params

    const chainId = params.chainId ?? await ethers.provider.getNetwork().then((n: any) => n.chainId)

    const expired = (await networkHelpers.time.latest()) + expireIn

    const messageHash = ethers.solidityPackedKeccak256(
      [
        'uint256',
        'address',
        'address',
        'string', // "deployPool"
        'address', // holdToken
        'uint256', // createPoolFeeRatio
        'string',  // entityId
        'address', // rwa
        'uint256', // expectedHoldAmount
        'uint256', // expectedRwaAmount
        'uint256', // priceImpactPercent
        'uint256', // rewardPercent
        'uint256', // entryPeriodStart
        'uint256', // entryPeriodExpired
        'uint256', // completionPeriodExpired
        'uint256', // entryFeePercent
        'uint256', // exitFeePercent
        'bool',    // fixedSell
        'bool',    // allowEntryBurn
        'bool',    // awaitCompletionExpired
        'bool',    // floatingOutTranchesTimestamps
        'uint256[]', // outgoingTranches
        'uint256[]', // outgoingTranchTimestamps
        'uint256[]', // incomingTranches
        'uint256[]', // incomingTrancheExpired
        'uint256'   // expired
      ],
      [
        chainId,
        await factory.getAddress(),
        user.address,
        'deployPool',
        params.holdToken,
        params.createPoolFeeRatio,
        entityId,
        await rwa.getAddress(),
        expectedHoldAmount,
        expectedRwaAmount,
        priceImpactPercent,
        rewardPercent,
        entryPeriodStart,
        entryPeriodExpired,
        completionPeriodExpired,
        params.entryFeePercent,
        params.exitFeePercent,
        fixedSell,
        allowEntryBurn,
        awaitCompletionExpired,
        floatingOutTranchesTimestamps,
        outgoingTranches,
        outgoingTranchTimestamps,
        incomingTranches,
        incomingTrancheExpired,
        expired
      ]
    )

    const signatures = await Promise.all(
      signers.map(signer => signer.signMessage(ethers.getBytes(messageHash)))
    )

    return {
      expired,
      signatures,
      signers: signers.map(s => s.address)
    }
  }

}
