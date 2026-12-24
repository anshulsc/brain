import AppKit
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

struct WindowScreenshot {
  let imageBase64: String
  let mimeType: String
  let width: Int
  let height: Int
  let scale: Double
}

enum WindowCapture {
  static func capture(windowID: CGWindowID, bounds: CGRect, maxEdge: Int = 1440, jpeg: Bool = true) -> WindowScreenshot? {
    let cgImage: CGImage?
    if #available(macOS 14.0, *) {
      cgImage = captureWithScreenCaptureKit(windowID: windowID, bounds: bounds)
        ?? captureLegacy(windowID: windowID)
    } else {
      cgImage = captureLegacy(windowID: windowID)
    }
    guard let image = cgImage else { return nil }
    let resized = resizeIfNeeded(image, maxEdge: maxEdge)
    guard let encoded = encode(resized, jpeg: jpeg) else { return nil }
    let scale = bounds.width > 0 ? Double(resized.width) / Double(bounds.width) : 1.0
    return WindowScreenshot(
      imageBase64: encoded.base64EncodedString(),
      mimeType: jpeg ? "image/jpeg" : "image/png",
      width: resized.width,
      height: resized.height,
      scale: scale
    )
  }

  @available(macOS 14.0, *)
  private static func captureWithScreenCaptureKit(windowID: CGWindowID, bounds: CGRect) -> CGImage? {
    final class Box: @unchecked Sendable { var image: CGImage? }
    let box = Box()
    let semaphore = DispatchSemaphore(value: 0)
    Task {
      defer { semaphore.signal() }
      do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        guard let scWindow = content.windows.first(where: { $0.windowID == windowID }) else { return }
        let filter = SCContentFilter(desktopIndependentWindow: scWindow)
        let config = SCStreamConfiguration()
        config.width = max(1, Int(bounds.width > 0 ? bounds.width : scWindow.frame.width))
        config.height = max(1, Int(bounds.height > 0 ? bounds.height : scWindow.frame.height))
        config.showsCursor = false
        box.image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
      } catch {
        box.image = nil
      }
    }
    _ = semaphore.wait(timeout: .now() + 4.0)
    return box.image
  }

  private static func captureLegacy(windowID: CGWindowID) -> CGImage? {
    CGWindowListCreateImage(.null, [.optionIncludingWindow], windowID, [.boundsIgnoreFraming, .bestResolution])
  }

  private static func resizeIfNeeded(_ image: CGImage, maxEdge: Int) -> CGImage {
    let longest = max(image.width, image.height)
    guard longest > maxEdge, maxEdge > 0 else { return image }
    let ratio = Double(maxEdge) / Double(longest)
    let newWidth = max(1, Int((Double(image.width) * ratio).rounded()))
    let newHeight = max(1, Int((Double(image.height) * ratio).rounded()))
    guard let space = image.colorSpace ?? CGColorSpace(name: CGColorSpace.sRGB),
          let ctx = CGContext(
            data: nil, width: newWidth, height: newHeight,
            bitsPerComponent: 8, bytesPerRow: 0, space: space,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
          )
    else { return image }
    ctx.interpolationQuality = .high
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: newWidth, height: newHeight))
    return ctx.makeImage() ?? image
  }

  private static func encode(_ image: CGImage, jpeg: Bool) -> Data? {
    let data = NSMutableData()
    let typeIdentifier = (jpeg ? UTType.jpeg : UTType.png).identifier as CFString
    guard let dest = CGImageDestinationCreateWithData(data, typeIdentifier, 1, nil) else { return nil }
    let options: CFDictionary? = jpeg ? [kCGImageDestinationLossyCompressionQuality: 0.78] as CFDictionary : nil
    CGImageDestinationAddImage(dest, image, options)
    guard CGImageDestinationFinalize(dest) else { return nil }
    return data as Data
  }
}
