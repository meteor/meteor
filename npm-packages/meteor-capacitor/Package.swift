// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "MeteorjsCapacitor",
    platforms: [.iOS(.v16)],
    products: [
        .library(
            name: "MeteorjsCapacitor",
            targets: ["MeteorjsCapacitor"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor.git", from: "9.0.0")
    ],
    targets: [
        .target(
            name: "MeteorjsCapacitor",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor")
            ],
            path: "ios/Sources/MeteorjsCapacitor"),
        .testTarget(
            name: "MeteorjsCapacitorTests",
            dependencies: ["MeteorjsCapacitor"],
            path: "ios/Tests/MeteorjsCapacitorTests")
    ]
)
