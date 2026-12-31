import UIKit
import WebKit

final class WebToolController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private static let shareImageCountMax = 100
    private static let imageExtensions: Set<String> = ["png", "jpg", "jpeg", "webp"]
    /// RFC 3986 unreserved ASCII; everything else in a query value is percent-encoded as UTF-8.
    private static let queryUnreserved = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
    )
    private let page: String
    private let analyticsSurface: String
    private let source: LocalFile?
    private let presetSource: Bool
    private let images = ImageStore()
    private let voice = OfflineVoice()
    private var web: WKWebView?
    private var transfer: FileTransfer?
    private var performingImageAction = false

    /// With `presetSource`, the page opens with `source` already loaded: the page URL gets
    /// `preset=1&name=…` and the offline server answers `/preset-source.pdf` with its bytes.
    init(title: String, page: String, analyticsSurface: String, source: LocalFile? = nil,
         presetSource: Bool = false) {
        assert(!presetSource || source != nil)
        self.page = page
        self.analyticsSurface = analyticsSurface
        self.source = source
        self.presetSource = presetSource && source != nil
        super.init(nibName: nil, bundle: nil)
        self.title = title
        navigationItem.largeTitleDisplayMode = .never
    }
    required init?(coder: NSCoder) { return nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Palette.background
        Task { await loadTool() }
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        if presetSource, let source { OfflineServer.shared.presetSource = source.id }
    }

    /// The light or dark theme the tool page should draw in, from this view's resolved traits.
    private var pageTheme: String {
        let windowStyle = view.window?.traitCollection.userInterfaceStyle ?? .unspecified
        let style = windowStyle == .unspecified ? traitCollection.userInterfaceStyle : windowStyle
        return style == .dark ? "dark" : "light"
    }

    /// The bundled page plus the query the web layer reads: `theme`, and for a preset file
    /// `preset=1&name=<percent-encoded file name>`.
    private func decoratedPage() -> String {
        var parameters = ["theme=\(pageTheme)"]
        if presetSource, let source {
            let name = source.url.lastPathComponent
            let encoded = name.addingPercentEncoding(withAllowedCharacters: Self.queryUnreserved)
            parameters.append("preset=1")
            parameters.append("name=\(encoded ?? "document.pdf")")
        }
        let separator = page.contains("?") ? "&" : "?"
        return page + separator + parameters.joined(separator: "&")
    }

    /// `url` with `theme` added, when it is a tool page that does not carry one yet.
    private func themedPage(_ url: URL) -> URL? {
        let name = url.lastPathComponent
        let page = url.pathExtension == "html" || (url.pathExtension.isEmpty && name != "/")
        guard page, var components = URLComponents(url: url, resolvingAgainstBaseURL: true) else {
            return nil
        }
        var items = components.queryItems ?? []
        guard !items.contains(where: { $0.name == "theme" }) else { return nil }
        items.append(URLQueryItem(name: "theme", value: pageTheme))
        components.queryItems = items
        guard let themed = components.url, Self.isLocal(themed) else { return nil }
        return themed
    }

    private func loadTool() async {
        assert(web == nil)
        do {
            guard let rules = try await WKContentRuleListStore.default().compileContentRuleList(
                forIdentifier: "LocalPDFOffline", encodedContentRuleList: #"""
                [
                  {"trigger":{"url-filter":"^https?://"},"action":{"type":"block"}},
                  {"trigger":{"url-filter":"^http://127[.]0[.]0[.]1:48765/"},
                   "action":{"type":"ignore-previous-rules"}}
                ]
                """#) else {
                throw AppError("Could not prepare the offline tools' network rules.")
            }
            try await OfflineServer.shared.start()
            let configuration = WKWebViewConfiguration()
            let controller = configuration.userContentController
            controller.add(rules)
            controller.addScriptMessageHandler(
                ExportProxy(self), contentWorld: .page, name: "LocalPDF"
            )
            controller.addUserScript(WKUserScript(
                source: Self.adapter, injectionTime: .atDocumentStart, forMainFrameOnly: true
            ))
            controller.add(DebugLog(), name: "webdbg")
            controller.addUserScript(WKUserScript(source: #"""
            (() => {
              const t0 = performance.now(), where = () => location.pathname.split('/').pop() + (window === top ? '' : ' (frame)');
              const say = (...a) => { try { webkit.messageHandlers.webdbg.postMessage(where() + ' ' + Math.round(performance.now() - t0) + 'ms ' + a.map(String).join(' ').slice(0, 700)); } catch {} };
              addEventListener('error', (e) => say('ERROR', e.message || (e.target && (e.target.src || e.target.href)), e.filename || '', e.lineno || '', e.error && e.error.stack), true);
              addEventListener('unhandledrejection', (e) => say('REJECT', e.reason && (e.reason.stack || e.reason.message) || e.reason));
              for (const k of ['error', 'warn']) { const o = console[k]; console[k] = (...a) => { say(k, ...a.map((x) => x && x.stack || x)); o.apply(console, a); }; }
              const W = window.Worker; window.Worker = class extends W { constructor(u, o) { super(u, o); say('worker', u, o && o.type); this.addEventListener('error', (e) => say('WORKER ERROR', u, e.message, e.filename, e.lineno)); let n = 0; this.addEventListener('message', () => { if (n++ === 0) say('worker first message', u); }); } };
              const F = window.fetch; window.fetch = (...a) => { const u = String(a[0] && a[0].url || a[0]).slice(0, 90); say('fetch', u); return F(...a).then((r) => { say('fetched', u, r.status); return r; }, (e) => { say('FETCH FAILED', u, e); throw e; }); };
              const X = XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open = function (m, u, ...r) { say('xhr', String(u).slice(0, 90)); this.addEventListener('loadend', () => say('xhr end', String(u).slice(0, 90), this.status)); return X.call(this, m, u, ...r); };
              let n = 0; const id = setInterval(() => { const a = window.PDFViewerApplication; if (++n > 8) clearInterval(id);
                if (a) say('STATE ready=' + document.readyState, 'initialized=' + a.initialized, 'doc=' + !!a.pdfDocument, 'task=' + !!a.pdfLoadingTask, 'pages=' + a.pagesCount, 'visible=' + document.visibilityState,
                  'pending=' + performance.getEntriesByType('resource').filter((r) => !r.responseEnd).map((r) => r.name).join(',')); }, 6000);
            })();
            """#, injectionTime: .atDocumentStart, forMainFrameOnly: false))
            if let cookie = OfflineServer.shared.cookie {
                await configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
            }
            if presetSource, let source { OfflineServer.shared.presetSource = source.id }
            let relativeURL = URL(string: "/" + decoratedPage(), relativeTo: OfflineServer.origin)
            guard let url = relativeURL?.absoluteURL, Self.isLocal(url) else {
                throw AppError("Could not open this tool.")
            }
            let web = WKWebView(frame: .zero, configuration: configuration)
            web.isOpaque = false
            web.backgroundColor = Palette.background
            web.navigationDelegate = self
            web.uiDelegate = self
            web.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(web)
            let safe = view.safeAreaLayoutGuide
            NSLayoutConstraint.activate([
                web.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
                web.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
                web.topAnchor.constraint(equalTo: safe.topAnchor),
                web.bottomAnchor.constraint(equalTo: safe.bottomAnchor)
            ])
            self.web = web
            assert(web.superview === view)
            web.load(URLRequest(url: url))
        } catch { report(error) }
    }

    func resumeServer() {
        Task {
            do { try await OfflineServer.shared.start() }
            catch { report(error) }
        }
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isMovingFromParent {
            if presetSource, let source, OfflineServer.shared.presetSource == source.id {
                OfflineServer.shared.presetSource = nil
            }
            voice.stop()
            transfer = nil
            web?.stopLoading()
        }
    }

    private static func isLocal(_ url: URL) -> Bool {
        url.scheme == "http" && url.host == OfflineServer.host &&
            url.port == Int(OfflineServer.port)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, let frame = action.targetFrame else {
            return decisionHandler(.cancel)
        }
        let internalFrame = !frame.isMainFrame && (url.absoluteString == "about:blank" ||
            url.scheme == "blob" || url.scheme == "data")
        if Self.isLocal(url) && frame.isMainFrame {
            let page = url.deletingPathExtension().lastPathComponent
            let tool = URLComponents(url: url, resolvingAgainstBaseURL: true)?
                .queryItems?.first { $0.name == "tool" }?.value
            let path = page == "local-tools" ? "\(page)?tool=\(tool ?? "")" : page
            if PremiumAccess.shared.locked(path) {
                decisionHandler(.cancel)
                presentPremium()
                return
            }
            if let themed = themedPage(url) {
                // In-page links to another tool keep the app's light or dark choice.
                decisionHandler(.cancel)
                webView.load(URLRequest(url: themed))
                return
            }
        }
        decisionHandler(Self.isLocal(url) || internalFrame ? .allow : .cancel)
    }

    func webView(
        _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: Error
    ) {
        if (error as NSError).code != NSURLErrorCancelled { report(error) }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: "Local PDF", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        guard presentedViewController == nil, view.window != nil else { return completionHandler() }
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: "Local PDF", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in
            completionHandler(false)
        })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in
            completionHandler(true)
        })
        guard presentedViewController == nil, view.window != nil else {
            return completionHandler(false)
        }
        present(alert, animated: true)
    }

    fileprivate func receive(_ message: WKScriptMessage, reply: @escaping (Any?, String?) -> Void) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame, origin.protocol == "http",
              origin.host == OfflineServer.host, origin.port == Int(OfflineServer.port),
              let body = message.body as? [String: Any],
              let method = body["method"] as? String, let arguments = body["args"] as? [Any] else {
            return reply(nil, "Invalid export request.")
        }
        do { reply(try bridge(method, arguments), nil) }
        catch { reply(nil, error.localizedDescription) }
    }

    private func bridge(_ method: String, _ args: [Any]) throws -> Any {
        switch method {
        case "begin":
            return try beginTransfer(args)
        case "append":
            guard let transfer, let encoded = args.first as? String else { return false }
            return try transfer.append(encoded)
        case "finish", "finishImage":
            return try finishTransfer(asImage: method == "finishImage")
        case "abort":
            transfer = nil
            return true
        case "clearImages":
            if !performingImageAction { images.clear() }
            return true
        case "savedImages":
            return try images.savedJSON()
        case "imageAction":
            guard args.count == 2, let action = args[0] as? String, let json = args[1] as? String,
                  let ids = try? JSONDecoder().decode([UUID].self, from: Data(json.utf8)) else {
                return false
            }
            return imageAction(action, ids: ids)
        case "voice":
            guard args.count == 3, let text = args[0] as? String,
                  let language = args[1] as? String, let export = args[2] as? Bool else {
                return false
            }
            try voice.start(
                text: text, language: language, export: export,
                status: { [weak self] text in self?.notify("onLocalSpeechStatus", args: [text]) },
                save: { [weak self] file in self?.saveToFiles(file) }
            )
            return true
        case "stopVoice":
            voice.stop()
            return true
        case "analytics":
            guard args.count == 1, let value = args.first as? String,
                  let event = Analytics.Event(rawValue: value) else { return false }
            Analytics.shared.record(event, analyticsSurface)
            return true
        default:
            return false
        }
    }

    private func beginTransfer(_ args: [Any]) throws -> Bool {
        guard transfer == nil, presentedViewController == nil, args.count == 3,
              let name = args[0] as? String, let sizeBytes = args[2] as? Int,
              (0...ImageStore.capacityBytes).contains(sizeBytes),
              let root = ImageStore.directory(kind: "converted") else { return false }
        let file = try LocalFile(name: name, in: root)
        transfer = try FileTransfer(file: file, sizeBytes: sizeBytes)
        return true
    }

    private func finishTransfer(asImage: Bool) throws -> Any {
        guard let transfer, try transfer.finish() else { return false }
        self.transfer = nil
        if asImage {
            let extensionName = transfer.file.url.pathExtension.lowercased()
            guard Self.imageExtensions.contains(extensionName),
                  let id = images.admit(transfer.file, sizeBytes: transfer.sizeBytes) else {
                return false
            }
            return id
        }
        guard presentedViewController == nil else { return false }
        saveToFiles(transfer.file)
        return true
    }

    private func imageAction(_ action: String, ids: [UUID]) -> Bool {
        guard !performingImageAction, presentedViewController == nil, !ids.isEmpty else {
            return false
        }
        if action == "gallery" {
            performingImageAction = true
            Task {
                let result = await images.saveToPhotos(ids)
                performingImageAction = false
                notify("onImageAction", args: [result.status, result.saved, result.failed])
            }
            return true
        }
        guard action == "share" || action == "share-saved",
              ids.count <= Self.shareImageCountMax else { return false }
        let urls = images.urls(ids, saved: action == "share-saved")
        guard urls.count == ids.count else { return false }
        performingImageAction = true
        share(urls) { [weak self] in
            self?.performingImageAction = false
            self?.notify("onImageAction", args: ["done", 0, 0])
        }
        return true
    }

    private func notify(_ callback: String, args: [Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: args) else { return }
        let json = String(decoding: data, as: UTF8.self)
        web?.evaluateJavaScript("window.\(callback)?.(...\(json))", completionHandler: nil)
    }

    private static let adapter = """
        (() => {
            const send = (method, ...args) =>
                window.webkit.messageHandlers.LocalPDF.postMessage({ method, args });
            const methods = ['begin', 'append', 'finish', 'finishImage', 'abort', 'clearImages',
                             'savedImages', 'imageAction', 'voice', 'stopVoice', 'analytics'];
            window.LocalPdfExport = Object.freeze(Object.fromEntries(
                methods.map(method => [method, (...args) => send(method, ...args)])));
        })();
        """
}

private final class ExportProxy: NSObject, WKScriptMessageHandlerWithReply {
    private weak var owner: WebToolController?
    init(_ owner: WebToolController) { self.owner = owner }

    func userContentController(
        _ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping (Any?, String?) -> Void
    ) {
        if let owner { owner.receive(message, reply: replyHandler) }
        else { replyHandler(nil, "This tool is closed.") }
    }
}

private final class FileTransfer {
    private static let encodedChunkMaxBytes = 262_144
    let file: LocalFile
    let sizeBytes: Int
    private let output: FileHandle
    private var writtenBytes = 0

    init(file: LocalFile, sizeBytes: Int) throws {
        assert((0...ImageStore.capacityBytes).contains(sizeBytes))
        self.file = file
        self.sizeBytes = sizeBytes
        guard FileManager.default.createFile(atPath: file.url.path, contents: nil) else {
            throw AppError("The export file could not be created.")
        }
        output = try FileHandle(forWritingTo: file.url)
    }

    func append(_ encoded: String) throws -> Bool {
        assert((0...sizeBytes).contains(writtenBytes))
        guard encoded.utf8.count <= Self.encodedChunkMaxBytes,
              let bytes = Data(base64Encoded: encoded),
              bytes.count <= sizeBytes - writtenBytes else { return false }
        try output.write(contentsOf: bytes)
        writtenBytes += bytes.count
        assert(writtenBytes <= sizeBytes)
        return true
    }

    func finish() throws -> Bool {
        guard writtenBytes == sizeBytes else { return false }
        try output.close()
        return true
    }

    deinit { try? output.close() }
}

final class DebugLog: NSObject, WKScriptMessageHandler {
    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) { NSLog("WEBDBG %@", "\(message.body)") }
}
