import UIKit

final class SettingsController: UITableViewController {
    private enum Row { case appearance, proStatus, restore, analytics, notice, version }
    private struct Section {
        let title: String
        let footer: String?
        let rows: [Row]
    }

    private static let notice = "PDF tools are built on BentoPDF 2.8.12 (AGPL-3.0). " +
        "OCR is powered by Tesseract."
    private var sections = [Section]()
    private var restoring = false

    init() { super.init(style: .insetGrouped) }
    required init?(coder: NSCoder) { return nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Settings"
        navigationItem.largeTitleDisplayMode = .always
        tableView.backgroundColor = Palette.background
        tableView.backgroundView = GradientBackdrop()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        rebuild()
    }

    private func rebuild() {
        var built = [Section(title: "Appearance", footer: "Tool pages follow the same choice.",
                             rows: [.appearance])]
        let premium = PremiumAccess.shared
        built.append(Section(title: "Local PDF Pro", footer: nil,
                             rows: premium.configured ? [.proStatus, .restore] : [.proStatus]))
        if Analytics.shared.available {
            built.append(Section(title: "Privacy",
                                 footer: "Tool names only. Never files or filenames.",
                                 rows: [.analytics]))
        }
        built.append(Section(title: "About", footer: nil, rows: [.notice, .version]))
        sections = built
        assert(sections.allSatisfy { !$0.rows.isEmpty })
        tableView.reloadData()
    }

    override func numberOfSections(in tableView: UITableView) -> Int { sections.count }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        sections[section].rows.count
    }

    override func tableView(
        _ tableView: UITableView, titleForHeaderInSection section: Int
    ) -> String? {
        sections[section].title
    }

    override func tableView(
        _ tableView: UITableView, titleForFooterInSection section: Int
    ) -> String? {
        sections[section].footer
    }

    override func tableView(
        _ tableView: UITableView, cellForRowAt indexPath: IndexPath
    ) -> UITableViewCell {
        let row = sections[indexPath.section].rows[indexPath.row]
        let cell = UITableViewCell(style: .default, reuseIdentifier: nil)
        cell.backgroundConfiguration = .frostedCell()
        cell.selectionStyle = .none
        switch row {
        case .appearance: configureAppearance(cell)
        case .proStatus: configureProStatus(cell)
        case .restore:
            var content = UIListContentConfiguration.cell()
            content.text = restoring ? "Restoring purchase" : "Restore purchase"
            content.textProperties.color = restoring ? Palette.muted : Palette.text
            cell.contentConfiguration = content
            cell.selectionStyle = .default
            cell.accessibilityTraits = .button
        case .analytics: configureAnalytics(cell)
        case .notice:
            var content = UIListContentConfiguration.subtitleCell()
            content.text = "Open-source notice"
            content.secondaryText = Self.notice
            content.secondaryTextProperties.color = Palette.muted
            content.secondaryTextProperties.numberOfLines = 0
            cell.contentConfiguration = content
        case .version:
            var content = UIListContentConfiguration.valueCell()
            content.text = "Version"
            content.secondaryText = Bundle.main.object(
                forInfoDictionaryKey: "CFBundleShortVersionString"
            ) as? String ?? "Unknown"
            cell.contentConfiguration = content
        }
        return cell
    }

    /// Only rows that do something on a tap light up; the frosted background would otherwise
    /// highlight every row, whatever its selection style.
    override func tableView(
        _ tableView: UITableView, shouldHighlightRowAt indexPath: IndexPath
    ) -> Bool {
        switch sections[indexPath.section].rows[indexPath.row] {
        case .proStatus, .restore: return true
        case .appearance, .analytics, .notice, .version: return false
        }
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        switch sections[indexPath.section].rows[indexPath.row] {
        case .proStatus: presentPremium()
        case .restore: restore()
        case .appearance, .analytics, .notice, .version: break
        }
    }

    private func configureAppearance(_ cell: UITableViewCell) {
        let choices = Appearance.allCases
        let control = UISegmentedControl(items: choices.map(\.title))
        control.selectedSegmentIndex = choices.firstIndex(of: Appearance.current) ?? 0
        control.accessibilityLabel = "Appearance"
        control.addAction(UIAction { [weak self, weak control] _ in
            guard let self, let control,
                  choices.indices.contains(control.selectedSegmentIndex) else { return }
            let choice = choices[control.selectedSegmentIndex]
            Appearance.current = choice
            choice.apply(to: self.view.window)
        }, for: .valueChanged)
        control.translatesAutoresizingMaskIntoConstraints = false
        cell.contentView.addSubview(control)
        let margins = cell.contentView.layoutMarginsGuide
        NSLayoutConstraint.activate([
            control.leadingAnchor.constraint(equalTo: margins.leadingAnchor),
            control.trailingAnchor.constraint(equalTo: margins.trailingAnchor),
            control.topAnchor.constraint(equalTo: margins.topAnchor),
            control.bottomAnchor.constraint(equalTo: margins.bottomAnchor),
            control.heightAnchor.constraint(greaterThanOrEqualToConstant: 36)
        ])
    }

    private func configureProStatus(_ cell: UITableViewCell) {
        let premium = PremiumAccess.shared
        var content = UIListContentConfiguration.valueCell()
        if premium.unlocked {
            content.text = "Pro"
            content.secondaryText = "Unlocked"
        } else {
            let days = premium.trialDaysLeft
            content.text = "Trial"
            switch days {
            case 0: content.secondaryText = "Ended"
            case 1: content.secondaryText = "1 day left"
            default: content.secondaryText = "\(days) days left"
            }
        }
        content.secondaryTextProperties.color = Palette.pro
        cell.contentConfiguration = content
        cell.accessoryType = .disclosureIndicator
        cell.selectionStyle = .default
    }

    private func configureAnalytics(_ cell: UITableViewCell) {
        var content = UIListContentConfiguration.cell()
        content.text = "Share anonymous usage counts"
        content.textProperties.numberOfLines = 0
        cell.contentConfiguration = content
        let toggle = UISwitch()
        toggle.onTintColor = Palette.accent
        toggle.isOn = Analytics.shared.enabled
        toggle.accessibilityLabel = content.text
        toggle.addAction(UIAction { [weak toggle] _ in
            if let toggle { Analytics.shared.setEnabled(toggle.isOn) }
        }, for: .valueChanged)
        cell.accessoryView = toggle
    }

    private func restore() {
        guard PremiumAccess.shared.configured, !restoring else { return }
        restoring = true
        tableView.reloadData()
        Task { [weak self] in
            var message: String?
            var failure: Error?
            do {
                let restored = try await PremiumAccess.shared.restore()
                message = restored ? "Your Pro purchase was restored."
                    : "No eligible purchase was found for this Apple Account."
            } catch { failure = error }
            guard let self else { return }
            self.restoring = false
            self.rebuild()
            if let failure { self.report(failure) }
            if let message { self.showNotice(message) }
        }
    }
}
