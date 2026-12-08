// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import { UpgradeableContract } from "../utils/UpgradeableContract.sol";
import { AddressBook } from "../system/AddressBook.sol";
import { EventEmitter } from "../system/EventEmitter.sol";
import { PlatformToken } from "../platform/PlatformToken.sol";

/// @title DAO Staking Contract
/// @notice Manages Platform Token staking for governance voting power
/// @dev Allows users to stake Platform tokens to gain voting power in DAO governance
contract DaoStaking is UpgradeableContract, ReentrancyGuard {
    using SafeERC20 for PlatformToken;

    /// @notice Address book contract reference
    AddressBook public addressBook;

    /// @notice Total amount of tokens deposited by users
    uint256 public totalUserDeposits;

    /// @notice Mapping of user addresses to their staked token amounts
    mapping(address => uint256) public stakedAmount;

    /// @notice Mapping of user addresses to their voting lock timestamps
    mapping(address => uint256) public votingLockTimestamp;

    /// @notice Mapping of user addresses to the timestamp their points period started
    mapping(address => uint256) public nowStakeTime;

    /// @notice Points finalized at the end of every closed period
    mapping(address => uint256) public accruedPoints;

    /// @notice Points already burned by claim
    mapping(address => uint256) public burnedPoints;

    constructor() UpgradeableContract() {}

    /// @notice Initializes the DaoStaking contract
    /// @param initialAddressBook Address of the AddressBook contract
    function initialize(address initialAddressBook) external initializer {
        require(initialAddressBook != address(0), "Invalid address book");

        addressBook = AddressBook(initialAddressBook);

        __UpgradeableContract_init();
    }

    /// @notice Locks user's staked tokens until specified timestamp (can only be called by governance)
    /// @param user Address of the user whose tokens to lock
    /// @param unlockTimestamp Timestamp when tokens can be unlocked
    function lock(address user, uint256 unlockTimestamp) external {
        addressBook.requireGovernance(msg.sender);
        require(stakedAmount[user] > 0, "No staked tokens");
        require(unlockTimestamp > block.timestamp, "Invalid unlock timestamp");

        // Only update if new lock is longer than current
        if (unlockTimestamp > votingLockTimestamp[user]) {
            votingLockTimestamp[user] = unlockTimestamp;
        }

        EventEmitter eventEmitter = addressBook.eventEmitter();
        eventEmitter.emitDaoStaking_TokensLocked(user, votingLockTimestamp[user]);
    }

    /// @notice Stakes Platform tokens to gain voting power
    /// @param amount Amount of Platform tokens to stake
    function stake(uint256 amount) external nonReentrant {
        require(amount > 0, "Zero amount");

        AddressBook _addressBook = addressBook;

        PlatformToken platformToken = _addressBook.platformToken();

        platformToken.safeTransferFrom(msg.sender, address(this), amount);

        accruedPoints[msg.sender] += getNowStakePoints(msg.sender);

        uint256 newStakedAmount = stakedAmount[msg.sender] + amount;
        stakedAmount[msg.sender] = newStakedAmount;
        totalUserDeposits += amount;

        nowStakeTime[msg.sender] = block.timestamp;

        _addressBook.eventEmitter().emitDaoStaking_TokensStaked(
            msg.sender,
            amount,
            newStakedAmount,
            accruedPoints[msg.sender]
        );
    }

    /// @notice Unstakes Platform tokens after voting lock period
    /// @param amount Amount of Platform tokens to unstake
    function unstake(uint256 amount) external nonReentrant {
        require(amount > 0, "Zero amount");
        require(stakedAmount[msg.sender] >= amount, "Insufficient staked amount");
        require(block.timestamp >= votingLockTimestamp[msg.sender], "Voting lock period not met");

        uint256 remaining = stakedAmount[msg.sender] - amount;

        accruedPoints[msg.sender] += getNowStakePoints(msg.sender);

        stakedAmount[msg.sender] = remaining;
        totalUserDeposits -= amount;

        nowStakeTime[msg.sender] = block.timestamp;

        AddressBook _addressBook = addressBook;

        _addressBook.platformToken().safeTransfer(msg.sender, amount);

        _addressBook.eventEmitter().emitDaoStaking_TokensUnstaked(msg.sender, amount, remaining, accruedPoints[msg.sender]);
    }

    /// @notice Gets the voting power for a specific user
    /// @param user Address of the user to check
    /// @return Voting power amount (equal to staked token amount)
    function getVotingPower(address user) external view returns (uint256) {
        return stakedAmount[user];
    }

    /// @notice Gets the total token supply for quorum calculations
    /// @dev This should be used for quorum calculations instead of just staked amount
    /// @return Total token supply
    function getTotalVotingPower() external view returns (uint256) {
        return addressBook.platformToken().totalSupply();
    }

    /// @notice Points accrued by the user's current open period
    /// @param user Address of the user to check
    /// @return Points accrued since the period started
    function getNowStakePoints(address user) public view returns (uint256) {
        return (stakedAmount[user] * (block.timestamp - nowStakeTime[user])) / 365 days;
    }

    /// @notice Total points ever accrued by the user
    /// @param user Address of the user to check
    /// @return Finalized points plus the current open period
    function getTotalPoints(address user) public view returns (uint256) {
        return accruedPoints[user] + getNowStakePoints(user);
    }

    /// @notice Points the user can still burn in a rewards round
    /// @param user Address of the user to check
    /// @return Accrued points minus the points already burned
    function getAvailablePoints(address user) public view returns (uint256) {
        return getTotalPoints(user) - burnedPoints[user];
    }

    /// @notice Burns points when the treasury pays out a claim
    /// @dev Only the treasury may call this; it runs inside the claim transaction
    /// @param user Address of the user whose points are burned
    /// @param amount Amount of points to burn
    function burnPoints(address user, uint256 amount) external {
        require(msg.sender == address(addressBook.treasury()), "Only treasury");
        require(amount > 0, "Zero amount");
        require(amount <= getAvailablePoints(user), "Insufficient points");

        burnedPoints[user] += amount;
    }

    function uniqueContractId() public pure override returns (bytes32) {
        return keccak256("DaoStaking");
    }

    function implementationVersion() public pure override returns (uint256) {
        return 1;
    }

    function _verifyAuthorizeUpgradeRole() internal view override {
        addressBook.requireUpgradeRole(msg.sender);
    }
}
