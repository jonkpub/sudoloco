import AppKit

// MARK: - SudoLoco Brand Tokens

enum SudoBrand {
  static let obsidian = NSColor(srgbRed: 0.055, green: 0.051, blue: 0.047, alpha: 1.0)
  static let obsidianTint = NSColor(srgbRed: 0.082, green: 0.078, blue: 0.075, alpha: 0.90)
  static let cardFill = NSColor(srgbRed: 0.130, green: 0.127, blue: 0.138, alpha: 0.92)
  static let cardRim = NSColor(srgbRed: 0.961, green: 0.929, blue: 0.855, alpha: 0.12)
  static let cardActiveRim = NSColor(srgbRed: 0.875, green: 0.690, blue: 0.259, alpha: 0.72)
  static let ivory = NSColor(srgbRed: 0.961, green: 0.929, blue: 0.855, alpha: 1.0)
  static let ivoryMuted = NSColor(srgbRed: 0.722, green: 0.698, blue: 0.651, alpha: 1.0)
  static let ivoryFaint = NSColor(srgbRed: 0.522, green: 0.502, blue: 0.467, alpha: 1.0)
  static let gold = NSColor(srgbRed: 0.875, green: 0.690, blue: 0.259, alpha: 1.0)
  static let goldWash = NSColor(srgbRed: 0.875, green: 0.690, blue: 0.259, alpha: 0.16)
  static let espressoInk = NSColor(srgbRed: 0.110, green: 0.082, blue: 0.031, alpha: 1.0)
  static let grantedFill = NSColor(srgbRed: 0.071, green: 0.243, blue: 0.188, alpha: 0.88)
  static let grantedBorder = NSColor(srgbRed: 0.333, green: 0.859, blue: 0.596, alpha: 0.55)
  static let grantedInk = NSColor(srgbRed: 0.333, green: 0.859, blue: 0.596, alpha: 1.0)
  static let slotFill = NSColor(srgbRed: 0.035, green: 0.035, blue: 0.039, alpha: 0.52)
  static let slotDash = NSColor(srgbRed: 0.875, green: 0.690, blue: 0.259, alpha: 0.48)
  static let slotInk = NSColor(srgbRed: 0.635, green: 0.608, blue: 0.557, alpha: 1.0)
  static let settingsRowFill = NSColor(srgbRed: 0.160, green: 0.158, blue: 0.168, alpha: 0.95)
}

enum PermissionKind: Equatable {
  case accessibility
  case screenRecording

  var cardTitle: String {
    switch self {
    case .accessibility: return "Notification Forwarding"
    case .screenRecording: return "Live Peek & Captures"
    }
  }

  var cardSubtitle: String {
    switch self {
    case .accessibility: return "Mirror Mac alerts to your phone."
    case .screenRecording: return "Encrypted screen glance on demand."
    }
  }

  var featureShortName: String {
    switch self {
    case .accessibility: return "Accessibility"
    case .screenRecording: return "Live Peek"
    }
  }

  var symbolName: String {
    switch self {
    case .accessibility: return "bell.badge.fill"
    case .screenRecording: return "viewfinder"
    }
  }

  var settingsURL: URL {
    switch self {
    case .accessibility:
      return URL(
        string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!
    case .screenRecording:
      return URL(
        string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")!
    }
  }

  var isGranted: Bool {
    switch self {
    case .accessibility: return AXIsProcessTrusted()
    case .screenRecording: return CGPreflightScreenCaptureAccess()
    }
  }
}

// MARK: - Non-Activating Borderless Panel (Above Popover & System Settings)

private final class FloatingCardPanel: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

private final class FirstMouseButton: NSButton {
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// Bouncing SudoLoco gold upward arrow above the draggable System Settings row.
private final class BounceArrowView: NSView {
  private var phase: CGFloat = 0
  private var timer: Timer?

  override init(frame: NSRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      widthAnchor.constraint(equalToConstant: 24),
      heightAnchor.constraint(equalToConstant: 24),
    ])
  }
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    timer?.invalidate()
    timer = nil
    if window != nil {
      timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30.0, repeats: true) { [weak self] _ in
        guard let self else { return }
        self.phase = (self.phase + 0.07).truncatingRemainder(dividingBy: .pi * 2)
        self.needsDisplay = true
      }
    }
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    let bob = sin(phase) * 2.2
    let cx = bounds.midX
    let cy = bounds.midY + bob

    let p = NSBezierPath()
    p.move(to: NSPoint(x: cx, y: cy + 9.5))
    p.line(to: NSPoint(x: cx + 8.5, y: cy + 1))
    p.line(to: NSPoint(x: cx + 3.8, y: cy + 1))
    p.line(to: NSPoint(x: cx + 3.8, y: cy - 7.5))
    p.line(to: NSPoint(x: cx - 3.8, y: cy - 7.5))
    p.line(to: NSPoint(x: cx - 3.8, y: cy + 1))
    p.line(to: NSPoint(x: cx - 8.5, y: cy + 1))
    p.close()
    p.lineJoinStyle = .round

    SudoBrand.gold.setFill()
    p.fill()
    SudoBrand.ivory.withAlphaComponent(0.9).setStroke()
    p.lineWidth = 1.1
    p.stroke()
  }
}

/// System-Settings-matched draggable app row: grab on first click and drag ~2 cm straight up.
private final class DraggableSettingsRow: NSView, NSDraggingSource {
  private let iconView = NSImageView()
  private let nameLabel = NSTextField(labelWithString: "SudoLoco")
  private let hintLabel = NSTextField(labelWithString: "Drag up ↑")
  private var dragOrigin: NSPoint = .zero
  var onDragStateChanged: ((Bool) -> Void)?

  override init(frame: NSRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false
    wantsLayer = true
    layer?.cornerRadius = 10
    layer?.backgroundColor = SudoBrand.settingsRowFill.cgColor
    layer?.borderWidth = 1
    layer?.borderColor = SudoBrand.cardRim.cgColor

    iconView.translatesAutoresizingMaskIntoConstraints = false
    iconView.image = NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)
    iconView.imageScaling = .scaleProportionallyUpOrDown

    nameLabel.font = .systemFont(ofSize: 13.5, weight: .medium)
    nameLabel.textColor = SudoBrand.ivory

    hintLabel.font = .systemFont(ofSize: 11, weight: .semibold)
    hintLabel.textColor = SudoBrand.gold

    let grip = NSImageView()
    grip.translatesAutoresizingMaskIntoConstraints = false
    grip.image = NSImage(systemSymbolName: "line.3.horizontal", accessibilityDescription: "Drag")
    grip.contentTintColor = SudoBrand.ivoryFaint

    let row = NSStackView(views: [iconView, nameLabel, NSView(), hintLabel, grip])
    row.orientation = .horizontal
    row.alignment = .centerY
    row.spacing = 10
    row.translatesAutoresizingMaskIntoConstraints = false
    addSubview(row)

    NSLayoutConstraint.activate([
      heightAnchor.constraint(equalToConstant: 42),
      iconView.widthAnchor.constraint(equalToConstant: 26),
      iconView.heightAnchor.constraint(equalToConstant: 26),
      grip.widthAnchor.constraint(equalToConstant: 14),
      grip.heightAnchor.constraint(equalToConstant: 14),
      row.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 10),
      row.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12),
      row.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
  }
  required init?(coder: NSCoder) { fatalError() }

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

  override func resetCursorRects() {
    addCursorRect(bounds, cursor: .openHand)
  }

  override func mouseDown(with event: NSEvent) {
    dragOrigin = convert(event.locationInWindow, from: nil)
  }

  override func mouseDragged(with event: NSEvent) {
    let pt = convert(event.locationInWindow, from: nil)
    guard hypot(pt.x - dragOrigin.x, pt.y - dragOrigin.y) >= 2.5 else { return }

    let appURL = Bundle.main.bundleURL as NSURL
    let item = NSDraggingItem(pasteboardWriter: appURL)
    let icon = NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)
    icon.size = NSSize(width: 48, height: 48)
    item.setDraggingFrame(
      NSRect(x: pt.x - 24, y: pt.y - 24, width: 48, height: 48), contents: icon)
    beginDraggingSession(with: [item], event: event, source: self)
  }

  func draggingSession(
    _ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext
  ) -> NSDragOperation {
    [.copy, .link]
  }

  func draggingSession(_ session: NSDraggingSession, willBeginAt screenPoint: NSPoint) {
    onDragStateChanged?(true)
  }

  func draggingSession(
    _ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation
  ) {
    onDragStateChanged?(false)
  }
}

// MARK: - Floating Lift-Off Card Controller (Lifts from Dropdown -> Docks Under System Settings)

final class PermissionGuideController {
  private var panel: FloatingCardPanel?
  private var glassView: NSVisualEffectView?
  private var instructionLabel: NSTextField?
  private var arrowView: BounceArrowView?
  private var trackTimer: Timer?
  private(set) var activeKind: PermissionKind?
  private var originRect: NSRect = .zero
  private var isAnimating = false
  private var isDragging = false
  private var pollTick = 0
  private var grantedHandled = false

  var isActive: Bool { panel != nil }
  var onGranted: ((PermissionKind) -> Void)?
  var onReturn: ((PermissionKind) -> Void)?

  static func systemSettingsFrame() -> NSRect? {
    let settingsPID = NSRunningApplication
      .runningApplications(withBundleIdentifier: "com.apple.systempreferences")
      .first?.processIdentifier
    guard
      let primaryMaxY = NSScreen.screens.first?.frame.maxY,
      let list = CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID
      ) as? [[String: Any]]
    else { return nil }

    for info in list {
      guard (info[kCGWindowLayer as String] as? Int) == 0 else { continue }
      let pid = info[kCGWindowOwnerPID as String] as? pid_t
      let owner = info[kCGWindowOwnerName as String] as? String
      guard (settingsPID != nil && pid == settingsPID) || owner == "System Settings" else {
        continue
      }
      guard
        let boundsDict = info[kCGWindowBounds as String] as? NSDictionary,
        let cgRect = CGRect(dictionaryRepresentation: boundsDict),
        cgRect.width >= 480, cgRect.height >= 360
      else { continue }

      return NSRect(
        x: cgRect.origin.x,
        y: primaryMaxY - cgRect.origin.y - cgRect.height,
        width: cgRect.width,
        height: cgRect.height
      )
    }
    return nil
  }

  static func dockedRect(for settingsFrame: NSRect, cardHeight: CGFloat = 108) -> NSRect {
    let sidebarWidth: CGFloat = 228
    let rightInset: CGFloat = 20
    let bottomInset: CGFloat = 18
    let width = max(340, settingsFrame.width - sidebarWidth - rightInset)
    var rect = NSRect(
      x: settingsFrame.minX + sidebarWidth,
      y: settingsFrame.minY + bottomInset,
      width: width,
      height: cardHeight
    )
    if let visible = NSScreen.screens.first(where: { $0.frame.intersects(settingsFrame) })?
      .visibleFrame
    {
      rect.origin.x = min(max(rect.origin.x, visible.minX + 8), visible.maxX - rect.width - 8)
      rect.origin.y = min(max(rect.origin.y, visible.minY + 8), visible.maxY - rect.height - 8)
    }
    return rect
  }

  func show(kind: PermissionKind, from sourceRect: NSRect?) {
    closeImmediate()
    activeKind = kind
    grantedHandled = false
    pollTick = 0

    let fallbackScreen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    let startRect =
      (sourceRect.flatMap { $0.width >= 100 && $0.height >= 40 ? $0 : nil })
      ?? NSRect(
        x: fallbackScreen.maxX - 340, y: fallbackScreen.maxY - 240, width: 300, height: 84)
    originRect = startRect

    // Open System Settings straight to the exact Privacy pane
    NSWorkspace.shared.open(kind.settingsURL)

    let p = FloatingCardPanel(
      contentRect: startRect,
      styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered, defer: false)
    p.isOpaque = false
    p.backgroundColor = .clear
    p.hasShadow = true
    p.isFloatingPanel = true
    // Sit ABOVE both NSPopover (.popUpMenu = 101) and System Settings so the card visibly lifts out
    p.level = NSWindow.Level(rawValue: NSWindow.Level.popUpMenu.rawValue + 2)
    p.hidesOnDeactivate = false
    p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
    p.appearance = NSAppearance(named: .darkAqua)
    p.alphaValue = 0.0

    let glass = NSVisualEffectView(frame: NSRect(origin: .zero, size: startRect.size))
    glass.material = .hudWindow
    glass.blendingMode = .behindWindow
    glass.state = .active
    glass.wantsLayer = true
    glass.layer?.cornerRadius = 16
    glass.layer?.masksToBounds = true
    glass.layer?.backgroundColor = SudoBrand.obsidianTint.cgColor
    glass.layer?.borderWidth = 1.25
    glass.layer?.borderColor = SudoBrand.cardActiveRim.cgColor
    glassView = glass

    let arrow = BounceArrowView()
    arrowView = arrow

    let instr = NSTextField(labelWithAttributedString: Self.makeInstruction(for: kind))
    instr.lineBreakMode = .byTruncatingTail
    instructionLabel = instr

    let topRow = NSStackView(views: [arrow, instr, NSView()])
    topRow.orientation = .horizontal
    topRow.alignment = .centerY
    topRow.spacing = 8

    let back = FirstMouseButton(title: "", target: self, action: #selector(backClicked))
    back.bezelStyle = .regularSquare
    back.isBordered = false
    back.wantsLayer = true
    back.layer?.cornerRadius = 15
    back.layer?.backgroundColor = NSColor.labelColor.withAlphaComponent(0.10).cgColor
    back.image = NSImage(systemSymbolName: "chevron.left", accessibilityDescription: "Back")
    back.contentTintColor = SudoBrand.ivoryMuted
    back.toolTip = "Return card to SudoLoco"
    back.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      back.widthAnchor.constraint(equalToConstant: 30),
      back.heightAnchor.constraint(equalToConstant: 30),
    ])

    let row = DraggableSettingsRow()
    row.onDragStateChanged = { [weak self] dragging in
      self?.isDragging = dragging
    }

    let bottomRow = NSStackView(views: [back, row])
    bottomRow.orientation = .horizontal
    bottomRow.alignment = .centerY
    bottomRow.spacing = 10

    let root = NSStackView(views: [topRow, bottomRow])
    root.orientation = .vertical
    root.alignment = .leading
    root.spacing = 10
    root.translatesAutoresizingMaskIntoConstraints = false
    glass.addSubview(root)

    NSLayoutConstraint.activate([
      root.topAnchor.constraint(equalTo: glass.topAnchor, constant: 13),
      root.bottomAnchor.constraint(equalTo: glass.bottomAnchor, constant: -13),
      root.leadingAnchor.constraint(equalTo: glass.leadingAnchor, constant: 14),
      root.trailingAnchor.constraint(equalTo: glass.trailingAnchor, constant: -14),
      topRow.widthAnchor.constraint(equalTo: root.widthAnchor),
      bottomRow.widthAnchor.constraint(equalTo: root.widthAnchor),
    ])

    p.contentView = glass
    p.orderFrontRegardless()
    panel = p

    // Wait briefly for System Settings window to appear, then gracefully glide beneath its list.
    waitForSettingsAndGlide(attemptsRemaining: 36)
  }

  private static func makeInstruction(for kind: PermissionKind) -> NSAttributedString {
    let base: [NSAttributedString.Key: Any] = [
      .font: NSFont.systemFont(ofSize: 13, weight: .regular),
      .foregroundColor: SudoBrand.ivoryMuted,
    ]
    let bold: [NSAttributedString.Key: Any] = [
      .font: NSFont.systemFont(ofSize: 13, weight: .semibold),
      .foregroundColor: SudoBrand.ivory,
    ]
    let str = NSMutableAttributedString(string: "Drag ", attributes: base)
    str.append(NSAttributedString(string: "SudoLoco", attributes: bold))
    str.append(NSAttributedString(string: " up into the list to allow ", attributes: base))
    str.append(NSAttributedString(string: kind.featureShortName, attributes: bold))
    return str
  }

  private func waitForSettingsAndGlide(attemptsRemaining: Int) {
    guard let p = panel else { return }
    if let settingsFrame = Self.systemSettingsFrame() {
      let target = Self.dockedRect(for: settingsFrame)
      animateLiftOff(panel: p, to: target)
      return
    }
    if attemptsRemaining > 0 {
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
        self?.waitForSettingsAndGlide(attemptsRemaining: attemptsRemaining - 1)
      }
    } else {
      let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
      let fallback = NSRect(x: screen.midX - 220, y: screen.minY + 120, width: 440, height: 108)
      animateLiftOff(panel: p, to: fallback)
    }
  }

  private func animateLiftOff(panel p: FloatingCardPanel, to target: NSRect) {
    isAnimating = true
    NSAnimationContext.runAnimationGroup(
      { ctx in
        ctx.duration = 0.45
        ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.22, 1.0, 0.36, 1.0)
        p.animator().setFrame(target, display: true)
        p.animator().alphaValue = 1.0
      },
      completionHandler: { [weak self] in
        self?.isAnimating = false
        self?.startLiveTracking()
      })
  }

  private func startLiveTracking() {
    trackTimer?.invalidate()
    trackTimer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30.0, repeats: true) { [weak self] _ in
      guard let self, let p = self.panel, let kind = self.activeKind else { return }
      self.pollTick += 1

      if !self.isAnimating && !self.isDragging, let sf = Self.systemSettingsFrame() {
        let next = Self.dockedRect(for: sf)
        if abs(next.origin.x - p.frame.origin.x) > 0.5
          || abs(next.origin.y - p.frame.origin.y) > 0.5
          || abs(next.width - p.frame.width) > 0.5
        {
          p.setFrame(next, display: true, animate: false)
        }
      }

      if self.pollTick % 15 == 0 && !self.grantedHandled && kind.isGranted {
        self.handleGranted(kind: kind)
      }
    }
  }

  private func handleGranted(kind: PermissionKind) {
    grantedHandled = true
    trackTimer?.invalidate()
    trackTimer = nil

    glassView?.layer?.borderColor = SudoBrand.grantedBorder.cgColor
    glassView?.layer?.backgroundColor = SudoBrand.grantedFill.cgColor
    arrowView?.isHidden = true
    instructionLabel?.attributedStringValue = NSAttributedString(
      string: "✓  Unlocked — Papi’s in!",
      attributes: [
        .font: NSFont.systemFont(ofSize: 13.5, weight: .semibold),
        .foregroundColor: SudoBrand.grantedInk,
      ])

    DispatchQueue.main.asyncAfter(deadline: .now() + 0.65) { [weak self] in
      self?.glideBackAndClose(granted: true)
    }
  }

  @objc private func backClicked() {
    glideBackAndClose(granted: false)
  }

  func glideBackAndClose(granted: Bool) {
    trackTimer?.invalidate()
    trackTimer = nil
    guard let p = panel, let kind = activeKind else {
      closeImmediate()
      return
    }
    isAnimating = true
    NSAnimationContext.runAnimationGroup(
      { ctx in
        ctx.duration = 0.34
        ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.4, 0.0, 0.2, 1.0)
        p.animator().setFrame(self.originRect, display: true)
        p.animator().alphaValue = 0.0
      },
      completionHandler: { [weak self] in
        self?.closeImmediate()
        if granted {
          self?.onGranted?(kind)
        } else {
          self?.onReturn?(kind)
        }
      })
  }

  func closeImmediate() {
    trackTimer?.invalidate()
    trackTimer = nil
    panel?.orderOut(nil)
    panel = nil
    isAnimating = false
    isDragging = false
    activeKind = nil
  }
}
