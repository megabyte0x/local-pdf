import CoreImage
import PhotosUI
import UIKit
import VisionKit

final class ScannerController: UITableViewController, VNDocumentCameraViewControllerDelegate, PHPickerViewControllerDelegate {
    private var pages = [ScanPage]()
    private var importing = false
    private let cropHelp = "Scan with the camera or import photos. Tap a page to crop, rotate, or change its color."
    private lazy var captureButton = UIBarButtonItem(title: "Add pages", image: nil, primaryAction: nil, menu: UIMenu(children: [
        UIAction(title: "Scan with Camera", image: UIImage(systemName: "camera")) { [weak self] _ in self?.scan() },
        UIAction(title: "Import Photos", image: UIImage(systemName: "photo.on.rectangle")) { [weak self] _ in self?.importPhotos() }
    ]))
    private lazy var exportButton = UIBarButtonItem(title: "Export PDF", style: .done, target: self,
                                                     action: #selector(exportPDF))

    init() { super.init(style: .insetGrouped) }
    required init?(coder: NSCoder) { return nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Scan document"
        navigationItem.largeTitleDisplayMode = .never
        navigationItem.rightBarButtonItems = [captureButton, editButtonItem]
        toolbarItems = [UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil), exportButton]
        refresh()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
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
            return report(AppError("Camera scanning requires a supported iPhone or iPad. You can import photos here."))
        }
        let scanner = VNDocumentCameraViewController()
        scanner.delegate = self
        present(scanner, animated: true)
    }

    private func importPhotos() {
        var config = PHPickerConfiguration(photoLibrary: .shared())
        config.filter = .images
        config.selectionLimit = 0
        config.selection = .ordered
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = self
        present(picker, animated: true)
    }

    func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
        controller.dismiss(animated: true) {
            var failed = 0
            for index in 0..<scan.pageCount {
                autoreleasepool {
                    do { self.pages.append(try ScanPage(image: scan.imageOfPage(at: index))) }
                    catch { failed += 1 }
                }
            }
            self.refresh()
            if failed > 0 { self.report(AppError("\(failed) scanned page(s) could not be added.")) }
        }
    }

    func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
        controller.dismiss(animated: true)
    }

    func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) {
        controller.dismiss(animated: true) { self.report(error) }
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard !results.isEmpty else { return }
        importing = true
        refresh()
        Task {
            var failed = 0
            for result in results {
                let image = await withCheckedContinuation { (continuation: CheckedContinuation<UIImage?, Never>) in
                    _ = result.itemProvider.loadObject(ofClass: UIImage.self) { image, _ in
                        continuation.resume(returning: image as? UIImage)
                    }
                }
                do {
                    guard let image else { throw AppError("Could not import this image.") }
                    pages.append(try ScanPage(image: image))
                } catch { failed += 1 }
            }
            importing = false
            refresh()
            if failed > 0 { report(AppError("\(failed) photo(s) could not be imported.")) }
        }
    }

    override func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? { cropHelp }
    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { pages.count }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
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
        navigationController?.pushViewController(PageEditor(page: pages[indexPath.row], number: indexPath.row + 1),
                                                 animated: true)
    }

    override func tableView(_ tableView: UITableView, canMoveRowAt indexPath: IndexPath) -> Bool { !importing }

    override func tableView(_ tableView: UITableView, moveRowAt from: IndexPath, to: IndexPath) {
        let page = pages.remove(at: from.row)
        pages.insert(page, at: to.row)
        tableView.reloadData()
    }

    override func tableView(_ tableView: UITableView, commit style: UITableViewCell.EditingStyle,
                            forRowAt indexPath: IndexPath) {
        if style == .delete {
            pages.remove(at: indexPath.row)
            refresh()
        }
    }

    @objc private func exportPDF() {
        guard !pages.isEmpty else { return }
        do {
            let date = Date().formatted(.iso8601.year().month().day())
            let file = try LocalFile(name: "Scan-\(date).pdf")
            let paper = CGRect(x: 0, y: 0, width: 595, height: 842)
            var unreadablePage = false
            try UIGraphicsPDFRenderer(bounds: paper).writePDF(to: file.url) { context in
                for page in pages {
                    autoreleasepool {
                        guard let image = page.rendered() else { unreadablePage = true; return }
                        context.beginPage()
                        let scale = min(paper.width / image.size.width, paper.height / image.size.height)
                        let width = image.size.width * scale
                        let height = image.size.height * scale
                        image.draw(in: CGRect(x: (paper.width - width) / 2, y: (paper.height - height) / 2,
                                             width: width, height: height))
                    }
                }
            }
            if unreadablePage { throw AppError("A scanned page could not be read.") }
            saveToFiles(file)
        } catch { report(error) }
    }
}

final class ScanPage {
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
    var rotation = 0
    var mode: Mode = .color
    var crop = CGRect(x: 0, y: 0, width: 1, height: 1)

    init(image: UIImage) throws {
        file = try LocalFile(name: "page.jpg")
        let normalized = Self.resized(image, edge: 2600)
        guard let bytes = normalized.jpegData(compressionQuality: 0.88) else {
            throw AppError("The page could not be stored.")
        }
        try bytes.write(to: file.url, options: .atomic)
        thumbnail = Self.resized(normalized, edge: 100)
    }

    private static func resized(_ image: UIImage, edge: CGFloat) -> UIImage {
        let ratio = min(1, edge / max(image.size.width, image.size.height))
        let size = CGSize(width: max(1, image.size.width * ratio), height: max(1, image.size.height * ratio))
        let format = UIGraphicsImageRendererFormat()
        format.opaque = true
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { context in
            UIColor.white.setFill()
            context.fill(CGRect(origin: .zero, size: size))
            image.draw(in: CGRect(origin: .zero, size: size))
        }
    }

    func rendered(preview: Bool = false) -> UIImage? {
        guard let original = UIImage(contentsOfFile: file.url.path),
              let input = CIImage(image: preview ? Self.resized(original, edge: 900) : original) else { return nil }
        let orientations: [CGImagePropertyOrientation] = [.up, .right, .down, .left]
        var image = input.oriented(orientations[rotation])
        if !preview {
            let extent = image.extent
            let region = CGRect(x: extent.minX + extent.width * crop.minX,
                                y: extent.minY + extent.height * (1 - crop.maxY),
                                width: extent.width * crop.width, height: extent.height * crop.height)
            image = image.cropped(to: region.intersection(extent))
        }
        switch mode {
        case .color: break
        case .grayscale: image = image.applyingFilter("CIColorControls", parameters: [kCIInputSaturationKey: 0])
        case .blackWhite: image = image.applyingFilter("CIColorThreshold", parameters: ["inputThreshold": 0.57])
        }
        return context.createCGImage(image, from: image.extent).map { UIImage(cgImage: $0) }
    }
}
