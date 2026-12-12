import UIKit

final class PageEditor: UIViewController {
    private let page: ScanPage
    private let preview = CropPreview()
    private let edgeNames = ["Left", "Top", "Right", "Bottom"]
    private var sliders = [UISlider]()

    init(page: ScanPage, number: Int) {
        assert(number > 0)
        self.page = page
        super.init(nibName: nil, bundle: nil)
        title = "Page \(number)"
        navigationItem.largeTitleDisplayMode = .never
        assert(ScanPage.validCrop(page.crop))
    }
    required init?(coder: NSCoder) { return nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            image: UIImage(systemName: "rotate.right"),
            style: .plain, target: self, action: #selector(rotate)
        )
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
            slider.maximumValue = ScanPage.maximumTrimFraction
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
        assert(ScanPage.validCrop(page.crop))
        preview.image = page.rendered(preview: true)
        preview.crop = page.crop
        let values = [page.crop.minX, page.crop.minY, 1 - page.crop.maxX, 1 - page.crop.maxY]
        assert(sliders.count == values.count)
        for (slider, value) in zip(sliders, values) { slider.value = Float(value) }
    }

    @objc private func changeCrop(_ slider: UISlider) {
        assert(sliders.indices.contains(slider.tag) && sliders[slider.tag] === slider)
        let opposite = sliders[(slider.tag + sliders.count / 2) % sliders.count]
        slider.value = min(slider.value, ScanPage.maximumTrimFraction - opposite.value)
        let values = sliders.map { CGFloat($0.value) }
        page.crop = CGRect(x: values[0], y: values[1], width: 1 - values[0] - values[2],
                           height: 1 - values[1] - values[3])
        assert(ScanPage.validCrop(page.crop))
        preview.crop = page.crop
    }

    @objc private func selectFilter(_ control: UISegmentedControl) {
        let modes = ScanPage.Mode.allCases
        guard modes.indices.contains(control.selectedSegmentIndex) else { return }
        page.mode = modes[control.selectedSegmentIndex]
        updatePreview()
    }

    @objc private func rotate() {
        assert(ScanPage.validCrop(page.crop))
        page.clockwiseQuarterTurns = (page.clockwiseQuarterTurns + 1) %
            ScanPage.quarterTurnsPerRotation
        let old = page.crop
        page.crop = CGRect(x: 1 - old.maxY, y: old.minX, width: old.height, height: old.width)
        assert(ScanPage.validCrop(page.crop))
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
        let rectPoints = centeredImageRect(sizePoints: image.size, in: bounds)
        let cropPoints = CGRect(
            x: rectPoints.minX + crop.minX * rectPoints.width,
            y: rectPoints.minY + crop.minY * rectPoints.height,
            width: crop.width * rectPoints.width,
            height: crop.height * rectPoints.height
        )
        let path = UIBezierPath(rect: rectPoints)
        path.append(UIBezierPath(rect: cropPoints))
        outline.path = path.cgPath
    }
}
