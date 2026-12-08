import { expect } from 'chai'
import { HardhatEthersSigner } from '@nomicfoundation/hardhat-ethers/types'
import {
  DaoStaking,
  DaoStaking__factory,
  AddressBook,
  AddressBook__factory,
  PlatformToken,
  PlatformToken__factory,
  Treasury,
  Treasury__factory,
  EventEmitter,
  EventEmitter__factory,
} from '../../../typechain-types/index.js'
import { createFixture } from '../../utils/fixture.js'

const { ethers, networkHelpers, deployments, deployAll } = await createFixture()

describe('Treasury Rewards Rounds Unit Tests', () => {
  let daoStaking: DaoStaking
  let addressBook: AddressBook
  let platformToken: PlatformToken
  let treasury: Treasury
  let eventEmitter: EventEmitter
  let testOwner: HardhatEthersSigner
  let user1: HardhatEthersSigner
  let user2: HardhatEthersSigner
  let timelock: HardhatEthersSigner

  const STAKE_AMOUNT = ethers.parseEther('1000')
  // A round declares a token budget and a point budget; the payout rate is their
  // ratio. Equal amounts mean one token per point, so a claim of N points pays N.
  const ROUND_BUDGET = ethers.parseEther('5000')
  const ROUND_POINTS = ethers.parseEther('5000')
  const ROUND_DURATION = 7 * 24 * 60 * 60 // 7 days
  const YEAR = 365 * 24 * 60 * 60

  let initSnapshot: string

  before(async () => {
    const signers = await ethers.getSigners()
    testOwner = signers[0]
    user1 = signers[9]
    user2 = signers[8]

    await networkHelpers.loadFixture(deployAll)

    daoStaking = DaoStaking__factory.connect(
      (await deployments.get('DaoStaking')).address,
      ethers.provider,
    )

    addressBook = AddressBook__factory.connect(
      (await deployments.get('AddressBook')).address,
      ethers.provider,
    )

    platformToken = PlatformToken__factory.connect(
      (await deployments.get('PlatformToken')).address,
      ethers.provider,
    )

    treasury = Treasury__factory.connect(
      (await deployments.get('Treasury')).address,
      ethers.provider,
    )

    eventEmitter = EventEmitter__factory.connect(
      (await deployments.get('EventEmitter')).address,
      ethers.provider,
    )

    const timelockAddress = await addressBook.timelock()
    await networkHelpers.impersonateAccount(timelockAddress)
    timelock = await ethers.getSigner(timelockAddress)
    await networkHelpers.setBalance(timelock.address, ethers.parseEther('100'))

    await platformToken.connect(testOwner).transfer(user1.address, ethers.parseEther('10000'))
    await platformToken.connect(testOwner).transfer(user2.address, ethers.parseEther('10000'))

    initSnapshot = await ethers.provider.send('evm_snapshot', [])
  })

  afterEach(async () => {
    await ethers.provider.send('evm_revert', [initSnapshot])
    initSnapshot = await ethers.provider.send('evm_snapshot', [])
  })

  // A round spends tokens the treasury already holds, so nothing is transferred on
  // open: the budget is moved in first and then declared as the round's payout cap.
  async function fundAndOpenRound(
    budget = ROUND_BUDGET,
    points = ROUND_POINTS,
    duration = ROUND_DURATION,
  ) {
    await platformToken.connect(testOwner).transfer(await treasury.getAddress(), budget)
    await treasury
      .connect(timelock)
      .openRound(await platformToken.getAddress(), budget, points, duration)

    return treasury.roundCount()
  }

  describe('Deployment', () => {
    it('should be deployed and registered in the address book', async () => {
      expect(await treasury.addressBook()).to.equal(await addressBook.getAddress())
      expect(await addressBook.treasury()).to.equal(await treasury.getAddress())
    })

    it('should be marked as a protocol contract', async () => {
      expect(await addressBook.isProtocolContract(await treasury.getAddress())).to.equal(true)
    })

    it('should start with no rounds', async () => {
      expect(await treasury.roundCount()).to.equal(0)
    })

    it('should return correct unique contract id', async () => {
      expect(await treasury.uniqueContractId()).to.equal(
        ethers.keccak256(ethers.toUtf8Bytes('Treasury')),
      )
    })

    it('should return correct implementation version', async () => {
      expect(await treasury.implementationVersion()).to.equal(1)
    })
  })

  describe('Points source wiring', () => {
    // Stakes, ages the position by a year and opens a funded round, so the
    // wallet has points to burn and a target to claim against.
    async function stakeAndAge(budget = ROUND_BUDGET) {
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), STAKE_AMOUNT)
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)

      await networkHelpers.time.increase(YEAR)

      return fundAndOpenRound(budget)
    }

    beforeEach(async () => {
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), STAKE_AMOUNT)
    })

    it('should record the points period when staking', async () => {
      const before = await networkHelpers.time.latest()
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)

      expect(await daoStaking.stakedAmount(user1.address)).to.equal(STAKE_AMOUNT)
      expect(await daoStaking.nowStakeTime(user1.address)).to.be.closeTo(before, 10)
    })

    it('should stop accruing after a full unstake', async () => {
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)
      await daoStaking.connect(user1).unstake(STAKE_AMOUNT)

      expect(await daoStaking.getNowStakePoints(user1.address)).to.equal(0)
    })

    it('should restart the period on a partial unstake', async () => {
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)
      await networkHelpers.time.increase(YEAR)
      await daoStaking.connect(user1).unstake(STAKE_AMOUNT / 4n)

      // The elapsed year moved into accruedPoints and the open period starts over.
      expect(await daoStaking.getNowStakePoints(user1.address)).to.equal(0)
      expect(await daoStaking.getTotalPoints(user1.address)).to.be.closeTo(
        STAKE_AMOUNT,
        ethers.parseEther('1'),
      )
    })

    it('should reject burnPoints from any caller but the rewards treasury', async () => {
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)

      await expect(
        daoStaking.connect(user1).burnPoints(user1.address, 1n),
      ).to.be.revertedWith('Only treasury')
    })

    it('should reject burnPoints above the available points', async () => {
      const roundId = await stakeAndAge()

      // The round's point cap is far above what one stake year earns, so the claim
      // passes the "Round exhausted" check and reaches burnPoints.
      const available = await daoStaking.getAvailablePoints(user1.address)

      // Points keep accruing between this read and the claim block: the contract
      // adds stakedAmount * dt / 365 days. Ask for what five seconds could add,
      // plus one wei for the per-call floor, so the amount stays out of reach.
      const staked = await daoStaking.stakedAmount(user1.address)
      const drift = (staked * 5n) / BigInt(YEAR) + 1n

      await expect(
        treasury.connect(user1).claim(roundId, available + drift),
      ).to.be.revertedWith('Insufficient points')
    })

    it('should burn the claimed points through the staking contract', async () => {
      const roundId = await stakeAndAge()
      const burn = ethers.parseEther('100')

      await treasury.connect(user1).claim(roundId, burn)

      expect(await daoStaking.burnedPoints(user1.address)).to.equal(burn)
    })
  })

  describe('Points accrual', () => {
    beforeEach(async () => {
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), STAKE_AMOUNT)
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)
    })

    it('should return zero points for a wallet with no stake', async () => {
      expect(await daoStaking.getNowStakePoints(user2.address)).to.equal(0)
      expect(await daoStaking.getTotalPoints(user2.address)).to.equal(0)
      expect(await daoStaking.getAvailablePoints(user2.address)).to.equal(0)
    })

    it('should return zero points right after staking', async () => {
      expect(await daoStaking.getNowStakePoints(user1.address)).to.equal(0)
    })

    it('should accrue one stake per year after a full year', async () => {
      await networkHelpers.time.increase(YEAR)

      expect(await daoStaking.getNowStakePoints(user1.address)).to.be.closeTo(
        STAKE_AMOUNT,
        ethers.parseEther('1'),
      )
    })

    it('should accrue proportionally for half a year', async () => {
      await networkHelpers.time.increase(YEAR / 2)

      expect(await daoStaking.getNowStakePoints(user1.address)).to.be.closeTo(
        STAKE_AMOUNT / 2n,
        ethers.parseEther('1'),
      )
    })

    it('should move current points into accrued when the period closes', async () => {
      await networkHelpers.time.increase(YEAR)
      await networkHelpers.time.increase(YEAR)
      const earnedOverTwoYears = await daoStaking.getNowStakePoints(user1.address)

      await platformToken.connect(user1).approve(await daoStaking.getAddress(), 1n)
      await daoStaking.connect(user1).stake(1n)

      expect(await daoStaking.accruedPoints(user1.address)).to.be.closeTo(
        earnedOverTwoYears,
        ethers.parseEther('1'),
      )
    })

    it('should cap available points by what was already burned', async () => {
      await networkHelpers.time.increase(YEAR)
      const earned = await daoStaking.getTotalPoints(user1.address)

      expect(await daoStaking.getAvailablePoints(user1.address)).to.equal(earned)
    })
  })

  describe('Rounds', () => {
    it('should reject opening a round from a non-timelock caller', async () => {
      await platformToken.connect(testOwner).transfer(await treasury.getAddress(), ROUND_BUDGET)

      await expect(
        treasury
          .connect(user1)
          .openRound(await platformToken.getAddress(), ROUND_BUDGET, ROUND_POINTS, ROUND_DURATION),
      ).to.be.revertedWith('Only timelock!')
    })

    it('should reject a round with a zero token, token amount, points amount or duration', async () => {
      const token = await platformToken.getAddress()

      await expect(
        treasury.connect(timelock).openRound(ethers.ZeroAddress, ROUND_BUDGET, ROUND_POINTS, ROUND_DURATION),
      ).to.be.revertedWith('Zero token')
      await expect(
        treasury.connect(timelock).openRound(token, 0, ROUND_POINTS, ROUND_DURATION),
      ).to.be.revertedWith('Zero token amount')
      await expect(
        treasury.connect(timelock).openRound(token, ROUND_BUDGET, 0, ROUND_DURATION),
      ).to.be.revertedWith('Zero points amount')
      await expect(
        treasury.connect(timelock).openRound(token, ROUND_BUDGET, ROUND_POINTS, 0),
      ).to.be.revertedWith('Zero duration')
    })

    it('should reject a round that exceeds the funded balance', async () => {
      await platformToken.connect(testOwner).transfer(await treasury.getAddress(), ROUND_BUDGET)

      await expect(
        treasury
          .connect(timelock)
          .openRound(await platformToken.getAddress(), ROUND_BUDGET * 2n, ROUND_POINTS, ROUND_DURATION),
      ).to.be.revertedWith('Insufficient funds')
    })

    it('should open a round with both declared amounts and the deadline', async () => {
      const before = await networkHelpers.time.latest()
      const roundId = await fundAndOpenRound()

      const round = await treasury.rounds(roundId)
      expect(round.token).to.equal(await platformToken.getAddress())
      expect(round.totalTokenAmount).to.equal(ROUND_BUDGET)
      expect(round.totalPointsAmount).to.equal(ROUND_POINTS)
      expect(round.burnedPointsAmount).to.equal(0)
      expect(round.isStoped).to.equal(false)
      expect(round.deadline).to.be.closeTo(before + ROUND_DURATION, 10)
    })

    it('should emit RoundOpened', async () => {
      await platformToken.connect(testOwner).transfer(await treasury.getAddress(), ROUND_BUDGET)

      await expect(
        treasury
          .connect(timelock)
          .openRound(await platformToken.getAddress(), ROUND_BUDGET, ROUND_POINTS, ROUND_DURATION),
      ).to.emit(eventEmitter, 'Treasury_RoundOpened')
    })

    it('should count rounds from one upwards', async () => {
      expect(await fundAndOpenRound()).to.equal(1)
    })

    // Opening a round reserves nothing: there is no `allocated` mapping and no
    // guard on withdrawERC20, so a timelock withdrawal can spend tokens a live
    // round still owes. That is the accepted cost of the merged design.
    it('should let the timelock withdraw tokens a live round still owes', async () => {
      const roundId = await fundAndOpenRound()
      expect((await treasury.rounds(roundId)).totalTokenAmount).to.equal(ROUND_BUDGET)

      await treasury
        .connect(timelock)
        .withdrawERC20(await platformToken.getAddress(), user1.address, 1n)

      expect(await platformToken.balanceOf(await treasury.getAddress())).to.equal(ROUND_BUDGET - 1n)
    })

    it('should keep the balance left after opening a round withdrawable', async () => {
      await platformToken.connect(testOwner).transfer(await treasury.getAddress(), ROUND_BUDGET * 2n)
      await treasury
        .connect(timelock)
        .openRound(await platformToken.getAddress(), ROUND_BUDGET, ROUND_POINTS, ROUND_DURATION)

      await treasury
        .connect(timelock)
        .withdrawERC20(await platformToken.getAddress(), user2.address, ROUND_BUDGET)

      expect(await platformToken.balanceOf(await treasury.getAddress())).to.equal(ROUND_BUDGET)
    })
  })

  describe('Stopping', () => {
    it('should reject stopping an unknown round', async () => {
      await expect(treasury.connect(timelock).stopRound(999)).to.be.revertedWith('Unknown round')
    })

    it('should reject stopping from a non-timelock caller', async () => {
      const roundId = await fundAndOpenRound()

      await expect(treasury.connect(user1).stopRound(roundId)).to.be.revertedWith('Only timelock!')
    })

    it('should mark the round stopped and reject further claims before the deadline', async () => {
      const roundId = await fundAndOpenRound()

      await treasury.connect(timelock).stopRound(roundId)

      const round = await treasury.rounds(roundId)
      expect(round.isStoped).to.equal(true)
      // Stopping only sets the flag: counters and the deadline stay as they were.
      expect(round.burnedPointsAmount).to.equal(0)
      expect(round.totalTokenAmount).to.equal(ROUND_BUDGET)

      await expect(treasury.connect(user1).claim(roundId, 1n)).to.be.revertedWith('Round stopped')
    })

    it('should emit RoundStopped with the burned points, the burned tokens and the timestamp', async () => {
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), STAKE_AMOUNT)
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)
      await networkHelpers.time.increase(YEAR)

      const roundId = await fundAndOpenRound()
      const burn = ethers.parseEther('10')
      await treasury.connect(user1).claim(roundId, burn)

      // Pin the next block so the emitted stoppedAt is a known number: every mined
      // block advances the clock, so `latest() + 1` drifts past the real value.
      const stoppedAt = (await networkHelpers.time.latest()) + 1
      await ethers.provider.send('evm_setNextBlockTimestamp', [stoppedAt])

      // The rate is one token per point, so the burned points and the tokens they
      // bought are the same number.
      await expect(treasury.connect(timelock).stopRound(roundId))
        .to.emit(eventEmitter, 'Treasury_RoundStopped')
        .withArgs(await treasury.getAddress(), roundId, burn, burn, stoppedAt)
    })

    it('should reject stopping the same round twice', async () => {
      const roundId = await fundAndOpenRound()

      await treasury.connect(timelock).stopRound(roundId)

      await expect(treasury.connect(timelock).stopRound(roundId)).to.be.revertedWith('Round stopped')
    })

    it('should keep the burned points recorded after the round is stopped', async () => {
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), STAKE_AMOUNT)
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)
      await networkHelpers.time.increase(YEAR)

      const roundId = await fundAndOpenRound()
      const burn = ethers.parseEther('10')
      await treasury.connect(user1).claim(roundId, burn)

      await treasury.connect(timelock).stopRound(roundId)

      expect((await treasury.rounds(roundId)).burnedPointsAmount).to.equal(burn)
      expect(await daoStaking.burnedPoints(user1.address)).to.equal(burn)
    })
  })

  describe('Claims', () => {
    // Points accrue over time, so the stake is aged first and the round is opened
    // afterwards with a window long enough to cover the claim.
    async function stakeAndOpenRound(budget = ROUND_BUDGET, points = ROUND_POINTS) {
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), STAKE_AMOUNT)
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)

      await networkHelpers.time.increase(YEAR)

      return fundAndOpenRound(budget, points)
    }

    it('should reject a claim for an unknown round', async () => {
      await expect(treasury.connect(user1).claim(999, 1n)).to.be.revertedWith('Unknown round')
    })

    it('should reject a claim with zero burn', async () => {
      const roundId = await stakeAndOpenRound()

      await expect(treasury.connect(user1).claim(roundId, 0)).to.be.revertedWith('Zero burn')
    })

    it('should reject a claim above the available points', async () => {
      const roundId = await stakeAndOpenRound()
      const available = await daoStaking.getAvailablePoints(user1.address)

      await expect(
        treasury.connect(user1).claim(roundId, available + 1n),
      ).to.be.revertedWith('Insufficient points')
    })

    it('should reject a claim after the round expired', async () => {
      const roundId = await stakeAndOpenRound()
      await networkHelpers.time.increase(ROUND_DURATION + 1)

      const available = await daoStaking.getAvailablePoints(user1.address)
      await expect(
        treasury.connect(user1).claim(roundId, available),
      ).to.be.revertedWith('Round expired')
    })

    it('should pay the claim and consume the points', async () => {
      const roundId = await stakeAndOpenRound()

      const burn = ethers.parseEther('10')
      const balanceBefore = await platformToken.balanceOf(user1.address)

      await treasury.connect(user1).claim(roundId, burn)

      // One token per point, so the payout equals the burned points.
      expect(await platformToken.balanceOf(user1.address)).to.equal(balanceBefore + burn)
      expect(await daoStaking.burnedPoints(user1.address)).to.equal(burn)
      expect((await treasury.rounds(roundId)).burnedPointsAmount).to.equal(burn)
    })

    it('should pay the round ratio when it is not one token per point', async () => {
      // Two tokens per point: a 1000-token budget against a 500-point cap.
      const budget = ethers.parseEther('1000')
      const points = ethers.parseEther('500')
      const roundId = await stakeAndOpenRound(budget, points)

      const burn = ethers.parseEther('10')
      const balanceBefore = await platformToken.balanceOf(user1.address)

      await treasury.connect(user1).claim(roundId, burn)

      // 10 points * 1000 / 500 = 20 tokens
      expect(await platformToken.balanceOf(user1.address)).to.equal(
        balanceBefore + ethers.parseEther('20'),
      )
    })

    it('should emit RoundClaimed with the payout token', async () => {
      const roundId = await stakeAndOpenRound()

      await expect(treasury.connect(user1).claim(roundId, ethers.parseEther('10')))
        .to.emit(eventEmitter, 'Treasury_RoundClaimed')
        .withArgs(
          await treasury.getAddress(),
          roundId,
          user1.address,
          await platformToken.getAddress(),
          ethers.parseEther('10'),
          ethers.parseEther('10'),
        )
    })

    it('should reject a claim that exceeds the round points', async () => {
      const bigStake = ROUND_BUDGET * 4n
      await platformToken.connect(testOwner).transfer(user1.address, bigStake)
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), bigStake)
      await daoStaking.connect(user1).stake(bigStake)
      await networkHelpers.time.increase(YEAR)

      const roundId = await fundAndOpenRound()
      const available = await daoStaking.getAvailablePoints(user1.address)
      expect(available).to.be.gt(ROUND_POINTS)

      await expect(
        treasury.connect(user1).claim(roundId, ROUND_POINTS + 1n),
      ).to.be.revertedWith('Round exhausted')
    })

    it('should not let a second wallet spend someone else points', async () => {
      const roundId = await stakeAndOpenRound()

      await expect(
        treasury.connect(user2).claim(roundId, ethers.parseEther('1')),
      ).to.be.revertedWith('Insufficient points')
    })
  })

  describe('Points states', () => {
    // The three possible states of a user: only an active stake, only closed
    // periods, and both together. Each case asserts the full arithmetic:
    // getNowStakePoints + accruedPoints = getTotalPoints, and
    // getTotalPoints - burnedPoints = getAvailablePoints.
    async function stake(amount: bigint) {
      await platformToken.connect(testOwner).transfer(user1.address, amount)
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), amount)
      await daoStaking.connect(user1).stake(amount)
    }

    async function closePeriodByStakingMore(amount = 1n) {
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), amount)
      await daoStaking.connect(user1).stake(amount)
    }

    it('only an active stake: all points are current, nothing accrued', async () => {
      await stake(STAKE_AMOUNT)
      await networkHelpers.time.increase(YEAR)

      const current = await daoStaking.getNowStakePoints(user1.address)
      const accrued = await daoStaking.accruedPoints(user1.address)
      const total = await daoStaking.getTotalPoints(user1.address)
      const available = await daoStaking.getAvailablePoints(user1.address)

      // One full year of a 1000-token stake: exactly one stake worth of points.
      expect(current).to.be.closeTo(STAKE_AMOUNT, ethers.parseEther('1'))
      expect(accrued).to.equal(0)
      expect(total).to.equal(current)
      expect(available).to.equal(total)
    })

    it('only closed periods: the stake is gone, points live in accrued', async () => {
      await stake(STAKE_AMOUNT)
      await networkHelpers.time.increase(YEAR)

      await daoStaking.connect(user1).unstake(STAKE_AMOUNT)

      const current = await daoStaking.getNowStakePoints(user1.address)
      const accrued = await daoStaking.accruedPoints(user1.address)
      const total = await daoStaking.getTotalPoints(user1.address)
      const available = await daoStaking.getAvailablePoints(user1.address)

      // No active stake left: nothing keeps accruing, everything is frozen in accrued.
      expect(current).to.equal(0)
      expect(await daoStaking.stakedAmount(user1.address)).to.equal(0)
      expect(accrued).to.be.closeTo(STAKE_AMOUNT, ethers.parseEther('1'))
      expect(total).to.equal(accrued)
      expect(available).to.equal(total)

      // Time no longer changes anything.
      const before = await daoStaking.getTotalPoints(user1.address)
      await networkHelpers.time.increase(YEAR)
      expect(await daoStaking.getTotalPoints(user1.address)).to.equal(before)
    })

    it('both: closed periods in accrued plus an active stake in current', async () => {
      await stake(STAKE_AMOUNT)
      await networkHelpers.time.increase(YEAR)

      const earnedFirstPeriod = await daoStaking.getNowStakePoints(user1.address)
      await closePeriodByStakingMore(1n)
      await networkHelpers.time.increase(YEAR / 2)

      const accrued = await daoStaking.accruedPoints(user1.address)
      const current = await daoStaking.getNowStakePoints(user1.address)
      const total = await daoStaking.getTotalPoints(user1.address)

      // First year is frozen, the last half year accrues on the slightly bigger stake.
      expect(accrued).to.be.closeTo(earnedFirstPeriod, ethers.parseEther('1'))
      expect(current).to.be.closeTo((STAKE_AMOUNT + 1n) / 2n, ethers.parseEther('1'))
      expect(total).to.equal(accrued + current)
      expect(await daoStaking.getAvailablePoints(user1.address)).to.equal(total)
    })

    it('both: spending points leaves the math consistent across states', async () => {
      await stake(STAKE_AMOUNT)
      await networkHelpers.time.increase(YEAR)
      await closePeriodByStakingMore(1n)
      await networkHelpers.time.increase(YEAR / 2)

      const totalBefore = await daoStaking.getTotalPoints(user1.address)

      const roundId = await fundAndOpenRound()

      const burn = totalBefore / 2n
      await treasury.connect(user1).claim(roundId, burn)

      const current = await daoStaking.getNowStakePoints(user1.address)
      const accrued = await daoStaking.accruedPoints(user1.address)
      const total = await daoStaking.getTotalPoints(user1.address)
      const withdrawn = await daoStaking.burnedPoints(user1.address)
      const available = await daoStaking.getAvailablePoints(user1.address)

      // Burning never touches the accrual itself, it only moves the withdrawn counter.
      expect(withdrawn).to.equal(burn)
      expect(total).to.equal(accrued + current)
      expect(available).to.equal(total - burn)
      expect(total).to.equal(totalBefore)
    })

    it('both: unstaking after spending keeps the spent amount spent', async () => {
      await stake(STAKE_AMOUNT)
      await networkHelpers.time.increase(YEAR)
      await closePeriodByStakingMore(1n)
      await networkHelpers.time.increase(YEAR / 2)

      const roundId = await fundAndOpenRound()

      const availableAtClaim = await daoStaking.getAvailablePoints(user1.address)
      const burn = availableAtClaim / 3n
      await treasury.connect(user1).claim(roundId, burn)

      const totalAfterClaim = await daoStaking.getTotalPoints(user1.address)
      await daoStaking.connect(user1).unstake(STAKE_AMOUNT + 1n)

      const current = await daoStaking.getNowStakePoints(user1.address)
      const accrued = await daoStaking.accruedPoints(user1.address)
      const total = await daoStaking.getTotalPoints(user1.address)

      // Everything became accrued; the spent part stays deducted from available.
      expect(current).to.equal(0)
      expect(total).to.equal(accrued)
      expect(total).to.be.closeTo(totalAfterClaim, ethers.parseEther('1'))
      expect(await daoStaking.getAvailablePoints(user1.address)).to.equal(total - burn)
    })

    it('accrues nothing while the stake is zero and resumes on a new stake', async () => {
      await stake(STAKE_AMOUNT)
      await networkHelpers.time.increase(YEAR)
      await daoStaking.connect(user1).unstake(STAKE_AMOUNT)

      const frozen = await daoStaking.getTotalPoints(user1.address)
      await networkHelpers.time.increase(YEAR)
      expect(await daoStaking.getTotalPoints(user1.address)).to.equal(frozen)

      await stake(STAKE_AMOUNT)
      await networkHelpers.time.increase(YEAR)

      const accrued = await daoStaking.accruedPoints(user1.address)
      const current = await daoStaking.getNowStakePoints(user1.address)

      expect(accrued).to.equal(frozen)
      expect(current).to.be.closeTo(STAKE_AMOUNT, ethers.parseEther('1'))
      expect(await daoStaking.getTotalPoints(user1.address)).to.equal(accrued + current)
    })
  })
})
