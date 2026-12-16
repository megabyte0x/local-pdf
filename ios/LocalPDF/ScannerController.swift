import CoreImage
import PhotosUI
import UIKit
import VisionKit

final class ScannerController: UITableViewController,
    VNDocumentCameraViewControllerDelegate, PHPickerViewControllerDelegate {
    private static let paperBoundsPoints = CGRect(x: 0, y: 0, width: 595, height: 842)
    private static let unlimitedPhotoSelection = 0
    private var pages = [ScanPage]()
    private var importing = false
    private let cropHelp = "Scan with the camera or import photos. " +
        "Tap a page to crop, rotate, or change its color."
    private lazy var captureButton = UIBarButtonItem(
        title: "Add pages", image: nil, primaryAction: nil,
        menu: UIMenu(children: [
            UIAction(title: "Scan with Camera", image: UIImage(systemName: "camera")) {
                [weak self] _ in self?.scan()
            },
            UIAction(title: "Import Photos", image: UIImage(systemName: "photo.on.rectangle")) {
                [weak self] _ in self?.importPhotos()
            }
        ])
    )
    private lazy var exportButton = UIBarButtonItem(
        title: "Export PDF", style: .done, target: self, action: #selector(exportPDF)
    )

    init() { super.init(style: .insetGrouped) }
    required init?(coder: NSCoder) { return nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Scan document"
        navigationItem.largeTitleDisplayMode = .never
        navigationItem.rightBarButtonItems = [captureButton, editButtonItem]
        toolbarItems = [
            UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil),
            exportButton
        ]
        refresh()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        Analytics.shared.record(.screen_view, "scan")
        navigationController?.setToolbarHidden(false, animated: animated)
        tableView.reloadData()
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        navigationController?.setToolbarHidden(true, animated: animated)
    }

    private func refresh() {
        captureButton.isEnabled = !importing
        exportButton.isEnabled = !pages.isEmpty && !importing
        editButtonItem.isEnabled = !pages.isEmpty && !importing
        if pages.isEmpty && isEditing { setEditing(false, animated: false) }
        tableView.reloadData()
    }

    private func scan() {
        guard VNDocumentCameraViewController.isSupported else {
            return report(AppError(
                "Camera scanning requires a supported iPhone or iPad. You can import photos here."
            ))
        }
        let scanner = VNDocumentCameraViewController()
        scanner.delegate = self
        present(scanner, animated: true)
    }

    private func importPhotos() {
        var config = PHPickerConfiguration(photoLibrary: .shared())
        config.filter = .images
        config.selectionLimit = Self.unlimitedPhotoSelection
        config.selection = .ordered
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = self
        present(picker, animated: true)
    }

    func documentCameraViewController(
        _ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan
    ) {
        controller.dismiss(animated: true) {
            let pageCount = scan.pageCount
            let initialCount = self.pages.count
            assert(pageCount >= 0)
            var failed = 0
            for index in 0..<pageCount {
                autoreleasepool {
                    do { self.pages.append(try ScanPage(image: scan.imageOfPage(at: index))) }
                    catch { failed += 1 }
                }
            }
            assert(self.pages.count - initialCount == pageCount - failed)
            self.refresh()
            if failed > 0 { self.report(AppError("\(failed) scanned page(s) could not be added.")) }
        }
    }

    func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
        controller.dismiss(animated: true)
    }

    func documentCameraViewController(
        _ controller: VNDocumentCameraViewController, didFailWithError error: Error
    ) {
        controller.dismiss(animated: true) { self.report(error) }
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard !results.isEmpty else { return }
        assert(!importing)
        importing = true
        refresh()
        Task {
            var failed = 0
            for result in results {
                do {
                    let image = try await photo(from: result.itemProvider)
                    pages.append(try ScanPage(image: image))
                } catch { failed += 1 }
            }
            assert(importing && failed <= results.count)
            importing = false
            refresh()
            if failed > 0 { report(AppError("\(failed) photo(s) could not be imported.")) }
        }
    }

    private func photo(from provider: NSItemProvider) async throws -> UIImage {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadObject(ofClass: UIImage.self) { object, error in
                if let image = object as? UIImage {
                    continuation.resume(returning: image)
                } else {
                    continuation.resume(throwing: error ?? AppError("Could not import this image."))
                }
            }
        }
    }

    override func tableView(
        _ tableView: UITableView, titleForFooterInSection section: Int
    ) -> String? {
        cropHelp
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        pages.count
    }

    override func tableView(
        _ tableView: UITableView, cellForRowAt indexPath: IndexPath
    ) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "page") ??
            UITableViewCell(style: .default, reuseIdentifier: "page")
        let page = pages[indexPath.row]
        var content = UIListContentConfiguration.subtitleCell()
        content.text = "Page \(indexPath.row + 1)"
        content.secondaryText = page.mode.title
        content.image = page.thumbnail
        content.imageProperties.maximumSize = CGSize(width: 50, height: 60)
        cell.contentConfiguration = content
        cell.accessoryType = .disclosureIndicator
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        let editor = PageEditor(page: pages[indexPath.row], number: indexPath.row + 1)
        navigationController?.pushViewController(editor, animated: true)
    }

    override func tableView(_ tableView: UITableView, canMoveRowAt indexPath: IndexPath) -> Bool {
        !importing
    }

    override func tableView(_ tableView: UITableView, moveRowAt from: IndexPath, to: IndexPath) {
        let pageCount = pages.count
        assert(pages.indices.contains(from.row) && pages.indices.contains(to.row))
        let page = pages.remove(at: from.row)
        pages.insert(page, at: to.row)
        assert(pages.count == pageCount && pages[to.row] === page)
        tableView.reloadData()
    }

    override func tableView(_ tableView: UITableView, commit style: UITableViewCell.EditingStyle,
                            forRowAt indexPath: IndexPath) {
        if style == .delete {
            let pageCount = pages.count
            assert(pages.indices.contains(indexPath.row))
            pages.remove(at: indexPath.row)
            assert(pages.count == pageCount - 1)
            refresh()
        }
    }

    @objc private func exportPDF() {
        guard !pages.isEmpty else { return }
        Analytics.shared.record(.tool_start, "scan")
        do {
            let date = Date().formatted(.iso8601.year().month().day())
            let file = try LocalFile(name: "Scan-\(date).pdf")
            let paperPoints = Self.paperBoundsPoints
            var renderedCount = 0
            try UIGraphicsPDFRenderer(bounds: paperPoints).writePDF(to: file.url) { context in
                for page in pages {
                    autoreleasepool {
                        guard let image = page.rendered() else { return }
                        context.beginPage()
                        image.draw(in: centeredImageRect(sizePoints: image.size, in: paperPoints))
                        renderedCount += 1
                    }
                }
            }
            guard renderedCount == pages.count else {
                throw AppError("A scanned page could not be read.")
            }
            saveToFiles(file)
            Analytics.shared.record(.tool_complete, "scan")
        } catch {
            Analytics.shared.record(.tool_fail, "scan")
            report(error)
        }
    }
}

final class ScanPage {
    static let fullCrop = CGRect(x: 0, y: 0, width: 1, height: 1)
    static let maximumTrimFraction: Float = 0.85
    static let quarterTurnsPerRotation = 4
    private static let storedEdgeMaxPixels: CGFloat = 2600
    private static let previewEdgeMaxPixels: CGFloat = 900
    private static let thumbnailEdgeMaxPixels: CGFloat = 100
    private static let orientations: [CGImagePropertyOrientation] = [.up, .right, .down, .left]
    enum Mode: CaseIterable {
        case color, grayscale, blackWhite
        var title: String {
            switch self {
            case .color: return "Color"
            case .grayscale: return "Grayscale"
            case .blackWhite: return "B&W"
            }
        }
    }

    private let file: LocalFile
    private let context = CIContext()
    let thumbnail: UIImage
    var clockwiseQuarterTurns = 0
    var mode: Mode = .color
    var crop = ScanPage.fullCrop

    init(image: UIImage) throws {
        let sizePoints = image.size
        guard sizePoints.width.isFinite, sizePoints.height.isFinite,
              sizePoints.width > 0, sizePoints.height > 0 else {
            throw AppError("The page could not be stored.")
        }
        file = try LocalFile(name: "page.jpg")
        let normalized = Self.resized(image, edgeMaxPixels: Self.storedEdgeMaxPixels)
        guard let bytes = normalized.jpegData(compressionQuality: 0.88) else {
            throw AppError("The page could not be stored.")
        }
        try bytes.write(to: file.url, options: .atomic)
        thumbnail = Self.resized(normalized, edgeMaxPixels: Self.thumbnailEdgeMaxPixels)
    }

    private static func resized(_ image: UIImage, edgeMaxPixels: CGFloat) -> UIImage {
        let sizePoints = image.size
        assert(sizePoints.width > 0 && sizePoints.height > 0 && edgeMaxPixels >= 1)
        let ratio = min(1, edgeMaxPixels / max(sizePoints.width, sizePoints.height))
        let sizePixels = CGSize(
            width: max(1, sizePoints.width * ratio),
            height: max(1, sizePoints.height * ratio)
        )
        let format = UIGraphicsImageRendererFormat()
        format.opaque = true
        format.scale = 1
        let boundsPixels = CGRect(origin: .zero, size: sizePixels)
        let resized = UIGraphicsImageRenderer(size: sizePixels, format: format).image { context in
            UIColor.white.setFill()
            context.fill(boundsPixels)
            image.draw(in: boundsPixels)
        }
        assert(max(resized.size.width, resized.size.height) <= edgeMaxPixels)
        return resized
    }

    func rendered(preview: Bool = false) -> UIImage? {
        assert(Self.orientations.indices.contains(clockwiseQuarterTurns))
        assert(Self.validCrop(crop))
        guard let original = UIImage(contentsOfFile: file.url.path) else { return nil }
        let source = preview ? Self.resized(original, edgeMaxPixels: Self.previewEdgeMaxPixels)
            : original
        guard let input = CIImage(image: source) else { return nil }
        var image = input.oriented(Self.orientations[clockwiseQuarterTurns])
        if !preview {
            let extentPixels = image.extent
            let regionPixels = CGRect(
                x: extentPixels.minX + extentPixels.width * crop.minX,
                y: extentPixels.minY + extentPixels.height * (1 - crop.maxY),
                width: extentPixels.width * crop.width,
                height: extentPixels.height * crop.height
            )
            let clippedPixels = regionPixels.intersection(extentPixels)
            guard !clippedPixels.isEmpty else { return nil }
            assert(extentPixels.contains(clippedPixels))
            image = image.cropped(to: clippedPixels)
        }
        switch mode {
        case .color: break
        case .grayscale:
            image = image.applyingFilter("CIColorControls", parameters: [kCIInputSaturationKey: 0])
        case .blackWhite:
            image = image.applyingFilter("CIColorThreshold", parameters: ["inputThreshold": 0.57])
        }
        return context.createCGImage(image, from: image.extent).map { UIImage(cgImage: $0) }
    }

    static func validCrop(_ crop: CGRect) -> Bool {
        let roundingTolerance = 8 * CGFloat.ulpOfOne
        return crop.width > 0 && crop.height > 0 &&
            crop.minX >= -roundingTolerance && crop.minY >= -roundingTolerance &&
            crop.maxX <= 1 + roundingTolerance && crop.maxY <= 1 + roundingTolerance
    }
}

func centeredImageRect(sizePoints: CGSize, in boundsPoints: CGRect) -> CGRect {
    assert(sizePoints.width > 0 && sizePoints.height > 0 && !boundsPoints.isEmpty)
    let scale = min(
        boundsPoints.width / sizePoints.width, boundsPoints.height / sizePoints.height
    )
    let widthPoints = sizePoints.width * scale
    let heightPoints = sizePoints.height * scale
    let rectPoints = CGRect(
        x: boundsPoints.midX - widthPoints / 2,
        y: boundsPoints.midY - heightPoints / 2,
        width: widthPoints,
        height: heightPoints
    )
    assert(rectPoints.width > 0 && rectPoints.height > 0)
    return rectPoints
}
