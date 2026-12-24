import UIKit
import UniformTypeIdentifiers

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let root = MainTabController()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        PremiumAccess.shared.start()
        window.rootViewController = root
        Appearance.current.apply(to: window)
        window.makeKeyAndVisible()
        self.window = window
        if let url = connectionOptions.urlContexts.first?.url {
            root.openExternalPDF(url)
        }
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        if let url = contexts.first?.url {
            root.openExternalPDF(url)
        }
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        Task { await PremiumAccess.shared.refresh() }
        root.resumeVisibleTool()
    }
}

struct AppError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

extension UIViewController {
    func report(_ error: Error) {
        let alert = UIAlertController(
            title: "Local PDF", message: error.localizedDescription, preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        present(alert, animated: true)
    }

    func showNotice(_ message: String, title: String = "Local PDF Pro") {
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Done", style: .default))
        present(alert, animated: true)
    }

    func share(_ urls: [URL], completion: (() -> Void)? = nil) {
        let sheet = UIActivityViewController(activityItems: urls, applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = view
        sheet.popoverPresentationController?.sourceRect = CGRect(
            x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1
        )
        sheet.completionWithItemsHandler = { _, _, _, _ in completion?() }
        present(sheet, animated: true)
    }

    func saveToFiles(_ file: LocalFile) {
        let picker = UIDocumentPickerViewController(forExporting: [file.url], asCopy: true)
        // Retain the file until the system picker finishes copying it.
        let delegate = FileExportDelegate(file)
        picker.delegate = delegate
        objc_setAssociatedObject(
            picker, &FileExportDelegate.association, delegate, .OBJC_ASSOCIATION_RETAIN_NONATOMIC
        )
        present(picker, animated: true)
    }
}

private final class FileExportDelegate: NSObject, UIDocumentPickerDelegate {
    static var association: UInt8 = 0
    let file: LocalFile
    init(_ file: LocalFile) { self.file = file }
}

final class LocalFile {
    private static let stemMaxCharacters = 160
    private static let extensionMaxCharacters = 16
    let id = UUID()
    let url: URL
    private let directory: URL

    init(name: String, in root: URL = FileManager.default.temporaryDirectory) throws {
        assert(root.isFileURL)
        directory = root.appendingPathComponent(id.uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let invalid = CharacterSet.controlCharacters.union(CharacterSet(charactersIn: "/\\:"))
        let clean = name.components(separatedBy: invalid).joined(separator: "_")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let safe = clean.isEmpty || clean == "." || clean == ".." ? "document" : clean
        let nameURL = URL(fileURLWithPath: safe)
        let suffix = nameURL.pathExtension
        let stem = nameURL.deletingPathExtension().lastPathComponent.prefix(Self.stemMaxCharacters)
        let shortSuffix = suffix.prefix(Self.extensionMaxCharacters)
        let name = suffix.isEmpty ? String(stem) : "\(stem).\(shortSuffix)"
        url = directory.appendingPathComponent(name)
        assert(url.deletingLastPathComponent().path == directory.path)
    }

    static func copyPDF(_ source: URL) throws -> LocalFile {
        let scoped = source.startAccessingSecurityScopedResource()
        defer { if scoped { source.stopAccessingSecurityScopedResource() } }
        let file = try LocalFile(name: source.lastPathComponent)
        var coordinationError: NSError?
        var copy: Result<Void, Error>?
        let coordinator = NSFileCoordinator()
        coordinator.coordinate(readingItemAt: source, options: [], error: &coordinationError) {
            url in copy = Result { try FileManager.default.copyItem(at: url, to: file.url) }
        }
        if let coordinationError { throw coordinationError }
        guard let copy else { throw AppError("The PDF could not be copied.") }
        try copy.get()
        return file
    }

    deinit { try? FileManager.default.removeItem(at: directory) }
}

struct Tool: Decodable {
    let group: String
    let path: String
    let title: String
    let description: String
    /// A search-only alias: search finds it, browsing lists leave it out.
    let hidden: Bool?

    var isHidden: Bool { hidden == true }

    var page: String {
        let parts = path.split(separator: "?", maxSplits: 1)
        assert(!parts.isEmpty)
        return String(parts[0]) + ".html" + (parts.count == 2 ? "?" + String(parts[1]) : "")
    }

    static func catalog() throws -> [Tool] {
        guard let url = Bundle.main.url(
            forResource: "tool-catalog", withExtension: "json", subdirectory: "tools"
        ) else {
            throw AppError(
                "The offline tool bundle is missing. Rebuild Local PDF with build-ios.sh."
            )
        }
        let tools = try JSONDecoder().decode([Tool].self, from: Data(contentsOf: url))
        guard tools.allSatisfy({ $0.path.contains(where: { $0 != "?" }) }) else {
            throw AppError("The offline tool catalog contains an invalid path.")
        }
        return tools.map { tool in
            let description = tool.description
                .replacingOccurrences(of: "Android voice", with: "iOS voice")
                .replacingOccurrences(of: "Android share sheet", with: "iOS share sheet")
                .replacingOccurrences(of: "to Gallery", with: "to Photos")
            return Tool(
                group: tool.group, path: tool.path, title: tool.title, description: description,
                hidden: tool.hidden
            )
        }
    }
}

/// The root: Home, Tools and Settings tabs, each with its own navigation stack. It also owns
/// opening tools and PDFs, so every tab opens them the same way.
final class MainTabController: UITabBarController, UIDocumentPickerDelegate {
    private enum Tab: Int, CaseIterable { case home, tools, settings }

    private let home = HomeController()
    private let tools = ToolsController()
    private let settings = SettingsController()
    private var shareSelectedFile = false

    init() {
        super.init(nibName: nil, bundle: nil)
        viewControllers = [
            Self.navigation(home, title: "Home", symbol: "house"),
            Self.navigation(tools, title: "Tools", symbol: "square.grid.2x2"),
            Self.navigation(settings, title: "Settings", symbol: "gearshape")
        ]
        assert(viewControllers?.count == Tab.allCases.count)
    }
    required init?(coder: NSCoder) { return nil }

    private static func navigation(_ root: UIViewController, title: String,
                                   symbol: String) -> UINavigationController {
        let navigation = UINavigationController(rootViewController: root)
        navigation.tabBarItem = UITabBarItem(
            title: title, image: UIImage(systemName: symbol),
            selectedImage: UIImage(systemName: symbol + ".fill")
        )
        let bar = navigation.navigationBar
        bar.prefersLargeTitles = true
        let titleColor: [NSAttributedString.Key: Any] = [.foregroundColor: Palette.text]
        let standard = UINavigationBarAppearance()
        standard.configureWithDefaultBackground()
        standard.titleTextAttributes = titleColor
        standard.largeTitleTextAttributes = titleColor
        let edge = UINavigationBarAppearance()
        edge.configureWithTransparentBackground()
        edge.titleTextAttributes = titleColor
        edge.largeTitleTextAttributes = titleColor
        bar.standardAppearance = standard
        bar.compactAppearance = standard
        bar.scrollEdgeAppearance = edge
        return navigation
    }

    private func navigation(for tab: Tab) -> UINavigationController? {
        guard let controllers = viewControllers, controllers.indices.contains(tab.rawValue) else {
            return nil
        }
        return controllers[tab.rawValue] as? UINavigationController
    }

    func showTools(focusSearch: Bool) {
        selectedIndex = Tab.tools.rawValue
        navigation(for: .tools)?.popToRootViewController(animated: false)
        if focusSearch { tools.focusSearch() }
    }

    func resumeVisibleTool() {
        let visible = (selectedViewController as? UINavigationController)?.topViewController
        guard let tool = visible as? WebToolController else { return }
        tool.resumeServer()
    }

    /// Opens a catalog tool on `navigation`, behind the premium gate like everywhere else.
    func open(_ tool: Tool, in navigation: UINavigationController?) {
        if PremiumAccess.shared.locked(tool.path) {
            presentPremium()
            return
        }
        switch tool.path {
        case "scan":
            push(ScannerController(), on: navigation)
        case "open-pdf", "from-device":
            pickPDF(share: tool.path == "from-device")
        default:
            let controller = WebToolController(
                title: tool.title, page: tool.page, analyticsSurface: tool.path
            )
            push(controller, on: navigation)
        }
    }

    private func push(_ controller: UIViewController, on navigation: UINavigationController?) {
        guard let navigation else { return }
        controller.hidesBottomBarWhenPushed = true
        navigation.pushViewController(controller, animated: true)
    }

    /// Lets the user choose a PDF in Files, then opens it in the reader (or shares it).
    func pickPDF(share: Bool = false) {
        shareSelectedFile = share
        if share { Analytics.shared.record(.tool_start, "from-device") }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.pdf], asCopy: true)
        picker.delegate = self
        present(picker, animated: true)
    }

    func documentPicker(
        _ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]
    ) {
        guard let url = urls.first else { return }
        if shareSelectedFile {
            do {
                let file = try LocalFile.copyPDF(url)
                share([file.url]) { withExtendedLifetime(file) {} }
                Analytics.shared.record(.tool_complete, "from-device")
            } catch {
                Analytics.shared.record(.tool_fail, "from-device")
                report(error)
            }
        } else {
            openPDF(url)
        }
    }

    /// A PDF handed over by another app: back to Home, then into the reader.
    func openExternalPDF(_ url: URL) {
        dismiss(animated: false)
        selectedIndex = Tab.home.rawValue
        navigation(for: .home)?.popToRootViewController(animated: false)
        openPDF(url)
    }

    /// Opens `url` in the reader on the Home tab, which then offers its actions once.
    func openPDF(_ url: URL) {
        Analytics.shared.record(.tool_start, "open-pdf")
        do {
            let file = try LocalFile.copyPDF(url)
            let reader = try ReaderController(file: file, offerActions: true)
            selectedIndex = Tab.home.rawValue
            push(reader, on: navigation(for: .home))
            Analytics.shared.record(.tool_complete, "open-pdf")
        } catch {
            Analytics.shared.record(.tool_fail, "open-pdf")
            report(error)
        }
    }
}

extension UIViewController {
    /// Shows the Local PDF Pro screen over whatever is on screen now.
    func presentPremium() {
        var top: UIViewController = self
        while let next = top.presentedViewController { top = next }
        if top is ProController || top.isBeingDismissed { return }
        let pro = ProController()
        pro.modalPresentationStyle = .fullScreen
        top.present(pro, animated: true)
    }
}
