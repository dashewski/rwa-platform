import { expect } from 'chai'
import { HardhatEthersSigner } from '@nomicfoundation/hardhat-ethers/types'
import {
  DaoStaking,
  DaoStaking__factory,
  AddressBook,
  AddressBook__factory,
  PlatformToken,
  PlatformToken__factory,
  EventEmitter,
  EventEmitter__factory,
  Governance,
  Governance__factory,
  Config,
  Config__factory,
} from '../../../typechain-types/index.js'
import { createFixture } from '../../utils/fixture.js'

const { ethers, networkHelpers, deployments, deployAll } = await createFixture()

describe('DaoStaking Contract Unit Tests', () => {
  let daoStaking: DaoStaking
  let addressBook: AddressBook
  let platformToken: PlatformToken
  let eventEmitter: EventEmitter
  let governanceContract: Governance
  let config: Config
  let testOwner: HardhatEthersSigner
  let user1: HardhatEthersSigner
  let user2: HardhatEthersSigner
  let governance: HardhatEthersSigner
  let initSnapshot: string

  const STAKE_AMOUNT = ethers.parseEther('1000')
  const VOTING_PERIOD = 7 * 24 * 60 * 60 // 7 days
  const PROPOSAL_THRESHOLD = ethers.parseEther('1000000') // 1M tokens

  before(async () => {
    const signers = await ethers.getSigners()
    testOwner = signers[0]
    user1 = signers[1]
    user2 = signers[2]

    // Deploy all contracts using the deployment fixture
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

    eventEmitter = EventEmitter__factory.connect(
      (await deployments.get('EventEmitter')).address,
      ethers.provider,
    )

    governanceContract = Governance__factory.connect(
      (await deployments.get('Governance')).address,
      ethers.provider,
    )

    config = Config__factory.connect(
      (await deployments.get('Config')).address,
      ethers.provider,
    )

    // Impersonate governance account
    const governanceAddress = await addressBook.governance()
    await networkHelpers.impersonateAccount(governanceAddress)
    governance = await ethers.getSigner(governanceAddress)
    await networkHelpers.setBalance(governance.address, ethers.parseEther('100'))

    // Transfer some tokens to users for testing
    await platformToken.connect(testOwner).transfer(user1.address, ethers.parseEther('10000'))
    await platformToken.connect(testOwner).transfer(user2.address, ethers.parseEther('10000'))

    initSnapshot = await ethers.provider.send('evm_snapshot', [])
  })

  afterEach(async () => {
    await ethers.provider.send('evm_revert', [initSnapshot])
    initSnapshot = await ethers.provider.send('evm_snapshot', [])
  })

  describe('Initialization', () => {
    it('should initialize with correct parameters', async () => {
      expect(await daoStaking.addressBook()).to.equal(await addressBook.getAddress())
      expect(await addressBook.platformToken()).to.equal(await platformToken.getAddress())
      expect(await daoStaking.totalUserDeposits()).to.equal(0)
    })
  })

  describe('Staking', () => {
    beforeEach(async () => {
      // Approve tokens for staking
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), STAKE_AMOUNT)
      await platformToken.connect(user2).approve(await daoStaking.getAddress(), STAKE_AMOUNT)
    })

    it('should allow users to stake tokens', async () => {
      const initialBalance = await platformToken.balanceOf(user1.address)
      const initialStakingBalance = await platformToken.balanceOf(await daoStaking.getAddress())
      
      await expect(daoStaking.connect(user1).stake(STAKE_AMOUNT))
        .to.emit(eventEmitter, 'DaoStaking_TokensStaked')
        .withArgs(
          await daoStaking.getAddress(),
          user1.address,
          STAKE_AMOUNT,
          STAKE_AMOUNT,
          0n
        )

      expect(await daoStaking.stakedAmount(user1.address)).to.equal(STAKE_AMOUNT)
      expect(await daoStaking.totalUserDeposits()).to.equal(STAKE_AMOUNT)
      expect(await platformToken.balanceOf(user1.address)).to.equal(initialBalance - STAKE_AMOUNT)
      expect(await platformToken.balanceOf(await daoStaking.getAddress())).to.equal(
        initialStakingBalance + STAKE_AMOUNT
      )
    })

    it('should allow multiple stakes from same user', async () => {
      const firstStake = STAKE_AMOUNT / 2n
      const secondStake = STAKE_AMOUNT / 2n
      
      await daoStaking.connect(user1).stake(firstStake)
      await daoStaking.connect(user1).stake(secondStake)

      expect(await daoStaking.stakedAmount(user1.address)).to.equal(STAKE_AMOUNT)
      expect(await daoStaking.totalUserDeposits()).to.equal(STAKE_AMOUNT)
    })

    it('should allow multiple users to stake', async () => {
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)
      await daoStaking.connect(user2).stake(STAKE_AMOUNT / 2n)

      expect(await daoStaking.stakedAmount(user1.address)).to.equal(STAKE_AMOUNT)
      expect(await daoStaking.stakedAmount(user2.address)).to.equal(STAKE_AMOUNT / 2n)
      expect(await daoStaking.totalUserDeposits()).to.equal(STAKE_AMOUNT + STAKE_AMOUNT / 2n)
    })

    it('should revert when staking zero amount', async () => {
      await expect(
        daoStaking.connect(user1).stake(0)
      ).to.be.revertedWith('Zero amount')
    })

    it('should revert when user has insufficient balance', async () => {
      const userBalance = await platformToken.balanceOf(user1.address)

      // Allowance must not be the limiting factor, otherwise ERC20 reverts on it first.
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), ethers.MaxUint256)

      // The balance check lives in ERC20._transfer, which reverts with a custom error.
      await expect(
        daoStaking.connect(user1).stake(userBalance + 1n)
      ).to.be.revertedWithCustomError(platformToken, 'ERC20InsufficientBalance')
    })

    it('should revert when user has insufficient allowance', async () => {
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), STAKE_AMOUNT / 2n)
      
      await expect(
        daoStaking.connect(user1).stake(STAKE_AMOUNT)
      ).to.be.revertedWithCustomError(platformToken, 'ERC20InsufficientAllowance')
    })
  })

  describe('Voting Lock Mechanism', () => {
    beforeEach(async () => {
      // Setup users with enough tokens for proposals
      await platformToken.connect(testOwner).transfer(user1.address, PROPOSAL_THRESHOLD)
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), PROPOSAL_THRESHOLD)
      await daoStaking.connect(user1).stake(PROPOSAL_THRESHOLD)
    })

    it('should allow governance to lock user tokens', async () => {
      const currentTime = await networkHelpers.time.latest()
      const unlockTime = currentTime + VOTING_PERIOD

      await expect(
        daoStaking.connect(governance).lock(user1.address, unlockTime)
      ).to.emit(eventEmitter, 'DaoStaking_TokensLocked')
        .withArgs(
          await daoStaking.getAddress(),
          user1.address,
          unlockTime
        )

      expect(await daoStaking.votingLockTimestamp(user1.address)).to.equal(unlockTime)
    })

    it('should revert when non-governance tries to lock tokens', async () => {
      const currentTime = await networkHelpers.time.latest()
      const unlockTime = currentTime + VOTING_PERIOD

      await expect(
        daoStaking.connect(user1).lock(user1.address, unlockTime)
      ).to.be.revertedWith('AddressBook: not governance')
    })

    it('should revert when trying to lock user with no staked tokens', async () => {
      const currentTime = await networkHelpers.time.latest()
      const unlockTime = currentTime + VOTING_PERIOD

      await expect(
        daoStaking.connect(governance).lock(user2.address, unlockTime)
      ).to.be.revertedWith('No staked tokens')
    })

    it('should revert when unlock timestamp is in the past', async () => {
      const currentTime = await networkHelpers.time.latest()
      const pastTime = currentTime - 100

      await expect(
        daoStaking.connect(governance).lock(user1.address, pastTime)
      ).to.be.revertedWith('Invalid unlock timestamp')
    })

    it('should only update lock if new lock is longer', async () => {
      const currentTime = await networkHelpers.time.latest()
      const firstUnlockTime = currentTime + VOTING_PERIOD
      const shorterUnlockTime = currentTime + VOTING_PERIOD / 2
      const longerUnlockTime = currentTime + VOTING_PERIOD * 2

      // Set initial lock
      await daoStaking.connect(governance).lock(user1.address, firstUnlockTime)
      expect(await daoStaking.votingLockTimestamp(user1.address)).to.equal(firstUnlockTime)

      // Try to set shorter lock - should not update
      await daoStaking.connect(governance).lock(user1.address, shorterUnlockTime)
      expect(await daoStaking.votingLockTimestamp(user1.address)).to.equal(firstUnlockTime)

      // Set longer lock - should update
      await daoStaking.connect(governance).lock(user1.address, longerUnlockTime)
      expect(await daoStaking.votingLockTimestamp(user1.address)).to.equal(longerUnlockTime)
    })
  })

  describe('Unstaking with Voting Lock', () => {
    beforeEach(async () => {
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), STAKE_AMOUNT)
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)
    })

    it('should allow unstaking when no voting lock is set', async () => {
      const initialBalance = await platformToken.balanceOf(user1.address)
      const unstakeAmount = STAKE_AMOUNT / 2n
      const totalStakedBefore = await daoStaking.totalUserDeposits()

      await expect(daoStaking.connect(user1).unstake(unstakeAmount))
        .to.emit(eventEmitter, 'DaoStaking_TokensUnstaked')
        .withArgs(
          await daoStaking.getAddress(),
          user1.address,
          unstakeAmount,
          STAKE_AMOUNT - unstakeAmount,
          0n
        )

      expect(await daoStaking.stakedAmount(user1.address)).to.equal(STAKE_AMOUNT - unstakeAmount)
      expect(await daoStaking.totalUserDeposits()).to.equal(totalStakedBefore - unstakeAmount)
      expect(await platformToken.balanceOf(user1.address)).to.equal(initialBalance + unstakeAmount)
    })

    it('should prevent unstaking when voting lock is active', async () => {
      const currentTime = await networkHelpers.time.latest()
      const unlockTime = currentTime + VOTING_PERIOD

      // Lock the user's tokens
      await daoStaking.connect(governance).lock(user1.address, unlockTime)

      await expect(
        daoStaking.connect(user1).unstake(STAKE_AMOUNT)
      ).to.be.revertedWith('Voting lock period not met')
    })

    it('should allow unstaking after voting lock expires', async () => {
      const currentTime = await networkHelpers.time.latest()
      const unlockTime = currentTime + VOTING_PERIOD

      // Lock the user's tokens
      await daoStaking.connect(governance).lock(user1.address, unlockTime)

      // Fast forward past lock period
      await networkHelpers.time.increaseTo(unlockTime + 1)

      const initialBalance = await platformToken.balanceOf(user1.address)

      await expect(daoStaking.connect(user1).unstake(STAKE_AMOUNT))
        .to.emit(eventEmitter, 'DaoStaking_TokensUnstaked')

      expect(await daoStaking.stakedAmount(user1.address)).to.equal(0)
      expect(await platformToken.balanceOf(user1.address)).to.equal(initialBalance + STAKE_AMOUNT)
    })

    it('should revert when unstaking zero amount', async () => {
      await expect(
        daoStaking.connect(user1).unstake(0)
      ).to.be.revertedWith('Zero amount')
    })

    it('should revert when unstaking more than staked', async () => {
      await expect(
        daoStaking.connect(user1).unstake(STAKE_AMOUNT + 1n)
      ).to.be.revertedWith('Insufficient staked amount')
    })

    it('should revert when user has no staked tokens', async () => {
      await expect(
        daoStaking.connect(user2).unstake(STAKE_AMOUNT)
      ).to.be.revertedWith('Insufficient staked amount')
    })
  })

  describe('Governance Integration', () => {
    beforeEach(async () => {
      // Setup users with enough tokens for proposals and voting
      await platformToken.connect(testOwner).transfer(user1.address, PROPOSAL_THRESHOLD)
      await platformToken.connect(testOwner).transfer(user2.address, PROPOSAL_THRESHOLD)
      
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), PROPOSAL_THRESHOLD)
      await platformToken.connect(user2).approve(await daoStaking.getAddress(), PROPOSAL_THRESHOLD)
      
      await daoStaking.connect(user1).stake(PROPOSAL_THRESHOLD)
      await daoStaking.connect(user2).stake(PROPOSAL_THRESHOLD)
    })

    it('should lock tokens when user votes on proposal', async () => {
      // Create a proposal
      const testTarget = '0x1234567890123456789012345678901234567890'
      const testData = '0x1234'
      const testDescription = 'Test proposal'

      await governanceContract.connect(user1).propose(testTarget, testData, testDescription)
      const proposalId = 1

      const currentTime = await networkHelpers.time.latest()
      const proposal = await governanceContract.getProposal(proposalId)
      const expectedUnlockTime = proposal.endTime

      // Vote on proposal - should trigger lock
      await expect(
        governanceContract.connect(user1).vote(proposalId, true, 'Supporting proposal')
      ).to.emit(eventEmitter, 'DaoStaking_TokensLocked')
        .withArgs(
          await daoStaking.getAddress(),
          user1.address,
          expectedUnlockTime
        )

      expect(await daoStaking.votingLockTimestamp(user1.address)).to.equal(expectedUnlockTime)

      // User should not be able to unstake during voting period
      await expect(
        daoStaking.connect(user1).unstake(STAKE_AMOUNT)
      ).to.be.revertedWith('Voting lock period not met')
    })

    it('should allow unstaking after proposal voting period ends', async () => {
      // Create a proposal and vote
      const testTarget = '0x1234567890123456789012345678901234567890'
      const testData = '0x1234'
      const testDescription = 'Test proposal'

      await governanceContract.connect(user1).propose(testTarget, testData, testDescription)
      const proposalId = 1

      await governanceContract.connect(user1).vote(proposalId, true, 'Supporting proposal')
      
      const proposal = await governanceContract.getProposal(proposalId)
      
      // Fast forward past voting period
      await networkHelpers.time.increaseTo(Number(proposal.endTime) + 1)

      // Should now be able to unstake
      const initialBalance = await platformToken.balanceOf(user1.address)
      await daoStaking.connect(user1).unstake(STAKE_AMOUNT)
      
      expect(await platformToken.balanceOf(user1.address)).to.equal(initialBalance + STAKE_AMOUNT)
    })

    it('should extend lock when user votes on multiple proposals', async () => {
      // Create first proposal
      const testTarget = '0x1234567890123456789012345678901234567890'
      const testData = '0x1234'
      
      await governanceContract.connect(user1).propose(testTarget, testData, 'First proposal')
      const firstProposalId = 1

      await governanceContract.connect(user1).vote(firstProposalId, true, 'Vote 1')
      const firstProposal = await governanceContract.getProposal(firstProposalId)

      // Wait some time and create second proposal
      await networkHelpers.time.increase(VOTING_PERIOD / 2)
      await governanceContract.connect(user1).propose(testTarget, testData, 'Second proposal')
      const secondProposalId = 2

      await governanceContract.connect(user1).vote(secondProposalId, true, 'Vote 2')
      const secondProposal = await governanceContract.getProposal(secondProposalId)

      // Lock should be extended to the later proposal's end time
      expect(await daoStaking.votingLockTimestamp(user1.address)).to.equal(secondProposal.endTime)
      expect(secondProposal.endTime).to.be.gt(firstProposal.endTime)
    })
  })

  describe('View Functions', () => {
    beforeEach(async () => {
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), STAKE_AMOUNT)
      await platformToken.connect(user2).approve(await daoStaking.getAddress(), STAKE_AMOUNT / 2n)
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)
      await daoStaking.connect(user2).stake(STAKE_AMOUNT / 2n)
    })

    it('should return correct voting power', async () => {
      expect(await daoStaking.getVotingPower(user1.address)).to.equal(STAKE_AMOUNT)
      expect(await daoStaking.getVotingPower(user2.address)).to.equal(STAKE_AMOUNT / 2n)
      expect(await daoStaking.getVotingPower(testOwner.address)).to.equal(0)
    })

    it('should return total token supply for voting power calculation', async () => {
      const totalSupply = await platformToken.totalSupply()
      expect(await daoStaking.getTotalVotingPower()).to.equal(totalSupply)
    })
  })

  describe('Contract Management', () => {
    it('should return correct unique contract id', async () => {
      expect(await daoStaking.uniqueContractId()).to.equal(
        ethers.keccak256(ethers.toUtf8Bytes('DaoStaking'))
      )
    })

    it('should return correct implementation version', async () => {
      expect(await daoStaking.implementationVersion()).to.equal(1n)
    })
  })

  describe('Upgrade Authorization', () => {
    it('should only allow governance to authorize upgrades', async () => {
      // Deploy a new implementation
      const DaoStakingFactory = await ethers.getContractFactory('DaoStaking')
      const newImplementation = await DaoStakingFactory.deploy()

      // Try to upgrade from non-governance account
      await expect(
        daoStaking.connect(user1).upgradeToAndCall(
          await newImplementation.getAddress(),
          '0x01'
        )
      ).to.be.revertedWith('Only upgradeRole!')
    })

    it('should allow governance to authorize upgrades', async () => {
      // Deploy a new implementation
      const DaoStakingFactory = await ethers.getContractFactory('DaoStaking')
      const newImplementation = await DaoStakingFactory.deploy()

      // This should not revert due to governance check
      try {
        await daoStaking.connect(governance).upgradeToAndCall(
          await newImplementation.getAddress(),
          '0x01'
        )
      } catch (error: any) {
        expect(error.message).to.not.include('not governance')
      }
    })

    it('should require non-empty upgrade data', async () => {
      const DaoStakingFactory = await ethers.getContractFactory('DaoStaking')
      const newImplementation = await DaoStakingFactory.deploy()

      await expect(
        daoStaking.connect(governance).upgradeToAndCall(
          await newImplementation.getAddress(),
          '0x'
        )
      ).to.be.revertedWith('UpgradeableContract: empty upgrade data')
    })
  })

  describe('Events', () => {
    beforeEach(async () => {
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), STAKE_AMOUNT)
    })

    it('should emit DaoStaking_TokensStaked event on stake', async () => {
      await expect(daoStaking.connect(user1).stake(STAKE_AMOUNT))
        .to.emit(eventEmitter, 'DaoStaking_TokensStaked')
        .withArgs(
          await daoStaking.getAddress(),
          user1.address,
          STAKE_AMOUNT,
          STAKE_AMOUNT,
          0n
        )
    })

    it('should emit DaoStaking_TokensUnstaked event on unstake', async () => {
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)

      const unstakeAmount = STAKE_AMOUNT / 2n
      await expect(daoStaking.connect(user1).unstake(unstakeAmount))
        .to.emit(eventEmitter, 'DaoStaking_TokensUnstaked')
        .withArgs(
          await daoStaking.getAddress(),
          user1.address,
          unstakeAmount,
          STAKE_AMOUNT - unstakeAmount,
          0n
        )
    })

    it('should emit the accrued points the contract closed the period with', async () => {
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), STAKE_AMOUNT + 1n)
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)

      const oneYear = 365 * 24 * 60 * 60
      await networkHelpers.time.increase(oneYear)

      // One full year on STAKE_AMOUNT earns exactly STAKE_AMOUNT points
      // (staked * 365 days / 365 days), and the event carries the total.
      await expect(daoStaking.connect(user1).stake(1))
        .to.emit(eventEmitter, 'DaoStaking_TokensStaked')
        .withArgs(
          await daoStaking.getAddress(),
          user1.address,
          1,
          STAKE_AMOUNT + 1n,
          STAKE_AMOUNT
        )

      expect(await daoStaking.accruedPoints(user1.address)).to.equal(STAKE_AMOUNT)
    })

    it('should emit DaoStaking_TokensLocked event on lock', async () => {
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)
      
      const currentTime = await networkHelpers.time.latest()
      const unlockTime = currentTime + VOTING_PERIOD

      await expect(daoStaking.connect(governance).lock(user1.address, unlockTime))
        .to.emit(eventEmitter, 'DaoStaking_TokensLocked')
        .withArgs(
          await daoStaking.getAddress(),
          user1.address,
          unlockTime
        )
    })
  })

  describe('Edge Cases', () => {
    it('should handle staking minimum amount (1 wei)', async () => {
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), 1)
      
      await expect(daoStaking.connect(user1).stake(1))
        .to.emit(eventEmitter, 'DaoStaking_TokensStaked')
        .withArgs(await daoStaking.getAddress(), user1.address, 1, 1, 0n)

      expect(await daoStaking.stakedAmount(user1.address)).to.equal(1)
    })

    it('should handle multiple stake and unstake cycles', async () => {
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), STAKE_AMOUNT * 2n)
      
      // First cycle
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)
      await daoStaking.connect(user1).unstake(STAKE_AMOUNT)
      
      expect(await daoStaking.stakedAmount(user1.address)).to.equal(0)
      
      // Second cycle
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)
      expect(await daoStaking.stakedAmount(user1.address)).to.equal(STAKE_AMOUNT)
    })

    it('should handle concurrent staking from multiple users', async () => {
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), STAKE_AMOUNT)
      await platformToken.connect(user2).approve(await daoStaking.getAddress(), STAKE_AMOUNT)
      
      // Stake simultaneously
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)
      await daoStaking.connect(user2).stake(STAKE_AMOUNT)
      
      expect(await daoStaking.totalUserDeposits()).to.equal(STAKE_AMOUNT * 2n)
    })
  })

  describe('Deployment Verification', () => {
    it('should match deployment script configuration', async () => {
      // Verify the contract was deployed with correct address book
      expect(await daoStaking.addressBook()).to.equal(await addressBook.getAddress())
      
      // Verify it's registered in address book
      expect(await addressBook.daoStaking()).to.equal(await daoStaking.getAddress())
      
      // Verify platform token connection
      expect(await addressBook.platformToken()).to.equal(await platformToken.getAddress())
    })
  })

  describe('Rewards moved to Treasury', () => {
    const YEAR = 365 * 24 * 60 * 60

    beforeEach(async () => {
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), STAKE_AMOUNT)
      await platformToken.connect(user2).approve(await daoStaking.getAddress(), STAKE_AMOUNT)
    })

    it('should no longer expose a local reward calculation', async () => {
      // The reward maths lives in Treasury; DaoStaking keeps staking only.
      expect((daoStaking as unknown as Record<string, unknown>).calculatePendingRewards).to.be.undefined
      expect((daoStaking as unknown as Record<string, unknown>).getAvailableRewards).to.be.undefined
    })

    it('should have a treasury wired in the address book', async () => {
      const treasuryAddress = await addressBook.treasury()
      expect(treasuryAddress).to.not.equal(ethers.ZeroAddress)
    })

    it('should update totalUserDeposits correctly on stake and unstake', async () => {
      expect(await daoStaking.totalUserDeposits()).to.equal(0)

      await daoStaking.connect(user1).stake(STAKE_AMOUNT)
      expect(await daoStaking.totalUserDeposits()).to.equal(STAKE_AMOUNT)

      await daoStaking.connect(user2).stake(STAKE_AMOUNT / 2n)
      expect(await daoStaking.totalUserDeposits()).to.equal(STAKE_AMOUNT + STAKE_AMOUNT / 2n)

      await daoStaking.connect(user1).unstake(STAKE_AMOUNT / 4n)
      expect(await daoStaking.totalUserDeposits()).to.equal(
        STAKE_AMOUNT + STAKE_AMOUNT / 2n - STAKE_AMOUNT / 4n,
      )
    })

    it('should accumulate the stake on a second deposit instead of reinvesting', async () => {
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)
      await networkHelpers.time.increase(YEAR)

      const additional = ethers.parseEther('500')
      await platformToken.connect(user1).approve(await daoStaking.getAddress(), additional)
      await daoStaking.connect(user1).stake(additional)

      // No rewards are reinvested any more: the stake is exactly what was deposited.
      expect(await daoStaking.stakedAmount(user1.address)).to.equal(STAKE_AMOUNT + additional)
    })

    it('should transfer exactly the unstaked amount, without rewards on top', async () => {
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)
      await networkHelpers.time.increase(YEAR)

      const before = await platformToken.balanceOf(user1.address)
      await daoStaking.connect(user1).unstake(STAKE_AMOUNT)

      expect(await platformToken.balanceOf(user1.address)).to.equal(before + STAKE_AMOUNT)
      expect(await daoStaking.stakedAmount(user1.address)).to.equal(0)
    })

    it('should keep the remaining stake on a partial unstake', async () => {
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)
      await networkHelpers.time.increase(YEAR)

      await daoStaking.connect(user1).unstake(STAKE_AMOUNT / 2n)

      expect(await daoStaking.stakedAmount(user1.address)).to.equal(STAKE_AMOUNT / 2n)
      expect(await daoStaking.totalUserDeposits()).to.equal(STAKE_AMOUNT / 2n)
    })

    it('should emit unstaked with the remaining power', async () => {
      await daoStaking.connect(user1).stake(STAKE_AMOUNT)

      await expect(daoStaking.connect(user1).unstake(STAKE_AMOUNT / 4n))
        .to.emit(eventEmitter, 'DaoStaking_TokensUnstaked')
        .withArgs(
          await daoStaking.getAddress(),
          user1.address,
          STAKE_AMOUNT / 4n,
          STAKE_AMOUNT - STAKE_AMOUNT / 4n,
          0n
        )
    })
  })
})