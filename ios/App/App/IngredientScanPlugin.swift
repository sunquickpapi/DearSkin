import Foundation
import UIKit
import Vision
import Capacitor

/// Reads the text on a photo of a product's ingredient list, on the phone, with Apple's
/// Vision framework. No network, no third-party service (Part 62).
///
/// JS:  IngredientScan.recognizeText({ image: "<base64 or data URL>" })
///      -> { text: "line\nline...", lineCount: n }
@objc(IngredientScanPlugin)
public class IngredientScanPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "IngredientScanPlugin"
    public let jsName = "IngredientScan"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "recognizeText", returnType: CAPPluginReturnPromise)
    ]

    @objc func recognizeText(_ call: CAPPluginCall) {
        guard var b64 = call.getString("image"), !b64.isEmpty else {
            call.reject("No image was given.")
            return
        }
        if let comma = b64.firstIndex(of: ","), b64.hasPrefix("data:") {
            b64 = String(b64[b64.index(after: comma)...])
        }
        guard let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters),
              let image = UIImage(data: data),
              let cgImage = image.cgImage else {
            call.reject("The photo could not be read.")
            return
        }
        let orientation = CGImagePropertyOrientation(image.imageOrientation)

        DispatchQueue.global(qos: .userInitiated).async {
            let request = VNRecognizeTextRequest { request, error in
                if let error = error {
                    call.reject("Text recognition failed: \(error.localizedDescription)")
                    return
                }
                let observations = (request.results as? [VNRecognizedTextObservation]) ?? []
                // Reading order: top to bottom, then left to right. Vision's boxes have the
                // origin at the bottom-left, so a larger maxY is higher on the page.
                let lines: [(CGRect, String)] = observations.compactMap { obs in
                    guard let best = obs.topCandidates(1).first else { return nil }
                    return (obs.boundingBox, best.string)
                }
                let sorted = lines.sorted { a, b in
                    let rowTolerance = min(a.0.height, b.0.height) * 0.5
                    if abs(a.0.midY - b.0.midY) > rowTolerance { return a.0.midY > b.0.midY }
                    return a.0.minX < b.0.minX
                }
                call.resolve([
                    "text": sorted.map { $0.1 }.joined(separator: "\n"),
                    "lineCount": sorted.count
                ])
            }
            request.recognitionLevel = .accurate
            // INCI names are not dictionary words; "correcting" them makes them worse.
            request.usesLanguageCorrection = false
            request.recognitionLanguages = ["en-US"]

            let handler = VNImageRequestHandler(cgImage: cgImage, orientation: orientation, options: [:])
            do {
                try handler.perform([request])
            } catch {
                call.reject("Text recognition failed: \(error.localizedDescription)")
            }
        }
    }
}

extension CGImagePropertyOrientation {
    init(_ o: UIImage.Orientation) {
        switch o {
        case .up: self = .up
        case .upMirrored: self = .upMirrored
        case .down: self = .down
        case .downMirrored: self = .downMirrored
        case .left: self = .left
        case .leftMirrored: self = .leftMirrored
        case .right: self = .right
        case .rightMirrored: self = .rightMirrored
        @unknown default: self = .up
        }
    }
}
