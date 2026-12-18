import AppKit

// MARK: - SudoLoco Brand Tokens (matching crates/app/src/theme.rs & marks.rs)

private enum Brand {
  static let obsidian = NSColor(srgbRed: 0.055, green: 0.051, blue: 0.047, alpha: 1.0)
  static let obsidianTint = NSColor(srgbRed: 0.078, green: 0.075, blue: 0.071, alpha: 0.84)
  static let cardFill = NSColor(srgbRed: 0.125, green: 0.122, blue: 0.133, alpha: 0.90)
  static let cardRim = NSColor(srgbRed: 0.961, green: 0.929, blue: 0.855, alpha: 0.12)
  static let cardActiveRim = NSColor(srgbRed: 0.875, green: 0.690, blue: 0.259, alpha: 0.68)
  static let ivory = NSColor(srgbRed: 0.961, green: 0.929, blue: 0.855, alpha: 1.0)
  static let ivoryMuted = NSColor(srgbRed: 0.722, green: 0.698, blue: 0.651, alpha: 1.0)
  static let ivoryFaint = NSColor(srgbRed: 0.522, green: 0.502, blue: 0.467, alpha: 1.0)
  static let gold = NSColor(srgbRed: 0.875, green: 0.690, blue: 0.259, alpha: 1.0)
  static let goldWash = NSColor(srgbRed: 0.875, green: 0.690, blue: 0.259, alpha: 0.15)
  static let espressoInk = NSColor(srgbRed: 0.110, green: 0.082, blue: 0.031, alpha: 1.0)
  static let grantedFill = NSColor(srgbRed: 0.071, green: 0.243, blue: 0.188, alpha: 0.82)
  static let grantedBorder = NSColor(srgbRed: 0.333, green: 0.859, blue: 0.596, alpha: 0.48)
  static let grantedInk = NSColor(srgbRed: 0.333, green: 0.859, blue: 0.596, alpha: 1.0)
  static let slotFill = NSColor(srgbRed: 0.035, green: 0.035, blue: 0.039, alpha: 0.48)
  static let slotDash = NSColor(srgbRed: 0.875, green: 0.690, blue: 0.259, alpha: 0.44)
  static let slotInk = NSColor(srgbRed: 0.604, green: 0.580, blue: 0.533, alpha: 1.0)
  static let settingsRowFill = NSColor(srgbRed: 0.155, green: 0.153, blue: 0.162, alpha: 0.94)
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
    case .accessibility: return "Mirrors Mac alerts to your phone so you never miss a prompt."
    case .screenRecording: return "Streams a private peer-to-peer view of your screen on demand."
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

// MARK: - Non-Activating Borderless Panel & First-Mouse Controls

private final class FloatingCardPanel: NSPanel {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

private final class FirstMouseButton: NSButton {
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

/// Bouncing SudoLoco gold upward arrow sitting above the draggable Settings row.
private final class BounceArrowView: NSView {
  private var phase: CGFloat = 0
  private var timer: Timer?

  override init(frame: NSRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      widthAnchor.constraint(equalToConstant: 26),
      heightAnchor.constraint(equalToConstant: 26),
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
        self.phase = (self.phase + 0.065).truncatingRemainder(dividingBy: .pi * 2)
        self.needsDisplay = true
      }
    }
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    let bob = sin(phase) * 2.4
    let cx = bounds.midX
    let cy = bounds.midY + bob

    // Crisp upward arrow (gold fill + warm ivory hairline stroke)
    let p = NSBezierPath()
    p.move(to: NSPoint(x: cx, y: cy + 10))
    p.line(to: NSPoint(x: cx + 9, y: cy + 1))
    p.line(to: NSPoint(x: cx + 4, y: cy + 1))
    p.line(to: NSPoint(x: cx + 4, y: cy - 8))
    p.line(to: NSPoint(x: cx - 4, y: cy - 8))
    p.line(to: NSPoint(x: cx - 4, y: cy + 1))
    p.line(to: NSPoint(x: cx - 9, y: cy + 1))
    p.close()
    p.lineJoinStyle = .round

    Brand.gold.setFill()
    p.fill()
    Brand.ivory.withAlphaComponent(0.9).setStroke()
    p.lineWidth = 1.2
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
    layer?.backgroundColor = Brand.settingsRowFill.cgColor
    layer?.borderWidth = 1
    layer?.borderColor = Brand.cardRim.cgColor

    iconView.translatesAutoresizingMaskIntoConstraints = false
    iconView.image = NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)
    iconView.imageScaling = .scaleProportionallyUpOrDown

    nameLabel.font = .systemFont(ofSize: 13.5, weight: .medium)
    nameLabel.textColor = Brand.ivory

    hintLabel.font = .systemFont(ofSize: 11, weight: .semibold)
    hintLabel.textColor = Brand.gold

    let grip = NSImageView()
    grip.translatesAutoresizingMaskIntoConstraints = false
    grip.image = NSImage(systemSymbolName: "line.3.horizontal", accessibilityDescription: "Drag")
    grip.contentTintColor = Brand.ivoryFaint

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

// MARK: - Floating Lift-Off Card Controller (Tracks System Settings Live)

final class PermissionGuideController {
  private var panel: FloatingCardPanel?
  private var glassView: NSVisualEffectView?
  private var instructionLabel: NSTextField?
  private var arrowView: BounceArrowView?
  private var dragRow: DraggableSettingsRow?
  private var backButton: FirstMouseButton?
  private var trackTimer: Timer?
  private var currentKind: PermissionKind?
  private var originRect: NSRect = .zero
  private var isAnimating = false
  private var isDragging = false
  private var pollTick = 0
  private var grantedHandled = false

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
    currentKind = kind
    grantedHandled = false
    pollTick = 0

    let fallbackScreen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    let startRect =
      sourceRect
      ?? NSRect(
        x: fallbackScreen.midX - 220, y: fallbackScreen.midY - 54, width: 440, height: 108)
    originRect = startRect

    // Open System Settings straight to the exact Privacy pane (zero osascript / Automation needed)
    NSWorkspace.shared.open(kind.settingsURL)

    let p = FloatingCardPanel(
      contentRect: startRect,
      styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered, defer: false)
    p.isOpaque = false
    p.backgroundColor = .clear
    p.hasShadow = true
    p.isFloatingPanel = true
    p.level = .floating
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
    glass.layer?.backgroundColor = Brand.obsidianTint.cgColor
    glass.layer?.borderWidth = 1.2
    glass.layer?.borderColor = Brand.cardActiveRim.cgColor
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
    back.contentTintColor = Brand.ivoryMuted
    back.toolTip = "Return card to SudoLoco"
    back.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      back.widthAnchor.constraint(equalToConstant: 30),
      back.heightAnchor.constraint(equalToConstant: 30),
    ])
    backButton = back

    let row = DraggableSettingsRow()
    row.onDragStateChanged = { [weak self] dragging in
      self?.isDragging = dragging
    }
    dragRow = row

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
    waitForSettingsAndGlide(attemptsRemaining: 30)
  }

  private static func makeInstruction(for kind: PermissionKind) -> NSAttributedString {
    let base: [NSAttributedString.Key: Any] = [
      .font: NSFont.systemFont(ofSize: 13, weight: .regular),
      .foregroundColor: Brand.ivoryMuted,
    ]
    let bold: [NSAttributedString.Key: Any] = [
      .font: NSFont.systemFont(ofSize: 13, weight: .semibold),
      .foregroundColor: Brand.ivory,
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
        ctx.duration = 0.44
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
      guard let self, let p = self.panel, let kind = self.currentKind else { return }
      self.pollTick += 1

      // Track System Settings window live at 30fps (paused while animating or mid-drag)
      if !self.isAnimating && !self.isDragging, let sf = Self.systemSettingsFrame() {
        let next = Self.dockedRect(for: sf)
        if abs(next.origin.x - p.frame.origin.x) > 0.5
          || abs(next.origin.y - p.frame.origin.y) > 0.5
          || abs(next.width - p.frame.width) > 0.5
        {
          p.setFrame(next, display: true, animate: false)
        }
      }

      // Check permission grant every ~0.5s
      if self.pollTick % 15 == 0 && !self.grantedHandled && kind.isGranted {
        self.handleGranted(kind: kind)
      }
    }
  }

  private func handleGranted(kind: PermissionKind) {
    grantedHandled = true
    trackTimer?.invalidate()
    trackTimer = nil

    glassView?.layer?.borderColor = Brand.grantedBorder.cgColor
    glassView?.layer?.backgroundColor = Brand.grantedFill.cgColor
    arrowView?.isHidden = true
    instructionLabel?.attributedStringValue = NSAttributedString(
      string: "✓  Unlocked — you’re good to go.",
      attributes: [
        .font: NSFont.systemFont(ofSize: 13.5, weight: .semibold),
        .foregroundColor: Brand.grantedInk,
      ])
    onGranted?(kind)

    DispatchQueue.main.asyncAfter(deadline: .now() + 0.78) { [weak self] in
      self?.glideBackAndClose(notifyReturn: false)
    }
  }

  @objc private func backClicked() {
    glideBackAndClose(notifyReturn: true)
  }

  func glideBackAndClose(notifyReturn: Bool) {
    trackTimer?.invalidate()
    trackTimer = nil
    guard let p = panel, let kind = currentKind else {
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
        if notifyReturn { self?.onReturn?(kind) }
      })
  }

  func closeImmediate() {
    trackTimer?.invalidate()
    trackTimer = nil
    panel?.orderOut(nil)
    panel = nil
    isAnimating = false
    isDragging = false
    currentKind = nil
  }
}

// MARK: - Dashed Lift-Off Placeholder Slot View

private final class DashedSlotView: NSView {
  override init(frame: NSRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false
    wantsLayer = true
    layer?.cornerRadius = 20
    layer?.backgroundColor = Brand.slotFill.cgColor

    let primary = NSTextField(labelWithString: "COMPLETE IN SYSTEM SETTINGS")
    primary.font = .systemFont(ofSize: 11.5, weight: .semibold)
    primary.textColor = Brand.slotInk
    primary.alignment = .center

    let secondary = NSTextField(
      labelWithString: "Drop SudoLoco in the list — this slot will snap back.")
    secondary.font = .systemFont(ofSize: 10.5, weight: .regular)
    secondary.textColor = Brand.ivoryFaint
    secondary.alignment = .center

    let stack = NSStackView(views: [primary, secondary])
    stack.orientation = .vertical
    stack.alignment = .centerX
    stack.spacing = 3
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)

    NSLayoutConstraint.activate([
      heightAnchor.constraint(equalToConstant: 82),
      stack.centerXAnchor.constraint(equalTo: centerXAnchor),
      stack.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
  }
  required init?(coder: NSCoder) { fatalError() }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    let path = NSBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: 20, yRadius: 20)
    Brand.slotDash.setStroke()
    path.lineWidth = 1.4
    path.setLineDash([5, 4], count: 2, phase: 0)
    path.stroke()
  }
}

// MARK: - Onboarding Permission Card Row

private final class OnboardingPermissionRow: NSView {
  let kind: PermissionKind
  private let cardContainer = NSView()
  private let slotView = DashedSlotView()
  private let allowButton = NSButton(title: "Allow", target: nil, action: nil)
  private let doneBadge = NSView()
  var onAllow: ((PermissionKind, NSRect) -> Void)?

  init(kind: PermissionKind) {
    self.kind = kind
    super.init(frame: .zero)
    translatesAutoresizingMaskIntoConstraints = false

    cardContainer.translatesAutoresizingMaskIntoConstraints = false
    cardContainer.wantsLayer = true
    cardContainer.layer?.cornerRadius = 20
    cardContainer.layer?.backgroundColor = Brand.cardFill.cgColor
    cardContainer.layer?.borderWidth = 1
    cardContainer.layer?.borderColor = Brand.cardRim.cgColor

    let iconBox = NSView()
    iconBox.translatesAutoresizingMaskIntoConstraints = false
    iconBox.wantsLayer = true
    iconBox.layer?.cornerRadius = 12
    iconBox.layer?.backgroundColor = Brand.goldWash.cgColor
    iconBox.layer?.borderWidth = 1
    iconBox.layer?.borderColor = Brand.gold.withAlphaComponent(0.32).cgColor
    NSLayoutConstraint.activate([
      iconBox.widthAnchor.constraint(equalToConstant: 44),
      iconBox.heightAnchor.constraint(equalToConstant: 44),
    ])

    let glyph = NSImageView()
    glyph.translatesAutoresizingMaskIntoConstraints = false
    let cfg = NSImage.SymbolConfiguration(pointSize: 20, weight: .medium)
    glyph.image = NSImage(systemSymbolName: kind.symbolName, accessibilityDescription: kind.cardTitle)?
      .withSymbolConfiguration(cfg)
    glyph.contentTintColor = Brand.gold
    iconBox.addSubview(glyph)
    NSLayoutConstraint.activate([
      glyph.centerXAnchor.constraint(equalTo: iconBox.centerXAnchor),
      glyph.centerYAnchor.constraint(equalTo: iconBox.centerYAnchor),
    ])

    let title = NSTextField(labelWithString: kind.cardTitle)
    title.font = .systemFont(ofSize: 15, weight: .semibold)
    title.textColor = Brand.ivory

    let subtitle = NSTextField(labelWithString: kind.cardSubtitle)
    subtitle.font = .systemFont(ofSize: 12, weight: .regular)
    subtitle.textColor = Brand.ivoryMuted
    subtitle.lineBreakMode = .byTruncatingTail

    let textStack = NSStackView(views: [title, subtitle])
    textStack.orientation = .vertical
    textStack.alignment = .leading
    textStack.spacing = 2

    allowButton.isBordered = false
    allowButton.wantsLayer = true
    allowButton.layer?.cornerRadius = 14
    allowButton.layer?.backgroundColor = Brand.gold.cgColor
    allowButton.attributedTitle = NSAttributedString(
      string: "Allow",
      attributes: [
        .foregroundColor: Brand.espressoInk,
        .font: NSFont.systemFont(ofSize: 13, weight: .semibold),
      ])
    allowButton.translatesAutoresizingMaskIntoConstraints = false
    allowButton.target = self
    allowButton.action = #selector(allowClicked)
    NSLayoutConstraint.activate([
      allowButton.widthAnchor.constraint(equalToConstant: 74),
      allowButton.heightAnchor.constraint(equalToConstant: 28),
    ])

    doneBadge.translatesAutoresizingMaskIntoConstraints = false
    doneBadge.wantsLayer = true
    doneBadge.layer?.cornerRadius = 13
    doneBadge.layer?.backgroundColor = Brand.grantedFill.cgColor
    doneBadge.layer?.borderWidth = 1
    doneBadge.layer?.borderColor = Brand.grantedBorder.cgColor
    let doneText = NSTextField(labelWithString: "Done ✓")
    doneText.font = .systemFont(ofSize: 12.5, weight: .semibold)
    doneText.textColor = Brand.grantedInk
    doneText.translatesAutoresizingMaskIntoConstraints = false
    doneBadge.addSubview(doneText)
    NSLayoutConstraint.activate([
      doneBadge.heightAnchor.constraint(equalToConstant: 26),
      doneText.leadingAnchor.constraint(equalTo: doneBadge.leadingAnchor, constant: 11),
      doneText.trailingAnchor.constraint(equalTo: doneBadge.trailingAnchor, constant: -11),
      doneText.centerYAnchor.constraint(equalTo: doneBadge.centerYAnchor),
    ])

    let row = NSStackView(views: [iconBox, textStack, NSView(), allowButton, doneBadge])
    row.orientation = .horizontal
    row.alignment = .centerY
    row.spacing = 14
    row.translatesAutoresizingMaskIntoConstraints = false
    cardContainer.addSubview(row)

    addSubview(slotView)
    addSubview(cardContainer)

    NSLayoutConstraint.activate([
      heightAnchor.constraint(equalToConstant: 82),
      cardContainer.leadingAnchor.constraint(equalTo: leadingAnchor),
      cardContainer.trailingAnchor.constraint(equalTo: trailingAnchor),
      cardContainer.topAnchor.constraint(equalTo: topAnchor),
      cardContainer.bottomAnchor.constraint(equalTo: bottomAnchor),
      slotView.leadingAnchor.constraint(equalTo: leadingAnchor),
      slotView.trailingAnchor.constraint(equalTo: trailingAnchor),
      slotView.topAnchor.constraint(equalTo: topAnchor),
      slotView.bottomAnchor.constraint(equalTo: bottomAnchor),
      row.leadingAnchor.constraint(equalTo: cardContainer.leadingAnchor, constant: 16),
      row.trailingAnchor.constraint(equalTo: cardContainer.trailingAnchor, constant: -16),
      row.centerYAnchor.constraint(equalTo: cardContainer.centerYAnchor),
    ])

    slotView.isHidden = true
    refresh(lifted: false)
  }
  required init?(coder: NSCoder) { fatalError() }

  func refresh(lifted: Bool) {
    let granted = kind.isGranted
    slotView.isHidden = !lifted
    cardContainer.isHidden = lifted
    allowButton.isHidden = granted
    doneBadge.isHidden = !granted
  }

  @objc private func allowClicked() {
    guard let win = window else { return }
    let inWin = convert(bounds, to: nil)
    let screenRect = win.convertToScreen(inWin)
    onAllow?(kind, screenRect)
  }
}

// MARK: - Main "SudoLoco works with macOS" Onboarding Window

final class OnboardingWindowController: NSObject, NSWindowDelegate {
  private var window: NSPanel?
  private var subtitleLabel: NSTextField?
  private var continueButton: NSButton?
  private var accessRow: OnboardingPermissionRow?
  private var screenRow: OnboardingPermissionRow?
  private var liftedKind: PermissionKind?
  private var refreshTimer: Timer?

  let guide = PermissionGuideController()
  var onComplete: (() -> Void)?

  var isVisible: Bool { window?.isVisible == true }

  func show() {
    if let existing = window {
      refreshUI()
      existing.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
      return
    }

    let width: CGFloat = 540
    let height: CGFloat = 468
    let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    let frame = NSRect(
      x: screen.midX - width / 2, y: screen.midY - height / 2 + 20, width: width, height: height)

    let p = NSPanel(
      contentRect: frame,
      styleMask: [.titled, .closable, .fullSizeContentView],
      backing: .buffered, defer: false)
    p.title = ""
    p.titlebarAppearsTransparent = true
    p.isMovableByWindowBackground = true
    p.isReleasedWhenClosed = false
    p.appearance = NSAppearance(named: .darkAqua)
    p.delegate = self

    let glass = NSVisualEffectView(frame: NSRect(origin: .zero, size: frame.size))
    glass.material = .hudWindow
    glass.blendingMode = .behindWindow
    glass.state = .active
    glass.wantsLayer = true
    glass.layer?.backgroundColor = Brand.obsidianTint.cgColor

    // Hero Papi Sombrero app icon badge
    let heroBadge = NSView()
    heroBadge.translatesAutoresizingMaskIntoConstraints = false
    heroBadge.wantsLayer = true
    heroBadge.layer?.cornerRadius = 18
    heroBadge.layer?.backgroundColor = Brand.obsidian.cgColor
    heroBadge.layer?.borderWidth = 1.2
    heroBadge.layer?.borderColor = Brand.gold.withAlphaComponent(0.45).cgColor
    NSLayoutConstraint.activate([
      heroBadge.widthAnchor.constraint(equalToConstant: 66),
      heroBadge.heightAnchor.constraint(equalToConstant: 66),
    ])

    let heroIcon = NSImageView()
    heroIcon.translatesAutoresizingMaskIntoConstraints = false
    heroIcon.image = NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)
    heroIcon.imageScaling = .scaleProportionallyUpOrDown
    heroBadge.addSubview(heroIcon)
    NSLayoutConstraint.activate([
      heroIcon.widthAnchor.constraint(equalToConstant: 56),
      heroIcon.heightAnchor.constraint(equalToConstant: 56),
      heroIcon.centerXAnchor.constraint(equalTo: heroBadge.centerXAnchor),
      heroIcon.centerYAnchor.constraint(equalTo: heroBadge.centerYAnchor),
    ])

    let headline = NSTextField(labelWithString: "SudoLoco works with macOS")
    headline.font = .systemFont(ofSize: 25, weight: .bold)
    headline.textColor = Brand.ivory
    headline.alignment = .center

    let subtitle = NSTextField(
      wrappingLabelWithString:
        "Grant two quick permissions to put this Mac in your pocket. Everything stays direct and encrypted."
    )
    subtitle.font = .systemFont(ofSize: 13, weight: .regular)
    subtitle.textColor = Brand.ivoryMuted
    subtitle.alignment = .center
    subtitle.preferredMaxLayoutWidth = 420
    subtitleLabel = subtitle

    let accRow = OnboardingPermissionRow(kind: .accessibility)
    accRow.onAllow = { [weak self] kind, rect in self?.liftCard(kind: kind, from: rect) }
    accessRow = accRow

    let scrRow = OnboardingPermissionRow(kind: .screenRecording)
    scrRow.onAllow = { [weak self] kind, rect in self?.liftCard(kind: kind, from: rect) }
    screenRow = scrRow

    let cardsStack = NSStackView(views: [accRow, scrRow])
    cardsStack.orientation = .vertical
    cardsStack.spacing = 14
    cardsStack.translatesAutoresizingMaskIntoConstraints = false

    let cont = NSButton(title: "Continue", target: self, action: #selector(continueClicked))
    cont.isBordered = false
    cont.wantsLayer = true
    cont.layer?.cornerRadius = 15
    cont.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      cont.widthAnchor.constraint(equalToConstant: 108),
      cont.heightAnchor.constraint(equalToConstant: 32),
    ])
    continueButton = cont

    let footerRow = NSStackView(views: [NSView(), cont])
    footerRow.orientation = .horizontal
    footerRow.alignment = .centerY
    footerRow.translatesAutoresizingMaskIntoConstraints = false

    let root = NSStackView(views: [heroBadge, headline, subtitle, cardsStack, NSView(), footerRow])
    root.orientation = .vertical
    root.alignment = .centerX
    root.spacing = 10
    root.setCustomSpacing(16, after: heroBadge)
    root.setCustomSpacing(6, after: headline)
    root.setCustomSpacing(26, after: subtitle)
    root.translatesAutoresizingMaskIntoConstraints = false
    glass.addSubview(root)

    NSLayoutConstraint.activate([
      root.topAnchor.constraint(equalTo: glass.topAnchor, constant: 42),
      root.bottomAnchor.constraint(equalTo: glass.bottomAnchor, constant: -22),
      root.leadingAnchor.constraint(equalTo: glass.leadingAnchor, constant: 44),
      root.trailingAnchor.constraint(equalTo: glass.trailingAnchor, constant: -44),
      cardsStack.widthAnchor.constraint(equalTo: root.widthAnchor),
      accRow.widthAnchor.constraint(equalTo: cardsStack.widthAnchor),
      scrRow.widthAnchor.constraint(equalTo: cardsStack.widthAnchor),
      footerRow.widthAnchor.constraint(equalTo: root.widthAnchor),
    ])

    guide.onGranted = { [weak self] _ in
      self?.liftedKind = nil
      self?.refreshUI()
      self?.window?.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
    }
    guide.onReturn = { [weak self] _ in
      self?.liftedKind = nil
      self?.refreshUI()
      self?.window?.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
    }

    p.contentView = glass
    p.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    window = p
    refreshUI()

    refreshTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
      self?.refreshUI()
    }
  }

  func liftCard(kind: PermissionKind, from sourceRect: NSRect?) {
    if kind == .accessibility {
      _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": false] as CFDictionary)
    } else {
      _ = CGRequestScreenCaptureAccess()
    }
    liftedKind = kind
    refreshUI()
    guide.show(kind: kind, from: sourceRect)
  }

  func close() {
    refreshTimer?.invalidate()
    refreshTimer = nil
    guide.closeImmediate()
    window?.close()
    window = nil
    liftedKind = nil
  }

  func windowWillClose(_ notification: Notification) {
    refreshTimer?.invalidate()
    refreshTimer = nil
    guide.closeImmediate()
    liftedKind = nil
    window = nil
  }

  private func refreshUI() {
    accessRow?.refresh(lifted: liftedKind == .accessibility)
    screenRow?.refresh(lifted: liftedKind == .screenRecording)

    let bothGranted = PermissionKind.accessibility.isGranted && PermissionKind.screenRecording.isGranted
    subtitleLabel?.stringValue =
      bothGranted
      ? "House rules are set. Your Mac is ready to pair."
      : "Grant two quick permissions to put this Mac in your pocket. Everything stays direct and encrypted."

    if let cont = continueButton {
      if bothGranted {
        cont.layer?.backgroundColor = Brand.gold.cgColor
        cont.layer?.borderWidth = 0
        cont.attributedTitle = NSAttributedString(
          string: "All Set",
          attributes: [
            .foregroundColor: Brand.espressoInk,
            .font: NSFont.systemFont(ofSize: 13.5, weight: .semibold),
          ])
      } else {
        cont.layer?.backgroundColor = Brand.cardFill.cgColor
        cont.layer?.borderWidth = 1
        cont.layer?.borderColor = Brand.cardRim.cgColor
        cont.attributedTitle = NSAttributedString(
          string: "Continue",
          attributes: [
            .foregroundColor: Brand.ivoryMuted,
            .font: NSFont.systemFont(ofSize: 13.5, weight: .medium),
          ])
      }
    }
  }

  @objc private func continueClicked() {
    close()
    onComplete?()
  }
}
