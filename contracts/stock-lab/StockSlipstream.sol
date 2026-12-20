// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;
import "./PocketStockCash.sol";

interface ITradePolicy {
    function allowed(bytes32 orderId, address recipient, address stock) external view returns (bool);
}
interface ISpend is IStockAsset {
    function transferFrom(address from,address to,uint256 amount) external returns (bool);
}
interface ISlipstream {
    struct Input {
        address tokenIn;
        address tokenOut;
        int24 tickSpacing;
        address recipient;
        uint256 deadline;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }
    function factory() external view returns (address);
    function exactInputSingle(Input calldata params) external payable returns (uint256 amountOut);
}
interface IPoolRegistry {
    function getPool(address a,address b,int24 spacing) external view returns (address);
}

/// Local NVDAc experiment. No production policy or provider credentials.
contract StockSlipstream is IStockVenue {
    ISlipstream public constant ROUTER = ISlipstream(0x698Cb2b6dd822994581fEa6eA4Fc755d1363A92F);
    address constant FACTORY = 0xf8f2eB4940CFE7d13603DDDD87f123820Fc061Ef;
    address constant POOL = 0x853F5f1B92b16714Fe6CDA67CAad0856B83C7ab9;
    address constant STOCK = 0xb20000000000000000000078ee7ce2fE4908108C;
    ISpend constant CASH = ISpend(0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913);
    ITradePolicy public immutable policy;
    address public immutable wrapper;
    mapping(bytes32=>bool) public used;
    error InvalidTrade();

    constructor(ITradePolicy verifier,address expectedWrapper) {
        if(block.chainid!=8453 || address(verifier).code.length==0 || expectedWrapper==address(0)) revert InvalidTrade();
        policy=verifier;
        wrapper=expectedWrapper;
    }

    function buy(bytes32 id,address stock,address recipient,uint256 amount,uint256 minimum,uint64 deadline) external {
        if(msg.sender!=wrapper || used[id] || stock!=STOCK || recipient==address(ROUTER) ||
            recipient==POOL || !policy.allowed(id,recipient,stock) ||
            ROUTER.factory()!=FACTORY || IPoolRegistry(FACTORY).getPool(address(CASH),stock,10)!=POOL)
            revert InvalidTrade();
        used[id]=true;
        uint256 initial=CASH.balanceOf(address(this));
        uint256 beforeStock=IStockAsset(stock).balanceOf(recipient);
        if(CASH.allowance(address(this),address(ROUTER))!=0 ||
           !CASH.transferFrom(wrapper,address(this),amount) ||
           CASH.balanceOf(address(this))!=initial+amount ||
           !CASH.approve(address(ROUTER),amount)) revert InvalidTrade();
        uint256 out=ROUTER.exactInputSingle(ISlipstream.Input(address(CASH),stock,10,recipient,deadline,amount,minimum,0));
        if(out<minimum || IStockAsset(stock).balanceOf(recipient)!=beforeStock+out ||
           !CASH.approve(address(ROUTER),0) || CASH.allowance(address(this),address(ROUTER))!=0 ||
           CASH.balanceOf(address(this))!=initial) revert InvalidTrade();
    }
}
