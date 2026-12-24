// Adapted from stablyai/orca native/computer-use-macos/Sources/OrcaComputerUseMacOSCore/BackgroundInputTransport.swift
// MIT License — Copyright (c) 2026 Lovecast Inc.

import AppKit
import ApplicationServices
import CoreGraphics
import Darwin

enum MouseButtonKind: String {
  case left
  case right
  case middle

  var cgButton: CGMouseButton {
    switch self {
    case .left: return .left
    case .right: return .right
    case .middle: return .center
    }
  }

  var downEvent: CGEventType {
    switch self {
    case .left: return .leftMouseDown
    case .right: return .rightMouseDown
    case .middle: return .otherMouseDown
    }
  }

  var upEvent: CGEventType {
    switch self {
    case .left: return .leftMouseUp
    case .right: return .rightMouseUp
    case .middle: return .otherMouseUp
    }
  }
}

enum BackgroundInputTransport {
  struct Target {
    let pid: pid_t
    let windowID: CGWindowID
    let windowFrame: CGRect
  }

  enum TransportError: Error, CustomStringConvertible {
    case unavailable([String])
    case processNotFound
    case eventCreationFailed
    case targetWindowNotKey
    case focusRecordFailed(Int32)

    var description: String {
      switch self {
      case .unavailable(let missing):
        return "background_unavailable: missing macOS private symbols: \(missing.joined(separator: ", "))"
      case .processNotFound:
        return "app_not_found: process no longer running"
      case .eventCreationFailed:
        return "accessibility_error: could not create CGEvent"
      case .targetWindowNotKey:
        return "background_unavailable: target window is not the active app's key window"
      case .focusRecordFailed(let status):
        return "background_unavailable: focus record failed (\(status))"
      }
    }
  }

  enum PointerHit {
    case webKitContent
    case other
  }

  private static let pressPauseMicroseconds: UInt32 = 28_000
  private static let windowIDField = CGEventField(rawValue: 51)!

  static var isAvailable: Bool { PrivateSymbols.shared.missing.isEmpty }
  static var missingSymbols: [String] { PrivateSymbols.shared.missing }

  static func click(
    _ target: Target,
    at point: CGPoint,
    button: MouseButtonKind,
    clickCount: Int,
    flags: CGEventFlags,
    hit: PointerHit
  ) throws {
    let symbols = try PrivateSymbols.shared.require()
    let runClicks = {
      for clickState in 1...max(clickCount, 1) {
        try press(target, at: point, button: button, clickState: Int64(clickState), flags: flags, symbols: symbols)
      }
    }
    if hit == .webKitContent {
      try withKeyWindow(target, runClicks)
    } else {
      try runClicks()
    }
  }

  static func scroll(_ target: Target, at point: CGPoint, wheel1: Int32, wheel2: Int32, units: CGScrollEventUnit = .pixel) throws {
    let symbols = try PrivateSymbols.shared.require()
    guard let event = CGEvent(
      scrollWheelEvent2Source: nil,
      units: units,
      wheelCount: 2,
      wheel1: wheel1,
      wheel2: wheel2,
      wheel3: 0
    ) else {
      throw TransportError.eventCreationFailed
    }
    stamp(event, target: target, at: point, symbols: symbols)
    event.postToPid(target.pid)
  }

  static func drag(_ target: Target, from start: CGPoint, to end: CGPoint) throws {
    let symbols = try PrivateSymbols.shared.require()
    try withKeyWindow(target) {
      try mouseEvent(.leftMouseDown, target: target, at: start, button: .left, clickState: 1, flags: [], symbols: symbols).postToPid(target.pid)
      usleep(pressPauseMicroseconds)
      for step in 1...12 {
        let progress = CGFloat(step) / 12
        let point = CGPoint(x: start.x + (end.x - start.x) * progress, y: start.y + (end.y - start.y) * progress)
        try mouseEvent(.leftMouseDragged, target: target, at: point, button: .left, clickState: 1, flags: [], symbols: symbols).postToPid(target.pid)
        usleep(10_000)
      }
      try mouseEvent(.leftMouseUp, target: target, at: end, button: .left, clickState: 1, flags: [], symbols: symbols).postToPid(target.pid)
    }
  }

  static func chordEvents(keyCode: CGKeyCode, modifiers: [(keyCode: CGKeyCode, flag: CGEventFlags)]) throws -> [CGEvent] {
    var events: [CGEvent] = []
    var flags = CGEventFlags()
    for modifier in modifiers {
      flags.insert(modifier.flag)
      events.append(try keyEvent(modifier.keyCode, down: true, flags: flags))
    }
    events.append(try keyEvent(keyCode, down: true, flags: flags))
    events.append(try keyEvent(keyCode, down: false, flags: flags))
    for modifier in modifiers.reversed() {
      flags.remove(modifier.flag)
      events.append(try keyEvent(modifier.keyCode, down: false, flags: flags))
    }
    return events
  }

  static func textEvents(_ text: String) throws -> [CGEvent] {
    var events: [CGEvent] = []
    for character in text {
      var units = Array(String(character).utf16)
      let down = try keyEvent(0, down: true, flags: [])
      down.keyboardSetUnicodeString(stringLength: units.count, unicodeString: &units)
      events.append(down)
      events.append(try keyEvent(0, down: false, flags: []))
    }
    return events
  }

  static func sendKeys(_ events: [CGEvent], to target: Target) throws {
    try withKeyWindow(target) {
      for event in events {
        event.postToPid(target.pid)
        usleep(8_000)
      }
    }
  }

  static func classifyPointerHit(_ element: AXUIElement) -> PointerHit {
    var current = element
    for _ in 0..<48 {
      let role = axString(current, kAXRoleAttribute as String)
      if role == "AXWebArea" {
        return isChromiumNode(current) ? .other : .webKitContent
      }
      if role == kAXWindowRole as String { return .other }
      guard let next = axParent(of: current) else { return .other }
      current = next
    }
    return .other
  }

  /// Refuses background clicks that would open a system menu or modal dialog over the user's screen.
  static func backgroundPopupBlockReason(_ element: AXUIElement) -> String? {
    var current: AXUIElement? = element
    for _ in 0..<2 {
      guard let node = current else { break }
      let role = axString(node, kAXRoleAttribute as String) ?? ""
      if role == "AXPopUpButton" || role == "AXMenuButton" {
        return "background_unavailable: \(role) opens a popup menu over the screen; use set_value or approve foreground."
      }
      if role == "AXComboBox" && !isInWebArea(node) {
        return "background_unavailable: native combo box opens a popup over the screen; use set_value or approve foreground."
      }
      if role == "AXButton" {
        let labels = [axString(node, kAXTitleAttribute as String), axString(node, kAXDescriptionAttribute as String)].compactMap { $0 }
        if labels.contains(where: { $0.hasSuffix("…") || $0.hasSuffix("...") }) {
          return "background_unavailable: button title ends with ellipsis and likely opens a dialog; approve foreground."
        }
      }
      current = axParent(of: node)
    }
    return nil
  }

  static func windowID(of element: AXUIElement) -> CGWindowID? {
    guard let fn = PrivateSymbols.shared.axElementGetWindow else { return nil }
    var wid: CGWindowID = 0
    return fn(element, &wid) == .success && wid != 0 ? wid : nil
  }

  private static func isInWebArea(_ element: AXUIElement) -> Bool {
    var current: AXUIElement? = element
    for _ in 0..<48 {
      guard let node = current else { return false }
      let role = axString(node, kAXRoleAttribute as String)
      if role == "AXWebArea" { return true }
      if role == kAXWindowRole as String { return false }
      current = axParent(of: node)
    }
    return false
  }

  private static func isChromiumNode(_ element: AXUIElement) -> Bool {
    var names: CFArray?
    guard AXUIElementCopyAttributeNames(element, &names) == .success, let list = names as? [String] else {
      return false
    }
    return list.contains("ChromeAXNodeId")
  }

  private static func axParent(of element: AXUIElement) -> AXUIElement? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXParentAttribute as CFString, &value) == .success,
          let value, CFGetTypeID(value) == AXUIElementGetTypeID()
    else { return nil }
    return (value as! AXUIElement)
  }

  private static func axString(_ element: AXUIElement, _ attr: String) -> String? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attr as CFString, &value) == .success else { return nil }
    return value as? String
  }

  private static func withKeyWindow(_ target: Target, _ body: () throws -> Void) throws {
    let symbols = try PrivateSymbols.shared.require()
    let wasActive = NSRunningApplication(processIdentifier: target.pid)?.isActive == true
    if wasActive {
      let appElement = AXUIElementCreateApplication(target.pid)
      var focused: CFTypeRef?
      guard AXUIElementCopyAttributeValue(appElement, kAXFocusedWindowAttribute as CFString, &focused) == .success,
            let focused, CFGetTypeID(focused) == AXUIElementGetTypeID()
      else { throw TransportError.targetWindowNotKey }
      let window = focused as! AXUIElement
      guard let wid = windowID(of: window), wid == target.windowID else {
        throw TransportError.targetWindowNotKey
      }
      try body()
      return
    }
    var psn = ProcessSerialNumber()
    guard symbols.getProcessForPID(target.pid, &psn) == noErr else {
      throw TransportError.processNotFound
    }
    func defocus() throws {
      usleep(50_000)
      try postRecord(keyFocusRecord(windowID: target.windowID, focus: false), psn: psn, symbols: symbols)
    }
    do {
      try postRecord(keyFocusRecord(windowID: target.windowID, focus: true), psn: psn, symbols: symbols)
      usleep(20_000)
      for kind: UInt8 in [0x01, 0x02] {
        try postRecord(makeKeyRecord(windowID: target.windowID, kind: kind), psn: psn, symbols: symbols)
      }
      usleep(50_000)
      try body()
    } catch {
      try? defocus()
      throw error
    }
    try defocus()
  }

  private static func keyFocusRecord(windowID: CGWindowID, focus: Bool) -> [UInt8] {
    var record = [UInt8](repeating: 0, count: 0xF8)
    record[0x04] = 0xF8
    record[0x08] = 0x0D
    writeWindowID(windowID, into: &record)
    record[0x8A] = focus ? 0x01 : 0x02
    return record
  }

  private static func makeKeyRecord(windowID: CGWindowID, kind: UInt8) -> [UInt8] {
    var record = [UInt8](repeating: 0, count: 0xF8)
    record[0x04] = 0xF8
    record[0x08] = kind
    record[0x3A] = 0x10
    writeWindowID(windowID, into: &record)
    for index in 0x20..<0x30 { record[index] = 0xFF }
    return record
  }

  private static func writeWindowID(_ windowID: CGWindowID, into record: inout [UInt8]) {
    withUnsafeBytes(of: windowID.littleEndian) { bytes in
      for (offset, byte) in bytes.enumerated() {
        record[0x3C + offset] = byte
      }
    }
  }

  private static func postRecord(_ record: [UInt8], psn: ProcessSerialNumber, symbols: PrivateSymbols.Loaded) throws {
    var copy = record
    var copyPSN = psn
    let status = symbols.postEventRecordTo(&copyPSN, &copy)
    guard status == noErr else { throw TransportError.focusRecordFailed(status) }
  }

  private static func press(
    _ target: Target,
    at point: CGPoint,
    button: MouseButtonKind,
    clickState: Int64,
    flags: CGEventFlags,
    symbols: PrivateSymbols.Loaded
  ) throws {
    try mouseEvent(button.downEvent, target: target, at: point, button: button.cgButton, clickState: clickState, flags: flags, symbols: symbols).postToPid(target.pid)
    usleep(pressPauseMicroseconds)
    try mouseEvent(button.upEvent, target: target, at: point, button: button.cgButton, clickState: clickState, flags: flags, symbols: symbols).postToPid(target.pid)
    usleep(pressPauseMicroseconds)
  }

  private static func mouseEvent(
    _ type: CGEventType,
    target: Target,
    at point: CGPoint,
    button: CGMouseButton,
    clickState: Int64,
    flags: CGEventFlags,
    symbols: PrivateSymbols.Loaded
  ) throws -> CGEvent {
    guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button) else {
      throw TransportError.eventCreationFailed
    }
    event.flags = flags
    event.setIntegerValueField(.mouseEventClickState, value: clickState)
    stamp(event, target: target, at: point, symbols: symbols)
    return event
  }

  private static func stamp(_ event: CGEvent, target: Target, at point: CGPoint, symbols: PrivateSymbols.Loaded) {
    event.location = point
    event.setIntegerValueField(windowIDField, value: Int64(target.windowID))
    symbols.setWindowLocation(event, CGPoint(x: point.x - target.windowFrame.minX, y: point.y - target.windowFrame.minY))
  }

  private static func keyEvent(_ keyCode: CGKeyCode, down: Bool, flags: CGEventFlags) throws -> CGEvent {
    guard let event = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: down) else {
      throw TransportError.eventCreationFailed
    }
    event.flags = flags
    return event
  }
}

private final class PrivateSymbols: @unchecked Sendable {
  typealias SetWindowLocation = @convention(c) (CGEvent, CGPoint) -> Void
  typealias PostEventRecordTo = @convention(c) (UnsafeMutablePointer<ProcessSerialNumber>, UnsafeMutablePointer<UInt8>) -> Int32
  typealias GetProcessForPID = @convention(c) (pid_t, UnsafeMutablePointer<ProcessSerialNumber>) -> OSStatus
  typealias AXUIElementGetWindowFn = @convention(c) (AXUIElement, UnsafeMutablePointer<CGWindowID>) -> AXError

  struct Loaded {
    let setWindowLocation: SetWindowLocation
    let postEventRecordTo: PostEventRecordTo
    let getProcessForPID: GetProcessForPID
  }

  static let shared = PrivateSymbols()
  let loaded: Loaded?
  let missing: [String]
  let axElementGetWindow: AXUIElementGetWindowFn?

  private init() {
    let skyLight = dlopen("/System/Library/PrivateFrameworks/SkyLight.framework/SkyLight", RTLD_LAZY)
    let appServices = dlopen("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices", RTLD_LAZY)
    var missingNames: [String] = []
    func resolve<T>(_ handle: UnsafeMutableRawPointer?, _ name: String, as type: T.Type, required: Bool = true) -> T? {
      guard let sym = dlsym(handle, name) ?? dlsym(UnsafeMutableRawPointer(bitPattern: -2), name) else {
        if required { missingNames.append(name) }
        return nil
      }
      return unsafeBitCast(sym, to: type)
    }
    let setWinLoc = resolve(skyLight, "CGEventSetWindowLocation", as: SetWindowLocation.self)
    let postRec = resolve(skyLight, "SLPSPostEventRecordTo", as: PostEventRecordTo.self)
    let getProc = resolve(appServices, "GetProcessForPID", as: GetProcessForPID.self)
    self.axElementGetWindow = resolve(appServices, "_AXUIElementGetWindow", as: AXUIElementGetWindowFn.self, required: false)
    if let setWinLoc, let postRec, let getProc {
      self.loaded = Loaded(setWindowLocation: setWinLoc, postEventRecordTo: postRec, getProcessForPID: getProc)
    } else {
      self.loaded = nil
    }
    self.missing = missingNames
  }

  func require() throws -> Loaded {
    guard let loaded else { throw BackgroundInputTransport.TransportError.unavailable(missing) }
    return loaded
  }
}
