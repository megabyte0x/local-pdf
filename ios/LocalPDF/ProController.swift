import StoreKit
import UIKit

/// The full-screen Local PDF Pro screen. It only presents what `PremiumAccess` decides: the trial,
/// the product, purchase and restore all go through `PremiumAccess.shared` unchanged.
final class ProController: UIViewController {
    private enum PriceState { case loading, available(Product), unavailable }

    private static let features: [(title: String, detail: String)] = [
        ("Searchable scans", "OCR in 8 languages"),
        ("Auto-redact", "Hide personal details in one go"),
        ("Summaries and slides", "Summarize a PDF, turn it into PowerPoint"),
        ("Audio and handwriting", "Transcribe recordings, type up notes"),
        ("Workflows", "Chain several PDF steps")
    ]
    private static let primaryHeight: CGFloat = 54
    private static let horizontalMargin: CGFloat = 24
    private static let featuresRadius: CGFloat = 24
    private static let featuresInset: CGFloat = 18

    private let scroll = UIScrollView()
    private let content = UIStackView()
    private let actions = UIStackView()
    private let primary = UIButton(configuration: .filled())
    private let status = UILabel.make(nil, style: .footnote, color: Palette.muted)
    private var price = PriceState.loading
    private var busy = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Palette.background
        view.addBackdrop()
        content.axis = .vertical
        content.spacing = 14
        content.alignment = .fill
        actions.axis = .vertical
        actions.spacing = 10
        for stack in [content, actions] { stack.translatesAutoresizingMaskIntoConstraints = false }
        scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.alwaysBounceVertical = false
        scroll.addSubview(content)
        view.addSubview(scroll)
        view.addSubview(actions)
        let safe = view.safeAreaLayoutGuide
        let margin = Self.horizontalMargin
        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: safe.topAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            scroll.bottomAnchor.constraint(equalTo: actions.topAnchor, constant: -12),
            content.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor,
                                         constant: 28),
            content.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
            content.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor,
                                             constant: margin),
            content.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor,
                                              constant: -margin),
            actions.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: margin),
            actions.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -margin),
            actions.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -12)
        ])
        primary.tintColor = Palette.pro
        primary.addAction(UIAction { [weak self] _ in self?.primaryTapped() }, for: .touchUpInside)
        primary.heightAnchor.constraint(greaterThanOrEqualToConstant: Self.primaryHeight)
            .isActive = true
        render()
        if PremiumAccess.shared.configured && !PremiumAccess.shared.unlocked { loadProduct() }
    }

    override func accessibilityPerformEscape() -> Bool {
        close()
        return true
    }

    // MARK: Layout

    private func render() {
        let premium = PremiumAccess.shared
        for stack in [content, actions] {
            for view in stack.arrangedSubviews { view.removeFromSuperview() }
        }
        if premium.unlocked {
            renderUnlocked()
        } else if premium.configured {
            renderOffer(daysLeft: premium.trialDaysLeft)
        } else {
            renderUnavailable()
        }
        assert(!actions.arrangedSubviews.isEmpty)
    }

    private func renderOffer(daysLeft: Int) {
        let badgeText = daysLeft > 0 ? "Trial: \(Self.days(daysLeft)) left" : "Trial ended"
        addBadge(badgeText)
        addHeading("Unlock Local PDF Pro")
        addBody("One payment, yours for good. Still offline, no account, no subscription.")
        addFeatures()
        actions.addArrangedSubview(primary)
        actions.addArrangedSubview(status)
        let restore = plainButton("Restore purchase", color: Palette.pro) { [weak self] in
            self?.restoreTapped()
        }
        let later = plainButton("Not now", color: Palette.muted) { [weak self] in self?.close() }
        let row = UIStackView(arrangedSubviews: [restore, later])
        row.axis = .horizontal
        row.alignment = .center
        row.distribution = .equalSpacing
        actions.addArrangedSubview(row)
        let footnote = UILabel.make("Free tools and your saved files stay free after the trial.",
                                    style: .caption1, color: Palette.muted)
        footnote.textAlignment = .center
        actions.addArrangedSubview(footnote)
        updatePrimary()
    }

    private func renderUnlocked() {
        addBadge("Unlocked")
        addHeading("Pro is unlocked on this device")
        addFeatures()
        actions.addArrangedSubview(filledButton("Done") { [weak self] in self?.close() })
    }

    private func renderUnavailable() {
        addHeading("Local PDF Pro")
        addBody("Your 7-day trial has ended. Purchases are not available in this build. " +
                "You can still open, share, and use free PDF tools.")
        actions.addArrangedSubview(filledButton("Done") { [weak self] in self?.close() })
    }

    private func addBadge(_ text: String) {
        let badge = BadgeLabel(text, style: .footnote)
        let row = UIStackView(arrangedSubviews: [badge, UIView()])
        row.axis = .horizontal
        content.addArrangedSubview(row)
    }

    private func addHeading(_ text: String) {
        let heading = UILabel.make(text, style: .largeTitle, weight: .semibold)
        heading.accessibilityTraits = .header
        content.addArrangedSubview(heading)
    }

    private func addBody(_ text: String) {
        content.addArrangedSubview(UILabel.make(text, style: .body, color: Palette.muted))
    }

    private func addFeatures() {
        let list = UIStackView()
        list.axis = .vertical
        list.spacing = 14
        for feature in Self.features {
            let check = UIImageView(image: UIImage(systemName: "checkmark"))
            check.tintColor = Palette.pro
            check.preferredSymbolConfiguration = UIImage.SymbolConfiguration(
                font: .scaled(.body, weight: .semibold)
            )
            check.setContentHuggingPriority(.required, for: .horizontal)
            let title = UILabel.make(feature.title, style: .body, weight: .semibold)
            let detail = UILabel.make(feature.detail, style: .footnote, color: Palette.muted)
            let labels = UIStackView(arrangedSubviews: [title, detail])
            labels.axis = .vertical
            labels.spacing = 2
            let row = UIStackView(arrangedSubviews: [check, labels])
            row.axis = .horizontal
            row.alignment = .firstBaseline
            row.spacing = 12
            row.isAccessibilityElement = true
            row.accessibilityLabel = "\(feature.title), \(feature.detail)"
            list.addArrangedSubview(row)
        }
        list.translatesAutoresizingMaskIntoConstraints = false
        let card = UIView()
        card.addGlassBackground(cornerRadius: Self.featuresRadius)
        if !Glass.isLiquid { card.setDynamicBorder(Palette.line) }
        card.addSubview(list)
        let inset = Self.featuresInset
        NSLayoutConstraint.activate([
            list.topAnchor.constraint(equalTo: card.topAnchor, constant: inset),
            list.bottomAnchor.constraint(equalTo: card.bottomAnchor, constant: -inset),
            list.leadingAnchor.constraint(equalTo: card.leadingAnchor, constant: inset),
            list.trailingAnchor.constraint(equalTo: card.trailingAnchor, constant: -inset)
        ])
        content.setCustomSpacing(22, after: content.arrangedSubviews.last ?? card)
        content.addArrangedSubview(card)
    }

    private func filledButton(_ title: String, action: @escaping () -> Void) -> UIButton {
        let button = UIButton(configuration: Self.primaryConfiguration(title))
        button.tintColor = Palette.pro
        button.addAction(UIAction { _ in action() }, for: .touchUpInside)
        button.heightAnchor.constraint(greaterThanOrEqualToConstant: Self.primaryHeight)
            .isActive = true
        return button
    }

    private func plainButton(_ title: String, color: UIColor,
                             action: @escaping () -> Void) -> UIButton {
        var configuration = UIButton.Configuration.plain()
        configuration.title = title
        configuration.baseForegroundColor = color
        configuration.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 0, bottom: 0,
                                                              trailing: 0)
        configuration.titleTextAttributesTransformer = Self.font(.subheadline, weight: .medium)
        let button = UIButton(configuration: configuration)
        button.addAction(UIAction { _ in action() }, for: .touchUpInside)
        button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        return button
    }

    /// Violet prominent glass on iOS 26 (a capsule, as system glass buttons are); the violet
    /// filled button with 16pt corners before.
    private static func primaryConfiguration(_ title: String) -> UIButton.Configuration {
        var configuration = UIButton.Configuration.prominentAction(tint: Palette.pro,
                                                                   foreground: Palette.onPro)
        configuration.title = title
        if !Glass.isLiquid {
            configuration.cornerStyle = .fixed
            configuration.background.cornerRadius = 16
        }
        configuration.titleTextAttributesTransformer = font(.headline, weight: .semibold)
        return configuration
    }

    private static func font(_ style: UIFont.TextStyle,
                             weight: UIFont.Weight) -> UIConfigurationTextAttributesTransformer {
        UIConfigurationTextAttributesTransformer { incoming in
            var outgoing = incoming
            outgoing.font = UIFont.scaled(style, weight: weight)
            return outgoing
        }
    }

    private static func days(_ count: Int) -> String {
        assert(count > 0)
        return count == 1 ? "1 day" : "\(count) days"
    }

    // MARK: Purchase

    private func loadProduct() {
        price = .loading
        updatePrimary()
        Task { [weak self] in
            let product = try? await PremiumAccess.shared.product()
            guard let self else { return }
            if let product { self.price = .available(product) } else { self.price = .unavailable }
            self.updatePrimary()
        }
    }

    private func updatePrimary() {
        var configuration = Self.primaryConfiguration("")
        switch price {
        case .loading:
            configuration.title = "Loading price"
            configuration.showsActivityIndicator = true
            status.text = nil
        case .available(let product):
            configuration.title = "Unlock for \(product.displayPrice)"
            configuration.showsActivityIndicator = busy
            status.text = nil
        case .unavailable:
            configuration.title = "Try again"
            status.text = "The price is unavailable. Try again when online."
        }
        status.isHidden = status.text == nil
        primary.configuration = configuration
        primary.isEnabled = !busy && !Self.isLoading(price)
    }

    private static func isLoading(_ state: PriceState) -> Bool {
        if case .loading = state { return true }
        return false
    }

    private func primaryTapped() {
        guard !busy else { return }
        switch price {
        case .loading: return
        case .unavailable: loadProduct()
        case .available(let product): buy(product)
        }
    }

    private func buy(_ product: Product) {
        assert(!busy)
        busy = true
        updatePrimary()
        Task { [weak self] in
            do {
                let result = try await PremiumAccess.shared.purchase(product)
                self?.finish(message: result)
            } catch {
                self?.finish(message: nil)
                self?.report(error)
            }
        }
    }

    private func restoreTapped() {
        guard !busy else { return }
        busy = true
        updatePrimary()
        Task { [weak self] in
            do {
                let restored = try await PremiumAccess.shared.restore()
                self?.finish(message: restored ? "Your Pro purchase was restored."
                    : "No eligible purchase was found for this Apple Account.")
            } catch {
                self?.finish(message: nil)
                self?.report(error)
            }
        }
    }

    /// Ends a purchase or restore: redraws for the new unlock state and shows `message`, if any.
    private func finish(message: String?) {
        busy = false
        if PremiumAccess.shared.unlocked { render() } else { updatePrimary() }
        if let message { showNotice(message) }
    }

    private func close() {
        guard !busy else { return }
        dismiss(animated: true)
    }
}
