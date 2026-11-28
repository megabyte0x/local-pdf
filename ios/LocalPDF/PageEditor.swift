import UIKit

final class PageEditor: UIViewController {
    private let page: ScanPage
    private let preview = CropPreview()
    private let edgeNames = ["Left", "Top", "Right", "Bottom"]
    private var sliders = [UISlider]()

    init(page: ScanPage, number: Int) {
        self.page = page
        super.init(nibName: nil, bundle: nil)
        title = "Page \(number)"
        navigationItem.largeTitleDisplayMode = .never
    }
    required init?(coder: NSCoder) { return nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        navigationItem.rightBarButtonItem = UIBarButtonItem(image: UIImage(systemName: "rotate.right"),
            style: .plain, target: self, action: #selector(rotate))
        navigationItem.rightBarButtonItem?.accessibilityLabel = "Rotate right"

        let filters = UISegmentedControl(items: ScanPage.Mode.allCases.map(\.title))
        filters.selectedSegmentIndex = ScanPage.Mode.allCases.firstIndex(of: page.mode) ?? 0
        filters.accessibilityLabel = "Page color"
        filters.addTarget(self, action: #selector(selectFilter), for: .valueChanged)

        let stack = UIStackView(arrangedSubviews: [preview, filters])
        stack.axis = .vertical
        stack.spacing = 6
        for (index, name) in edgeNames.enumerated() {
            let slider = UISlider()
            slider.tag = index
            slider.maximumValue = 0.85
            slider.accessibilityLabel = "Trim \(name.lowercased()) edge"
            slider.addTarget(self, action: #selector(changeCrop), for: .valueChanged)
            sliders.append(slider)
            let label = UILabel()
            label.text = name
            label.font = .preferredFont(forTextStyle: .subheadline)
            label.widthAnchor.constraint(equalToConstant: 65).isActive = true
            let row = UIStackView(arrangedSubviews: [label, slider])
            row.spacing = 12
            stack.addArrangedSubview(row)
        }
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -20),
            stack.topAnchor.constraint(equalTo: safe.topAnchor, constant: 4),
            stack.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -8)
        ])
        updatePreview()
    }

    private func updatePreview() {
        preview.image = page.rendered(preview: true)
        preview.crop = page.crop
        let values = [page.crop.minX, page.crop.minY, 1 - page.crop.maxX, 1 - page.crop.maxY]
        for (slider, value) in zip(sliders, values) { slider.value = Float(value) }
    }

    @objc private func changeCrop(_ slider: UISlider) {
        let opposite = sliders[(slider.tag + 2) % 4]
        slider.value = min(slider.value, 0.85 - opposite.value)
        let values = sliders.map { CGFloat($0.value) }
        page.crop = CGRect(x: values[0], y: values[1], width: 1 - values[0] - values[2],
                           height: 1 - values[1] - values[3])
        preview.crop = page.crop
    }

    @objc private func selectFilter(_ control: UISegmentedControl) {
        page.mode = ScanPage.Mode.allCases[control.selectedSegmentIndex]
        updatePreview()
    }

    @objc private func rotate() {
        page.rotation = (page.rotation + 1) % 4
        let old = page.crop
        page.crop = CGRect(x: 1 - old.maxY, y: old.minX, width: old.height, height: old.width)
        updatePreview()
    }
}

private final class CropPreview: UIView {
    let content = UIImageView()
    let outline = CAShapeLayer()
    var image: UIImage? {
        get { content.image }
        set { content.image = newValue; setNeedsLayout() }
    }
    var crop = CGRect.zero { didSet { setNeedsLayout() } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        content.contentMode = .scaleAspectFit
        addSubview(content)
        layer.addSublayer(outline)
        outline.lineWidth = 2
        outline.fillRule = .evenOdd
        outline.fillColor = UIColor.black.withAlphaComponent(0.5).cgColor
        outline.strokeColor = UIColor.systemBlue.cgColor
        accessibilityLabel = "Page crop preview"
        isAccessibilityElement = true
    }
    required init?(coder: NSCoder) { return nil }

    override func layoutSubviews() {
        super.layoutSubviews()
        content.frame = bounds
        guard let image, bounds.width > 0, bounds.height > 0 else { outline.path = nil; return }
        let fitted = min(bounds.width / image.size.width, bounds.height / image.size.height)
        let width = image.size.width * fitted
        let height = image.size.height * fitted
        let rect = CGRect(x: (bounds.width - width) / 2, y: (bounds.height - height) / 2,
                          width: width, height: height)
        let path = UIBezierPath(rect: rect)
        path.append(UIBezierPath(rect: CGRect(x: rect.minX + crop.minX * width, y: rect.minY + crop.minY * height,
                                              width: crop.width * width, height: crop.height * height)))
        outline.path = path.cgPath
    }
}
