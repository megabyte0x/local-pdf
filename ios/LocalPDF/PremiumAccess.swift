import CryptoKit
import Foundation
import StoreKit

@MainActor
final class PremiumAccess {
    static let shared = PremiumAccess()

    private struct Configuration: Decodable {
        let premiumTools: [String]
        let origin: URL?
        let publicKey: Data?
        let appleProductId: String?
    }

    private struct Claims: Decodable {
        let version: Int
        let audience: String
        let subject: String
        let transaction: String
        let environment: String
        let expiresAt: TimeInterval?
    }

    private struct Grant: Decodable {
        let entitlement: String
    }

    private let defaults = UserDefaults.standard
    private let config: Configuration
    private let device: String
    private let publicKey: P256.Signing.PublicKey?
    private var updates: Task<Void, Never>?
    private var lastRefresh: Date?
    private let cacheKey = "premium-entitlement"

    private init() {
        guard let url = Bundle.main.url(forResource: "purchase-config", withExtension: "json",
                                        subdirectory: "tools"),
              let data = try? Data(contentsOf: url),
              let config = try? JSONDecoder().decode(Configuration.self, from: data) else {
            preconditionFailure("The bundled premium tool catalog is invalid.")
        }
        self.config = config
        self.publicKey = config.publicKey.flatMap { try? P256.Signing.PublicKey(x963Representation: $0) }
        let defaults = UserDefaults.standard
        device = defaults.string(forKey: "premium-device") ?? UUID().uuidString.lowercased()
        defaults.set(device, forKey: "premium-device")
        if defaults.object(forKey: "premium-trial-start") == nil {
            defaults.set(Date().timeIntervalSince1970, forKey: "premium-trial-start")
        }
    }

    var configured: Bool {
        config.origin != nil && config.appleProductId != nil && publicKey != nil
    }

    var unlocked: Bool {
        guard let cached = defaults.string(forKey: cacheKey) else { return false }
        return valid(cached)
    }

    func locked(_ path: String) -> Bool {
        guard config.premiumTools.contains(path), !unlocked else { return false }
        let now = Date().timeIntervalSince1970
        let first = defaults.double(forKey: "premium-trial-start")
        let latest = max(defaults.double(forKey: "premium-latest-seen"), now)
        defaults.set(latest, forKey: "premium-latest-seen")
        return first <= 0 || latest < first || latest - first >= 7 * 24 * 60 * 60
    }

    /// Whole days left in the 7-day trial, rounded up; 0 once premium tools lock. It reads the
    /// same defaults and applies the same rule as `locked(_:)`, but never writes them.
    var trialDaysLeft: Int {
        let first = defaults.double(forKey: "premium-trial-start")
        let latest = max(defaults.double(forKey: "premium-latest-seen"),
                         Date().timeIntervalSince1970)
        guard first > 0, latest >= first else { return 0 }
        let remaining = Self.trialSeconds - (latest - first)
        guard remaining > 0 else { return 0 }
        let days = Int((remaining / Self.daySeconds).rounded(.up))
        assert((1...Self.trialDays).contains(days))
        return days
    }

    /// Whether `path` is a premium tool, unlocked or not. Used only to mark tools as Pro.
    func isPremium(_ path: String) -> Bool { config.premiumTools.contains(path) }

    private static let trialDays = 7
    private static let daySeconds: TimeInterval = 24 * 60 * 60
    private static let trialSeconds = TimeInterval(trialDays) * daySeconds

    func start() {
        guard configured, updates == nil else { return }
        updates = Task {
            for await result in Transaction.updates {
                try? await accept(result)
            }
        }
    }

    func refresh() async {
        guard configured else { return }
        let now = Date()
        if let lastRefresh, now.timeIntervalSince(lastRefresh) < 300 { return }
        lastRefresh = now
        if let cached = defaults.string(forKey: cacheKey), valid(cached) {
            guard let (_, status) = try? await request("apple/refresh", ["entitlement": cached]),
                  status == 410, defaults.string(forKey: cacheKey) == cached else { return }
            defaults.removeObject(forKey: cacheKey)
        } else {
            _ = try? await recoverPurchases()
        }
    }

    func product() async throws -> Product {
        guard configured, let id = config.appleProductId,
              let product = try await Product.products(for: [id]).first,
              product.id == id, product.type == .nonConsumable else {
            throw AppError("Premium purchases are not available in this build right now.")
        }
        return product
    }

    func purchase(_ product: Product) async throws -> String? {
        guard product.id == config.appleProductId, product.type == .nonConsumable else {
            throw AppError("This App Store product is not a premium unlock.")
        }
        switch try await product.purchase() {
        case .success(let verification):
            guard try await accept(verification) else { throw AppError("No eligible purchase found.") }
            return "Premium tools are unlocked on this device."
        case .pending:
            return "Your purchase is pending approval. Premium tools will unlock after verification."
        case .userCancelled:
            return nil
        @unknown default:
            throw AppError("The App Store returned an unknown purchase result.")
        }
    }

    func restore() async throws -> Bool {
        guard configured else { throw AppError("Restore is not available in this build.") }
        try await AppStore.sync()
        return try await recoverPurchases()
    }

    private func recoverPurchases() async throws -> Bool {
        for await result in Transaction.currentEntitlements {
            if try await accept(result) { return true }
        }
        return false
    }

    @discardableResult
    private func accept(_ result: VerificationResult<Transaction>) async throws -> Bool {
        guard case .verified(let transaction) = result,
              transaction.productID == config.appleProductId,
              transaction.productType == .nonConsumable,
              transaction.revocationDate == nil else { return false }
        let (data, status) = try await request("apple/verify", [
            "transaction": result.jwsRepresentation, "device": device
        ])
        guard status == 200, let grant = try? JSONDecoder().decode(Grant.self, from: data),
              valid(grant.entitlement) else {
            throw AppError("Could not verify your purchase. Reconnect and try Restore Purchases.")
        }
        defaults.set(grant.entitlement, forKey: cacheKey)
        await transaction.finish()
        return true
    }

    private func request(_ path: String, _ parameters: [String: String]) async throws -> (Data, Int) {
        guard let origin = config.origin, let url = URL(string: "/v1/\(path)", relativeTo: origin) else {
            throw AppError("Purchase verification is not configured.")
        }
        var request = URLRequest(url: url, timeoutInterval: 20)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(parameters)
        let (data, response) = try await URLSession.shared.data(for: request)
        return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
    }

    private func valid(_ token: String) -> Bool {
        let parts = token.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 2, let publicKey,
              let payload = Self.decode(parts[0]), let bytes = Self.decode(parts[1]),
              let signature = try? P256.Signing.ECDSASignature(derRepresentation: bytes),
              publicKey.isValidSignature(signature, for: payload),
              let claims = try? JSONDecoder().decode(Claims.self, from: payload) else { return false }
        return claims.version == 1 && claims.audience == Bundle.main.bundleIdentifier &&
            claims.subject == device && !claims.transaction.isEmpty &&
            (claims.environment == "Production" || (claims.environment == "Sandbox" &&
                (claims.expiresAt ?? 0) > Date().timeIntervalSince1970))
    }

    private static func decode(_ input: Substring) -> Data? {
        var value = input.replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        value += String(repeating: "=", count: (4 - value.count % 4) % 4)
        return Data(base64Encoded: value)
    }
}
