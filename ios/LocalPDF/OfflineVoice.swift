import AVFoundation
import Foundation

final class OfflineVoice: NSObject, AVSpeechSynthesizerDelegate {
    private static let textMaxUTF16CodeUnits = 200_000
    private let synthesizer = AVSpeechSynthesizer()
    private var recording: SpeechRecording?
    private var speaking: AVSpeechUtterance?
    private var status: ((String) -> Void)?

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func start(text: String, language: String, export: Bool, status: @escaping (String) -> Void,
               save: @escaping (LocalFile) -> Void) throws {
        let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty, words.utf16.count <= Self.textMaxUTF16CodeUnits else {
            throw AppError("Choose a PDF with up to 200,000 characters of selectable text.")
        }
        let locale = language == "system" ? Locale.current.identifier : language
        let prefix = locale.split(whereSeparator: { $0 == "-" || $0 == "_" }).first?.lowercased()
        let voices = AVSpeechSynthesisVoice.speechVoices().filter { voice in
            let voicePrefix = voice.language.split(separator: "-").first?.lowercased()
            return voice.quality == .default && voicePrefix == prefix
        }
        guard let voice = voices.first(where: { $0.language == locale }) ?? voices.first else {
            throw AppError("No installed offline voice matches that language.")
        }

        stop()
        let output = export ? try SpeechRecording() : nil
        let request = AVSpeechUtterance(string: words)
        request.voice = voice
        self.status = status
        speaking = request
        if let output {
            recording = output
            status("Preparing WAV on this device…")
            synthesizer.write(request) { [weak self] buffer in
                guard let pcm = buffer as? AVAudioPCMBuffer else { return }
                let result = output.consume(pcm)
                if let result {
                    DispatchQueue.main.async {
                        guard let self, self.recording === output else { return }
                        self.recording = nil
                        self.speaking = nil
                        switch result {
                        case .success(let file): status("WAV ready."); save(file)
                        case .failure(let error): status(error.localizedDescription)
                        }
                    }
                }
            }
        } else {
            status("Reading aloud…")
            synthesizer.speak(request)
        }
    }

    func stop() {
        assert(recording == nil || speaking != nil)
        let callback = status
        status = nil
        let active = speaking != nil
        recording = nil
        speaking = nil
        synthesizer.stopSpeaking(at: .immediate)
        assert(recording == nil && speaking == nil)
        if active { callback?("Speech stopped.") }
    }

    func speechSynthesizer(
        _ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance
    ) {
        if recording == nil, utterance === speaking {
            speaking = nil
            status?("Finished reading.")
        }
    }
}

private final class SpeechRecording {
    private let file: LocalFile
    private var output: AVAudioFile?
    private var finished = false
    private let lock = NSLock()

    init() throws { file = try LocalFile(name: "PDF-audio.wav") }

    func consume(_ buffer: AVAudioPCMBuffer) -> Result<LocalFile, Error>? {
        lock.lock()
        defer { lock.unlock() }
        assert(!finished || output == nil)
        guard !finished else { return nil }
        do {
            if buffer.frameLength == 0 {
                finished = true
                guard output != nil else {
                    throw AppError("The offline voice did not produce audio.")
                }
                output = nil
                return .success(file)
            }
            let writer: AVAudioFile
            if let output {
                writer = output
            } else {
                writer = try AVAudioFile(forWriting: file.url, settings: buffer.format.settings,
                                         commonFormat: buffer.format.commonFormat,
                                         interleaved: buffer.format.isInterleaved)
                output = writer
            }
            let firstFrame = writer.framePosition
            try writer.write(from: buffer)
            assert(writer.framePosition - firstFrame == AVAudioFramePosition(buffer.frameLength))
            return nil
        } catch {
            finished = true
            output = nil
            return .failure(error)
        }
    }
}
