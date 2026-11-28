import FlyingFox
import FlyingSocks
import Foundation
import UniformTypeIdentifiers

@MainActor
final class OfflineServer {
    static let shared = OfflineServer()
    nonisolated static let host = "127.0.0.1"
    nonisolated static let port: UInt16 = 48765
    nonisolated static let authority = "\(host):\(port)"
    nonisolated static let origin = URL(string: "http://\(authority)")!
    nonisolated static let cookieName = "LocalPDFSession"

    private let token = UUID().uuidString
    private var server: HTTPServer?
    private var run: Task<Void, Never>?

    var cookie: HTTPCookie? {
        HTTPCookie(properties: [
            .name: Self.cookieName, .value: token, .domain: Self.host, .path: "/",
            .discard: "TRUE", HTTPCookiePropertyKey("HttpOnly"): "TRUE",
            HTTPCookiePropertyKey("SameSite"): "Strict"
        ])
    }

    func start() async throws {
        if let server, await server.listeningAddress != nil { return }
        if run == nil {
            guard let root = Bundle.main.resourceURL?.appendingPathComponent("tools"),
                  FileManager.default.fileExists(atPath: root.path) else {
                throw AppError("The offline tool bundle is missing.")
            }
            let handler = ToolResources(root: root, token: token)
            let server = try HTTPServer(address: .inet(ip4: Self.host, port: Self.port),
                                        logger: .disabled, handler: handler)
            self.server = server
            run = Task {
                defer { self.run = nil }
                try? await server.run()
            }
        }
        guard let server else { throw AppError("Could not start the offline tools.") }
        try await server.waitUntilListening(timeout: 3)
    }
}

private struct ToolResources: HTTPHandler {
    let root: URL
    let token: String

    func handleRequest(_ request: HTTPRequest) async throws -> HTTPResponse {
        guard request.headers[.host] == OfflineServer.authority,
              request.method == .GET || request.method == .HEAD else {
            return HTTPResponse(statusCode: .notFound)
        }

        let segments = request.path.split(separator: "/").map(String.init)
        let file: URL
        let privateFile: Bool
        if request.path == "/android-conversion-source.pdf" {
            privateFile = true
            guard authorized(request),
                  let value = request.query.first(where: { $0.name == "reader" })?.value,
                  let id = UUID(uuidString: value),
                  let source = ImageStore.file(in: FileManager.default.temporaryDirectory, id: id),
                  source.pathExtension.lowercased() == "pdf" else { return HTTPResponse(statusCode: .notFound) }
            file = source
        } else if segments.first == "android-images" {
            privateFile = true
            guard authorized(request), segments.count == 3, let id = UUID(uuidString: segments[2]),
                  let directory = ImageStore.directory(kind: segments[1]),
                  let image = ImageStore.file(in: directory, id: id) else { return HTTPResponse(statusCode: .notFound) }
            file = image
        } else {
            privateFile = false
            guard !segments.isEmpty, !segments.contains("."), !segments.contains("..") else {
                return HTTPResponse(statusCode: .notFound)
            }
            let base = root.resolvingSymlinksInPath()
            let asset = base.appendingPathComponent(segments.joined(separator: "/")).resolvingSymlinksInPath()
            guard asset.path.hasPrefix(base.path + "/"),
                  (try? asset.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true else {
                return HTTPResponse(statusCode: .notFound)
            }
            file = asset
        }

        let mime: String
        switch file.pathExtension.lowercased() {
        case "js", "mjs": mime = "application/javascript"
        case "wasm": mime = "application/wasm"
        case "webp": mime = "image/webp"
        case "json": mime = "application/json"
        default: mime = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        }
        var response = try await FileHTTPHandler(path: file, contentType: mime).handleRequest(request)
        response.headers[HTTPHeader("Cache-Control")] = privateFile ? "no-store" : "no-cache"
        response.headers[HTTPHeader("X-Content-Type-Options")] = "nosniff"
        response.headers[HTTPHeader("Referrer-Policy")] = "no-referrer"
        response.headers[HTTPHeader("Cross-Origin-Resource-Policy")] = "same-origin"
        response.headers[HTTPHeader("Content-Security-Policy")] = """
            default-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:;
            connect-src 'self' blob: data:; style-src 'self' 'unsafe-inline' blob:;
            img-src 'self' blob: data:; font-src 'self' blob: data:;
            media-src 'self' blob: data:; worker-src 'self' blob:; frame-src 'self' blob: data:;
            object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'
            """.replacingOccurrences(of: "\n", with: " ")
        if request.path == "/android-conversion-source.pdf" {
            response.headers[HTTPHeader("X-Local-PDF-Name")] = file.lastPathComponent.addingPercentEncoding(
                withAllowedCharacters: .alphanumerics)
        }
        return response
    }

    private func authorized(_ request: HTTPRequest) -> Bool {
        let cookies = request.headers[HTTPHeader("Cookie")]?.split(separator: ";") ?? []
        return cookies.contains {
            $0.trimmingCharacters(in: .whitespaces) == "\(OfflineServer.cookieName)=\(token)"
        }
    }
}
