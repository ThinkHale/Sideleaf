import AVFoundation
import XCTest
@testable import Sideleaf

final class MicrophoneTapFormatTests: XCTestCase {
    private func format(_ sampleRate: Double, channels: AVAudioChannelCount = 1) throws -> AVAudioFormat {
        try XCTUnwrap(AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: channels))
    }

    func testMatchingFormatIsUsed() throws {
        let output = try format(48_000)
        XCTAssertEqual(
            MicrophoneTapFormat.usable(hardware: try format(48_000), output: output),
            output
        )
    }

    /// The built-in microphone runs at 48 kHz and a Bluetooth headset at 24 or 16 kHz.
    func testFormatLeftFromAnotherMicrophoneIsRefused() throws {
        XCTAssertNil(
            MicrophoneTapFormat.usable(hardware: try format(24_000), output: try format(48_000))
        )
        XCTAssertNil(
            MicrophoneTapFormat.usable(hardware: try format(48_000), output: try format(16_000))
        )
    }

    func testMissingMicrophoneIsRefused() throws {
        let none = AVAudioFormat()
        XCTAssertNil(MicrophoneTapFormat.usable(hardware: none, output: try format(48_000)))
        XCTAssertNil(MicrophoneTapFormat.usable(hardware: try format(48_000), output: none))
    }
}
