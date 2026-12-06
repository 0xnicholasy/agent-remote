// swift-tools-version: 6.3
// The swift-tools-version declares the minimum version of Swift required to build this package.

import PackageDescription

let package = Package(
    name: "AgentRemoteProtocol",
    // CryptoKit needs an explicit floor: without one, toolchains that default to an older macOS
    // deployment target reject SymmetricKey and Curve25519.
    platforms: [.macOS(.v13), .iOS(.v16), .watchOS(.v9)],
    products: [
        // Products define the executables and libraries a package produces, making them visible to other packages.
        .library(
            name: "AgentRemoteProtocol",
            targets: ["AgentRemoteProtocol"]
        ),
    ],
    targets: [
        // Targets are the basic building blocks of a package, defining a module or a test suite.
        // Targets can depend on other targets in this package and products from dependencies.
        .target(
            name: "AgentRemoteProtocol"
        ),
        .testTarget(
            name: "AgentRemoteProtocolTests",
            dependencies: ["AgentRemoteProtocol"]
        ),
    ],
    swiftLanguageModes: [.v6]
)
