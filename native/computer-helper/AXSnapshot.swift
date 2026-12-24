// Adapted from stablyai/orca native/computer-use-macos/Sources/OrcaComputerUseMacOSCore/SnapshotRendering.swift
// MIT License — Copyright (c) 2026 Lovecast Inc.

import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

struct AppDescriptor {
  let pid: pid_t
  let name: String
  let bundleId: String
  let isActive: Bool
}

struct WindowDescriptor {
  let index: Int
  let windowID: CGWindowID?
  let title: String
  let frame: CGRect
  let isMinimized: Bool
  let element: AXUIElement
}

struct SnapshotOutput {
  let snapshotId: String
  let app: AppDescriptor
  let window: WindowDescriptor
  let treeText: String
  let elementCount: Int
  let truncated: Bool
  let focusedIndex: Int?
}

final class AXSnapshotEngine {
  private struct WindowCache {
    var nextIndex: Int = 1
    var elementToIndex: [UInt: Int] = [:]
    var indexToElement: [Int: AXUIElement] = [:]
    var updatedAt: Date = Date()
  }

  private var caches: [String: WindowCache] = [:]
  private let cacheTtlSeconds: TimeInterval = 120

  private static let compactControlRoles: Set<String> = [
    "AXButton", "AXCheckBox", "AXComboBox", "AXDisclosureTriangle",
    "AXHeading", "AXMenuItem", "AXPopUpButton", "AXRadioButton",
    "AXStaticText", "AXTab",
  ]

  private static let noisyActions: Set<String> = [
    "AXPress", "AXShowDefaultUI", "AXShowAlternateUI",
    "AXShowMenu", "AXScrollToVisible", "AXConfirm", "AXRaise",
  ]

  func listApps() -> [[String: Any]] {
    let frontPid = NSWorkspace.shared.frontmostApplication?.processIdentifier
    return NSWorkspace.shared.runningApplications
      .filter { $0.activationPolicy == .regular }
      .compactMap { app -> [String: Any]? in
        guard let name = app.localizedName, !name.isEmpty else { return nil }
        return [
          "pid": Int(app.processIdentifier),
          "name": name,
          "bundleId": app.bundleIdentifier ?? "",
          "isActive": app.processIdentifier == frontPid,
        ]
      }
      .sorted { ($0["name"] as? String ?? "") < ($1["name"] as? String ?? "") }
  }

  func resolveApp(_ selector: String?) -> AppDescriptor? {
    let apps = NSWorkspace.shared.runningApplications
    let front = NSWorkspace.shared.frontmostApplication
    guard let raw = selector?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
      guard let front else { return nil }
      return AppDescriptor(
        pid: front.processIdentifier,
        name: front.localizedName ?? "Unknown",
        bundleId: front.bundleIdentifier ?? "",
        isActive: true
      )
    }
    if raw.hasPrefix("pid:"), let pidVal = Int32(raw.dropFirst(4)),
       let match = apps.first(where: { $0.processIdentifier == pidVal }) {
      return descriptor(for: match, frontPid: front?.processIdentifier)
    }
    let lowered = raw.lowercased()
    if let match = apps.first(where: { ($0.bundleIdentifier ?? "").lowercased() == lowered }) {
      return descriptor(for: match, frontPid: front?.processIdentifier)
    }
    if let match = apps.first(where: { ($0.localizedName ?? "").lowercased() == lowered }) {
      return descriptor(for: match, frontPid: front?.processIdentifier)
    }
    return nil
  }

  private func descriptor(for app: NSRunningApplication, frontPid: pid_t?) -> AppDescriptor {
    AppDescriptor(
      pid: app.processIdentifier,
      name: app.localizedName ?? "Unknown",
      bundleId: app.bundleIdentifier ?? "",
      isActive: app.processIdentifier == frontPid
    )
  }

  func listWindows(for app: AppDescriptor) -> [WindowDescriptor] {
    let appElement = AXUIElementCreateApplication(app.pid)
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(appElement, kAXWindowsAttribute as CFString, &value) == .success,
          let axWindows = value as? [AXUIElement]
    else { return [] }

    let cgWindows = cgWindowBoundsById(pid: app.pid)
    return axWindows.enumerated().map { idx, win in
      let wid = BackgroundInputTransport.windowID(of: win)
      let title = axString(win, kAXTitleAttribute as String) ?? ""
      let minimized = axBool(win, kAXMinimizedAttribute as String) ?? false
      let frame = wid.flatMap { cgWindows[$0] } ?? axFrame(win) ?? .zero
      return WindowDescriptor(index: idx, windowID: wid, title: title, frame: frame, isMinimized: minimized, element: win)
    }
  }

  func resolveWindow(for app: AppDescriptor, windowId: CGWindowID?, windowIndex: Int?) -> WindowDescriptor? {
    let windows = listWindows(for: app)
    if let windowId, let match = windows.first(where: { $0.windowID == windowId }) { return match }
    if let windowIndex, windowIndex >= 0, windowIndex < windows.count { return windows[windowIndex] }
    if let visible = windows.first(where: { !$0.isMinimized && $0.frame.width > 10 && $0.frame.height > 10 }) {
      return visible
    }
    return windows.first
  }

  func element(for app: AppDescriptor, window: WindowDescriptor, index: Int) -> AXUIElement? {
    pruneCaches()
    let key = cacheKey(pid: app.pid, window: window)
    return caches[key]?.indexToElement[index]
  }

  func snapshot(
    app: AppDescriptor,
    window: WindowDescriptor,
    query: String? = nil,
    rootIndex: Int? = nil,
    maxNodes: Int = 500,
    maxDepth: Int = 14
  ) -> SnapshotOutput {
    pruneCaches()
    let key = cacheKey(pid: app.pid, window: window)
    var cache = caches[key] ?? WindowCache()
    cache.updatedAt = Date()

    let startElement: AXUIElement
    if let rootIndex, let existing = cache.indexToElement[rootIndex] {
      startElement = existing
    } else {
      startElement = window.element
    }

    let focusedElement = focusedUIElement(pid: app.pid)
    let focusedHash = focusedElement.map { CFHash($0) }
    var focusedIndex: Int? = nil
    var lines: [(depth: Int, index: Int?, text: String)] = []
    var visited = 0
    var truncated = false
    let nodeCap = max(20, min(maxNodes, 1200))
    let depthCap = max(2, min(maxDepth, 24))

    func assignIndex(_ el: AXUIElement) -> Int {
      let h = CFHash(el)
      if let existing = cache.elementToIndex[h] {
        cache.indexToElement[existing] = el
        return existing
      }
      let idx = cache.nextIndex
      cache.nextIndex += 1
      cache.elementToIndex[h] = idx
      cache.indexToElement[idx] = el
      return idx
    }

    func walk(_ el: AXUIElement, depth: Int, inWebArea: Bool) {
      if visited >= nodeCap {
        truncated = true
        return
      }
      let role = axString(el, kAXRoleAttribute as String) ?? "AXUnknown"
      let title = clean(axString(el, kAXTitleAttribute as String))
      let desc = clean(axString(el, kAXDescriptionAttribute as String))
      let roleDesc = clean(axString(el, kAXRoleDescriptionAttribute as String))
      let placeholder = clean(axString(el, "AXPlaceholderValue"))
      let rawValue = readDisplayValue(el, role: role)
      let rawActions = axActions(el)
      let enabled = axBool(el, kAXEnabledAttribute as String)
      let selected = axBool(el, kAXSelectedAttribute as String)
      let isFocused = focusedHash != nil && CFHash(el) == focusedHash

      var traits: [String] = []
      if enabled == false { traits.append("disabled") }
      if selected == true { traits.append("selected") }
      if isFocused { traits.append("focused") }

      let meaningful = meaningfulActions(rawActions, role: role)
      let children = axChildren(el)
      let isWeb = inWebArea || role == "AXWebArea"

      let displayName = title ?? desc
      let shouldElide = (role == "AXGroup" || role == "AXUnknown")
        && displayName == nil && traits.isEmpty && meaningful.isEmpty && rawValue == nil
        && !(isWeb && children.count > 1)

      let nextDepth: Int
      if shouldElide {
        nextDepth = depth
      } else {
        let idx = assignIndex(el)
        if isFocused { focusedIndex = idx }
        visited += 1
        let rendered = renderLine(
          index: idx, role: role, roleDesc: roleDesc,
          title: title, desc: desc, value: rawValue,
          placeholder: placeholder, traits: traits, meaningfulActions: meaningful
        )
        lines.append((depth: depth, index: idx, text: rendered))
        nextDepth = depth + 1
      }

      if depth >= depthCap || children.isEmpty { return }
      if shouldSuppressChildren(role: role, hasLabel: displayName != nil || rawValue != nil) {
        return
      }

      // Compact large browser tab strips (>=10 tabs) to keep active tab + omitted marker.
      if children.count >= 10 && isTabStrip(role: role, roleDesc: roleDesc, title: title) {
        var omitted = 0
        for child in children {
          let cRole = axString(child, kAXRoleAttribute as String) ?? ""
          let cRoleDesc = (axString(child, kAXRoleDescriptionAttribute as String) ?? "").lowercased()
          let isTab = cRole == "AXTab" || cRoleDesc == "tab"
          let isSel = axBool(child, kAXSelectedAttribute as String) == true || readDisplayValue(child, role: cRole) == "1"
          if !isTab || isSel {
            walk(child, depth: nextDepth, inWebArea: isWeb)
          } else {
            omitted += 1
          }
        }
        if omitted > 0 {
          lines.append((depth: nextDepth, index: nil, text: "... \(omitted) inactive browser tabs omitted"))
        }
        return
      }

      for (pos, child) in children.enumerated() {
        if visited >= nodeCap {
          truncated = true
          let remaining = children.count - pos
          lines.append((depth: nextDepth, index: nil, text: "... \(remaining) more not shown (snapshot limit)"))
          break
        }
        walk(child, depth: nextDepth, inWebArea: isWeb)
      }
    }

    walk(startElement, depth: 0, inWebArea: false)
    caches[key] = cache

    let filtered = applyQueryFilter(lines: lines, query: query)
    let header = "App: \(app.name) (\(app.bundleId), pid \(app.pid)) | Window: \(window.title.isEmpty ? "Untitled" : window.title) (id: \(window.windowID.map(String.init) ?? "none"), index: \(window.index))"
    var bodyLines = filtered.map { item in
      String(repeating: "  ", count: item.depth) + item.text
    }
    if bodyLines.isEmpty {
      bodyLines = [query != nil ? "(No elements matched query)" : "(No accessibility elements exposed)"]
    }
    var footer = "Visible elements: \(visited)"
    if let fIdx = focusedIndex { footer += " | Focused element: \(fIdx)" }
    if truncated { footer += " | Truncated at \(nodeCap) elements" }

    let treeText = ([header] + bodyLines + [footer]).joined(separator: "\n")
    return SnapshotOutput(
      snapshotId: UUID().uuidString,
      app: app,
      window: window,
      treeText: treeText,
      elementCount: visited,
      truncated: truncated,
      focusedIndex: focusedIndex
    )
  }

  func performClick(
    app: AppDescriptor,
    window: WindowDescriptor,
    index: Int?,
    windowLocalPoint: CGPoint?,
    button: MouseButtonKind,
    clickCount: Int,
    modifiers: CGEventFlags,
    restoreWindow: Bool
  ) -> (ok: Bool, delivery: String, verification: String, detail: String, errorCode: String?) {
    if !restoreWindow && (button == .right || modifiers.contains(.maskControl)) {
      return (false, "background", "unverified", "background_unavailable: right-click or control-click opens a menu over the screen; approve foreground.", "background_unavailable")
    }

    if let index {
      guard let el = element(for: app, window: window, index: index) else {
        return (false, "background", "unverified", "element_not_found: element index \(index) is stale; call get_app_state again.", "element_not_found")
      }
      if axBool(el, kAXEnabledAttribute as String) == false {
        return (false, "background", "unverified", "element_not_enabled: element \(index) is disabled.", "element_not_enabled")
      }
      if !restoreWindow, let reason = BackgroundInputTransport.backgroundPopupBlockReason(el) {
        return (false, "background", "unverified", reason, "background_unavailable")
      }

      // Tier 1: pure AXPress for standard single left-click without modifiers.
      if button == .left && clickCount == 1 && modifiers.isEmpty {
        let actions = axActions(el)
        if actions.contains(kAXPressAction as String) {
          let err = AXUIElementPerformAction(el, kAXPressAction as CFString)
          if err == .success {
            return (true, "background", "unverified_ax", "AXPress performed on element \(index).", nil)
          }
        }
      }

      // Fallback to element frame center via Tier 2 background or Tier 3 foreground.
      guard let frame = axFrame(el), frame.width > 0, frame.height > 0 else {
        return (false, "background", "unverified", "element_not_clickable: element \(index) has no actionable frame or AXPress.", "element_not_clickable")
      }
      let center = CGPoint(x: frame.midX, y: frame.midY)
      if restoreWindow {
        return performForegroundClick(app: app, at: center, button: button, clickCount: clickCount, modifiers: modifiers)
      }
      guard let wid = window.windowID, !window.isMinimized else {
        return (false, "background", "unverified", "background_unavailable: window is minimized or has no windowID.", "background_unavailable")
      }
      let target = BackgroundInputTransport.Target(pid: app.pid, windowID: wid, windowFrame: window.frame)
      let hit = BackgroundInputTransport.classifyPointerHit(el)
      do {
        try BackgroundInputTransport.click(target, at: center, button: button, clickCount: clickCount, flags: modifiers, hit: hit)
        return (true, "background", "synthetic", "Background pointer click sent to element \(index).", nil)
      } catch {
        return (false, "background", "unverified", "\(error)", "background_unavailable")
      }
    }

    guard let local = windowLocalPoint else {
      return (false, "background", "unverified", "invalid_argument: click requires elementIndex or x/y.", "invalid_argument")
    }
    let globalPoint = CGPoint(x: window.frame.minX + local.x, y: window.frame.minY + local.y)
    if restoreWindow {
      return performForegroundClick(app: app, at: globalPoint, button: button, clickCount: clickCount, modifiers: modifiers)
    }
    guard let wid = window.windowID, !window.isMinimized else {
      return (false, "background", "unverified", "background_unavailable: coordinate click requires visible windowID.", "background_unavailable")
    }
    let target = BackgroundInputTransport.Target(pid: app.pid, windowID: wid, windowFrame: window.frame)
    do {
      try BackgroundInputTransport.click(target, at: globalPoint, button: button, clickCount: clickCount, flags: modifiers, hit: .other)
      return (true, "background", "synthetic", "Background pointer click sent to (\(Int(local.x)), \(Int(local.y))).", nil)
    } catch {
      return (false, "background", "unverified", "\(error)", "background_unavailable")
    }
  }

  func performSetValue(
    app: AppDescriptor,
    window: WindowDescriptor,
    index: Int,
    value: String
  ) -> (ok: Bool, delivery: String, verification: String, detail: String, errorCode: String?) {
    guard let el = element(for: app, window: window, index: index) else {
      return (false, "background", "unverified", "element_not_found: element \(index) is stale.", "element_not_found")
    }
    if axBool(el, kAXEnabledAttribute as String) == false {
      return (false, "background", "unverified", "element_not_enabled: element \(index) is disabled.", "element_not_enabled")
    }
    var settable: DarwinBoolean = false
    AXUIElementIsAttributeSettable(el, kAXValueAttribute as CFString, &settable)
    guard settable.boolValue else {
      return (false, "background", "unverified", "value_not_settable: element \(index) does not accept direct value writes.", "value_not_settable")
    }
    let err = AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, value as CFTypeRef)
    guard err == .success else {
      return (false, "background", "unverified", "accessibility_error: AXSetValue failed (\(err.rawValue)).", "accessibility_error")
    }
    usleep(40_000)
    let readback = axString(el, kAXValueAttribute as String)
    if readback == value {
      return (true, "background", "verified", "Value set and verified on element \(index).", nil)
    }
    return (true, "background", "text_mismatch", "Value written to element \(index), but readback differed.", nil)
  }

  func performTypeTextElement(
    app: AppDescriptor,
    window: WindowDescriptor,
    index: Int,
    text: String
  ) -> (ok: Bool, delivery: String, verification: String, detail: String, errorCode: String?) {
    guard let el = element(for: app, window: window, index: index) else {
      return (false, "background", "unverified", "element_not_found: element \(index) is stale.", "element_not_found")
    }
    var settable: DarwinBoolean = false
    AXUIElementIsAttributeSettable(el, kAXValueAttribute as CFString, &settable)
    guard settable.boolValue else {
      return (false, "background", "unverified", "value_not_settable: element \(index) does not accept text insertion.", "value_not_settable")
    }
    let existing = axString(el, kAXValueAttribute as String) ?? ""
    var updated = existing + text
    var rangeRef: CFTypeRef?
    if AXUIElementCopyAttributeValue(el, kAXSelectedTextRangeAttribute as CFString, &rangeRef) == .success,
       let rangeRef, CFGetTypeID(rangeRef) == AXValueGetTypeID() {
      var cfRange = CFRange(location: 0, length: 0)
      if AXValueGetValue(rangeRef as! AXValue, .cfRange, &cfRange) {
        let ns = existing as NSString
        let loc = max(0, min(cfRange.location, ns.length))
        let len = max(0, min(cfRange.length, ns.length - loc))
        updated = ns.replacingCharacters(in: NSRange(location: loc, length: len), with: text)
      }
    }
    let err = AXUIElementSetAttributeValue(el, kAXValueAttribute as CFString, updated as CFTypeRef)
    guard err == .success else {
      return (false, "background", "unverified", "accessibility_error: AXSetValue failed (\(err.rawValue)).", "accessibility_error")
    }
    usleep(40_000)
    let readback = axString(el, kAXValueAttribute as String)
    if readback == updated {
      return (true, "background", "verified", "Inserted text into element \(index) and verified readback.", nil)
    }
    return (true, "background", "text_mismatch", "Inserted text into element \(index), but readback differed.", nil)
  }

  func performSecondaryAction(
    app: AppDescriptor,
    window: WindowDescriptor,
    index: Int,
    action: String
  ) -> (ok: Bool, delivery: String, verification: String, detail: String, errorCode: String?) {
    guard let el = element(for: app, window: window, index: index) else {
      return (false, "background", "unverified", "element_not_found: element \(index) is stale.", "element_not_found")
    }
    let available = axActions(el)
    guard let match = available.first(where: { $0 == action || prettyAction($0) == action.lowercased() }) else {
      return (false, "background", "unverified", "action_not_supported: element \(index) supports \(available.joined(separator: ", ")).", "action_not_supported")
    }
    let err = AXUIElementPerformAction(el, match as CFString)
    guard err == .success else {
      return (false, "background", "unverified", "accessibility_error: \(match) failed (\(err.rawValue)).", "accessibility_error")
    }
    return (true, "background", "unverified_ax", "Performed \(match) on element \(index).", nil)
  }

  private func performForegroundClick(
    app: AppDescriptor,
    at point: CGPoint,
    button: MouseButtonKind,
    clickCount: Int,
    modifiers: CGEventFlags
  ) -> (ok: Bool, delivery: String, verification: String, detail: String, errorCode: String?) {
    NSRunningApplication(processIdentifier: app.pid)?.activate(options: [.activateIgnoringOtherApps])
    usleep(120_000)
    let move = CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left)
    move?.post(tap: .cghidEventTap)
    usleep(25_000)
    for state in 1...max(1, clickCount) {
      let down = CGEvent(mouseEventSource: nil, mouseType: button.downEvent, mouseCursorPosition: point, mouseButton: button.cgButton)
      let up = CGEvent(mouseEventSource: nil, mouseType: button.upEvent, mouseCursorPosition: point, mouseButton: button.cgButton)
      down?.flags = modifiers
      up?.flags = modifiers
      down?.setIntegerValueField(.mouseEventClickState, value: Int64(state))
      up?.setIntegerValueField(.mouseEventClickState, value: Int64(state))
      down?.post(tap: .cghidEventTap)
      usleep(28_000)
      up?.post(tap: .cghidEventTap)
      usleep(28_000)
    }
    return (true, "foreground", "synthetic", "Foreground pointer click sent.", nil)
  }

  private func applyQueryFilter(
    lines: [(depth: Int, index: Int?, text: String)],
    query: String?
  ) -> [(depth: Int, index: Int?, text: String)] {
    guard let raw = query?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
      return lines
    }
    let needle = raw.lowercased()
    var keep = Set<Int>()
    var stack: [Int] = []
    for (pos, line) in lines.enumerated() {
      while let last = stack.last, lines[last].depth >= line.depth {
        stack.removeLast()
      }
      if line.text.lowercased().contains(needle) {
        keep.insert(pos)
        for ancestor in stack { keep.insert(ancestor) }
      }
      stack.append(pos)
    }
    return lines.enumerated().compactMap { keep.contains($0.offset) ? $0.element : nil }
  }

  private func pruneCaches() {
    let cutoff = Date().addingTimeInterval(-cacheTtlSeconds)
    caches = caches.filter { $0.value.updatedAt >= cutoff }
  }

  private func cacheKey(pid: pid_t, window: WindowDescriptor) -> String {
    "\(pid):\(window.windowID.map(String.init) ?? "idx-\(window.index)")"
  }

  private func focusedUIElement(pid: pid_t) -> AXUIElement? {
    let appEl = AXUIElementCreateApplication(pid)
    var val: CFTypeRef?
    guard AXUIElementCopyAttributeValue(appEl, kAXFocusedUIElementAttribute as CFString, &val) == .success,
          let val, CFGetTypeID(val) == AXUIElementGetTypeID()
    else { return nil }
    return (val as! AXUIElement)
  }

  private func cgWindowBoundsById(pid: pid_t) -> [CGWindowID: CGRect] {
    var result: [CGWindowID: CGRect] = [:]
    guard let list = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
      return result
    }
    for info in list {
      guard let ownerPid = info[kCGWindowOwnerPID as String] as? pid_t, ownerPid == pid,
            let wid = info[kCGWindowNumber as String] as? CGWindowID,
            let boundsDict = info[kCGWindowBounds as String] as? NSDictionary,
            let rect = CGRect(dictionaryRepresentation: boundsDict)
      else { continue }
      result[wid] = rect
    }
    return result
  }

  private func axFrame(_ el: AXUIElement) -> CGRect? {
    var posVal: CFTypeRef?
    var sizeVal: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, kAXPositionAttribute as CFString, &posVal) == .success,
          AXUIElementCopyAttributeValue(el, kAXSizeAttribute as CFString, &sizeVal) == .success,
          let posVal, let sizeVal,
          CFGetTypeID(posVal) == AXValueGetTypeID(),
          CFGetTypeID(sizeVal) == AXValueGetTypeID()
    else { return nil }
    var point = CGPoint.zero
    var size = CGSize.zero
    guard AXValueGetValue(posVal as! AXValue, .cgPoint, &point),
          AXValueGetValue(sizeVal as! AXValue, .cgSize, &size)
    else { return nil }
    return CGRect(origin: point, size: size)
  }

  private func axChildren(_ el: AXUIElement) -> [AXUIElement] {
    var val: CFTypeRef?
    if AXUIElementCopyAttributeValue(el, kAXVisibleChildrenAttribute as CFString, &val) == .success,
       let list = val as? [AXUIElement], !list.isEmpty {
      return list
    }
    val = nil
    guard AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &val) == .success,
          let list = val as? [AXUIElement]
    else { return [] }
    return list
  }

  private func axActions(_ el: AXUIElement) -> [String] {
    var names: CFArray?
    guard AXUIElementCopyActionNames(el, &names) == .success, let list = names as? [String] else {
      return []
    }
    return list
  }

  private func axString(_ el: AXUIElement, _ attr: String) -> String? {
    var val: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, attr as CFString, &val) == .success else { return nil }
    return val as? String
  }

  private func axBool(_ el: AXUIElement, _ attr: String) -> Bool? {
    var val: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, attr as CFString, &val) == .success else { return nil }
    if let b = val as? Bool { return b }
    if let n = val as? NSNumber { return n.boolValue }
    return nil
  }

  private func readDisplayValue(_ el: AXUIElement, role: String) -> String? {
    // Redact secure text fields to avoid leaking passwords.
    if role == "AXSecureTextField" { return "[redacted]" }
    var subroleRef: CFTypeRef?
    if AXUIElementCopyAttributeValue(el, kAXSubroleAttribute as CFString, &subroleRef) == .success,
       let sub = subroleRef as? String, sub == "AXSecureTextField" {
      return "[redacted]"
    }
    var val: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, kAXValueAttribute as CFString, &val) == .success, let val else {
      return nil
    }
    if let s = val as? String { return clean(String(s.prefix(240))) }
    if let n = val as? NSNumber { return n.stringValue }
    return nil
  }

  private func meaningfulActions(_ raw: [String], role: String) -> [String] {
    raw.filter { action in
      if Self.noisyActions.contains(action) { return false }
      if role == "AXMenu" || role == "AXMenuItem" {
        return action != "AXCancel" && action != "AXPick"
      }
      return true
    }
  }

  private func shouldSuppressChildren(role: String, hasLabel: Bool) -> Bool {
    if role == "AXMenuBarItem" { return true }
    return hasLabel && Self.compactControlRoles.contains(role)
  }

  private func isTabStrip(role: String, roleDesc: String?, title: String?) -> Bool {
    let r = role.lowercased()
    let d = roleDesc?.lowercased() ?? ""
    let t = title?.lowercased() ?? ""
    return r == "axscrollarea" || r == "axtabgroup" || d == "tab bar" || t == "tab bar"
  }

  private func renderLine(
    index: Int, role: String, roleDesc: String?,
    title: String?, desc: String?, value: String?,
    placeholder: String?, traits: [String], meaningfulActions: [String]
  ) -> String {
    let rText = roleText(role: role, roleDesc: roleDesc)
    let name = title ?? desc
    var line = rText.isEmpty ? "\(index)" : "\(index) \(rText)"
    if !traits.isEmpty { line += " (\(traits.joined(separator: ", ")))" }
    if let name { line += " \(name)" }
    if let desc, desc != name { line += ", Description: \(desc)" }
    if let value, value != name { line += ", Value: \(value)" }
    if let placeholder, placeholder != name, placeholder != value { line += ", Placeholder: \(placeholder)" }
    if !meaningfulActions.isEmpty {
      line += ", Secondary Actions: \(meaningfulActions.map(prettyAction).joined(separator: ", "))"
    }
    return line
  }

  private func roleText(role: String, roleDesc: String?) -> String {
    if role == "AXGroup" || role == "AXUnknown" { return "container" }
    if role == "AXLink" { return "link" }
    if role == "AXMenuBarItem" { return "" }
    if let rd = roleDesc { return rd.lowercased() }
    let stripped = role.hasPrefix("AX") ? String(role.dropFirst(2)) : role
    return splitCamelCase(stripped).lowercased()
  }

  private func prettyAction(_ action: String) -> String {
    if action.hasPrefix("Name:") {
      let rest = action.dropFirst(5).prefix { !$0.isNewline }.trimmingCharacters(in: .whitespaces)
      if !rest.isEmpty { return rest }
    }
    let stripped = action.hasPrefix("AX") ? String(action.dropFirst(2)) : action
    return splitCamelCase(stripped.replacingOccurrences(of: "ByPage", with: "")).lowercased()
  }

  private func splitCamelCase(_ s: String) -> String {
    var out = ""
    for ch in s {
      if ch.isUppercase && !out.isEmpty { out.append(" ") }
      out.append(ch)
    }
    return out
  }

  private func clean(_ s: String?) -> String? {
    guard let s else { return nil }
    let cleaned = s.replacingOccurrences(of: "\n", with: " ")
      .replacingOccurrences(of: "\r", with: " ")
      .trimmingCharacters(in: .whitespaces)
    return cleaned.isEmpty ? nil : cleaned
  }
}
