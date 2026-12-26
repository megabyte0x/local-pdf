import PDFKit
import UIKit

final class ReaderController: UIViewController {
    private let file: LocalFile
    private let document: PDFDocument
    private let pdfView = PDFView()
    private static let alertDismissSeconds = 0.4
    /// Offer the actions sheet once, right after the PDF opens (and unlocks, if it has a password).
    private var offerActions: Bool

    init(file: LocalFile, offerActions: Bool = false) throws {
        guard let document = PDFDocument(url: file.url) else {
            throw AppError("This PDF could not be opened.")
        }
        self.file = file
        self.document = document
        self.offerActions = offerActions
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { return nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        navigationItem.largeTitleDisplayMode = .never
        title = file.url.lastPathComponent
        view.backgroundColor = Palette.background
        pdfView.autoScales = true
        pdfView.backgroundColor = Palette.background
        pdfView.document = document
        pdfView.frame = view.bounds
        pdfView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(pdfView)
        let shareButton = UIBarButtonItem(
            barButtonSystemItem: .action, target: self, action: #selector(shareCurrent)
        )
        shareButton.accessibilityLabel = "Share"
        navigationItem.rightBarButtonItems = [
            shareButton,
            UIBarButtonItem(
                title: "Actions", style: .plain, target: self, action: #selector(showActions)
            )
        ]
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        // Offered only on arrival: never pop the sheet up on the way back from a tool.
        if presentedViewController == nil { offerActions = false }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        Analytics.shared.record(.screen_view, "reader")
        if document.isLocked { unlock() } else { offerActionsOnce() }
    }

    private func offerActionsOnce() {
        guard offerActions, !document.isLocked, presentedViewController == nil else { return }
        offerActions = false
        showActions()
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
                // Let the password alert finish dismissing before the sheet comes up.
                let delay = ReaderController.alertDismissSeconds
                Task { @MainActor [weak self] in
                    try? await Task.sleep(for: .seconds(delay))
                    self?.offerActionsOnce()
                }
            } else {
                self.unlock(incorrect: true)
            }
        })
        present(alert, animated: true)
    }

    // MARK: Actions

    @objc private func showActions() {
        guard presentedViewController == nil else { return }
        if document.isLocked {
            unlock()
            return
        }
        let sheet = ReaderActionsController(summary: summary()) { [weak self] action in
            self?.run(action)
        }
        if let presentation = sheet.sheetPresentationController {
            presentation.detents = [.medium(), .large()]
            presentation.prefersGrabberVisible = true
            presentation.preferredCornerRadius = 24
        }
        present(sheet, animated: true)
    }

    /// "3 pages · 1.8 MB", or as much of it as is known.
    private func summary() -> String {
        let pages = document.pageCount
        var parts = [pages == 1 ? "1 page" : "\(pages) pages"]
        let values = try? file.url.resourceValues(forKeys: [.fileSizeKey])
        if let bytes = values?.fileSize {
            parts.append(ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file))
        }
        return parts.joined(separator: " · ")
    }

    private func run(_ action: ReaderActionsController.Action) {
        switch action {
        case .tool(let tool):
            if PremiumAccess.shared.locked(tool.path) {
                presentPremium()
                return
            }
            let controller = WebToolController(
                title: tool.title, page: tool.page, analyticsSurface: tool.path,
                source: file, presetSource: true
            )
            controller.hidesBottomBarWhenPushed = true
            navigationController?.pushViewController(controller, animated: true)
        case .convert:
            convert()
        case .moreTools:
            guard let root = tabBarController as? MainTabController else { return }
            root.showTools(focusSearch: false)
        }
    }

    private func convert() {
        let page = "pdf-images.html?reader=\(file.id.uuidString)"
        let controller = WebToolController(
            title: "PDF to images", page: page, analyticsSurface: "pdf-images", source: file
        )
        controller.hidesBottomBarWhenPushed = true
        navigationController?.pushViewController(controller, animated: true)
    }

    @objc private func shareCurrent() { share([file.url]) }
}

/// "What do you want to do?" — the opened PDF's next steps, as a medium-height sheet.
final class ReaderActionsController: UIViewController {
    enum Action {
        case tool(Tool)
        case convert
        case moreTools
    }

    private enum Item {
        case tool(path: String, title: String, symbol: String)
        case convert
    }

    private static let items: [Item] = [
        .tool(path: "compress-pdf", title: "Compress",
              symbol: "arrow.down.right.and.arrow.up.left"),
        .tool(path: "sign-pdf", title: "Sign", symbol: "signature"),
        .tool(path: "merge-pdf", title: "Merge with another PDF", symbol: "square.on.square"),
        .convert,
        .tool(path: "ocr-pdf", title: "Make text searchable", symbol: "text.viewfinder")
    ]
    private static let margin: CGFloat = 20

    private let summary: String
    private let handler: (Action) -> Void
    private var chosen = false

    init(summary: String, handler: @escaping (Action) -> Void) {
        self.summary = summary
        self.handler = handler
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { return nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        // On iOS 26 a sheet is Liquid Glass at the medium height, but only over a clear view.
        view.backgroundColor = Glass.isLiquid ? .clear : Palette.panel
        let heading = UILabel.make("What do you want to do?", style: .headline, weight: .semibold)
        heading.accessibilityTraits = .header
        let caption = UILabel.make(summary, style: .footnote, color: Palette.muted)
        let stack = UIStackView(arrangedSubviews: [heading, caption])
        stack.axis = .vertical
        stack.spacing = 4
        stack.setCustomSpacing(10, after: caption)
        let catalog = (try? Tool.catalog()) ?? []
        let premium = PremiumAccess.shared
        for item in Self.items {
            switch item {
            case .convert:
                stack.addArrangedSubview(row(symbol: "photo", title: "Convert to images",
                                             action: .convert))
            case .tool(let path, let title, let symbol):
                guard let tool = catalog.first(where: { $0.path == path }) else { continue }
                let pro = premium.isPremium(path) && !premium.unlocked
                stack.addArrangedSubview(row(symbol: symbol, title: title, action: .tool(tool),
                                             pro: pro))
            }
        }
        stack.setCustomSpacing(10, after: stack.arrangedSubviews.last ?? caption)
        stack.addArrangedSubview(moreToolsButton())
        stack.translatesAutoresizingMaskIntoConstraints = false
        let scroll = UIScrollView()
        scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(stack)
        view.addSubview(scroll)
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 24),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor,
                                          constant: -24),
            stack.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor,
                                           constant: Self.margin),
            stack.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor,
                                            constant: -Self.margin)
        ])
    }

    private func row(symbol: String, title: String, action: Action, pro: Bool = false) -> UIView {
        let badge = pro ? BadgeLabel("Pro") : nil
        return TileButton(
            symbol: symbol, title: title, kind: .row,
            tint: pro ? Palette.pro : Palette.accent,
            iconBackground: pro ? Palette.proSoft : Palette.accentSoft,
            trailing: badge,
            action: UIAction { [weak self] _ in self?.choose(action) }
        )
    }

    private func moreToolsButton() -> UIButton {
        var configuration = UIButton.Configuration.secondaryAction(foreground: Palette.accent)
        configuration.title = "More tools for this PDF"
        if !Glass.isLiquid {
            configuration.background.strokeColor = Palette.line
            configuration.background.strokeWidth = 1
            configuration.background.cornerRadius = 14
            configuration.cornerStyle = .fixed
        }
        let button = UIButton(configuration: configuration)
        button.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true
        button.addAction(UIAction { [weak self] _ in self?.choose(.moreTools) },
                         for: .touchUpInside)
        return button
    }

    private func choose(_ action: Action) {
        guard !chosen else { return }
        chosen = true
        let handler = self.handler
        dismiss(animated: true) { handler(action) }
    }
}
