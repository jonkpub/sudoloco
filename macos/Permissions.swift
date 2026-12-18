import AppKit

enum PermissionKind {
  case screenRecording
  case accessibility

  var title: String {
    switch self {
    case .screenRecording: return "Enable Screen Recording"
    case .accessibility: return "Enable Accessibility"
    }
  }

  var instruction: String {
    switch self {
    case .screenRecording:
      return "Drag SudoLoco into the “Screen & System Audio Recording” list on the left, then toggle it on."
    case .accessibility:
      return "Drag SudoLoco into the “Accessibility” list on the left, then toggle it on."
    }
  }

  var settingsURL: URL {
    switch self {
    case .screenRecording:
      return URL(
        string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")!
    case .accessibility:
      return URL(
        string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!
    }
  }

  var isGranted: Bool {
    switch self {
    case .screenRecording: return CGPreflightScreenCaptureAccess()
    case .accessibility: return AXIsProcessTrusted()
    }
  }
}

/// A real NSDraggingSource tile that lets the user drag SudoLoco.app directly into System Settings.
private final class DraggableAppTile: NSView, NSDraggingSource {
  private let iconView = NSImageView()
  private let label = NSTextField(labelWithString: "SudoLoco.app")
  private var dragOrigin: NSPoint = .zero

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    layer?.cornerRadius = 12
    layer?.borderWidth = 1.2
    layer?.borderColor = NSColor(calibratedRed: 0.875, green: 0.690, blue: 0.259, alpha: 0.75).cgColor
    layer?.backgroundColor = NSColor.labelColor.withAlphaComponent(0.08).cgColor

    iconView.translatesAutoresizingMaskIntoConstraints = false
    iconView.image = NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)
    iconView.imageScaling = .scaleProportionallyUpOrDown

    label.translatesAutoresizingMaskIntoConstraints = false
    label.font = .systemFont(ofSize: 11.5, weight: .semibold)
    label.textColor = .labelColor
    label.alignment = .center

    let hint = NSTextField(labelWithString: "Drag me ←")
    hint.translatesAutoresizingMaskIntoConstraints = false
    hint.font = .systemFont(ofSize: 10, weight: .medium)
    hint.textColor = NSColor(calibratedRed: 0.875, green: 0.690, blue: 0.259, alpha: 1.0)
    hint.alignment = .center

    let stack = NSStackView(views: [iconView, label, hint])
    stack.orientation = .vertical
    stack.alignment = .centerX
    stack.spacing = 3
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)

    NSLayoutConstraint.activate([
      widthAnchor.constraint(equalToConstant: 108),
      heightAnchor.constraint(equalToConstant: 102),
      iconView.widthAnchor.constraint(equalToConstant: 48),
      iconView.heightAnchor.constraint(equalToConstant: 48),
      stack.centerXAnchor.constraint(equalTo: centerXAnchor),
      stack.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
  }
  required init?(coder: NSCoder) { fatalError() }

  override func resetCursorRects() {
    addCursorRect(bounds, cursor: .openHand)
  }

  override func mouseDown(with event: NSEvent) {
    dragOrigin = convert(event.locationInWindow, from: nil)
  }

  override func mouseDragged(with event: NSEvent) {
    let pt = convert(event.locationInWindow, from: nil)
    guard hypot(pt.x - dragOrigin.x, pt.y - dragOrigin.y) >= 3 else { return }

    let appURL = Bundle.main.bundleURL as NSURL
    let item = NSDraggingItem(pasteboardWriter: appURL)
    let icon = NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)
    icon.size = NSSize(width: 56, height: 56)
    item.setDraggingFrame(
      NSRect(x: pt.x - 28, y: pt.y - 28, width: 56, height: 56), contents: icon)
    beginDraggingSession(with: [item], event: event, source: self)
  }

  func draggingSession(
    _ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext
  ) -> NSDragOperation {
    [.copy, .link]
  }
}

/// Animated left-pointing dashed arrow + ghost drop-zone shadow silhouette.
private final class DropGuideCanvas: NSView {
  private var phase: CGFloat = 0
  private var timer: Timer?

  override init(frame: NSRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      widthAnchor.constraint(equalToConstant: 146),
      heightAnchor.constraint(equalToConstant: 102),
    ])
  }
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    timer?.invalidate()
    if window != nil {
      timer = Timer.scheduledTimer(withTimeInterval: 1.0 / 30.0, repeats: true) { [weak self] _ in
        guard let self else { return }
        self.phase = (self.phase + 0.04).truncatingRemainder(dividingBy: 1.0)
        self.needsDisplay = true
      }
    }
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    let gold = NSColor(calibratedRed: 0.875, green: 0.690, blue: 0.259, alpha: 0.9)

    // Left ghost drop-zone shadow pane
    let dropRect = NSRect(x: 4, y: 12, width: 82, height: 78)
    let dropPath = NSBezierPath(roundedRect: dropRect, xRadius: 10, yRadius: 10)
    NSColor.labelColor.withAlphaComponent(0.06).setFill()
    dropPath.fill()
    gold.withAlphaComponent(0.55).setStroke()
    dropPath.lineWidth = 1.5
    dropPath.setLineDash([5, 4], count: 2, phase: phase * 18)
    dropPath.stroke()

    let dropText = NSAttributedString(
      string: "Drop into\nSettings",
      attributes: [
        .font: NSFont.systemFont(ofSize: 10.5, weight: .medium),
        .foregroundColor: NSColor.secondaryLabelColor,
      ])
    let ts = dropText.size()
    dropText.draw(at: NSPoint(x: dropRect.midX - ts.width / 2, y: dropRect.midY - ts.height / 2))

    // Animated sliding ghost icon silhouette moving right -> left
    let slideX = dropRect.maxX + 40 - phase * 48
    let ghostAlpha = sin(phase * .pi) * 0.45
    let ghostRect = NSRect(x: slideX - 11, y: bounds.midY - 11, width: 22, height: 22)
    let ghostPath = NSBezierPath(roundedRect: ghostRect, xRadius: 5, yRadius: 5)
    gold.withAlphaComponent(ghostAlpha).setFill()
    ghostPath.fill()

    // Crisp left-pointing arrow connecting tile -> drop zone
    let arrow = NSBezierPath()
    arrow.lineWidth = 2.0
    arrow.lineCapStyle = .round
    arrow.lineJoinStyle = .round
    let y = bounds.midY
    let startX = bounds.maxX - 4
    let endX = dropRect.maxX + 8
    arrow.move(to: NSPoint(x: startX, y: y))
    arrow.line(to: NSPoint(x: endX, y: y))
    arrow.move(to: NSPoint(x: endX + 7, y: y + 6))
    arrow.line(to: NSPoint(x: endX, y: y))
    arrow.line(to: NSPoint(x: endX + 7, y: y - 6))
    gold.setStroke()
    arrow.stroke()
  }
}

final class PermissionGuideController {
  private var panel: NSPanel?
  private var pollTimer: Timer?
  private var statusLabel: NSTextField?
  private var currentKind: PermissionKind?
  var onGranted: (() -> Void)?

  func show(kind: PermissionKind) {
    close()
    currentKind = kind

    // Open System Settings to the exact Privacy pane and move it to the LEFT side of the screen
    // so it never overlaps the top-right menu-bar popover.
    NSWorkspace.shared.open(kind.settingsURL)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.55) {
      Self.positionSystemSettingsLeft()
    }

    let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    let width: CGFloat = 316
    let height: CGFloat = 250
    let leftSettingsWidth: CGFloat = min(740, screen.width * 0.54)
    let panelX = min(screen.minX + leftSettingsWidth + 24, screen.maxX - width - 24)
    let panelY = screen.maxY - height - 76

    let p = NSPanel(
      contentRect: NSRect(x: panelX, y: panelY, width: width, height: height),
      styleMask: [.titled, .closable, .fullSizeContentView],
      backing: .buffered, defer: false)
    p.title = kind.title
    p.titlebarAppearsTransparent = true
    p.isFloatingPanel = true
    p.level = .floating
    p.isReleasedWhenClosed = false
    p.isMovableByWindowBackground = true

    let effect = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: width, height: height))
    effect.material = .popover
    effect.blendingMode = .behindWindow
    effect.state = .active

    let title = NSTextField(labelWithString: kind.title)
    title.font = .systemFont(ofSize: 15, weight: .semibold)
    title.textColor = .labelColor

    let desc = NSTextField(wrappingLabelWithString: kind.instruction)
    desc.font = .systemFont(ofSize: 12, weight: .regular)
    desc.textColor = .secondaryLabelColor
    desc.preferredMaxLayoutWidth = width - 32

    let dropGuide = DropGuideCanvas()
    let dragTile = DraggableAppTile()
    let stage = NSStackView(views: [dropGuide, dragTile])
    stage.orientation = .horizontal
    stage.alignment = .centerY
    stage.spacing = 10

    let status = NSTextField(labelWithString: "Waiting for permission…")
    status.font = .systemFont(ofSize: 11.5, weight: .medium)
    status.textColor = .secondaryLabelColor
    statusLabel = status

    let revealBtn = NSButton(title: "Reveal in Finder", target: self, action: #selector(revealApp))
    revealBtn.bezelStyle = .rounded
    revealBtn.controlSize = .small

    let doneBtn = NSButton(title: "Done", target: self, action: #selector(closeClicked))
    doneBtn.bezelStyle = .rounded
    doneBtn.controlSize = .small

    let bottomRow = NSStackView(views: [status, NSView(), revealBtn, doneBtn])
    bottomRow.orientation = .horizontal
    bottomRow.alignment = .centerY
    bottomRow.spacing = 6

    let root = NSStackView(views: [title, desc, stage, bottomRow])
    root.orientation = .vertical
    root.alignment = .leading
    root.spacing = 12
    root.translatesAutoresizingMaskIntoConstraints = false
    effect.addSubview(root)

    NSLayoutConstraint.activate([
      root.topAnchor.constraint(equalTo: effect.topAnchor, constant: 34),
      root.bottomAnchor.constraint(equalTo: effect.bottomAnchor, constant: -14),
      root.leadingAnchor.constraint(equalTo: effect.leadingAnchor, constant: 16),
      root.trailingAnchor.constraint(equalTo: effect.trailingAnchor, constant: -16),
      bottomRow.widthAnchor.constraint(equalTo: root.widthAnchor),
    ])

    p.contentView = effect
    p.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    panel = p

    pollTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
      guard let self, let k = self.currentKind else { return }
      if k.isGranted {
        self.statusLabel?.stringValue = "✓ Permission granted!"
        self.statusLabel?.textColor = .systemGreen
        self.pollTimer?.invalidate()
        self.onGranted?()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in self?.close() }
      }
    }
  }

  func close() {
    pollTimer?.invalidate()
    pollTimer = nil
    panel?.close()
    panel = nil
  }

  @objc private func revealApp() {
    NSWorkspace.shared.activateFileViewerSelecting([Bundle.main.bundleURL])
  }

  @objc private func closeClicked() { close() }

  private static func positionSystemSettingsLeft() {
    let screen = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
    let w = Int(min(740, screen.width * 0.54))
    let h = Int(min(700, screen.height - 80))
    let script = """
      tell application "System Settings"
        activate
        if (count of windows) > 0 then
          set bounds of window 1 to {36, 68, \(36 + w), \(68 + h)}
        end if
      end tell
      """
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
    proc.arguments = ["-e", script]
    try? proc.run()
  }
}
