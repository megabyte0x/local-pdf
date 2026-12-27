import UIKit

extension UIColor {
    /// A color that follows the resolved light or dark appearance of whatever draws it.
    convenience init(light: UIColor, dark: UIColor) {
        self.init { traits in traits.userInterfaceStyle == .dark ? dark : light }
    }

    fileprivate convenience init(rgb value: UInt32) {
        assert(value <= 0xFFFFFF)
        let channelMax: CGFloat = 255
        self.init(
            red: CGFloat((value >> 16) & 0xFF) / channelMax,
            green: CGFloat((value >> 8) & 0xFF) / channelMax,
            blue: CGFloat(value & 0xFF) / channelMax,
            alpha: 1
        )
    }
}

enum Palette {
    static let background = pair(light: 0xF6F7F5, dark: 0x101614)
    static let panel = pair(light: 0xFFFFFF, dark: 0x1A2220)
    static let line = pair(light: 0xDDE3E0, dark: 0x2C3633)
    static let text = pair(light: 0x14201D, dark: 0xE8EEEC)
    static let muted = pair(light: 0x55625E, dark: 0xA3B0AC)
    static let accent = pair(light: 0x0E6B5C, dark: 0x5FC9B0)
    static let onAccent = pair(light: 0xFFFFFF, dark: 0x0B1F1A)
    static let accentSoft = pair(light: 0xE3F1ED, dark: 0x1E3A33)
    static let pro = pair(light: 0x3B2F99, dark: 0xC2B9FF)
    static let proSoft = pair(light: 0xEEEBFB, dark: 0x2A2550)
    /// Text on a filled `pro` button: white on the deep light-mode violet, near-black on the
    /// pale dark-mode violet, so the label keeps its contrast in both.
    static let onPro = pair(light: 0xFFFFFF, dark: 0x101614)
    /// The soft backdrop gradient behind glass screens: a mint corner, the plain background,
    /// a lavender corner. Muted text stays above 5:1 on every stop in both appearances.
    static let backdropTop = pair(light: 0xDDEFE8, dark: 0x14271F)
    static let backdropBottom = pair(light: 0xE9E6F8, dark: 0x191830)
    /// Grouped list cells over the backdrop: the panel color, frosted to let the backdrop through.
    static let panelGlass = UIColor(
        light: UIColor(rgb: 0xFFFFFF).withAlphaComponent(0.76),
        dark: UIColor(rgb: 0x1E2826).withAlphaComponent(0.7)
    )

    private static func pair(light: UInt32, dark: UInt32) -> UIColor {
        UIColor(light: UIColor(rgb: light), dark: UIColor(rgb: dark))
    }
}

/// Liquid Glass surfaces on iOS 26 and later; a system material blur with the same corners on
/// iOS 17 and 18. Every surface here is decoration: it never takes touches or VoiceOver focus.
enum Glass {
    /// True where the system draws Liquid Glass, so callers can drop borders the glass replaces.
    static var isLiquid: Bool {
        if #available(iOS 26.0, *) { return true }
        return false
    }

    /// A glass surface with continuous corners. `tint` colors the glass on iOS 26; on earlier
    /// releases it is laid over the blur at `fallbackTintAlpha`.
    static func surface(cornerRadius: CGFloat, tint: UIColor? = nil,
                        fallbackMaterial: UIBlurEffect.Style = .systemMaterial,
                        fallbackTintAlpha: CGFloat = 0.7) -> UIVisualEffectView {
        assert(cornerRadius >= 0)
        assert(fallbackTintAlpha >= 0 && fallbackTintAlpha <= 1)
        let view: UIVisualEffectView
        if #available(iOS 26.0, *) {
            let glass = UIGlassEffect()
            glass.tintColor = tint
            view = UIVisualEffectView(effect: glass)
        } else {
            view = UIVisualEffectView(effect: UIBlurEffect(style: fallbackMaterial))
            view.clipsToBounds = true
            if let tint {
                view.contentView.backgroundColor = tint.withAlphaComponent(fallbackTintAlpha)
            }
        }
        view.layer.cornerRadius = cornerRadius
        view.layer.cornerCurve = .continuous
        view.isUserInteractionEnabled = false
        view.isAccessibilityElement = false
        view.translatesAutoresizingMaskIntoConstraints = false
        return view
    }
}

extension UIView {
    /// Puts a glass surface behind every other subview, pinned to the edges, and rounds this
    /// view's own corners to match so its press feedback and focus ring follow the shape.
    @discardableResult
    func addGlassBackground(cornerRadius: CGFloat, tint: UIColor? = nil,
                            fallbackMaterial: UIBlurEffect.Style = .systemMaterial)
        -> UIVisualEffectView {
        let surface = Glass.surface(cornerRadius: cornerRadius, tint: tint,
                                    fallbackMaterial: fallbackMaterial)
        insertSubview(surface, at: 0)
        NSLayoutConstraint.activate([
            surface.topAnchor.constraint(equalTo: topAnchor),
            surface.bottomAnchor.constraint(equalTo: bottomAnchor),
            surface.leadingAnchor.constraint(equalTo: leadingAnchor),
            surface.trailingAnchor.constraint(equalTo: trailingAnchor)
        ])
        layer.cornerRadius = cornerRadius
        layer.cornerCurve = .continuous
        assert(subviews.first === surface)
        return surface
    }

    /// Puts the screen's backdrop gradient behind every other subview, pinned to the edges.
    func addBackdrop() {
        let backdrop = GradientBackdrop()
        backdrop.translatesAutoresizingMaskIntoConstraints = false
        insertSubview(backdrop, at: 0)
        NSLayoutConstraint.activate([
            backdrop.topAnchor.constraint(equalTo: topAnchor),
            backdrop.bottomAnchor.constraint(equalTo: bottomAnchor),
            backdrop.leadingAnchor.constraint(equalTo: leadingAnchor),
            backdrop.trailingAnchor.constraint(equalTo: trailingAnchor)
        ])
    }
}

/// The soft diagonal gradient behind glass screens, so translucent surfaces read as glass.
/// Its colors re-resolve when the appearance changes.
final class GradientBackdrop: UIView {
    override class var layerClass: AnyClass { CAGradientLayer.self }

    init() {
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        guard let gradient = layer as? CAGradientLayer else {
            assertionFailure("The backdrop layer is not a gradient.")
            return
        }
        gradient.startPoint = CGPoint(x: 0, y: 0)
        gradient.endPoint = CGPoint(x: 1, y: 1)
        gradient.locations = [0, 0.45, 1]
        resolveColors()
        _ = registerForTraitChanges([UITraitUserInterfaceStyle.self]) {
            (view: GradientBackdrop, _: UITraitCollection) in
            view.resolveColors()
        }
    }
    required init?(coder: NSCoder) { return nil }

    private func resolveColors() {
        guard let gradient = layer as? CAGradientLayer else { return }
        let colors = [Palette.backdropTop, Palette.background, Palette.backdropBottom]
        gradient.colors = colors.map { $0.resolvedColor(with: traitCollection).cgColor }
        assert(gradient.colors?.count == colors.count)
    }
}

extension UIButton.Configuration {
    /// The main action: prominent Liquid Glass on iOS 26, tinted `tint`; a filled button before.
    static func prominentAction(tint: UIColor = Palette.accent,
                                foreground: UIColor = Palette.onAccent) -> UIButton.Configuration {
        var configuration: UIButton.Configuration
        if #available(iOS 26.0, *) {
            configuration = .prominentGlass()
        } else {
            configuration = .filled()
            configuration.cornerStyle = .large
        }
        configuration.baseBackgroundColor = tint
        configuration.baseForegroundColor = foreground
        return configuration
    }

    /// A secondary action: regular Liquid Glass on iOS 26; a plain button before.
    static func secondaryAction(foreground: UIColor = Palette.text) -> UIButton.Configuration {
        var configuration: UIButton.Configuration
        if #available(iOS 26.0, *) {
            configuration = .glass()
        } else {
            configuration = .plain()
        }
        configuration.baseForegroundColor = foreground
        return configuration
    }
}

extension UIBackgroundConfiguration {
    /// A grouped list cell drawn as a frosted pane over the screen's backdrop. Rows are content,
    /// not controls, so they stay frosted rather than each becoming its own piece of glass.
    static func frostedCell() -> UIBackgroundConfiguration {
        var background = UIBackgroundConfiguration.listGroupedCell()
        background.backgroundColor = Palette.panelGlass
        return background
    }
}

extension UIControl {
    /// Press feedback that keeps glass intact: a slight shrink (none with Reduce Motion) and
    /// dimmed content. The control's own alpha never changes, because a translucent ancestor
    /// breaks a visual effect view.
    func showPress(_ pressed: Bool, content: UIView) {
        let shrink = pressed && !UIAccessibility.isReduceMotionEnabled
        UIView.animate(withDuration: 0.15, delay: 0,
                       options: [.beginFromCurrentState, .allowUserInteraction]) {
            self.transform = shrink ? CGAffineTransform(scaleX: 0.97, y: 0.97) : .identity
            content.alpha = pressed ? 0.6 : 1
        }
    }
}

/// The user's appearance choice, kept in UserDefaults "appearance" as system, light or dark.
enum Appearance: String, CaseIterable {
    case system, light, dark

    private static let defaultsKey = "appearance"

    static var current: Appearance {
        get {
            let stored = UserDefaults.standard.string(forKey: defaultsKey)
            return stored.flatMap { Appearance(rawValue: $0) } ?? .system
        }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: defaultsKey) }
    }

    var title: String {
        switch self {
        case .system: return "System"
        case .light: return "Light"
        case .dark: return "Dark"
        }
    }

    var style: UIUserInterfaceStyle {
        switch self {
        case .system: return .unspecified
        case .light: return .light
        case .dark: return .dark
        }
    }

    func apply(to window: UIWindow?) {
        guard let window else { return }
        window.overrideUserInterfaceStyle = style
        window.tintColor = Palette.accent
        assert(window.overrideUserInterfaceStyle == style)
    }
}

extension UIFont {
    /// A system font of the given weight that scales with Dynamic Type like `style` does.
    static func scaled(_ style: UIFont.TextStyle, weight: UIFont.Weight) -> UIFont {
        let base = UITraitCollection(preferredContentSizeCategory: .large)
        let descriptor = UIFontDescriptor.preferredFontDescriptor(
            withTextStyle: style, compatibleWith: base
        )
        let font = UIFont.systemFont(ofSize: descriptor.pointSize, weight: weight)
        return UIFontMetrics(forTextStyle: style).scaledFont(for: font)
    }
}

extension UIView {
    /// A hairline border whose color is re-resolved whenever light or dark appearance changes.
    func setDynamicBorder(_ color: UIColor, width: CGFloat = 1) {
        assert(width >= 0)
        layer.borderWidth = width
        layer.borderColor = color.resolvedColor(with: traitCollection).cgColor
        _ = registerForTraitChanges([UITraitUserInterfaceStyle.self]) {
            (view: UIView, _: UITraitCollection) in
            view.layer.borderColor = color.resolvedColor(with: view.traitCollection).cgColor
        }
    }
}

extension UILabel {
    static func make(_ text: String?, style: UIFont.TextStyle, weight: UIFont.Weight = .regular,
                     color: UIColor = Palette.text) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = .scaled(style, weight: weight)
        label.adjustsFontForContentSizeCategory = true
        label.textColor = color
        label.numberOfLines = 0
        return label
    }
}

/// A small rounded pill, used for the "Pro" marker and the trial badge.
final class BadgeLabel: UILabel {
    private static let insets = UIEdgeInsets(top: 3, left: 8, bottom: 3, right: 8)
    private static let cornerRadius: CGFloat = 8

    init(_ text: String, foreground: UIColor = Palette.pro, background: UIColor = Palette.proSoft,
         style: UIFont.TextStyle = .caption1) {
        super.init(frame: .zero)
        self.text = text
        textColor = foreground
        backgroundColor = background
        font = .scaled(style, weight: .semibold)
        adjustsFontForContentSizeCategory = true
        textAlignment = .center
        layer.cornerRadius = Self.cornerRadius
        layer.masksToBounds = true
        setContentHuggingPriority(.required, for: .horizontal)
        setContentCompressionResistancePriority(.required, for: .horizontal)
    }
    required init?(coder: NSCoder) { return nil }

    override func drawText(in rect: CGRect) {
        super.drawText(in: rect.inset(by: Self.insets))
    }

    override var intrinsicContentSize: CGSize { padded(super.intrinsicContentSize) }

    override func sizeThatFits(_ size: CGSize) -> CGSize { padded(super.sizeThatFits(size)) }

    private func padded(_ size: CGSize) -> CGSize {
        let insets = Self.insets
        return CGSize(width: size.width + insets.left + insets.right,
                      height: size.height + insets.top + insets.bottom)
    }
}

/// A rounded, tappable card: an icon above a title and an optional subtitle (Home tiles), or an
/// icon beside the title (sheet rows). Its children never take touches, so the whole card is one
/// 44pt-plus target and one VoiceOver button.
final class TileButton: UIControl {
    enum Kind { case prominent, card, row }

    private static let rowIconSide: CGFloat = 36
    private static let minimumSide: CGFloat = 48
    private static let prominentRadius: CGFloat = 26
    private static let cardRadius: CGFloat = 22
    private static let tileInset: CGFloat = 16
    private static let tileSpacing: CGFloat = 14
    private var content = UIView()

    init(symbol: String, title: String, subtitle: String? = nil, kind: Kind,
         tint: UIColor = Palette.accent, iconBackground: UIColor = Palette.accentSoft,
         trailing: UIView? = nil, action: UIAction) {
        super.init(frame: .zero)
        let foreground = kind == .prominent ? Palette.onAccent : Palette.text
        let icon = UIImageView(image: UIImage(systemName: symbol))
        icon.tintColor = kind == .prominent ? Palette.onAccent : tint
        icon.contentMode = .scaleAspectFit
        icon.preferredSymbolConfiguration = UIImage.SymbolConfiguration(
            textStyle: kind == .row ? .body : .title2
        )
        let weight: UIFont.Weight
        switch kind {
        case .prominent: weight = .semibold
        case .card: weight = .medium
        case .row: weight = .regular
        }
        let titleLabel = UILabel.make(title, style: kind == .row ? .body : .headline,
                                      weight: weight, color: foreground)
        let labels = UIStackView(arrangedSubviews: [titleLabel])
        labels.axis = .vertical
        labels.spacing = 2
        if let subtitle {
            let secondary = kind == .prominent ? Palette.onAccent.withAlphaComponent(0.8)
                : Palette.muted
            labels.addArrangedSubview(UILabel.make(subtitle, style: .footnote, color: secondary))
        }
        let content: UIStackView
        if kind == .row {
            let well = UIView()
            well.backgroundColor = iconBackground
            well.layer.cornerRadius = 10
            icon.translatesAutoresizingMaskIntoConstraints = false
            well.addSubview(icon)
            NSLayoutConstraint.activate([
                well.widthAnchor.constraint(equalToConstant: Self.rowIconSide),
                well.heightAnchor.constraint(equalToConstant: Self.rowIconSide),
                icon.centerXAnchor.constraint(equalTo: well.centerXAnchor),
                icon.centerYAnchor.constraint(equalTo: well.centerYAnchor)
            ])
            content = UIStackView(arrangedSubviews: [well, labels])
            if let trailing { content.addArrangedSubview(trailing) }
            content.axis = .horizontal
            content.alignment = .center
            content.spacing = 14
        } else {
            content = UIStackView(arrangedSubviews: [icon, labels])
            content.axis = .vertical
            content.alignment = .leading
            // One spacing and inset for every tile, so tiles side by side line up.
            content.spacing = Self.tileSpacing
            applySurface(prominent: kind == .prominent)
        }
        self.content = content
        content.isUserInteractionEnabled = false
        content.translatesAutoresizingMaskIntoConstraints = false
        addSubview(content)
        let inset: CGFloat = kind == .row ? 6 : Self.tileInset
        // Hug the content, but let a row of equal tiles stretch the shorter one.
        let hug = content.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -inset)
        hug.priority = .defaultHigh
        NSLayoutConstraint.activate([
            hug,
            content.leadingAnchor.constraint(equalTo: leadingAnchor,
                                             constant: kind == .row ? 0 : inset),
            content.trailingAnchor.constraint(equalTo: trailingAnchor,
                                              constant: kind == .row ? 0 : -inset),
            content.topAnchor.constraint(equalTo: topAnchor, constant: inset),
            content.bottomAnchor.constraint(lessThanOrEqualTo: bottomAnchor, constant: -inset),
            heightAnchor.constraint(greaterThanOrEqualToConstant: Self.minimumSide)
        ])
        isAccessibilityElement = true
        accessibilityTraits = .button
        accessibilityLabel = [title, subtitle].compactMap { $0 }.joined(separator: ", ")
        if let badge = trailing as? UILabel { accessibilityValue = badge.text }
        addAction(action, for: .touchUpInside)
    }
    required init?(coder: NSCoder) { return nil }

    /// Liquid Glass on iOS 26: regular glass for a card, accent-tinted glass for the prominent tile.
    /// Before iOS 26: a material blur with a hairline for a card, the solid accent fill for the
    /// prominent tile, as before.
    private func applySurface(prominent: Bool) {
        let radius = prominent ? Self.prominentRadius : Self.cardRadius
        if Glass.isLiquid {
            addGlassBackground(cornerRadius: radius, tint: prominent ? Palette.accent : nil)
            return
        }
        layer.cornerRadius = radius
        layer.cornerCurve = .continuous
        if prominent {
            backgroundColor = Palette.accent
        } else {
            addGlassBackground(cornerRadius: radius)
            setDynamicBorder(Palette.line)
        }
    }

    override var isHighlighted: Bool {
        didSet { showPress(isHighlighted, content: content) }
    }
}
