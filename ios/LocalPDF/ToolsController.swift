import UIKit

/// Every tool, grouped as the catalog groups them. Browsing leaves out hidden search-only aliases;
/// search still finds them.
final class ToolsController: UITableViewController, UISearchResultsUpdating {
    private let search = UISearchController(searchResultsController: nil)
    private var catalog = [Tool]()
    private var sections = [(title: String, tools: [Tool])]()
    private var focusSearchOnAppear = false

    init() { super.init(style: .insetGrouped) }
    required init?(coder: NSCoder) { return nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Tools"
        navigationItem.largeTitleDisplayMode = .always
        tableView.backgroundColor = Palette.background
        tableView.backgroundView = GradientBackdrop()
        search.searchResultsUpdater = self
        search.obscuresBackgroundDuringPresentation = false
        navigationItem.searchController = search
        navigationItem.hidesSearchBarWhenScrolling = false
        definesPresentationContext = true
        do { catalog = try Tool.catalog() }
        catch {
            let footer = UILabel(frame: CGRect(x: 0, y: 0, width: view.bounds.width, height: 64))
            footer.text = error.localizedDescription
            footer.textAlignment = .center
            footer.numberOfLines = 0
            tableView.tableFooterView = footer
        }
        let visibleCount = catalog.filter { !$0.isHidden }.count
        search.searchBar.placeholder = visibleCount > 0 ? "Search \(visibleCount) tools"
            : "Search PDF tools"
        updateSearchResults(for: search)
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        // The Pro badge depends on the unlock state, which can change on the Pro screen.
        tableView.reloadData()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard focusSearchOnAppear else { return }
        focusSearchOnAppear = false
        Task { @MainActor [weak self] in
            _ = self?.search.searchBar.becomeFirstResponder()
        }
    }

    /// Puts the cursor in the search field, now if visible or as soon as the list appears.
    func focusSearch() {
        if viewIfLoaded?.window != nil {
            _ = search.searchBar.becomeFirstResponder()
        } else {
            focusSearchOnAppear = true
        }
    }

    func updateSearchResults(for searchController: UISearchController) {
        let words = (searchController.searchBar.text ?? "").split(whereSeparator: \.isWhitespace)
        if words.isEmpty {
            sections = []
            var groupIndices = [String: Int]()
            for tool in catalog where !tool.isHidden {
                if let index = groupIndices[tool.group] {
                    sections[index].tools.append(tool)
                } else {
                    groupIndices[tool.group] = sections.count
                    sections.append((tool.group, [tool]))
                }
            }
            assert(sections.count == groupIndices.count)
        } else {
            let matches = catalog.filter { tool in
                let text = "\(tool.title) \(tool.description) \(tool.path)"
                return words.allSatisfy { text.localizedCaseInsensitiveContains(String($0)) }
            }
            sections = matches.isEmpty ? [] : [("Search results", matches)]
        }
        if sections.isEmpty && !words.isEmpty {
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
        content.textProperties.color = Palette.text
        content.secondaryText = tool.description
        content.secondaryTextProperties.color = Palette.muted
        cell.contentConfiguration = content
        cell.backgroundConfiguration = .frostedCell()
        let premium = PremiumAccess.shared
        if premium.isPremium(tool.path) && !premium.unlocked {
            let badge = BadgeLabel("Pro")
            badge.isAccessibilityElement = false
            badge.sizeToFit()
            cell.accessoryView = badge
            cell.accessoryType = .none
            cell.accessibilityValue = "Pro"
        } else {
            cell.accessoryView = nil
            cell.accessoryType = .disclosureIndicator
            cell.accessibilityValue = nil
        }
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        let tool = sections[indexPath.section].tools[indexPath.row]
        tableView.deselectRow(at: indexPath, animated: true)
        if search.isActive {
            search.dismiss(animated: true) { [weak self] in self?.open(tool) }
        } else {
            open(tool)
        }
    }

    private func open(_ tool: Tool) {
        guard let root = tabBarController as? MainTabController else {
            assertionFailure("The tool list is outside the main tab bar.")
            return
        }
        root.open(tool, in: navigationController)
    }
}
