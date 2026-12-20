// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;
import "./StockSlipstream.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/utils/cryptography/EIP712.sol";

/// The order signs the original 256-byte hook with its source and destination.
contract SignedStockPolicy is EIP712, ITradePolicy {
    bytes32 constant TYPEHASH = keccak256("StockEligibility(bytes32 orderId)");
    address public immutable reviewer;
    address public immutable guardian;
    bool public stopped;
    mapping(bytes32=>bool) public revoked;
    event Revoked(bytes32 indexed id);
    event Stopped();
    error Denied();

    constructor(address assessor,address emergency) EIP712("Pocket Stock Eligibility","1") {
        if(assessor==address(0)||emergency==address(0)||assessor==emergency) revert Denied();
        reviewer=assessor;
        guardian=emergency;
    }
    function revoke(bytes32 id) external {
        if(msg.sender!=guardian && msg.sender!=reviewer) revert Denied();
        revoked[id]=true;
        emit Revoked(id);
    }
    function stop() external {
        if(msg.sender!=guardian) revert Denied();
        stopped=true;
        emit Stopped();
    }
    function verify(bytes32 id,bytes calldata proof) external view {
        if(stopped || revoked[id] ||
            ECDSA.recover(_hashTypedDataV4(keccak256(abi.encode(TYPEHASH,id))),proof)!=reviewer) revert Denied();
    }
    // Secondary execution-time stop check. Only SignedStockCash verifies eligibility.
    function allowed(bytes32 receiptId,address,address) external view returns(bool) {
        return !stopped && !revoked[receiptId];
    }
}

contract SignedStockCash is PocketStockCash {
    SignedStockPolicy public immutable verifier;
    mapping(bytes32=>bool) public consumed;
    constructor(SignedStockPolicy policy,address[] memory assets)
        PocketStockCash(new StockSlipstream(policy,address(this)),assets) {
        verifier=policy;
    }
    // Both draws must carry the same reviewer proof over the complete unsigned pair.
    function _decode(bytes calldata payload) internal override returns(Order memory,uint256,bytes32) {
        bool grouped=bytes4(payload[:4])==0x1e12db71;
        uint32 count=grouped?uint32(bytes4(payload[4:8])):1;
        if(count!=1 && count!=2) revert InvalidOrder();
        (bytes calldata s,uint256 next)=_leg(payload,grouped?8:0);
        if(count==2) {
            (bytes calldata b,uint256 end)=_leg(payload,next);
            if(end!=payload.length || s.length!=853 || b.length!=853 ||
               keccak256(s[340:])!=keccak256(b[340:])) revert InvalidOrder();
            (Order memory terms,uint256 gross)=_batchTerms(s[:788],b[:788]);
            bytes32 first=_unsigned(s,448);
            bytes32 second=_unsigned(b,448);
            bool baseFirst=uint32(bytes4(s[8:12]))==6;
            _consume(_pair(first,second,baseFirst),s[788:]);
            return (terms,gross,_pair(keccak256(s),keccak256(b),baseFirst));
        }
        if(next!=payload.length || s.length!=661) revert InvalidOrder();
        Order memory order=abi.decode(s[340:596],(Order));
        if(keccak256(s[340:596])!=keccak256(abi.encode(order))) revert InvalidOrder();
        _consume(_unsigned(s,256),s[596:]);
        return (order,uint256(bytes32(s[272:304])),keccak256(s));
    }
    function _unsigned(bytes calldata spec,uint32 len) private pure returns(bytes32) {
        return keccak256(abi.encodePacked(spec[:336],len,spec[340:340+len]));
    }
    function _consume(bytes32 id,bytes calldata proof) private {
        if(consumed[id]) revert InvalidOrder();
        verifier.verify(id,proof);
        consumed[id]=true;
    }
}
