import PDFKit
import UIKit
import UniformTypeIdentifiers

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let home = HomeController()

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        PremiumAccess.shared.start()
        let navigation = UINavigationController(rootViewController: home)
        navigation.navigationBar.prefersLargeTitles = true
        window.rootViewController = navigation
        window.makeKeyAndVisible()
        self.window = window
        if let url = connectionOptions.urlContexts.first?.url {
            home.openPDF(url)
        }
    }

    func scene(_ scene: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) {
        if let url = contexts.first?.url {
            home.navigationController?.dismiss(animated: false)
            home.navigationController?.popToRootViewController(animated: false)
            home.openPDF(url)
        }
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        Task { await PremiumAccess.shared.refresh() }
        let current = home.navigationController?.topViewController
        guard let tool = current as? WebToolController else { return }
        tool.resumeServer()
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
                group: tool.group, path: tool.path, title: tool.title, description: description
            )
        }
    }
}

final class HomeController: UITableViewController,
    UISearchResultsUpdating, UIDocumentPickerDelegate {
    private let open = Tool(
        group: "Start here", path: "open-pdf", title: "Open PDF",
        description: "Read a document from Files"
    )
    private let search = UISearchController(searchResultsController: nil)
    private let noResultsView: UIView = {
        let icon = UIImageView(image: UIImage(systemName: "magnifyingglass"))
        icon.preferredSymbolConfiguration = UIImage.SymbolConfiguration(pointSize: 30, weight: .regular)
        icon.tintColor = .tertiaryLabel
        icon.isAccessibilityElement = false

        let title = UILabel()
        title.text = "No matching tools"
        title.font = .preferredFont(forTextStyle: .headline)
        title.adjustsFontForContentSizeCategory = true
        title.textColor = .label
        title.textAlignment = .center
        title.numberOfLines = 0

        let detail = UILabel()
        detail.text = "Try a different search term."
        detail.font = .preferredFont(forTextStyle: .subheadline)
        detail.adjustsFontForContentSizeCategory = true
        detail.textColor = .secondaryLabel
        detail.textAlignment = .center
        detail.numberOfLines = 0

        let stack = UIStackView(arrangedSubviews: [icon, title, detail])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 8
        stack.translatesAutoresizingMaskIntoConstraints = false

        let view = UIView()
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            stack.leadingAnchor.constraint(greaterThanOrEqualTo: view.layoutMarginsGuide.leadingAnchor),
            stack.trailingAnchor.constraint(lessThanOrEqualTo: view.layoutMarginsGuide.trailingAnchor)
        ])
        return view
    }()
    private var catalog = [Tool]()
    private var sections = [(title: String, tools: [Tool])]()
    private var shareSelectedFile = false

    init() { super.init(style: .insetGrouped) }
    required init?(coder: NSCoder) { return nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Local PDF"
        var buttons: [UIBarButtonItem] = []
        if PremiumAccess.shared.configured {
            buttons.append(UIBarButtonItem(
                title: "Premium", style: .plain, target: self, action: #selector(showPremium)
            ))
        }
        if Analytics.shared.available {
            buttons.append(UIBarButtonItem(
                title: "Settings", style: .plain, target: self, action: #selector(showSettings)
            ))
        }
        navigationItem.rightBarButtonItems = buttons
        search.searchResultsUpdater = self
        search.searchBar.placeholder = "Search PDF tools"
        search.obscuresBackgroundDuringPresentation = false
        navigationItem.searchController = search
        navigationItem.hidesSearchBarWhenScrolling = false
        definesPresentationContext = true
        do { catalog = try Tool.catalog().filter { $0.path != open.path } }
        catch {
            let footer = UILabel(frame: CGRect(x: 0, y: 0, width: view.bounds.width, height: 64))
            footer.text = error.localizedDescription
            footer.textAlignment = .center
            footer.numberOfLines = 0
            tableView.tableFooterView = footer
        }
        updateSearchResults(for: search)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        let analytics = Analytics.shared
        analytics.record(.screen_view, "home")
        guard analytics.available, !analytics.decided, presentedViewController == nil else { return }
        let alert = UIAlertController(title: "Share anonymous analytics?",
                                      message: Analytics.disclosure, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Decline", style: .default) { _ in
            analytics.setEnabled(false)
        })
        alert.addAction(UIAlertAction(title: "Allow", style: .default) { _ in
            analytics.setEnabled(true)
            analytics.record(.screen_view, "home")
        })
        present(alert, animated: true)
    }

    @objc private func showSettings() {
        let settings = UIViewController()
        settings.title = "Settings"
        settings.view.backgroundColor = .systemBackground
        let label = UILabel()
        label.text = "Share anonymous analytics"
        label.numberOfLines = 0
        let toggle = UISwitch()
        toggle.accessibilityLabel = label.text
        toggle.isOn = Analytics.shared.enabled
        toggle.addAction(UIAction { [weak toggle] _ in
            if let toggle { Analytics.shared.setEnabled(toggle.isOn) }
        }, for: .valueChanged)
        let row = UIStackView(arrangedSubviews: [label, toggle])
        row.spacing = 12
        row.alignment = .center
        row.translatesAutoresizingMaskIntoConstraints = false
        settings.view.addSubview(row)
        let margins = settings.view.layoutMarginsGuide
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(equalTo: margins.leadingAnchor),
            row.trailingAnchor.constraint(equalTo: margins.trailingAnchor),
            row.topAnchor.constraint(equalTo: settings.view.safeAreaLayoutGuide.topAnchor,
                                     constant: 20)
        ])
        navigationController?.pushViewController(settings, animated: true)
    }

    func updateSearchResults(for searchController: UISearchController) {
        let words = (searchController.searchBar.text ?? "").split(whereSeparator: \.isWhitespace)
        if words.isEmpty {
            let scan = catalog.first { $0.path == "scan" }
            let quick = ["merge-pdf", "compress-pdf", "pdf-images"].compactMap { path in
                catalog.first { $0.path == path }
            }
            sections = [("Start here", [open] + [scan].compactMap { $0 })]
            if !quick.isEmpty { sections.append(("Quick tools", quick)) }
            let shortcutSections = sections.count
            var groupIndices = [String: Int]()
            for tool in catalog {
                if let index = groupIndices[tool.group] {
                    sections[index].tools.append(tool)
                } else {
                    groupIndices[tool.group] = sections.count
                    sections.append((tool.group, [tool]))
                }
            }
            assert(sections.count == groupIndices.count + shortcutSections)
        } else {
            let matches = ([open] + catalog).filter { tool in
                let text = "\(tool.title) \(tool.description) \(tool.path)"
                return words.allSatisfy { text.localizedCaseInsensitiveContains(String($0)) }
            }
            sections = matches.isEmpty ? [] : [("Search results", matches)]
        }
        if sections.isEmpty {
            var empty = UIContentUnavailableConfiguration.search()
            empty.secondaryText = "Try another search or clear the current search."
            empty.button = .bordered()
            empty.button.title = "Clear search"
            empty.buttonProperties.primaryAction = UIAction { [weak self] _ in
                guard let self else { return }
                self.search.searchBar.text = nil
                self.updateSearchResults(for: self.search)
            }
            contentUnavailableConfiguration = empty
        } else {
            contentUnavailableConfiguration = nil
        }
        tableView.backgroundView = sections.contains { !$0.tools.isEmpty } ? nil : noResultsView
        tableView.reloadData()
    }

    override func numberOfSections(in tableView: UITableView) -> Int { sections.count }
    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        sections[section].tools.count
    }
    override func tableView(
        _ tableView: UITableView, titleForHeaderInSection section: Int
    ) -> String? {
        sections[section].title
    }
    override func tableView(
        _ tableView: UITableView, cellForRowAt indexPath: IndexPath
    ) -> UITableViewCell {
        let tool = sections[indexPath.section].tools[indexPath.row]
        let cell = tableView.dequeueReusableCell(withIdentifier: "tool") ??
            UITableViewCell(style: .default, reuseIdentifier: "tool")
        var content = UIListContentConfiguration.subtitleCell()
        content.text = tool.title
        content.secondaryText = tool.description
        cell.contentConfiguration = content
        cell.accessoryType = .disclosureIndicator
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        let tool = sections[indexPath.section].tools[indexPath.row]
        tableView.deselectRow(at: indexPath, animated: true)
        if search.isActive {
            search.dismiss(animated: true) { [weak self] in
                self?.openTool(tool)
            }
        } else {
            openTool(tool)
        }
    }

    private func openTool(_ tool: Tool) {
        if PremiumAccess.shared.locked(tool.path) {
            showPremium()
            return
        }
        switch tool.path {
        case "scan":
            navigationController?.pushViewController(ScannerController(), animated: true)
        case "open-pdf", "from-device":
            shareSelectedFile = tool.path == "from-device"
            if shareSelectedFile { Analytics.shared.record(.tool_start, "from-device") }
            let picker = UIDocumentPickerViewController(
                forOpeningContentTypes: [.pdf], asCopy: true
            )
            picker.delegate = self
            present(picker, animated: true)
        default:
            let controller = WebToolController(
                title: tool.title, page: tool.page, analyticsSurface: tool.path
            )
            navigationController?.pushViewController(controller, animated: true)
        }
    }

    @objc private func showPremium() { presentPremium() }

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

    func openPDF(_ url: URL) {
        Analytics.shared.record(.tool_start, "open-pdf")
        do {
            let file = try LocalFile.copyPDF(url)
            let reader = try ReaderController(file: file)
            navigationController?.pushViewController(reader, animated: true)
            Analytics.shared.record(.tool_complete, "open-pdf")
        } catch {
            Analytics.shared.record(.tool_fail, "open-pdf")
            report(error)
        }
    }
}

extension UIViewController {
    func presentPremium() {
        let premium = PremiumAccess.shared
        if premium.unlocked {
            premiumMessage("Premium tools are already unlocked on this device.")
            return
        }
        guard premium.configured else {
            premiumMessage("Your 7-day trial has ended. Purchases are not available in this build. " +
                           "You can still open, share, and use free PDF tools.")
            return
        }
        Task {
            let product = try? await premium.product()
            let details = "Premium tools are free for 7 days. After the trial, unlock them with a " +
                          "one-time purchase. No automatic charge. Free tools and saved files remain available."
            let alert = UIAlertController(title: "Local PDF Premium",
                message: details + (product == nil ? "\n\nThe price is unavailable. Try again when online." : ""),
                preferredStyle: .alert)
            if let product {
                alert.addAction(UIAlertAction(title: "Unlock — \(product.displayPrice)", style: .default) { _ in
                    Task {
                        do { if let result = try await premium.purchase(product) { self.premiumMessage(result) } }
                        catch { self.report(error) }
                    }
                })
            }
            alert.addAction(UIAlertAction(title: "Restore Purchases", style: .default) { _ in
                Task {
                    do {
                        self.premiumMessage(try await premium.restore() ? "Premium purchases restored."
                            : "No eligible purchase was found for this Apple Account.")
                    } catch { self.report(error) }
                }
            })
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
            if viewIfLoaded?.window != nil, presentedViewController == nil { present(alert, animated: true) }
        }
    }

    private func premiumMessage(_ message: String) {
        let alert = UIAlertController(title: "Local PDF Premium", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Done", style: .default))
        present(alert, animated: true)
    }
}

final class ReaderController: UIViewController {
    private let file: LocalFile
    private let document: PDFDocument
    private let pdfView = PDFView()

    init(file: LocalFile) throws {
        guard let document = PDFDocument(url: file.url) else {
            throw AppError("This PDF could not be opened.")
        }
        self.file = file
        self.document = document
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { return nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        navigationItem.largeTitleDisplayMode = .never
        title = file.url.lastPathComponent
        pdfView.autoScales = true
        pdfView.document = document
        pdfView.frame = view.bounds
        pdfView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(pdfView)
        navigationItem.rightBarButtonItems = [
            UIBarButtonItem(
                title: "Convert", style: .plain, target: self, action: #selector(convert)
            ),
            UIBarButtonItem(
                barButtonSystemItem: .action, target: self, action: #selector(shareCurrent)
            )
        ]
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        Analytics.shared.record(.screen_view, "reader")
        if document.isLocked { unlock() }
    }

    private func unlock(incorrect: Bool = false) {
        assert(document.isLocked)
        let message = incorrect ? "That password was incorrect."
            : "Enter the password to open this PDF."
        let alert = UIAlertController(
            title: "PDF password", message: message, preferredStyle: .alert
        )
        alert.addTextField { $0.isSecureTextEntry = true }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { [weak self] _ in
            self?.navigationController?.popViewController(animated: true)
        })
        alert.addAction(UIAlertAction(title: "Open", style: .default) { [weak self, weak alert] _ in
            guard let self, let password = alert?.textFields?.first?.text else { return }
            if self.document.unlock(withPassword: password) {
                assert(!self.document.isLocked)
                self.pdfView.document = nil
                self.pdfView.document = self.document
                self.pdfView.autoScales = true
            } else {
                self.unlock(incorrect: true)
            }
        })
        present(alert, animated: true)
    }

    @objc private func convert() {
        let page = "pdf-images.html?reader=\(file.id.uuidString)"
        let controller = WebToolController(
            title: "PDF to images", page: page, analyticsSurface: "pdf-images", source: file
        )
        navigationController?.pushViewController(controller, animated: true)
    }

    @objc private func shareCurrent() { share([file.url]) }
}
