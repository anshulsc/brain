import ApplicationServices
import Cocoa
import CoreGraphics
import Darwin
import Foundation
import PDFKit

func fail(_ message: String) -> Never {
  FileHandle.standardError.write(Data((message + "\n").utf8))
  exit(1)
}

func number(_ value: String) -> Double {
  guard let parsed = Double(value), parsed.isFinite else { fail("Bad coordinate: \(value)") }
  return parsed
}

func postGlobal(_ event: CGEvent?) {
  guard let event else { fail("Could not create a native input event") }
  event.post(tap: .cghidEventTap)
  usleep(30_000)
}

func accessibilityTrusted(prompt: Bool) -> Bool {
  let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt] as CFDictionary
  return AXIsProcessTrustedWithOptions(options)
}

private let keyCodes: [String: CGKeyCode] = [
  "enter": 36, "return": 36, "tab": 48, "escape": 53, "delete": 51, "backspace": 51,
  "space": 49, "left": 123, "right": 124, "down": 125, "up": 126,
]

private let shortcutMap: [String: (key: CGKeyCode, modifiers: [(keyCode: CGKeyCode, flag: CGEventFlags)])] = [
  "copy": (8, [(55, .maskCommand)]),
  "paste": (9, [(55, .maskCommand)]),
  "cut": (7, [(55, .maskCommand)]),
  "select_all": (0, [(55, .maskCommand)]),
  "undo": (6, [(55, .maskCommand)]),
  "redo": (6, [(55, .maskCommand), (56, .maskShift)]),
  "save": (1, [(55, .maskCommand)]),
  "close": (13, [(55, .maskCommand)]),
  "new_tab": (17, [(55, .maskCommand)]),
  "find": (3, [(55, .maskCommand)]),
  "next_tab": (48, [(59, .maskControl)]),
  "previous_tab": (48, [(59, .maskControl), (56, .maskShift)]),
  "back": (33, [(55, .maskCommand)]),
  "forward": (30, [(55, .maskCommand)]),
  "refresh": (15, [(55, .maskCommand)]),
]

// MARK: - Daemon RPC Engine (shared by --agent-stdio and --agent Unix socket)

private final class HelperRpcSession {
  private let engine = AXSnapshotEngine()

  func handle(method: String, params: [String: Any]) -> (ok: Bool, result: Any?, errorCode: String?, errorMessage: String?) {
    switch method {
    case "status":
      return (true, ["accessibility": accessibilityTrusted(prompt: false)], nil, nil)
    case "capabilities":
      return (true, [
        "accessibility": accessibilityTrusted(prompt: false),
        "backgroundInput": BackgroundInputTransport.isAvailable,
        "missingSymbols": BackgroundInputTransport.missingSymbols,
      ], nil, nil)
    case "frontmost":
      let app = NSWorkspace.shared.frontmostApplication
      return (true, ["name": app?.localizedName ?? "Unknown", "bundleId": app?.bundleIdentifier ?? "", "pid": Int(app?.processIdentifier ?? 0)], nil, nil)
    case "listApps":
      return (true, ["apps": engine.listApps()], nil, nil)
    case "launchApp":
      guard let bundleId = params["bundleId"] as? String, !bundleId.isEmpty else {
        return (false, nil, "invalid_argument", "launchApp requires bundleId")
      }
      let activate = (params["activate"] as? Bool) ?? false
      let wasRunning = !NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).isEmpty
      if wasRunning && !activate {
        return (true, ["delivery": "background", "alreadyRunning": true], nil, nil)
      }
      guard let appUrl = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else {
        return (false, nil, "app_not_found", "Application not found for bundleId \(bundleId)")
      }
      let config = NSWorkspace.OpenConfiguration()
      config.activates = activate
      let sem = DispatchSemaphore(value: 0)
      var openError: Error?
      NSWorkspace.shared.openApplication(at: appUrl, configuration: config) { _, err in
        openError = err
        sem.signal()
      }
      _ = sem.wait(timeout: .now() + 8.0)
      if let openError {
        return (false, nil, "launch_failed", openError.localizedDescription)
      }
      return (true, ["delivery": activate ? "foreground" : "background", "alreadyRunning": wasRunning], nil, nil)
    case "listWindows":
      guard let app = engine.resolveApp(params["app"] as? String) else {
        return (false, nil, "app_not_found", "App not found")
      }
      let windows = engine.listWindows(for: app).map { w -> [String: Any] in
        [
          "index": w.index,
          "id": w.windowID.map { Int($0) } as Any,
          "title": w.title,
          "isMinimized": w.isMinimized,
          "bounds": ["x": w.frame.minX, "y": w.frame.minY, "width": w.frame.width, "height": w.frame.height],
        ]
      }
      return (true, ["app": ["pid": Int(app.pid), "name": app.name, "bundleId": app.bundleId], "windows": windows], nil, nil)
    case "getAppState":
      guard let app = engine.resolveApp(params["app"] as? String) else {
        return (false, nil, "app_not_found", "App not found")
      }
      let wid = (params["windowId"] as? Int).map { CGWindowID($0) }
      let widx = params["windowIndex"] as? Int
      guard let window = engine.resolveWindow(for: app, windowId: wid, windowIndex: widx) else {
        return (false, nil, "window_not_found", "No window found for \(app.name)")
      }
      let snap = engine.snapshot(
        app: app, window: window,
        query: params["query"] as? String,
        rootIndex: params["elementIndex"] as? Int,
        maxNodes: (params["maxNodes"] as? Int) ?? 500,
        maxDepth: (params["maxDepth"] as? Int) ?? 14
      )
      let includeShot = (params["includeScreenshot"] as? Bool) ?? false
      return (true, ["snapshot": serializeSnapshot(snap, includeScreenshot: includeShot)], nil, nil)
    case "wait":
      let appSel = params["app"] as? String
      let matchText = (params["text"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      let matchEnabled = (params["enabled"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      let matchWindowTitle = (params["windowTitle"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      let timeoutMs = max(200, min((params["timeoutMs"] as? Int) ?? 10_000, 30_000))
      let deadline = Date().addingTimeInterval(Double(timeoutMs) / 1000.0)
      while Date() < deadline {
        if let app = engine.resolveApp(appSel) {
          if let titleNeedle = matchWindowTitle, !titleNeedle.isEmpty {
            let wins = engine.listWindows(for: app)
            if let hit = wins.first(where: { $0.title.localizedCaseInsensitiveContains(titleNeedle) }) {
              let snap = engine.snapshot(app: app, window: hit)
              return (true, ["matched": true, "snapshot": serializeSnapshot(snap, includeScreenshot: false)], nil, nil)
            }
          } else if let window = engine.resolveWindow(
            for: app,
            windowId: (params["windowId"] as? Int).map { CGWindowID($0) },
            windowIndex: params["windowIndex"] as? Int
          ) {
            let snap = engine.snapshot(app: app, window: window, query: matchText ?? matchEnabled)
            if let t = matchText, !t.isEmpty, snap.treeText.localizedCaseInsensitiveContains(t) && !snap.treeText.contains("(No elements matched query)") {
              return (true, ["matched": true, "snapshot": serializeSnapshot(snap, includeScreenshot: false)], nil, nil)
            }
            if let e = matchEnabled, !e.isEmpty,
               snap.treeText.localizedCaseInsensitiveContains(e),
               !snap.treeText.contains("(No elements matched query)"),
               !snap.treeText.lowercased().contains("(disabled)") {
              return (true, ["matched": true, "snapshot": serializeSnapshot(snap, includeScreenshot: false)], nil, nil)
            }
          }
        }
        usleep(200_000)
      }
      return (false, nil, "wait_timeout", "Condition did not hold within \(timeoutMs)ms")
    case "click":
      guard let app = engine.resolveApp(params["app"] as? String) else {
        return (false, nil, "app_not_found", "App not found")
      }
      guard let window = engine.resolveWindow(
        for: app,
        windowId: (params["windowId"] as? Int).map { CGWindowID($0) },
        windowIndex: params["windowIndex"] as? Int
      ) else {
        return (false, nil, "window_not_found", "No window found")
      }
      let button = MouseButtonKind(rawValue: (params["mouseButton"] as? String) ?? "left") ?? .left
      let clickCount = max(1, min((params["clickCount"] as? Int) ?? 1, 3))
      let restoreWindow = (params["restoreWindow"] as? Bool) ?? false
      let localPt: CGPoint?
      if let x = params["x"] as? Double, let y = params["y"] as? Double {
        localPt = CGPoint(x: x, y: y)
      } else {
        localPt = nil
      }
      let res = engine.performClick(
        app: app, window: window,
        index: params["elementIndex"] as? Int,
        windowLocalPoint: localPt,
        button: button, clickCount: clickCount, modifiers: [], restoreWindow: restoreWindow
      )
      guard res.ok else { return (false, nil, res.errorCode ?? "action_failed", res.detail) }
      usleep(250_000)
      let after = engine.snapshot(app: app, window: window)
      return (true, [
        "delivery": res.delivery,
        "verification": res.verification,
        "detail": res.detail,
        "snapshot": serializeSnapshot(after, includeScreenshot: (params["includeScreenshot"] as? Bool) ?? false),
      ], nil, nil)
    case "setValue":
      guard let app = engine.resolveApp(params["app"] as? String),
            let window = engine.resolveWindow(
              for: app,
              windowId: (params["windowId"] as? Int).map { CGWindowID($0) },
              windowIndex: params["windowIndex"] as? Int
            ),
            let index = params["elementIndex"] as? Int,
            let value = params["value"] as? String
      else { return (false, nil, "invalid_argument", "setValue requires app, elementIndex, and value") }
      let res = engine.performSetValue(app: app, window: window, index: index, value: value)
      guard res.ok else { return (false, nil, res.errorCode ?? "action_failed", res.detail) }
      let after = engine.snapshot(app: app, window: window)
      return (true, [
        "delivery": res.delivery, "verification": res.verification, "detail": res.detail,
        "snapshot": serializeSnapshot(after, includeScreenshot: false),
      ], nil, nil)
    case "typeText":
      guard let app = engine.resolveApp(params["app"] as? String),
            let window = engine.resolveWindow(
              for: app,
              windowId: (params["windowId"] as? Int).map { CGWindowID($0) },
              windowIndex: params["windowIndex"] as? Int
            ),
            let text = params["text"] as? String
      else { return (false, nil, "invalid_argument", "typeText requires app and text") }
      if let index = params["elementIndex"] as? Int {
        let res = engine.performTypeTextElement(app: app, window: window, index: index, text: text)
        guard res.ok else { return (false, nil, res.errorCode ?? "action_failed", res.detail) }
        let after = engine.snapshot(app: app, window: window)
        return (true, [
          "delivery": res.delivery, "verification": res.verification, "detail": res.detail,
          "snapshot": serializeSnapshot(after, includeScreenshot: false),
        ], nil, nil)
      }
      guard let wid = window.windowID, !window.isMinimized else {
        return (false, nil, "background_unavailable", "Background typing without elementIndex needs visible windowID")
      }
      let target = BackgroundInputTransport.Target(pid: app.pid, windowID: wid, windowFrame: window.frame)
      do {
        let events = try BackgroundInputTransport.textEvents(text)
        try BackgroundInputTransport.sendKeys(events, to: target)
        usleep(120_000)
        let after = engine.snapshot(app: app, window: window)
        return (true, [
          "delivery": "background", "verification": "synthetic", "detail": "Background key events posted.",
          "snapshot": serializeSnapshot(after, includeScreenshot: false),
        ], nil, nil)
      } catch {
        return (false, nil, "background_unavailable", "\(error)")
      }
    case "pressKey":
      guard let app = engine.resolveApp(params["app"] as? String),
            let window = engine.resolveWindow(
              for: app,
              windowId: (params["windowId"] as? Int).map { CGWindowID($0) },
              windowIndex: params["windowIndex"] as? Int
            ),
            let keyName = (params["key"] as? String)?.lowercased(),
            let code = keyCodes[keyName],
            let wid = window.windowID
      else { return (false, nil, "invalid_argument", "pressKey requires valid app, window, and supported key") }
      let target = BackgroundInputTransport.Target(pid: app.pid, windowID: wid, windowFrame: window.frame)
      do {
        let events = try BackgroundInputTransport.chordEvents(keyCode: code, modifiers: [])
        try BackgroundInputTransport.sendKeys(events, to: target)
        usleep(120_000)
        let after = engine.snapshot(app: app, window: window)
        return (true, [
          "delivery": "background", "verification": "synthetic", "detail": "Key \(keyName) sent in background.",
          "snapshot": serializeSnapshot(after, includeScreenshot: false),
        ], nil, nil)
      } catch {
        return (false, nil, "background_unavailable", "\(error)")
      }
    case "hotkey":
      guard let app = engine.resolveApp(params["app"] as? String),
            let window = engine.resolveWindow(
              for: app,
              windowId: (params["windowId"] as? Int).map { CGWindowID($0) },
              windowIndex: params["windowIndex"] as? Int
            ),
            let shortcutName = params["shortcut"] as? String,
            let spec = shortcutMap[shortcutName],
            let wid = window.windowID
      else { return (false, nil, "invalid_argument", "hotkey requires valid app, window, and supported shortcut") }
      let target = BackgroundInputTransport.Target(pid: app.pid, windowID: wid, windowFrame: window.frame)
      do {
        let events = try BackgroundInputTransport.chordEvents(keyCode: spec.key, modifiers: spec.modifiers)
        try BackgroundInputTransport.sendKeys(events, to: target)
        usleep(120_000)
        let after = engine.snapshot(app: app, window: window)
        return (true, [
          "delivery": "background", "verification": "synthetic", "detail": "Shortcut \(shortcutName) sent in background.",
          "snapshot": serializeSnapshot(after, includeScreenshot: false),
        ], nil, nil)
      } catch {
        return (false, nil, "background_unavailable", "\(error)")
      }
    case "scroll":
      guard let app = engine.resolveApp(params["app"] as? String),
            let window = engine.resolveWindow(
              for: app,
              windowId: (params["windowId"] as? Int).map { CGWindowID($0) },
              windowIndex: params["windowIndex"] as? Int
            ),
            let wid = window.windowID
      else { return (false, nil, "invalid_argument", "scroll requires valid app and visible window") }
      let dx = Int32(-((params["dx"] as? Double) ?? 0).rounded())
      let dy = Int32(-((params["dy"] as? Double) ?? 0).rounded())
      let localX = (params["x"] as? Double) ?? (window.frame.width / 2)
      let localY = (params["y"] as? Double) ?? (window.frame.height / 2)
      let point = CGPoint(x: window.frame.minX + localX, y: window.frame.minY + localY)
      let target = BackgroundInputTransport.Target(pid: app.pid, windowID: wid, windowFrame: window.frame)
      do {
        try BackgroundInputTransport.scroll(target, at: point, wheel1: dy, wheel2: dx)
        usleep(150_000)
        let after = engine.snapshot(app: app, window: window)
        return (true, [
          "delivery": "background", "verification": "synthetic", "detail": "Scrolled window in background.",
          "snapshot": serializeSnapshot(after, includeScreenshot: false),
        ], nil, nil)
      } catch {
        return (false, nil, "background_unavailable", "\(error)")
      }
    case "performSecondaryAction":
      guard let app = engine.resolveApp(params["app"] as? String),
            let window = engine.resolveWindow(
              for: app,
              windowId: (params["windowId"] as? Int).map { CGWindowID($0) },
              windowIndex: params["windowIndex"] as? Int
            ),
            let index = params["elementIndex"] as? Int,
            let action = params["action"] as? String
      else { return (false, nil, "invalid_argument", "performSecondaryAction requires app, elementIndex, action") }
      let res = engine.performSecondaryAction(app: app, window: window, index: index, action: action)
      guard res.ok else { return (false, nil, res.errorCode ?? "action_failed", res.detail) }
      let after = engine.snapshot(app: app, window: window)
      return (true, [
        "delivery": res.delivery, "verification": res.verification, "detail": res.detail,
        "snapshot": serializeSnapshot(after, includeScreenshot: false),
      ], nil, nil)
    default:
      return (false, nil, "invalid_argument", "Unknown method: \(method)")
    }
  }

  private func serializeSnapshot(_ snap: SnapshotOutput, includeScreenshot: Bool) -> [String: Any] {
    var payload: [String: Any] = [
      "snapshotId": snap.snapshotId,
      "app": [
        "pid": Int(snap.app.pid),
        "name": snap.app.name,
        "bundleId": snap.app.bundleId,
        "isActive": snap.app.isActive,
      ],
      "window": [
        "index": snap.window.index,
        "id": snap.window.windowID.map { Int($0) } as Any,
        "title": snap.window.title,
        "isMinimized": snap.window.isMinimized,
        "bounds": [
          "x": snap.window.frame.minX,
          "y": snap.window.frame.minY,
          "width": snap.window.frame.width,
          "height": snap.window.frame.height,
        ],
      ],
      "treeText": snap.treeText,
      "elementCount": snap.elementCount,
      "truncated": snap.truncated,
    ]
    if let focused = snap.focusedIndex { payload["focusedIndex"] = focused }
    if includeScreenshot, let wid = snap.window.windowID, !snap.window.isMinimized,
       let shot = WindowCapture.capture(windowID: wid, bounds: snap.window.frame) {
      payload["screenshot"] = [
        "imageBase64": shot.imageBase64,
        "mimeType": shot.mimeType,
        "width": shot.width,
        "height": shot.height,
        "scale": shot.scale,
      ]
    }
    return payload
  }
}

private func writeJsonLine(_ fd: Int32, _ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
  var payload = data
  payload.append(0x0A)
  payload.withUnsafeBytes { raw in
    guard let base = raw.baseAddress else { return }
    var written = 0
    while written < payload.count {
      let n = Darwin.write(fd, base.advanced(by: written), payload.count - written)
      if n <= 0 { break }
      written += n
    }
  }
}

private func runRpcLoop(readFd: Int32, writeFd: Int32, requiredToken: String?) {
  let session = HelperRpcSession()
  var authenticated = requiredToken == nil
  var buffer = Data()
  var readBuf = [UInt8](repeating: 0, count: 16_384)
  var keepRunning = true

  while keepRunning {
    let count = Darwin.read(readFd, &readBuf, readBuf.count)
    if count <= 0 { break }
    buffer.append(contentsOf: readBuf[0..<count])
    while let newlineIdx = buffer.firstIndex(of: 0x0A) {
      let lineData = buffer.subdata(in: 0..<newlineIdx)
      buffer.removeSubrange(0...newlineIdx)
      if lineData.isEmpty { continue }
      guard let json = try? JSONSerialization.jsonObject(with: lineData) as? [String: Any],
            let id = json["id"] as? String,
            let method = json["method"] as? String
      else {
        writeJsonLine(writeFd, ["id": "", "ok": false, "error": ["code": "invalid_argument", "message": "Malformed JSON-RPC frame"]])
        continue
      }
      let params = (json["params"] as? [String: Any]) ?? [:]
      if !authenticated {
        if method == "handshake", let token = params["token"] as? String, token == requiredToken {
          authenticated = true
          writeJsonLine(writeFd, ["id": id, "ok": true, "result": ["protocolVersion": 1, "backgroundInput": BackgroundInputTransport.isAvailable]])
          continue
        }
        writeJsonLine(writeFd, ["id": id, "ok": false, "error": ["code": "unauthorized", "message": "Invalid handshake token"]])
        keepRunning = false
        break
      }
      if method == "handshake" {
        writeJsonLine(writeFd, ["id": id, "ok": true, "result": ["protocolVersion": 1, "backgroundInput": BackgroundInputTransport.isAvailable]])
        continue
      }
      if method == "shutdown" {
        writeJsonLine(writeFd, ["id": id, "ok": true, "result": ["closing": true]])
        keepRunning = false
        break
      }
      let outcome = session.handle(method: method, params: params)
      if outcome.ok {
        writeJsonLine(writeFd, ["id": id, "ok": true, "result": outcome.result ?? [:]])
      } else {
        writeJsonLine(writeFd, ["id": id, "ok": false, "error": ["code": outcome.errorCode ?? "error", "message": outcome.errorMessage ?? "Unknown error"]])
      }
    }
  }
}

private func runStdioDaemon() -> Never {
  signal(SIGPIPE, SIG_IGN)
  runRpcLoop(readFd: STDIN_FILENO, writeFd: STDOUT_FILENO, requiredToken: nil)
  exit(0)
}

private func runAgentDaemon(socketPath: String, tokenPath: String) -> Never {
  signal(SIGPIPE, SIG_IGN)
  guard let expectedToken = try? String(contentsOfFile: tokenPath, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
        !expectedToken.isEmpty
  else {
    fail("Could not read daemon token file")
  }
  _ = unlink(tokenPath)
  _ = unlink(socketPath)

  let serverFd = socket(AF_UNIX, SOCK_STREAM, 0)
  guard serverFd >= 0 else { fail("socket() failed") }

  var addr = sockaddr_un()
  addr.sun_family = sa_family_t(AF_UNIX)
  let pathBytes = Array(socketPath.utf8CString)
  guard pathBytes.count <= MemoryLayout.size(ofValue: addr.sun_path) else {
    close(serverFd)
    fail("Unix socket path too long")
  }
  withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
    ptr.withMemoryRebound(to: CChar.self, capacity: pathBytes.count) { dest in
      for i in 0..<pathBytes.count { dest[i] = pathBytes[i] }
    }
  }
  let addrLen = socklen_t(MemoryLayout<sockaddr_un>.size)
  let bindResult = withUnsafePointer(to: &addr) { ptr in
    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
      Darwin.bind(serverFd, sockPtr, addrLen)
    }
  }
  guard bindResult == 0 else {
    close(serverFd)
    fail("bind() failed with errno \(errno)")
  }
  chmod(socketPath, 0o600)
  guard listen(serverFd, 4) == 0 else {
    close(serverFd)
    _ = unlink(socketPath)
    fail("listen() failed")
  }

  let clientFd = accept(serverFd, nil, nil)
  guard clientFd >= 0 else {
    close(serverFd)
    _ = unlink(socketPath)
    exit(1)
  }

  runRpcLoop(readFd: clientFd, writeFd: clientFd, requiredToken: expectedToken)
  close(clientFd)
  close(serverFd)
  _ = unlink(socketPath)
  exit(0)
}

// MARK: - Entry Point (Daemon + Backward-Compatible One-Shot CLI)

let arguments = CommandLine.arguments
guard arguments.count >= 2 else { fail("Missing computer-helper command") }
let command = arguments[1]

if command == "--agent-stdio" {
  runStdioDaemon()
}

if command == "--agent" {
  guard arguments.count == 5, arguments[3] == "--token-file" else {
    fail("Usage: BrainComputerHelper --agent <socketPath> --token-file <tokenPath>")
  }
  runAgentDaemon(socketPath: arguments[2], tokenPath: arguments[4])
}

switch command {
case "status":
  print("{\"accessibility\":\(accessibilityTrusted(prompt: false))}")
case "request-accessibility":
  print("{\"accessibility\":\(accessibilityTrusted(prompt: true))}")
case "frontmost":
  let app = NSWorkspace.shared.frontmostApplication
  let object: [String: String] = [
    "name": app?.localizedName ?? "Unknown",
    "bundleId": app?.bundleIdentifier ?? "",
  ]
  guard let data = try? JSONSerialization.data(withJSONObject: object) else { fail("Could not report the frontmost app") }
  print(String(decoding: data, as: UTF8.self))
case "move", "click", "double-click", "right-click", "triple-click":
  guard arguments.count == 4 else { fail("\(command) needs x and y") }
  let point = CGPoint(x: number(arguments[2]), y: number(arguments[3]))
  postGlobal(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left))
  if command != "move" {
    let right = command == "right-click"
    let button: CGMouseButton = right ? .right : .left
    let count = command == "double-click" ? 2 : command == "triple-click" ? 3 : 1
    for state in 1...count {
      let down = CGEvent(mouseEventSource: nil, mouseType: right ? .rightMouseDown : .leftMouseDown, mouseCursorPosition: point, mouseButton: button)
      let up = CGEvent(mouseEventSource: nil, mouseType: right ? .rightMouseUp : .leftMouseUp, mouseCursorPosition: point, mouseButton: button)
      down?.setIntegerValueField(.mouseEventClickState, value: Int64(state))
      up?.setIntegerValueField(.mouseEventClickState, value: Int64(state))
      postGlobal(down)
      postGlobal(up)
    }
  }
case "drag":
  guard arguments.count == 6 else { fail("drag needs start and destination coordinates") }
  let start = CGPoint(x: number(arguments[2]), y: number(arguments[3]))
  let end = CGPoint(x: number(arguments[4]), y: number(arguments[5]))
  postGlobal(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: start, mouseButton: .left))
  postGlobal(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: start, mouseButton: .left))
  for step in 1...12 {
    let point = CGPoint(
      x: start.x + (end.x - start.x) * Double(step) / 12,
      y: start.y + (end.y - start.y) * Double(step) / 12
    )
    postGlobal(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDragged, mouseCursorPosition: point, mouseButton: .left))
  }
  postGlobal(CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: end, mouseButton: .left))
case "scroll":
  guard arguments.count == 4 || arguments.count == 6 else { fail("scroll needs dx and dy, optionally followed by x and y") }
  if arguments.count == 6 {
    let point = CGPoint(x: number(arguments[4]), y: number(arguments[5]))
    postGlobal(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left))
  }
  let dx = Int32((-number(arguments[2])).rounded())
  let dy = Int32((-number(arguments[3])).rounded())
  postGlobal(CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0))
case "type":
  guard arguments.count == 3 else { fail("type needs text") }
  let units = Array(arguments[2].utf16)
  var index = 0
  while index < units.count {
    var end = min(index + 20, units.count)
    if end < units.count, UTF16.isTrailSurrogate(units[end]) { end -= 1 }
    let piece = Array(units[index..<end])
    let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true)
    let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false)
    down?.keyboardSetUnicodeString(stringLength: piece.count, unicodeString: piece)
    up?.keyboardSetUnicodeString(stringLength: piece.count, unicodeString: piece)
    postGlobal(down)
    postGlobal(up)
    index = end
  }
case "key":
  guard arguments.count == 3, let code = keyCodes[arguments[2]] else { fail("Unsupported key") }
  postGlobal(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true))
  postGlobal(CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false))
case "hotkey":
  guard arguments.count == 3, let spec = shortcutMap[arguments[2]] else { fail("Unsupported shortcut") }
  var flags: CGEventFlags = []
  for mod in spec.modifiers { flags.insert(mod.flag) }
  let down = CGEvent(keyboardEventSource: nil, virtualKey: spec.key, keyDown: true)
  let up = CGEvent(keyboardEventSource: nil, virtualKey: spec.key, keyDown: false)
  down?.flags = flags
  up?.flags = flags
  postGlobal(down)
  postGlobal(up)
case "pdf-text":
  guard arguments.count == 3 else { fail("pdf-text needs a file path") }
  let pdfUrl = URL(fileURLWithPath: arguments[2])
  guard let doc = PDFDocument(url: pdfUrl) else { fail("Could not open PDF document") }
  var chunks: [String] = []
  var totalChars = 0
  let maxChars = 120_000
  var truncated = false
  for i in 0..<doc.pageCount {
    guard let page = doc.page(at: i), let pageText = page.string else { continue }
    let trimmed = pageText.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { continue }
    let piece = "--- Page \(i + 1) ---\n\(trimmed)"
    if totalChars + piece.count > maxChars {
      let remaining = max(0, maxChars - totalChars)
      if remaining > 0 { chunks.append(String(piece.prefix(remaining))) }
      truncated = true
      break
    }
    chunks.append(piece)
    totalChars += piece.count
  }
  let payload: [String: Any] = [
    "pageCount": doc.pageCount,
    "text": chunks.joined(separator: "\n\n"),
    "truncated": truncated,
  ]
  guard let data = try? JSONSerialization.data(withJSONObject: payload) else { fail("Could not encode PDF output") }
  print(String(decoding: data, as: UTF8.self))
case "pdf-info":
  guard arguments.count == 3 else { fail("pdf-info needs a file path") }
  let pdfUrl = URL(fileURLWithPath: arguments[2])
  guard let doc = PDFDocument(url: pdfUrl) else { fail("Could not open PDF document") }
  let attrs = doc.documentAttributes
  let title = (attrs?[PDFDocumentAttribute.titleAttribute] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
  let author = (attrs?[PDFDocumentAttribute.authorAttribute] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
  let fileSize = (try? FileManager.default.attributesOfItem(atPath: arguments[2])[.size] as? Int) ?? 0

  var outlineItems: [[String: Any]] = []
  func walkOutline(_ node: PDFOutline, level: Int) {
    if outlineItems.count >= 250 || level > 4 { return }
    for idx in 0..<node.numberOfChildren {
      if outlineItems.count >= 250 { break }
      guard let child = node.child(at: idx) else { continue }
      if let label = child.label?.trimmingCharacters(in: .whitespacesAndNewlines),
         !label.isEmpty,
         let destPage = child.destination?.page ?? (child.action as? PDFActionGoTo)?.destination.page {
        let pIdx = doc.index(for: destPage)
        if pIdx >= 0 && pIdx < doc.pageCount {
          outlineItems.append(["title": label, "pageIndex": pIdx, "level": level])
        }
      }
      walkOutline(child, level: level + 1)
    }
  }
  if let root = doc.outlineRoot {
    walkOutline(root, level: 0)
  }

  let infoPayload: [String: Any] = [
    "pageCount": doc.pageCount,
    "title": (title?.isEmpty == false) ? title! : NSNull(),
    "author": (author?.isEmpty == false) ? author! : NSNull(),
    "size": fileSize,
    "outline": outlineItems,
  ]
  guard let infoData = try? JSONSerialization.data(withJSONObject: infoPayload) else { fail("Could not encode PDF info") }
  print(String(decoding: infoData, as: UTF8.self))
case "pdf-render":
  guard arguments.count >= 4 && arguments.count <= 5 else { fail("pdf-render needs filePath, pageIndex, and optional scale") }
  let pdfUrl = URL(fileURLWithPath: arguments[2])
  guard let pageIndex = Int(arguments[3]) else { fail("Invalid pageIndex") }
  let rawScale = arguments.count == 5 ? (Double(arguments[4]) ?? 2.0) : 2.0
  let scale = min(max(rawScale, 0.75), 3.0)
  guard let doc = PDFDocument(url: pdfUrl) else { fail("Could not open PDF document") }
  guard pageIndex >= 0 && pageIndex < doc.pageCount, let page = doc.page(at: pageIndex) else {
    fail("Page index out of range")
  }
  let box = page.bounds(for: .cropBox)
  let rotated = page.rotation == 90 || page.rotation == 270
  let baseW = max(1.0, Double(rotated ? box.height : box.width))
  let baseH = max(1.0, Double(rotated ? box.width : box.height))
  var targetW = max(1, Int((baseW * scale).rounded()))
  var targetH = max(1, Int((baseH * scale).rounded()))
  let maxDim = 2400
  if max(targetW, targetH) > maxDim {
    let ratio = Double(maxDim) / Double(max(targetW, targetH))
    targetW = max(1, Int((Double(targetW) * ratio).rounded()))
    targetH = max(1, Int((Double(targetH) * ratio).rounded()))
  }

  let thumb = page.thumbnail(of: NSSize(width: targetW, height: targetH), for: .cropBox)
  guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: targetW,
    pixelsHigh: targetH,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
  ) else { fail("Could not allocate bitmap for PDF render") }
  rep.size = NSSize(width: targetW, height: targetH)
  NSGraphicsContext.saveGraphicsState()
  if let ctx = NSGraphicsContext(bitmapImageRep: rep) {
    NSGraphicsContext.current = ctx
    ctx.imageInterpolation = .high
    NSColor.white.setFill()
    NSRect(x: 0, y: 0, width: targetW, height: targetH).fill()
    thumb.draw(in: NSRect(x: 0, y: 0, width: targetW, height: targetH), from: .zero, operation: .sourceOver, fraction: 1.0)
  }
  NSGraphicsContext.restoreGraphicsState()

  guard let pngData = rep.representation(using: .png, properties: [:]) else {
    fail("Could not encode PNG for PDF page")
  }
  let pageText = (page.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
  let renderPayload: [String: Any] = [
    "pageIndex": pageIndex,
    "pageCount": doc.pageCount,
    "width": targetW,
    "height": targetH,
    "mimeType": "image/png",
    "imageBase64": pngData.base64EncodedString(),
    "text": pageText.count > 40_000 ? String(pageText.prefix(40_000)) : pageText,
  ]
  guard let renderData = try? JSONSerialization.data(withJSONObject: renderPayload) else { fail("Could not encode PDF render") }
  print(String(decoding: renderData, as: UTF8.self))
default:
  fail("Unknown computer-helper command: \(command)")
}
