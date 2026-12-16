import Foundation

@MainActor
final class Analytics {
    static let shared = Analytics()
    static let disclosure = "Help improve Local PDF by sharing which screens and tools you use and whether a tool succeeds. No document contents, filenames, or identifiers are sent. You can turn this off in Settings."
    enum Event: String, Encodable { case screen_view, tool_start, tool_complete, tool_fail }

    private struct Entry: Encodable {
        let event: Event
        let distinct_id = "anonymous"
        let properties: Properties
    }
    private struct Properties: Encodable {
        let surface: String
        let processPersonProfile = false
        let geoipDisable = true

        enum CodingKeys: String, CodingKey {
            case surface
            case processPersonProfile = "$process_person_profile"
            case geoipDisable = "$geoip_disable"
        }
    }
    private struct Batch: Encodable {
        let api_key: String
        let batch: [Entry]
    }
    private struct Configuration: Decodable {
        let endpoint: URL
        let key: String
    }
    private let consentKey = "anonymousAnalyticsConsent"
    private let configuration: Configuration?
    private lazy var surfaces = Set((try? Tool.catalog().map(\.path)) ?? [])
        .union(["home", "reader"])
    private var queue: [Entry] = []
    private var pending: Task<Void, Never>?

    private let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 10
        config.timeoutIntervalForResource = 10
        return URLSession(configuration: config, delegate: NoAnalyticsRedirects(),
                          delegateQueue: nil)
    }()

    private init() {
        let resource = Bundle.main.url(forResource: "posthog-config", withExtension: "json",
                                       subdirectory: "tools")
        let data = resource.flatMap { try? Data(contentsOf: $0) }
        let config = data.flatMap { try? JSONDecoder().decode(Configuration.self, from: $0) }
        if let config, config.endpoint.scheme == "https", config.endpoint.host != nil,
           config.key.hasPrefix("phc_") {
            configuration = config
        } else {
            configuration = nil
        }
    }

    var available: Bool { configuration != nil }
    var decided: Bool { UserDefaults.standard.object(forKey: consentKey) != nil }
    var enabled: Bool { available && UserDefaults.standard.bool(forKey: consentKey) }

    func setEnabled(_ enabled: Bool) {
        guard available else { return }
        UserDefaults.standard.set(enabled, forKey: consentKey)
        if !enabled {
            pending?.cancel()
            pending = nil
            queue.removeAll()
        }
    }

    func record(_ event: Event, _ surface: String) {
        guard enabled, surfaces.contains(surface) else { return }
        if queue.count == 100 { queue.removeFirst() }
        queue.append(Entry(event: event, properties: Properties(surface: surface)))
        schedule(after: 5)
    }

    private func schedule(after seconds: Int) {
        guard enabled, pending == nil, !queue.isEmpty else { return }
        pending = Task {
            do { try await Task.sleep(for: .seconds(seconds)) }
            catch { return }
            await flush()
        }
    }

    private func flush() async {
        guard enabled, let configuration else { pending = nil; return }
        let batch = Array(queue.prefix(20))
        queue.removeFirst(batch.count)
        var request = URLRequest(url: configuration.endpoint)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Local PDF", forHTTPHeaderField: "User-Agent")
        request.httpBody = try? JSONEncoder().encode(Batch(api_key: configuration.key, batch: batch))
        let response = try? await session.data(for: request)
        guard !Task.isCancelled else { return }
        let status = (response?.1 as? HTTPURLResponse)?.statusCode ?? 0
        let sent = (200..<300).contains(status)
        if !sent { queue = Array((batch + queue).suffix(100)) }
        pending = nil
        schedule(after: sent ? 5 : 60)
    }
}

private final class NoAnalyticsRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
