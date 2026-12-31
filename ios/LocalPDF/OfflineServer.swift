import FlyingFox
import FlyingSocks
import Foundation
import OSLog
import UniformTypeIdentifiers

@MainActor
final class OfflineServer {
    static let shared = OfflineServer()
    nonisolated static let host = "127.0.0.1"
    nonisolated static let port: UInt16 = 48765
    nonisolated static let authority = "\(host):\(port)"
    nonisolated static let origin = URL(string: "http://\(authority)")!
    nonisolated static let cookieName = "LocalPDFSession"
    private static let listeningTimeoutSeconds: TimeInterval = 3
    private static let logger = Logger(subsystem: "com.megabyte0x.localpdf", category: "server")

    private let token = UUID().uuidString
    private var server: HTTPServer?
    /// The opened PDF (a `LocalFile` id) that the visible tool page receives at
    /// `/preset-source.pdf`. Set by the tool that was opened with the file, cleared when it closes.
    var presetSource: UUID?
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
                do {
                    try await server.run()
                } catch is CancellationError {
                    return
                } catch {
                    Self.logger.error("The offline tool server stopped with an error.")
                }
            }
        }
        guard let server else { throw AppError("Could not start the offline tools.") }
        assert(run != nil)
        try await server.waitUntilListening(timeout: Self.listeningTimeoutSeconds)
    }
}

private struct ToolResources: HTTPHandler {
    private static let sourcePath = "/android-conversion-source.pdf"
    private static let presetPath = "/preset-source.pdf"
    let root: URL
    let token: String

    func handleRequest(_ request: HTTPRequest) async throws -> HTTPResponse {
        guard request.headers[.host] == OfflineServer.authority,
              request.method == .GET || request.method == .HEAD else {
            return HTTPResponse(statusCode: .notFound)
        }

        if request.path.hasSuffix("/viewer.css") { try await Task.sleep(for: .seconds(2)) }
        let segments = request.path.split(separator: "/").map(String.init)
        let presetRequest = request.path == Self.presetPath
        let sourceRequest = request.path == Self.sourcePath || presetRequest
        let privateFile = sourceRequest || segments.first == "android-images"
        let resolved: URL?
        if privateFile {
            guard authorized(request) else {
                return HTTPResponse(statusCode: .notFound)
            }
            if presetRequest {
                let preset = await MainActor.run { OfflineServer.shared.presetSource }
                resolved = preset.flatMap { openedPDF(id: $0) }
            } else {
                resolved = sourceRequest ? sourcePDF(for: request) : imageFile(segments)
            }
        } else {
            resolved = bundledAsset(segments)
        }
        guard let file = resolved else { return HTTPResponse(statusCode: .notFound) }
        assert(file.isFileURL)
        let handler = FileHTTPHandler(path: file, contentType: mimeType(for: file))
        var response = try await handler.handleRequest(request)
        setHeaders(&response, privateFile: privateFile)
        if sourceRequest {
            response.headers[HTTPHeader("X-Local-PDF-Name")] =
                file.lastPathComponent.addingPercentEncoding(withAllowedCharacters: .alphanumerics)
        }
        return response
    }

    private func sourcePDF(for request: HTTPRequest) -> URL? {
        assert(request.path == Self.sourcePath)
        guard let value = request.query.first(where: { $0.name == "reader" })?.value,
              let id = UUID(uuidString: value) else { return nil }
        return openedPDF(id: id)
    }

    /// The PDF that a reader opened, held by its `LocalFile` in the temporary directory.
    private func openedPDF(id: UUID) -> URL? {
        guard let source = ImageStore.file(in: FileManager.default.temporaryDirectory, id: id),
              source.pathExtension.lowercased() == "pdf" else { return nil }
        return source
    }

    private func imageFile(_ segments: [String]) -> URL? {
        assert(segments.first == "android-images")
        guard segments.count == 3, let id = UUID(uuidString: segments[2]),
              let directory = ImageStore.directory(kind: segments[1]) else { return nil }
        return ImageStore.file(in: directory, id: id)
    }

    private func bundledAsset(_ segments: [String]) -> URL? {
        assert(root.isFileURL)
        guard !segments.isEmpty, !segments.contains("."), !segments.contains("..") else {
            return nil
        }
        let base = root.resolvingSymlinksInPath()
        let path = segments.joined(separator: "/")
        let asset = base.appendingPathComponent(path).resolvingSymlinksInPath()
        guard asset.path.hasPrefix(base.path + "/"),
              let values = try? asset.resourceValues(forKeys: [.isRegularFileKey]),
              values.isRegularFile == true else { return nil }
        return asset
    }

    private func mimeType(for file: URL) -> String {
        let extensionName = file.pathExtension
        switch extensionName.lowercased() {
        case "js", "mjs": return "application/javascript"
        case "wasm": return "application/wasm"
        case "webp": return "image/webp"
        case "json": return "application/json"
        default:
            return UTType(filenameExtension: extensionName)?.preferredMIMEType ??
                "application/octet-stream"
        }
    }

    private func setHeaders(_ response: inout HTTPResponse, privateFile: Bool) {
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
    }

    private func authorized(_ request: HTTPRequest) -> Bool {
        let cookies = request.headers[HTTPHeader("Cookie")]?.split(separator: ";") ?? []
        return cookies.contains {
            $0.trimmingCharacters(in: .whitespaces) == "\(OfflineServer.cookieName)=\(token)"
        }
    }
}
