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

    private static func pair(light: UInt32, dark: UInt32) -> UIColor {
        UIColor(light: UIColor(rgb: light), dark: UIColor(rgb: dark))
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

    private static let pressedAlpha: CGFloat = 0.6
    private static let rowIconSide: CGFloat = 36
    private static let minimumSide: CGFloat = 48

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
            content.spacing = kind == .prominent ? 22 : 10
            layer.cornerRadius = kind == .prominent ? 20 : 16
            backgroundColor = kind == .prominent ? Palette.accent : Palette.panel
            if kind == .card { setDynamicBorder(Palette.line) }
        }
        content.isUserInteractionEnabled = false
        content.translatesAutoresizingMaskIntoConstraints = false
        addSubview(content)
        let inset: CGFloat = kind == .row ? 6 : (kind == .prominent ? 18 : 14)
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

    override var isHighlighted: Bool {
        didSet { alpha = isHighlighted ? Self.pressedAlpha : 1 }
    }
}
