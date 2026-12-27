import AppKit
import ApplicationServices
import CryptoKit
import ScreenCaptureKit

struct Banner: Codable, Hashable {
  let app, summary, body: String

  init?(_ fields: [String]) {
    let parts = fields.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter {
      !$0.isEmpty
    }
    guard parts.count >= 2, parts[0].utf8.count <= 256,
      parts.reduce(0, { $0 + $1.utf8.count }) < 8192
    else { return nil }
    app = parts[0]
    summary = parts[1]
    body = parts.dropFirst(2).joined(separator: "\n")
  }
}

// Observe only notification banners in the active console session. Never open
// Notification Center, read its database or enumerate other apps' AX trees.
final class Banners {
  private var previous: Set<Banner>?
  private func attribute(_ node: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(node, name as CFString, &value) == .success else {
      return nil
    }
    return value
  }
  // NotificationCenter also owns desktop widgets. Size alone cannot be
  // used as a discriminator. Only visit text under a recognized alert.
  static func classify(_ identifiers: [String]) -> Bool {
    let labels = identifiers.joined(separator: " ").lowercased()
    guard !labels.contains("widget") else { return false }
    return labels.contains("banner") || labels.contains("notificationcenteralert")
      || labels.contains("notification-center-alert") || labels.contains("notification-item")
      || labels.contains("notificationcell") || labels.contains("axnotification")
  }
  private func markers(_ node: AXUIElement, depth: Int, budget: inout Int) -> [String] {
    guard depth < 8, budget > 0 else { return [] }
    budget -= 1
    var labels = [kAXIdentifierAttribute, kAXSubroleAttribute].compactMap {
      attribute(node, $0) as? String
    }
    if labels.contains(where: { $0.lowercased().contains("widget") }) { return labels }
    for child in (attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? []).prefix(20) {
      labels += markers(child, depth: depth + 1, budget: &budget)
    }
    return labels
  }
  private func texts(_ node: AXUIElement, _ depth: Int, _ budget: inout Int) -> [String] {
    guard depth < 14, budget > 0 else { return [] }
    budget -= 1
    if attribute(node, kAXRoleAttribute) as? String == kAXStaticTextRole {
      return [
        attribute(node, kAXValueAttribute) as? String ?? attribute(node, kAXDescriptionAttribute)
          as? String ?? ""
      ]
    }
    let children = attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? []
    return children.prefix(80).flatMap { texts($0, depth + 1, &budget) }
  }
  func poll(enabled: Bool, send: (Banner) -> Void) {
    guard enabled, AXIsProcessTrusted(), unlocked(),
      let service = NSRunningApplication.runningApplications(
        withBundleIdentifier: "com.apple.notificationcenterui"
      ).first
    else {
      previous = nil
      return
    }
    let root = AXUIElementCreateApplication(service.processIdentifier)
    AXUIElementSetMessagingTimeout(root, 0.15)
    guard let windows = attribute(root, kAXWindowsAttribute) as? [AXUIElement] else { return }
    var current = Set<Banner>()
    for w in windows.prefix(12) {
      guard let size = attribute(w, kAXSizeAttribute), CFGetTypeID(size) == AXValueGetTypeID()
      else { continue }
      var rect = CGSize.zero
      guard AXValueGetValue(size as! AXValue, .cgSize, &rect), rect.width > 120,
        rect.width < 700, rect.height > 30, rect.height < 350
      else { continue }
      var count = 40
      guard Self.classify(markers(w, depth: 0, budget: &count)) else { continue }
      var budget = 100
      if let banner = Banner(texts(w, 0, &budget)) { current.insert(banner) }
    }
    if let previous { current.subtracting(previous).forEach(send) }
    previous = current
  }
}

func unlocked() -> Bool {
  guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
  return session["CGSSessionScreenIsLocked"] as? Bool != true
    && session["kCGSSessionOnConsoleKey"] as? Bool == true
}

@available(macOS 14, *)
struct Focus {
  let window: SCWindow
  let display: SCDisplay?
  let name, title: String
  var stamp: String {
    SHA256.hash(data: Data("\(window.windowID)\n\(name)\n\(title)\n\(window.frame)".utf8))
      .map { String(format: "%02x", $0) }.joined()
  }
  var region: String {
    let f = window.frame
    return "\(Int(f.minX)),\(Int(f.minY)) \(Int(f.width))x\(Int(f.height))"
  }
  static func read() async throws -> Focus? {
    guard unlocked(), CGPreflightScreenCaptureAccess(),
      let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier
    else { return nil }
    let content = try await SCShareableContent.excludingDesktopWindows(
      true, onScreenWindowsOnly: true)
    guard
      let w = content.windows.first(where: {
        $0.owningApplication?.processID == pid && $0.windowLayer == 0 && $0.isOnScreen
          && $0.frame.width > 1 && $0.frame.height > 1
      }),
      let app = w.owningApplication
    else { return nil }
    return Focus(
      window: w, display: content.displays.first { $0.displayID == CGMainDisplayID() },
      name: app.applicationName, title: w.title ?? "")
  }
  static func visibleWindows() async throws -> [[String: Any]] {
    guard unlocked(), CGPreflightScreenCaptureAccess() else {
      throw NSError(domain: "SudoLoco", code: 1)
    }
    let content = try await SCShareableContent.excludingDesktopWindows(
      true, onScreenWindowsOnly: true)
    return content.windows.compactMap { w in
      // Include every on-screen capturable layer. Full-display capture excludes
      // no windows, so floating panels above layer 0 must still be policy-checked.
      guard w.isOnScreen, w.frame.width > 1, w.frame.height > 1,
        let app = w.owningApplication
      else { return nil }
      let r = w.frame
      return [
        "class_name": app.applicationName, "title": w.title ?? "",
        "workspace": String(w.windowID),
        "at": [Int(r.minX), Int(r.minY)], "size": [Int(r.width), Int(r.height)],
      ]
    }
  }
  static func execute(_ args: [String]) async throws {
    if args[1] == "--windows" {
      FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: try await visibleWindows()))
      return
    }
    guard let f = try await read() else { exit(1) }
    let r = f.window.frame
    if args[1] == "--window" {
      let doc: [String: Any] = [
        "class_name": f.name, "title": f.title, "workspace": f.stamp,
        "at": [Int(r.minX), Int(r.minY)], "size": [Int(r.width), Int(r.height)],
      ]
      FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: doc))
      return
    }
    guard args.count == 5, f.stamp == args[4] else { exit(1) }
    let filter: SCContentFilter
    if args[2] == "display", let display = f.display {
      filter = SCContentFilter(display: display, excludingWindows: [])
    } else if args[2] == f.region {
      filter = SCContentFilter(desktopIndependentWindow: f.window)
    } else {
      exit(1)
    }
    let config = SCStreamConfiguration()
    let size = filter.contentRect.size
    let scale = min(1.0, 1600 / max(size.width, size.height))
    config.width = max(1, Int(size.width * scale))
    config.height = max(1, Int(size.height * scale))
    config.showsCursor = false
    let image = try await SCScreenshotManager.captureImage(
      contentFilter: filter, configuration: config)
    guard try await read()?.stamp == f.stamp,
      let data = NSBitmapImageRep(cgImage: image).representation(
        using: args[3] == "png" ? .png : .jpeg,
        properties: [.compressionFactor: 0.78])
    else { exit(1) }
    FileHandle.standardOutput.write(data)
  }
}

// The agent validates the key allowlist, bounds and local remote-input policy
// before sending an event. Recheck the window identity and console locally.
func applyInput(_ stamp: String) async throws {
  guard AXIsProcessTrusted(), let focus = try await Focus.read(), focus.stamp == stamp,
    let event = try JSONSerialization.jsonObject(
      with: FileHandle.standardInput.readDataToEndOfFile()) as? [String: JSON],
    event.count == 1, let (kind, fields) = event.first
  else { return }
  var result: CGEvent?
  switch kind {
  case "PointerMove", "PointerDown", "PointerUp":
    guard let x = fields["x"] as? Double, let y = fields["y"] as? Double,
      (0...1).contains(x), (0...1).contains(y)
    else { return }
    let frame = focus.window.frame
    let point = CGPoint(
      x: frame.minX + x * (frame.width - 1), y: frame.minY + y * (frame.height - 1))
    let down = kind == "PointerDown"
    let button = fields["button"] as? String
    let which: CGMouseButton = button == "Right" ? .right : button == "Middle" ? .center : .left
    var type: CGEventType = .mouseMoved
    if kind != "PointerMove" {
      switch which {
      case .left: type = down ? .leftMouseDown : .leftMouseUp
      case .right: type = down ? .rightMouseDown : .rightMouseUp
      default: type = down ? .otherMouseDown : .otherMouseUp
      }
    }
    result = CGEvent(
      mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: which)
  case "Scroll":
    guard let dx = fields["dx"] as? Double, let dy = fields["dy"] as? Double,
      abs(dx) < 100000, abs(dy) < 100000
    else { return }
    result = CGEvent(
      scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: Int32(dy),
      wheel2: Int32(dx), wheel3: 0)
  case "KeyDown", "KeyUp":
    guard let key = fields["key"] as? String else { return }
    let keys: [String: CGKeyCode] = [
      "Return": 36, "Tab": 48, "space": 49, "Escape": 53, "BackSpace": 51, "Delete": 117,
      "Left": 123, "Right": 124, "Down": 125, "Up": 126, "shift": 56, "ctrl": 59, "alt": 58,
      "meta": 55, "super": 55,
      "Home": 115, "End": 119, "Page_Up": 116, "Page_Down": 121,
    ]
    guard
      keys[key] != nil || (key.utf16.count == 1 && key.first?.isLetter == true)
        || (key.count == 1 && key.first?.isNumber == true)
    else { return }
    result = CGEvent(
      keyboardEventSource: nil, virtualKey: keys[key] ?? 0, keyDown: kind == "KeyDown")
    if keys[key] == nil {
      var code = key.utf16.first!
      result?.keyboardSetUnicodeString(stringLength: 1, unicodeString: &code)
    }
  case "Paste":
    guard let text = fields["text"] as? String else { return }
    NSPasteboard.general.prepareForNewContents(with: .currentHostOnly)
    NSPasteboard.general.setString(text, forType: .string)
  default: return
  }
  result?.post(tap: .cghidEventTap)
}
