// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;
import "./SignedStockCash.sol";

/// A single Base creation. The deployer has no administrator privileges.
contract PocketNvidia is SignedStockCash {
    constructor() SignedStockCash(
        new SignedStockPolicy(address(bytes20(hex"e48a08a19fe2f8014d64a7ca75d6ea003b5389d9")),
                              address(bytes20(hex"681841dbdf4d0a6bbf4790750f17381169eb1072"))),
        onlyNvidia()
    ) {}
}

function onlyNvidia() pure returns (address[] memory assets) {
    assets = new address[](1);
    assets[0] = 0xb20000000000000000000078ee7ce2fE4908108C;
}
