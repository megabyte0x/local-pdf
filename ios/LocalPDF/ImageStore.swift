import Foundation
import ImageIO
import Photos
import UniformTypeIdentifiers

final class ImageStore {
    static let capacityBytes = 512 * 1024 * 1024
    private var converted = [UUID: LocalFile]()
    private var convertedBytes = 0

    static func directory(kind: String) -> URL? {
        let manager = FileManager.default
        switch kind {
        case "converted":
            return manager.temporaryDirectory
                .appendingPathComponent("converted-images", isDirectory: true)
        case "saved":
            return manager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
                .appendingPathComponent("saved-images", isDirectory: true)
        default: return nil
        }
    }

    static func file(in root: URL, id: UUID) -> URL? {
        let folder = root.appendingPathComponent(id.uuidString, isDirectory: true)
        let keys: Set<URLResourceKey> = [.isRegularFileKey]
        guard let files = try? FileManager.default.contentsOfDirectory(
            at: folder, includingPropertiesForKeys: Array(keys)
        ) else { return nil }
        return files.first { (try? $0.resourceValues(forKeys: keys).isRegularFile) == true }
    }

    func admit(_ file: LocalFile, sizeBytes: Int) -> String? {
        assert((0...Self.capacityBytes).contains(convertedBytes))
        assert(converted[file.id] == nil)
        guard sizeBytes >= 0, sizeBytes <= Self.capacityBytes - convertedBytes else {
            return nil
        }
        converted[file.id] = file
        convertedBytes += sizeBytes
        assert(convertedBytes <= Self.capacityBytes && converted[file.id] === file)
        return file.id.uuidString
    }

    func clear() {
        converted.removeAll()
        convertedBytes = 0
    }

    func urls(_ ids: [UUID], saved: Bool) -> [URL] {
        if !saved { return ids.compactMap { converted[$0]?.url } }
        guard let root = Self.directory(kind: "saved") else { return [] }
        return ids.compactMap { Self.file(in: root, id: $0) }
    }

    func savedJSON() throws -> String {
        guard let root = Self.directory(kind: "saved") else { return "[]" }
        let folders = (try? FileManager.default.contentsOfDirectory(at: root,
            includingPropertiesForKeys: [.creationDateKey])) ?? []
        let images = folders.sorted {
            let a = try? $0.resourceValues(forKeys: [.creationDateKey]).creationDate
            let b = try? $1.resourceValues(forKeys: [.creationDateKey]).creationDate
            return (a ?? .distantPast) > (b ?? .distantPast)
        }.compactMap { folder -> [String: String]? in
            guard let id = UUID(uuidString: folder.lastPathComponent),
                  let url = Self.file(in: root, id: id) else { return nil }
            return ["id": id.uuidString, "name": url.lastPathComponent]
        }
        return String(decoding: try JSONSerialization.data(withJSONObject: images), as: UTF8.self)
    }

    func saveToPhotos(_ ids: [UUID]) async -> (status: String, saved: Int, failed: Int) {
        let auth = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
        guard auth == .authorized || auth == .limited else { return ("permission", 0, ids.count) }
        guard var root = Self.directory(kind: "saved") else { return ("unavailable", 0, ids.count) }
        let manager = FileManager.default
        do {
            try manager.createDirectory(at: root, withIntermediateDirectories: true)
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try root.setResourceValues(values)
        } catch { return ("unavailable", 0, ids.count) }

        var saved = 0
        var failed = 0
        for id in ids {
            guard let original = converted[id] else {
                failed += 1
                continue
            }
            let folder = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
            let copy = folder.appendingPathComponent(original.url.lastPathComponent)
            do {
                try manager.createDirectory(at: folder, withIntermediateDirectories: false)
                try manager.copyItem(at: original.url, to: copy)
                do { try await addToPhotos(copy) }
                catch {
                    guard copy.pathExtension.lowercased() == "webp" else { throw error }
                    let png = try photosPNG(copy)
                    try await addToPhotos(png.url)
                    withExtendedLifetime(png) {}
                }
                saved += 1
            } catch {
                failed += 1
                try? manager.removeItem(at: folder)
            }
        }
        assert(saved + failed == ids.count)
        return ("done", saved, failed)
    }

    private func addToPhotos(_ url: URL) async throws {
        try await PHPhotoLibrary.shared().performChanges {
            PHAssetCreationRequest.forAsset().addResource(with: .photo, fileURL: url, options: nil)
        }
    }

    private func photosPNG(_ source: URL) throws -> LocalFile {
        let png = try LocalFile(name: source.deletingPathExtension().lastPathComponent + ".png")
        guard let image = CGImageSourceCreateWithURL(source as CFURL, nil),
              let destination = CGImageDestinationCreateWithURL(
                png.url as CFURL, UTType.png.identifier as CFString, 1, nil
              ) else {
            throw AppError("This image could not be prepared for Photos.")
        }
        CGImageDestinationAddImageFromSource(destination, image, 0, nil)
        guard CGImageDestinationFinalize(destination) else {
            throw AppError("Photos could not read this image.")
        }
        return png
    }
}
