import UIKit

/// The start screen: open or scan a PDF, the Pro trial, and the most used tools.
final class HomeController: UIViewController {
    private static let popular: [(path: String, title: String, symbol: String)] = [
        ("merge-pdf", "Merge", "square.on.square"),
        ("compress-pdf", "Compress", "arrow.down.right.and.arrow.up.left"),
        ("sign-pdf", "Sign", "signature"),
        ("pdf-images", "PDF to images", "photo")
    ]
    private static let margin: CGFloat = 20
    private static let tileSpacing: CGFloat = 10

    private let scroll = UIScrollView()
    private let stack = UIStackView()
    private let consentSlot = UIStackView()
    private let proSlot = UIStackView()
    private var catalog = [Tool]()

    override func viewDidLoad() {
        super.viewDidLoad()
        navigationItem.title = "Local PDF"
        navigationItem.largeTitleDisplayMode = .always
        view.backgroundColor = Palette.background
        let searchButton = UIBarButtonItem(
            image: UIImage(systemName: "magnifyingglass"), style: .plain, target: self,
            action: #selector(searchTools)
        )
        searchButton.accessibilityLabel = "Search tools"
        navigationItem.rightBarButtonItem = searchButton
        catalog = (try? Tool.catalog()) ?? []
        layout()
        buildContent()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        refreshPro()
        refreshConsent()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        Analytics.shared.record(.screen_view, "home")
    }

    private func layout() {
        stack.axis = .vertical
        stack.spacing = 18
        stack.translatesAutoresizingMaskIntoConstraints = false
        scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.alwaysBounceVertical = true
        scroll.addSubview(stack)
        view.addSubview(scroll)
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 4),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor,
                                          constant: -24),
            stack.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor,
                                           constant: Self.margin),
            stack.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor,
                                            constant: -Self.margin)
        ])
    }

    private func buildContent() {
        assert(stack.arrangedSubviews.isEmpty)
        stack.addArrangedSubview(UILabel.make("Everything stays on this phone.",
                                              style: .subheadline, color: Palette.muted))
        consentSlot.axis = .vertical
        proSlot.axis = .vertical
        stack.addArrangedSubview(consentSlot)
        let open = TileButton(
            symbol: "doc.text", title: "Open PDF", subtitle: "From Files", kind: .prominent,
            action: UIAction { [weak self] _ in self?.root?.pickPDF() }
        )
        let scan = TileButton(
            symbol: "doc.viewfinder", title: "Scan", subtitle: "Paper to PDF", kind: .card,
            action: UIAction { [weak self] _ in self?.openTool(path: "scan") }
        )
        stack.addArrangedSubview(Self.row([open, scan], minimumHeight: 120))
        stack.addArrangedSubview(proSlot)
        let heading = UILabel.make("Popular", style: .headline, weight: .semibold)
        heading.accessibilityTraits = .header
        stack.addArrangedSubview(heading)
        stack.setCustomSpacing(10, after: heading)
        let tiles = Self.popular.filter { item in catalog.contains { $0.path == item.path } }
            .map { item in
                TileButton(symbol: item.symbol, title: item.title, kind: .card,
                           action: UIAction { [weak self] _ in self?.openTool(path: item.path) })
            }
        var index = 0
        while index < tiles.count {
            var pair = tiles[index..<min(index + 2, tiles.count)].map { $0 as UIView }
            if pair.count == 1 { pair.append(UIView()) }
            assert(pair.count == 2)
            let row = Self.row(pair, minimumHeight: 44)
            stack.addArrangedSubview(row)
            stack.setCustomSpacing(Self.tileSpacing, after: row)
            index += 2
        }
        var allTools = UIButton.Configuration.plain()
        allTools.title = "See all tools"
        allTools.image = UIImage(systemName: "chevron.right")
        allTools.imagePlacement = .trailing
        allTools.imagePadding = 4
        allTools.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(
            textStyle: .footnote
        )
        allTools.contentInsets = NSDirectionalEdgeInsets(top: 4, leading: 0, bottom: 4,
                                                         trailing: 0)
        allTools.baseForegroundColor = Palette.accent
        let seeAll = UIButton(configuration: allTools)
        seeAll.contentHorizontalAlignment = .leading
        seeAll.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        seeAll.addAction(UIAction { [weak self] _ in
            self?.root?.showTools(focusSearch: false)
        }, for: .touchUpInside)
        stack.setCustomSpacing(18, after: stack.arrangedSubviews.last ?? seeAll)
        stack.addArrangedSubview(seeAll)
    }

    private static func row(_ views: [UIView], minimumHeight: CGFloat) -> UIStackView {
        assert(!views.isEmpty)
        let row = UIStackView(arrangedSubviews: views)
        row.axis = .horizontal
        row.distribution = .fillEqually
        row.alignment = .fill
        row.spacing = tileSpacing
        row.heightAnchor.constraint(greaterThanOrEqualToConstant: minimumHeight).isActive = true
        return row
    }

    // MARK: Pro trial row

    private func refreshPro() {
        for view in proSlot.arrangedSubviews { view.removeFromSuperview() }
        let premium = PremiumAccess.shared
        guard premium.configured, !premium.unlocked else {
            proSlot.isHidden = true
            return
        }
        let days = premium.trialDaysLeft
        let text = days == 0 ? "Pro tools are locked"
            : "Pro trial · \(days == 1 ? "1 day" : "\(days) days") left"
        proSlot.addArrangedSubview(ProRow(text: text, action: UIAction { [weak self] _ in
            self?.presentPremium()
        }))
        proSlot.isHidden = false
    }

    // MARK: Analytics consent card

    private func refreshConsent() {
        let analytics = Analytics.shared
        let needed = analytics.available && !analytics.decided
        if !needed {
            for view in consentSlot.arrangedSubviews { view.removeFromSuperview() }
            consentSlot.isHidden = true
            return
        }
        guard consentSlot.arrangedSubviews.isEmpty else { return }
        consentSlot.addArrangedSubview(ConsentCard { [weak self] allowed in
            self?.decideConsent(allowed)
        })
        consentSlot.isHidden = false
    }

    private func decideConsent(_ allowed: Bool) {
        let analytics = Analytics.shared
        analytics.setEnabled(allowed)
        if allowed { analytics.record(.screen_view, "home") }
        UIView.animate(withDuration: 0.25) {
            self.consentSlot.isHidden = true
            self.consentSlot.alpha = 0
        } completion: { _ in
            for view in self.consentSlot.arrangedSubviews { view.removeFromSuperview() }
            self.consentSlot.alpha = 1
        }
    }

    // MARK: Navigation

    private var root: MainTabController? { tabBarController as? MainTabController }

    private func openTool(path: String) {
        guard let tool = catalog.first(where: { $0.path == path }) else { return }
        root?.open(tool, in: navigationController)
    }

    @objc private func searchTools() { root?.showTools(focusSearch: true) }
}

/// The violet "Pro trial · N days left … See Pro ›" strip.
private final class ProRow: UIControl {
    init(text: String, action: UIAction) {
        super.init(frame: .zero)
        backgroundColor = Palette.proSoft
        layer.cornerRadius = 14
        let label = UILabel.make(text, style: .subheadline, weight: .semibold, color: Palette.pro)
        let more = UILabel.make("See Pro ›", style: .subheadline, weight: .medium,
                                color: Palette.pro)
        more.numberOfLines = 1
        more.setContentHuggingPriority(.required, for: .horizontal)
        more.setContentCompressionResistancePriority(.required, for: .horizontal)
        let content = UIStackView(arrangedSubviews: [label, more])
        content.axis = .horizontal
        content.alignment = .center
        content.spacing = 12
        content.isUserInteractionEnabled = false
        content.translatesAutoresizingMaskIntoConstraints = false
        addSubview(content)
        NSLayoutConstraint.activate([
            content.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 14),
            content.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -14),
            content.topAnchor.constraint(equalTo: topAnchor, constant: 12),
            content.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -12),
            heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
        ])
        isAccessibilityElement = true
        accessibilityTraits = .button
        accessibilityLabel = text
        accessibilityHint = "Shows Local PDF Pro."
        addAction(action, for: .touchUpInside)
    }
    required init?(coder: NSCoder) { return nil }

    override var isHighlighted: Bool {
        didSet { alpha = isHighlighted ? 0.6 : 1 }
    }
}

/// The one-time, non-blocking question about anonymous usage counts.
private final class ConsentCard: UIView {
    init(decide: @escaping (Bool) -> Void) {
        super.init(frame: .zero)
        backgroundColor = Palette.panel
        layer.cornerRadius = 16
        setDynamicBorder(Palette.line)
        let title = UILabel.make("Share anonymous usage counts?", style: .headline,
                                 weight: .semibold)
        let body = UILabel.make(Analytics.disclosure, style: .footnote, color: Palette.muted)
        var allowConfiguration = UIButton.Configuration.filled()
        allowConfiguration.title = "Allow"
        allowConfiguration.baseBackgroundColor = Palette.accent
        allowConfiguration.baseForegroundColor = Palette.onAccent
        allowConfiguration.cornerStyle = .large
        let allow = UIButton(configuration: allowConfiguration)
        allow.addAction(UIAction { _ in decide(true) }, for: .touchUpInside)
        var declineConfiguration = UIButton.Configuration.plain()
        declineConfiguration.title = "No thanks"
        declineConfiguration.baseForegroundColor = Palette.text
        let decline = UIButton(configuration: declineConfiguration)
        decline.addAction(UIAction { _ in decide(false) }, for: .touchUpInside)
        for button in [allow, decline] {
            button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        }
        let buttons = UIStackView(arrangedSubviews: [decline, allow])
        buttons.axis = .horizontal
        buttons.spacing = 8
        buttons.distribution = .fillEqually
        let content = UIStackView(arrangedSubviews: [title, body, buttons])
        content.axis = .vertical
        content.spacing = 8
        content.setCustomSpacing(14, after: body)
        content.translatesAutoresizingMaskIntoConstraints = false
        addSubview(content)
        NSLayoutConstraint.activate([
            content.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 14),
            content.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -14),
            content.topAnchor.constraint(equalTo: topAnchor, constant: 14),
            content.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -14)
        ])
    }
    required init?(coder: NSCoder) { return nil }
}
