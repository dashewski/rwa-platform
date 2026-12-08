import { expect } from 'chai'
import { HardhatEthersSigner } from '@nomicfoundation/hardhat-ethers/types'
import {
  RWA,
  RWA__factory,
  AddressBook,
  AddressBook__factory,
  RWANewImplementation,
  RWANewImplementation__factory,
  Factory,
  Factory__factory,
  Config__factory,
  Config,
} from '../../../typechain-types/index.js'
import { HoldToken } from '../../../typechain-types/index.js'
import { HoldToken__factory } from '../../../typechain-types/index.js'
import SignaturesUtils from '../../utils/SignaturesUtils.js'
import ERC20Minter from '../../utils/ERC20Minter.js'
import { createFixture } from '../../utils/fixture.js'

const { ethers, networkHelpers, deployments, deployAll } = await createFixture()

describe('RWA Upgrade Tests', () => {
    let owner: HardhatEthersSigner
    let user: HardhatEthersSigner
    let governance: HardhatEthersSigner
    let signer1: HardhatEthersSigner
    let signer2: HardhatEthersSigner
    let signer3: HardhatEthersSigner
    let rwa: RWA
    let addressBook: AddressBook
    let configContract: Config
    let holdToken: HoldToken
    let factory: Factory
    let initSnapshot: string

    before(async () => {
        const signers = await ethers.getSigners()
        owner = signers[0]
        signer1 = signers[1]
        signer2 = signers[2]
        signer3 = signers[3]
        user = signers[9]

        await networkHelpers.loadFixture(deployAll)

        factory = Factory__factory.connect((await deployments.get('Factory')).address, ethers.provider)
        addressBook = AddressBook__factory.connect((await deployments.get('AddressBook')).address, ethers.provider)
        configContract = Config__factory.connect((await deployments.get('Config')).address, ethers.provider);
        holdToken = HoldToken__factory.connect((await deployments.get('HoldToken')).address, ethers.provider)

        const upgradeRoleAddress = await addressBook.upgradeRole()
        await networkHelpers.impersonateAccount(upgradeRoleAddress)
        await networkHelpers.setBalance(upgradeRoleAddress, ethers.parseEther('100'))
        governance = await ethers.getSigner(upgradeRoleAddress)

        // Deploy RWA
        const entityId = "test_entity"
        const entityOwnerId = "test_owner"
        const entityOwnerType = "test_type"
        const createRWAFee = await configContract.createRWAFeeMin(await holdToken.getAddress())

        const signData = await SignaturesUtils.signRWADeployment({
        deps: { ethers, networkHelpers },
            factory,
            user,
            entityId,
            entityOwnerId,
            entityOwnerType,
            owner: user,
            feeToken: await holdToken.getAddress(),
            createRWAFee,
            signers: [signer1, signer2, signer3]
        })
        
        await ERC20Minter.mint({ ethers, networkHelpers }, await holdToken.getAddress(), user.address, 1000000)
        await holdToken.connect(user).approve(await factory.getAddress(), ethers.MaxUint256)

        await factory.connect(user).deployRWA(
            await holdToken.getAddress(),
            createRWAFee,
            entityId,
            entityOwnerId,
            entityOwnerType,
            user.address,
            signData.signers,
            signData.signatures,
            signData.expired
        )

        const rwaAddress = await addressBook.getRWAByIndex(0)
        rwa = RWA__factory.connect(rwaAddress, ethers.provider)

        initSnapshot = await ethers.provider.send('evm_snapshot', [])
    })

    afterEach(async () => {
        await ethers.provider.send('evm_revert', [initSnapshot])
        initSnapshot = await ethers.provider.send('evm_snapshot', [])
    })

    it('should not allow upgrade with empty data', async () => {
        const timelockAddress = await addressBook.timelock()
        const currentVersion = await rwa.implementationVersion()
        const uniqueId = await rwa.uniqueContractId()
        const newImplementation = await new RWANewImplementation__factory(owner).deploy(currentVersion + 1n, timelockAddress, uniqueId)
        await newImplementation.waitForDeployment()

        await expect(
            rwa.connect(governance).upgradeToAndCall(
                await newImplementation.getAddress(),
                '0x'
            )
        ).to.be.revertedWith('UpgradeableContract: empty upgrade data')
    })

    it('should allow upgrade to version+1', async () => {
        const timelockAddress = await addressBook.timelock()
        const currentVersion = await rwa.implementationVersion()
        const uniqueId = await rwa.uniqueContractId()
        const newImplementation = await new RWANewImplementation__factory(owner).deploy(currentVersion + 1n, timelockAddress, uniqueId)
        await newImplementation.waitForDeployment()

        const initData = newImplementation.interface.encodeFunctionData('initialize')
        const tx = await rwa.connect(governance).upgradeToAndCall(
            await newImplementation.getAddress(),
            initData
        )
        await tx.wait()

        expect(await rwa.implementationVersion()).to.equal(currentVersion + 1n)
    })

    it('should allow upgrade to version+100', async () => {
        const timelockAddress = await addressBook.timelock()
        const currentVersion = await rwa.implementationVersion()
        const uniqueId = await rwa.uniqueContractId()
        const newImplementation = await new RWANewImplementation__factory(owner).deploy(currentVersion + 100n, timelockAddress, uniqueId)
        await newImplementation.waitForDeployment()

        const initData = newImplementation.interface.encodeFunctionData('initialize')
        const tx = await rwa.connect(governance).upgradeToAndCall(
            await newImplementation.getAddress(),
            initData
        )
        await tx.wait()

        expect(await rwa.implementationVersion()).to.equal(currentVersion + 100n)
    })

    it('should not allow upgrade to version+101', async () => {
        const timelockAddress = await addressBook.timelock()
        const currentVersion = await rwa.implementationVersion()
        const uniqueId = await rwa.uniqueContractId()
        const newImplementation = await new RWANewImplementation__factory(owner).deploy(currentVersion + 101n, timelockAddress, uniqueId)
        await newImplementation.waitForDeployment()

        await expect(
            rwa.connect(governance).upgradeToAndCall(
                await newImplementation.getAddress(),
                newImplementation.interface.encodeFunctionData('initialize')
            )
        ).to.be.revertedWith('UpgradeableContract: invalid version upgrade')
    })

    it('should not allow upgrade to a lower version', async () => {
        const timelockAddress = await addressBook.timelock()
        const currentVersion = await rwa.implementationVersion()
        const uniqueId = await rwa.uniqueContractId()
        const newImplementation = await new RWANewImplementation__factory(owner).deploy(currentVersion - 1n, timelockAddress, uniqueId)
        await newImplementation.waitForDeployment()

        await expect(
            rwa.connect(governance).upgradeToAndCall(
                await newImplementation.getAddress(),
                newImplementation.interface.encodeFunctionData('initialize')
            )
        ).to.be.revertedWith('UpgradeableContract: invalid version upgrade')
    })

    it('should not allow upgrade to the same version', async () => {
        const timelockAddress = await addressBook.timelock()
        const currentVersion = await rwa.implementationVersion()
        const uniqueId = await rwa.uniqueContractId()
        const newImplementation = await new RWANewImplementation__factory(owner).deploy(currentVersion, timelockAddress, uniqueId)
        await newImplementation.waitForDeployment()

        await expect(
            rwa.connect(governance).upgradeToAndCall(
                await newImplementation.getAddress(),
                newImplementation.interface.encodeFunctionData('initialize')
            )
        ).to.be.revertedWith('UpgradeableContract: invalid version upgrade')
    })

    it('should not allow upgrade from not upgrade role', async () => {
        const timelockAddress = await addressBook.timelock()
        const currentVersion = await rwa.implementationVersion()
        const uniqueId = await rwa.uniqueContractId()
        const newImplementation = await new RWANewImplementation__factory(owner).deploy(currentVersion + 1n, timelockAddress, uniqueId)
        await newImplementation.waitForDeployment()

        await expect(
            rwa.connect(user).upgradeToAndCall(
                await newImplementation.getAddress(),
                newImplementation.interface.encodeFunctionData('initialize')
            )
        ).to.be.revertedWith('Only upgradeRole!')
    })

    it('should not allow upgrade with wrong uniqueContractId', async () => {
        const timelockAddress = await addressBook.timelock()
        const currentVersion = await rwa.implementationVersion()
        const wrongUniqueId = ethers.keccak256(ethers.toUtf8Bytes("WrongRWA"))
        const newImplementation = await new RWANewImplementation__factory(owner).deploy(currentVersion + 1n, timelockAddress, wrongUniqueId)
        await newImplementation.waitForDeployment()

        await expect(
            rwa.connect(governance).upgradeToAndCall(
                await newImplementation.getAddress(),
                newImplementation.interface.encodeFunctionData('initialize')
            )
        ).to.be.revertedWith('UpgradeableContract: uniqueContractId not equals')
    })
})