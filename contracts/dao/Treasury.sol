// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import { UpgradeableContract } from "../utils/UpgradeableContract.sol";
import { AddressBook } from "../system/AddressBook.sol";
import { EventEmitter } from "../system/EventEmitter.sol";
import { DaoStaking } from "./DaoStaking.sol";

/// @title DAO Treasury Contract
/// @notice Manages DAO funds under timelock control
/// @dev Holds and manages treasury assets for the DAO
contract Treasury is UpgradeableContract, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Address book contract reference
    AddressBook public addressBook;

    /// @notice Rewards round paid out in exchange for burned staking points
    struct Round {
        IERC20 token;
        uint256 totalTokenAmount;
        uint256 totalPointsAmount;
        uint256 burnedPointsAmount;
        uint256 deadline;
        bool isStoped;
    }

    /// @notice Rounds by id, ids start at 1
    mapping(uint256 => Round) public rounds;

    /// @notice Number of rounds ever opened
    uint256 public roundCount;

    constructor() UpgradeableContract() {}

    /// @notice Initializes the contract
    /// @param initialAddressBook Address of AddressBook contract
    function initialize(address initialAddressBook) external initializer {
        require(initialAddressBook != address(0), "Invalid address book");
        
        addressBook = AddressBook(initialAddressBook);

        __UpgradeableContract_init();
    }

    /// @notice Withdraws ERC20 tokens
    /// @param token Token address
    /// @param to Recipient address
    /// @param amount Amount to withdraw
    function withdrawERC20(
        address token,
        address to,
        uint256 amount
    ) external nonReentrant { 
        addressBook.requireTimelock(msg.sender);
        require(to != address(0), "Zero address recipient");
        
        IERC20(token).safeTransfer(to, amount);

        EventEmitter eventEmitter = addressBook.eventEmitter();
        eventEmitter.emitTreasury_Withdrawal(to, token, amount);
    }

    /// @notice Withdraws ETH
    /// @param to Recipient address
    /// @param amount Amount to withdraw
    function withdrawETH(address to, uint256 amount) external nonReentrant {
        addressBook.requireTimelock(msg.sender);
        require(to != address(0), "Zero address recipient");
        require(address(this).balance >= amount, "Insufficient ETH");
        
        (bool success, ) = to.call{value: amount}("");
        require(success, "ETH transfer failed");

        EventEmitter eventEmitter = addressBook.eventEmitter();
        eventEmitter.emitTreasury_Withdrawal(to, address(0), amount);
    }

    /// @notice Returns balance of specified ERC20 token
    /// @param token Token address
    /// @return Token balance
    function getTokenBalance(address token) external view returns (uint256) {
        return IERC20(token).balanceOf(address(this));
    }

    /// @notice Opens a rewards round funded from the treasury balance
    /// @dev The round spends tokens already held here; nothing is transferred on open
    /// @param token Token paid out in the round
    /// @param totalTokenAmount Tokens the round may pay out in total
    /// @param totalPointsAmount Points the round accepts in total
    /// @param duration Round lifetime in seconds
    /// @return roundId Identifier of the opened round
    function openRound(
        IERC20 token,
        uint256 totalTokenAmount,
        uint256 totalPointsAmount,
        uint256 duration
    ) external returns (uint256 roundId) {
        addressBook.requireTimelock(msg.sender);
        require(address(token) != address(0), "Zero token");
        require(totalTokenAmount > 0, "Zero token amount");
        require(totalPointsAmount > 0, "Zero points amount");
        require(duration > 0, "Zero duration");
        require(
            token.balanceOf(address(this)) >= totalTokenAmount,
            "Insufficient funds"
        );

        roundId = ++roundCount;
        rounds[roundId] = Round({
            token: token,
            totalTokenAmount: totalTokenAmount,
            totalPointsAmount: totalPointsAmount,
            burnedPointsAmount: 0,
            deadline: block.timestamp + duration,
            isStoped: false
        });

        addressBook.eventEmitter().emitTreasury_RoundOpened(
            roundId,
            address(token),
            totalTokenAmount,
            totalPointsAmount,
            block.timestamp + duration
        );
    }

    /// @notice Pays out a round share for burned staking points
    /// @param roundId Round to claim from
    /// @param burn Amount of points to burn
    function claim(uint256 roundId, uint256 burn) external nonReentrant {
        Round storage round = rounds[roundId];
        require(round.totalPointsAmount != 0, "Unknown round");
        require(!round.isStoped, "Round stopped");
        require(block.timestamp <= round.deadline, "Round expired");
        require(burn > 0, "Zero burn");
        require(round.burnedPointsAmount + burn <= round.totalPointsAmount, "Round exhausted");

        uint256 pay = (burn * round.totalTokenAmount) / round.totalPointsAmount;

        round.burnedPointsAmount += burn;

        addressBook.daoStaking().burnPoints(msg.sender, burn);

        round.token.safeTransfer(msg.sender, pay);

        addressBook.eventEmitter().emitTreasury_RoundClaimed(
            roundId,
            msg.sender,
            address(round.token),
            burn,
            pay
        );
    }

    /// @notice Stops a round at any moment; stopped rounds accept no more claims
    /// @param roundId Round to stop
    function stopRound(uint256 roundId) external nonReentrant {
        addressBook.requireTimelock(msg.sender);
        Round storage round = rounds[roundId];
        require(round.totalPointsAmount != 0, "Unknown round");
        require(!round.isStoped, "Round stopped");

        round.isStoped = true;

        addressBook.eventEmitter().emitTreasury_RoundStopped(
            roundId,
            round.burnedPointsAmount,
            (round.burnedPointsAmount * round.totalTokenAmount) / round.totalPointsAmount,
            block.timestamp
        );
    }

    function uniqueContractId() public pure override returns (bytes32) {
        return keccak256("Treasury");
    }

    function implementationVersion() public pure override returns (uint256) {
        return 1;
    }

    function _verifyAuthorizeUpgradeRole() internal view override {
        addressBook.requireUpgradeRole(msg.sender);
    }

    /// @notice Allows receiving ETH
    receive() external payable {
    }
}
