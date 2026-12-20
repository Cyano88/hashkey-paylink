// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IStockAsset {
    function balanceOf(address) external view returns (uint256);
    function allowance(address, address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function transfer(address, uint256) external returns (bool);
}
interface IStockGateway {
    function gatewayMint(bytes calldata attestationPayload, bytes calldata signature) external;
}
interface IStockVenue {
    function buy(bytes32 orderId, address stock, address recipient, uint256 usdc, uint256 minimum, uint64 deadline) external;
}

/// Local integration candidate. A production venue must enforce its own eligibility checks.
/// Accepts only the fixed Pocket order encoding. The caller cannot supply router calldata.
contract PocketStockCash {
    IStockGateway public constant MINTER = IStockGateway(address(bytes20(hex"2222222d7164433c4c09b0b0d809a9b52c04c205")));
    IStockAsset public constant USDC = IStockAsset(address(bytes20(hex"833589fcd6edb6e08f4c7c32d4f71b54bda02913")));
    address public constant TREASURY = address(bytes20(hex"ce5df9e1115f81a2fc2f65941b20b820d508e753"));
    address constant GATEWAY = address(bytes20(hex"77777777dcc4d5a8b6e418fd04d8997ef11000ee"));
    address constant ARC_USDC = address(bytes20(hex"3600000000000000000000000000000000000000"));
    IStockVenue public immutable venue;
    mapping(address => bool) public listed;
    bool private entered;

    struct Order {
        uint8 version;
        address recipient;
        address stock;
        uint256 spend;
        uint256 minimum;
        uint256 fee;
        address treasury;
        uint64 deadline;
    }
    event Purchased(bytes32 indexed orderId, address indexed recipient, address indexed stock,
        uint256 spent, uint256 received, uint256 platformFee);
    error InvalidOrder();
    error SettlementFailed();

    constructor(IStockVenue fixedVenue, address[] memory assets) {
        if (block.chainid != 8453 || address(fixedVenue).code.length == 0 || assets.length == 0 ||
            address(MINTER).code.length == 0 || address(USDC).code.length == 0) revert InvalidOrder();
        venue = fixedVenue;
        for (uint256 i; i < assets.length; ++i) {
            address token = assets[i];
            if (token.code.length == 0 || token == address(USDC) || token == address(fixedVenue) ||
                token == address(MINTER) || listed[token]) revert InvalidOrder();
            listed[token] = true;
        }
    }

    // The Gateway minter checks the attestation signature, expiration and replay protection.
    function execute(bytes calldata payload, bytes calldata signature) external {
        if (entered) revert InvalidOrder();
        entered = true;
        (Order memory order, uint256 gross, bytes32 id) = _decode(payload);
        if (order.version != 1 || order.treasury != TREASURY || order.deadline <= block.timestamp ||
            order.deadline > block.timestamp + 300 || !listed[order.stock] || order.minimum == 0 ||
            gross == 0 || gross >= 1e15 || order.fee != gross * 30 / 10000 || order.spend != gross - order.fee ||
            order.recipient == address(0) || order.recipient == address(this) ||
            order.recipient == address(venue) || order.recipient == order.stock) revert InvalidOrder();

        uint256 initial = USDC.balanceOf(address(this));
        MINTER.gatewayMint(payload, signature);
        if (USDC.balanceOf(address(this)) != initial + gross) revert SettlementFailed();
        uint256 beforeStock = IStockAsset(order.stock).balanceOf(order.recipient);
        if (USDC.allowance(address(this), address(venue)) != 0 ||
            !USDC.approve(address(venue), order.spend)) revert SettlementFailed();
        venue.buy(id, order.stock, order.recipient, order.spend, order.minimum, order.deadline);
        if (USDC.balanceOf(address(this)) != initial + order.fee ||
            !USDC.approve(address(venue), 0) || USDC.allowance(address(this), address(venue)) != 0)
            revert SettlementFailed();
        uint256 received = IStockAsset(order.stock).balanceOf(order.recipient) - beforeStock;
        if (received < order.minimum) revert SettlementFailed();
        if (order.fee != 0 && !USDC.transfer(TREASURY, order.fee)) revert SettlementFailed();
        if (USDC.balanceOf(address(this)) != initial) revert SettlementFailed();
        emit Purchased(id, order.recipient, order.stock, order.spend, received, order.fee);
        entered = false;
    }

    function _decode(bytes calldata payload) internal virtual returns (Order memory, uint256, bytes32) {
        bool batch = bytes4(payload[:4]) == 0x1e12db71;
        uint32 count = batch ? uint32(bytes4(payload[4:8])) : 1;
        if (count == 0 || count > 2) revert InvalidOrder();
        (bytes calldata a, uint256 next) = _leg(payload, batch ? 8 : 0);
        uint256 amount = uint256(bytes32(a[272:304]));
        if (count == 1) {
            if (next != payload.length || a.length != 596) revert InvalidOrder();
            return (abi.decode(a[340:], (Order)), amount, keccak256(a));
        }
        (bytes calldata b, uint256 end) = _leg(payload, next);
        if (end != payload.length || a.length != 788 || b.length != a.length ||
            keccak256(a[340:]) != keccak256(b[340:]) || bytes4(a[8:12]) == bytes4(b[8:12])) revert InvalidOrder();
        (Order memory order,uint256 gross)=_batchTerms(a,b);
        return (order,gross,_pair(keccak256(a),keccak256(b),uint32(bytes4(a[8:12]))==6));
    }

    function _pair(bytes32 a,bytes32 b,bool baseFirst) internal pure returns(bytes32) {
        return baseFirst ? keccak256(abi.encode(a,b)) : keccak256(abi.encode(b,a));
    }

    function _batchTerms(bytes calldata a,bytes calldata b) internal pure returns(Order memory,uint256) {
        if(bytes4(a[8:12])==bytes4(b[8:12])) revert InvalidOrder();
        (uint8 version, bytes32 salt, uint256 base, uint256 arc, bytes memory inner) =
            abi.decode(a[340:], (uint8,bytes32,uint256,uint256,bytes));
        if (version != 2 || salt == bytes32(0) || inner.length != 256 || base == 0 || arc == 0 ||
            keccak256(a[340:]) != keccak256(abi.encode(version,salt,base,arc,inner))) revert InvalidOrder();
        _allocation(a,salt,base,arc);
        _allocation(b,salt,base,arc);
        Order memory terms=abi.decode(inner,(Order));
        if(keccak256(inner)!=keccak256(abi.encode(terms))) revert InvalidOrder();
        return (terms,base+arc);
    }

    function _allocation(bytes calldata spec, bytes32 salt, uint256 base, uint256 arc) private pure {
        uint32 domain = uint32(bytes4(spec[8:12]));
        if (bytes32(spec[304:336]) != keccak256(abi.encode(salt,domain)) ||
            uint256(bytes32(spec[272:304])) != (domain == 6 ? base : arc)) revert InvalidOrder();
    }

    function _leg(bytes calldata payload, uint256 start) internal view returns (bytes calldata s, uint256 end) {
        if (bytes4(payload[start:start+4]) != 0xff6fb334) revert InvalidOrder();
        end = start + 40 + uint32(bytes4(payload[start+36:start+40]));
        s = payload[start+40:end];
        uint32 domain = uint32(bytes4(s[8:12]));
        if (bytes4(s[:4]) != 0xca85def7 || uint32(bytes4(s[4:8])) != 1 ||
            (domain != 6 && domain != 26) || uint32(bytes4(s[12:16])) != 6 ||
            _address(s,16) != GATEWAY || _address(s,48) != address(MINTER) ||
            _address(s,80) != (domain == 6 ? address(USDC) : ARC_USDC) ||
            _address(s,112) != address(USDC) || _address(s,144) == address(0) ||
            _address(s,144) != _address(s,208) || _address(s,176) != address(this) ||
            _address(s,240) != address(this) || bytes32(s[304:336]) == bytes32(0) ||
            uint32(bytes4(s[336:340])) != s.length - 340) revert InvalidOrder();
    }
    function _address(bytes calldata spec, uint256 offset) private pure returns (address) {
        uint256 value = uint256(bytes32(spec[offset:offset+32]));
        if (value > type(uint160).max) revert InvalidOrder();
        return address(uint160(value));
    }
}
