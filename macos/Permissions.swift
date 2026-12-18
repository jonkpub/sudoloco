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
  static let iconWellFill = NSColor(srgbRed: 0.075, green: 0.073, blue: 0.080, alpha: 0.85)
  static let goldSpecular = NSColor(srgbRed: 0.875, green: 0.690, blue: 0.259, alpha: 0.42)

  static func appIconImage(size: CGFloat) -> NSImage {
    let source: NSImage =
      Bundle.main.url(forResource: "AppIcon", withExtension: "icns")
      .flatMap { NSImage(contentsOf: $0) }
      ?? NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)

    let targetSize = NSSize(width: size, height: size)
    let image = NSImage(size: targetSize, flipped: false) { rect in
      NSGraphicsContext.current?.imageInterpolation = .high
      let radius = size * 0.225
      let clip = NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)
      clip.addClip()
      source.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1.0)
      return true
    }
    image.isTemplate = false
    return image
  }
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

final class HoverPillButton: NSButton {
  var baseColor: NSColor { didSet { updateFill(animated: false) } }
  var hoverColor: NSColor? { didSet { updateFill(animated: false) } }
  var pressedColor: NSColor? { didSet { updateFill(animated: false) } }
  private var trackingArea: NSTrackingArea?
  private var isHovered = false
  private var isPressed = false

  override var isEnabled: Bool {
    didSet {
      alphaValue = isEnabled ? 1.0 : 0.5
      if !isEnabled {
        isHovered = false
        isPressed = false
      }
      updateFill(animated: false)
    }
  }

  init(
    title: String = "", baseColor: NSColor, hoverColor: NSColor? = nil,
    pressedColor: NSColor? = nil, cornerRadius: CGFloat = 8,
    target: AnyObject? = nil, action: Selector? = nil
  ) {
    self.baseColor = baseColor
    self.hoverColor = hoverColor
    self.pressedColor = pressedColor
    super.init(frame: .zero)
    self.title = title
    self.target = target
    self.action = action
    bezelStyle = .regularSquare
    isBordered = false
    wantsLayer = true
    layer?.cornerRadius = cornerRadius
    updateFill(animated: false)
  }

  required init?(coder: NSCoder) { fatalError() }

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

  override func resetCursorRects() {
    addCursorRect(bounds, cursor: .pointingHand)
  }

  override func updateTrackingAreas() {
    super.updateTrackingAreas()
    if let area = trackingArea { removeTrackingArea(area) }
    let area = NSTrackingArea(
      rect: bounds, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self)
    addTrackingArea(area)
    trackingArea = area
  }

  override func mouseEntered(with event: NSEvent) {
    guard isEnabled else { return }
    isHovered = true
    updateFill(animated: true)
  }

  override func mouseExited(with event: NSEvent) {
    isHovered = false
    isPressed = false
    updateFill(animated: true)
  }

  override func mouseDown(with event: NSEvent) {
    guard isEnabled else { return }
    isPressed = true
    updateFill(animated: false)
    super.mouseDown(with: event)
    isPressed = false
    updateFill(animated: true)
  }

  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    updateFill(animated: false)
  }

  private func resolvedColor() -> NSColor {
    let base = baseColor.usingColorSpace(.sRGB) ?? baseColor
    if isPressed {
      if let pressedColor { return pressedColor }
      if base.alphaComponent < 0.5 {
        return base.withAlphaComponent(max(base.alphaComponent * 0.72, 0.06))
      }
      return base.blended(withFraction: 0.18, of: .black) ?? base
    }
    if isHovered {
      if let hoverColor { return hoverColor }
      if base.alphaComponent < 0.5 {
        return base.withAlphaComponent(min(base.alphaComponent + 0.12, 1.0))
      }
      return base.blended(withFraction: 0.14, of: .white) ?? base
    }
    return baseColor
  }

  private func updateFill(animated: Bool) {
    effectiveAppearance.performAsCurrentDrawingAppearance {
      let cg = self.resolvedColor().cgColor
      if animated {
        NSAnimationContext.runAnimationGroup { ctx in
          ctx.duration = 0.12
          ctx.allowsImplicitAnimation = true
          self.layer?.backgroundColor = cg
        }
      } else {
        self.layer?.backgroundColor = cg
      }
    }
  }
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
  private let iconWell = NSView()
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

    iconWell.translatesAutoresizingMaskIntoConstraints = false
    iconWell.wantsLayer = true
    iconWell.layer?.cornerRadius = 7
    iconWell.layer?.masksToBounds = true
    iconWell.layer?.backgroundColor = SudoBrand.iconWellFill.cgColor
    iconWell.layer?.borderWidth = 0.75
    iconWell.layer?.borderColor = SudoBrand.cardRim.cgColor

    iconView.translatesAutoresizingMaskIntoConstraints = false
    iconView.image = SudoBrand.appIconImage(size: 28)
    iconView.imageScaling = .scaleProportionallyUpOrDown
    iconWell.addSubview(iconView)

    nameLabel.font = .systemFont(ofSize: 13.5, weight: .medium)
    nameLabel.textColor = SudoBrand.ivory

    hintLabel.font = .systemFont(ofSize: 11, weight: .semibold)
    hintLabel.textColor = SudoBrand.gold

    let grip = NSImageView()
    grip.translatesAutoresizingMaskIntoConstraints = false
    grip.image = NSImage(systemSymbolName: "line.3.horizontal", accessibilityDescription: "Drag")
    grip.contentTintColor = SudoBrand.ivoryFaint

    let row = NSStackView(views: [iconWell, nameLabel, NSView(), hintLabel, grip])
    row.orientation = .horizontal
    row.alignment = .centerY
    row.spacing = 10
    row.translatesAutoresizingMaskIntoConstraints = false
    addSubview(row)

    NSLayoutConstraint.activate([
      heightAnchor.constraint(equalToConstant: 42),
      iconWell.widthAnchor.constraint(equalToConstant: 28),
      iconWell.heightAnchor.constraint(equalToConstant: 28),
      iconView.leadingAnchor.constraint(equalTo: iconWell.leadingAnchor),
      iconView.trailingAnchor.constraint(equalTo: iconWell.trailingAnchor),
      iconView.topAnchor.constraint(equalTo: iconWell.topAnchor),
      iconView.bottomAnchor.constraint(equalTo: iconWell.bottomAnchor),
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
    let icon = SudoBrand.appIconImage(size: 52)
    item.setDraggingFrame(
      NSRect(x: pt.x - 26, y: pt.y - 26, width: 52, height: 52), contents: icon)
    beginDraggingSession(with: [item], event: event, source: self)
  }

  func draggingSession(
    _ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext
  ) -> NSDragOperation {
    [.copy, .link]
  }

  func draggingSession(_ session: NSDraggingSession, willBeginAt screenPoint: NSPoint) {
    iconView.alphaValue = 0.0
    onDragStateChanged?(true)
  }

  func draggingSession(
    _ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation
  ) {
    NSAnimationContext.runAnimationGroup { ctx in
      ctx.duration = 0.2
      self.iconView.animator().alphaValue = 1.0
    }
    onDragStateChanged?(false)
  }
}

// MARK: - Floating Lift-Off Card Controller (Lifts from Dropdown -> Docks Under System Settings)

final class PermissionGuideController {
  private var panel: FloatingCardPanel?
  private var glassView: NSVisualEffectView?
  private var iconWell: NSView?
  private var glyphView: NSImageView?
  private var instructionLabel: NSTextField?
  private var screenHintLabel: NSTextField?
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

  static func dockedRect(for settingsFrame: NSRect, cardHeight: CGFloat = 112) -> NSRect {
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
        x: fallbackScreen.maxX - 340, y: fallbackScreen.maxY - 240, width: 300, height: 62)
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
    // Seamless handoff at full opacity the instant the dropdown row collapses
    p.alphaValue = 1.0

    let glass = NSVisualEffectView(frame: NSRect(origin: .zero, size: startRect.size))
    glass.material = .hudWindow
    glass.blendingMode = .behindWindow
    glass.state = .active
    glass.wantsLayer = true
    glass.layer?.cornerRadius = 14
    glass.layer?.masksToBounds = true
    glass.layer?.backgroundColor = SudoBrand.cardFill.cgColor
    glass.layer?.borderWidth = 1
    glass.layer?.borderColor = SudoBrand.cardRim.cgColor
    glassView = glass

    // Subtle warm gold specular top rim accent
    let specular = NSView()
    specular.translatesAutoresizingMaskIntoConstraints = false
    specular.wantsLayer = true
    specular.layer?.backgroundColor = SudoBrand.goldSpecular.cgColor
    glass.addSubview(specular)

    // Compact gold-washed icon well matching the dropdown SetupStepCard
    let well = NSView()
    well.translatesAutoresizingMaskIntoConstraints = false
    well.wantsLayer = true
    well.layer?.cornerRadius = 8
    well.layer?.backgroundColor = SudoBrand.goldWash.cgColor
    well.layer?.borderWidth = 1
    well.layer?.borderColor = SudoBrand.gold.withAlphaComponent(0.32).cgColor
    iconWell = well

    let glyph = NSImageView()
    glyph.translatesAutoresizingMaskIntoConstraints = false
    let symCfg = NSImage.SymbolConfiguration(pointSize: 13.5, weight: .medium)
    glyph.image = NSImage(systemSymbolName: kind.symbolName, accessibilityDescription: kind.cardTitle)?
      .withSymbolConfiguration(symCfg)
    glyph.contentTintColor = SudoBrand.gold
    glyphView = glyph
    well.addSubview(glyph)
    NSLayoutConstraint.activate([
      well.widthAnchor.constraint(equalToConstant: 30),
      well.heightAnchor.constraint(equalToConstant: 30),
      glyph.centerXAnchor.constraint(equalTo: well.centerXAnchor),
      glyph.centerYAnchor.constraint(equalTo: well.centerYAnchor),
    ])

    let titleLabel = NSTextField(labelWithString: kind.cardTitle)
    titleLabel.font = .systemFont(ofSize: 12.5, weight: .semibold)
    titleLabel.textColor = SudoBrand.ivory
    titleLabel.lineBreakMode = .byTruncatingTail

    let instr = NSTextField(labelWithAttributedString: Self.makeInstruction(for: kind))
    instr.lineBreakMode = .byTruncatingTail
    instructionLabel = instr

    var titleViews: [NSView] = [titleLabel, instr]
    if kind == .screenRecording {
      let hint = NSTextField(labelWithString: "Toggle on, then click Quit & Reopen")
      hint.font = .systemFont(ofSize: 10.5, weight: .medium)
      hint.textColor = SudoBrand.gold.withAlphaComponent(0.88)
      hint.lineBreakMode = .byTruncatingTail
      screenHintLabel = hint
      titleViews.append(hint)
    } else {
      screenHintLabel = nil
    }

    let textStack = NSStackView(views: titleViews)
    textStack.orientation = .vertical
    textStack.alignment = .leading
    textStack.spacing = 1

    let arrow = BounceArrowView()
    arrowView = arrow

    let topRow = NSStackView(views: [well, textStack, NSView(), arrow])
    topRow.orientation = .horizontal
    topRow.alignment = .centerY
    topRow.spacing = 9

    let back = HoverPillButton(
      baseColor: NSColor.labelColor.withAlphaComponent(0.10),
      hoverColor: NSColor.labelColor.withAlphaComponent(0.20),
      cornerRadius: 15, target: self, action: #selector(backClicked))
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
    root.spacing = 8
    root.translatesAutoresizingMaskIntoConstraints = false
    glass.addSubview(root)

    let rootBottom = root.bottomAnchor.constraint(equalTo: glass.bottomAnchor, constant: -10)
    rootBottom.priority = .defaultHigh
    NSLayoutConstraint.activate([
      specular.topAnchor.constraint(equalTo: glass.topAnchor),
      specular.leadingAnchor.constraint(equalTo: glass.leadingAnchor, constant: 18),
      specular.trailingAnchor.constraint(equalTo: glass.trailingAnchor, constant: -18),
      specular.heightAnchor.constraint(equalToConstant: 1),
      root.topAnchor.constraint(equalTo: glass.topAnchor, constant: 10),
      rootBottom,
      root.leadingAnchor.constraint(equalTo: glass.leadingAnchor, constant: 12),
      root.trailingAnchor.constraint(equalTo: glass.trailingAnchor, constant: -12),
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
      .font: NSFont.systemFont(ofSize: 11.5, weight: .regular),
      .foregroundColor: SudoBrand.ivoryMuted,
    ]
    let bold: [NSAttributedString.Key: Any] = [
      .font: NSFont.systemFont(ofSize: 11.5, weight: .semibold),
      .foregroundColor: SudoBrand.ivory,
    ]
    let str = NSMutableAttributedString(string: "Drag ", attributes: base)
    str.append(NSAttributedString(string: "SudoLoco", attributes: bold))
    str.append(NSAttributedString(string: " up into the list", attributes: base))
    return str
  }

  private func waitForSettingsAndGlide(attemptsRemaining: Int) {
    guard let p = panel else { return }
    if let settingsFrame = Self.systemSettingsFrame() {
      let target = Self.dockedRect(for: settingsFrame, cardHeight: 112)
      animateLiftOff(panel: p, to: target)
      return
    }
    if attemptsRemaining > 0 {
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { [weak self] in
        self?.waitForSettingsAndGlide(attemptsRemaining: attemptsRemaining - 1)
      }
    } else {
      let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
      let fallback = NSRect(x: screen.midX - 220, y: screen.minY + 120, width: 440, height: 112)
      animateLiftOff(panel: p, to: fallback)
    }
  }

  private func animateLiftOff(panel p: FloatingCardPanel, to target: NSRect) {
    isAnimating = true
    NSAnimationContext.runAnimationGroup(
      { ctx in
        ctx.duration = 0.72
        ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.25, 0.92, 0.28, 1.0)
        p.animator().setFrame(target, display: true)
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
        let next = Self.dockedRect(for: sf, cardHeight: 112)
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
    iconWell?.layer?.backgroundColor = SudoBrand.grantedInk.withAlphaComponent(0.2).cgColor
    iconWell?.layer?.borderColor = SudoBrand.grantedBorder.cgColor
    glyphView?.contentTintColor = SudoBrand.grantedInk
    arrowView?.isHidden = true
    screenHintLabel?.isHidden = true
    instructionLabel?.attributedStringValue = NSAttributedString(
      string: "✓  Unlocked — Papi’s in!",
      attributes: [
        .font: NSFont.systemFont(ofSize: 12, weight: .semibold),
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
        ctx.duration = 0.46
        ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.32, 0.0, 0.2, 1.0)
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
    glassView = nil
    iconWell = nil
    glyphView = nil
    instructionLabel = nil
    screenHintLabel = nil
    arrowView = nil
    isAnimating = false
    isDragging = false
    activeKind = nil
  }
}
