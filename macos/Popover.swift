import AppKit

struct PopoverState {
  var running = false
  var armed = false
  var forwarding = false
  var screenshotMode = "off"
  var allowShell = false
  var loginEnabled = false
  var needsSetup = false
  var axTrusted = true
  var screenTrusted = true
  var hostname = "Mac"
  var nodeID = ""
  var workerURL = ""
  var peers: [(name: String, passkey: Bool)] = []
  var qrImage: NSImage?
  var qrNodePrefix = ""
  var qrError = ""
  var copiedFlash = false
  var biometricAvailable = false
  var biometricLabel = "Touch ID"
  var biometricStatus = ""
  var pendingPairPeer = ""
  var pendingPairFingerprint = ""
  var liftedPermission: PermissionKind?
  var setupError = ""
  var remoteSudoState: RemoteSudoState = .notInstalled
  var remoteSudoCopiedFlash = false
  var testAlertStatus = ""
  var testSudoStatus = ""
}

struct PopoverCallbacks {
  var onToggleArmed: ((Bool) -> Void)?
  var onToggleForward: ((Bool) -> Void)?
  var onSetScreenshots: ((String) -> Void)?
  var onToggleShell: ((Bool) -> Void)?
  var onToggleLogin: (() -> Void)?
  var onEnsureQR: ((Bool) -> Void)?
  var onCopyQR: (() -> Void)?
  var onShareQR: ((NSView) -> Void)?
  var onCopyNode: (() -> Void)?
  var onRequestAccess: ((NSRect?) -> Void)?
  var onRequestScreen: ((NSRect?) -> Void)?
  var onConfigure: (() -> Void)?
  var onQuickStart: ((String, Bool) -> Void)?
  var onCopyRemoteSudoCmd: (() -> Void)?
  var onSendTestAlert: (() -> Void)?
  var onTestSudo: (() -> Void)?
  var onAuthenticateBiometric: (() -> Void)?
  var onDecidePairing: ((String, Bool) -> Bool)?
  var onRefresh: (() -> Void)?
  var onQuit: (() -> Void)?
}

private final class CardView: NSView {
  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    layer?.cornerRadius = 12
    layer?.borderWidth = 1
    updateColors()
  }
  required init?(coder: NSCoder) { fatalError() }
  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    updateColors()
  }
  private func updateColors() {
    effectiveAppearance.performAsCurrentDrawingAppearance {
      layer?.backgroundColor = NSColor.labelColor.withAlphaComponent(0.055).cgColor
      layer?.borderColor = NSColor.labelColor.withAlphaComponent(0.11).cgColor
    }
  }
}

private final class HairlineView: NSView {
  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    translatesAutoresizingMaskIntoConstraints = false
    heightAnchor.constraint(equalToConstant: 1).isActive = true
    updateColors()
  }
  required init?(coder: NSCoder) { fatalError() }
  override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    updateColors()
  }
  private func updateColors() {
    effectiveAppearance.performAsCurrentDrawingAppearance {
      layer?.backgroundColor = NSColor.separatorColor.withAlphaComponent(0.45).cgColor
    }
  }
}

private final class StatusDotView: NSView {
  var color: NSColor = .systemBlue { didSet { needsDisplay = true } }
  override init(frame: NSRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      widthAnchor.constraint(equalToConstant: 8),
      heightAnchor.constraint(equalToConstant: 8),
    ])
  }
  required init?(coder: NSCoder) { fatalError() }
  override func draw(_ dirtyRect: NSRect) {
    color.setFill()
    NSBezierPath(ovalIn: bounds).fill()
  }
}

private final class QRBracketFrameView: NSView {
  private let whiteBox = NSView()
  private let qrImageView = NSImageView()

  override init(frame: NSRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      widthAnchor.constraint(equalToConstant: 272),
      heightAnchor.constraint(equalToConstant: 272),
    ])

    whiteBox.translatesAutoresizingMaskIntoConstraints = false
    whiteBox.wantsLayer = true
    whiteBox.layer?.backgroundColor = NSColor(calibratedRed: 1.0, green: 0.984, blue: 0.949, alpha: 1.0).cgColor
    whiteBox.layer?.cornerRadius = 11
    whiteBox.layer?.masksToBounds = true
    addSubview(whiteBox)

    qrImageView.translatesAutoresizingMaskIntoConstraints = false
    qrImageView.imageScaling = .scaleProportionallyUpOrDown
    qrImageView.imageAlignment = .alignCenter
    whiteBox.addSubview(qrImageView)

    NSLayoutConstraint.activate([
      whiteBox.centerXAnchor.constraint(equalTo: centerXAnchor),
      whiteBox.centerYAnchor.constraint(equalTo: centerYAnchor),
      whiteBox.widthAnchor.constraint(equalToConstant: 262),
      whiteBox.heightAnchor.constraint(equalToConstant: 262),
      qrImageView.leadingAnchor.constraint(equalTo: whiteBox.leadingAnchor),
      qrImageView.trailingAnchor.constraint(equalTo: whiteBox.trailingAnchor),
      qrImageView.topAnchor.constraint(equalTo: whiteBox.topAnchor),
      qrImageView.bottomAnchor.constraint(equalTo: whiteBox.bottomAnchor),
    ])
  }
  required init?(coder: NSCoder) { fatalError() }

  func setQRImage(_ image: NSImage?) {
    qrImageView.image = image
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    let inset: CGFloat = 2.5
    let r: CGFloat = 14
    let arm: CGFloat = 20
    let b = bounds.insetBy(dx: inset, dy: inset)

    let path = NSBezierPath()
    path.lineWidth = 2.6
    path.lineCapStyle = .round
    path.lineJoinStyle = .round

    // Top-left bracket
    path.move(to: NSPoint(x: b.minX, y: b.maxY - arm - r))
    path.line(to: NSPoint(x: b.minX, y: b.maxY - r))
    path.appendArc(
      withCenter: NSPoint(x: b.minX + r, y: b.maxY - r),
      radius: r, startAngle: 180, endAngle: 90, clockwise: true)
    path.line(to: NSPoint(x: b.minX + r + arm, y: b.maxY))

    // Top-right bracket
    path.move(to: NSPoint(x: b.maxX - r - arm, y: b.maxY))
    path.line(to: NSPoint(x: b.maxX - r, y: b.maxY))
    path.appendArc(
      withCenter: NSPoint(x: b.maxX - r, y: b.maxY - r),
      radius: r, startAngle: 90, endAngle: 0, clockwise: true)
    path.line(to: NSPoint(x: b.maxX, y: b.maxY - r - arm))

    // Bottom-right bracket
    path.move(to: NSPoint(x: b.maxX, y: b.minY + r + arm))
    path.line(to: NSPoint(x: b.maxX, y: b.minY + r))
    path.appendArc(
      withCenter: NSPoint(x: b.maxX - r, y: b.minY + r),
      radius: r, startAngle: 0, endAngle: -90, clockwise: true)
    path.line(to: NSPoint(x: b.maxX - r - arm, y: b.minY))

    // Bottom-left bracket
    path.move(to: NSPoint(x: b.minX + r + arm, y: b.minY))
    path.line(to: NSPoint(x: b.minX + r, y: b.minY))
    path.appendArc(
      withCenter: NSPoint(x: b.minX + r, y: b.minY + r),
      radius: r, startAngle: -90, endAngle: -180, clockwise: true)
    path.line(to: NSPoint(x: b.minX, y: b.minY + r + arm))

    NSColor(calibratedRed: 0.74, green: 0.64, blue: 0.44, alpha: 0.78).setStroke()
    path.stroke()
  }
}

private final class PopoverActionRow: NSView {
  private let iconView = NSImageView()
  private let titleLabel = NSTextField(labelWithString: "")
  private let trailingLabel = NSTextField(labelWithString: "")
  private var trackingArea: NSTrackingArea?
  private var hovered = false
  var onClick: (() -> Void)?

  init(title: String, trailing: String = "", icon: NSImage? = nil) {
    super.init(frame: .zero)
    translatesAutoresizingMaskIntoConstraints = false
    wantsLayer = true
    layer?.cornerRadius = 6

    iconView.translatesAutoresizingMaskIntoConstraints = false
    iconView.image = icon
    iconView.isHidden = (icon == nil)
    iconView.contentTintColor = .labelColor
    iconView.imageScaling = .scaleProportionallyDown

    titleLabel.stringValue = title
    titleLabel.font = .systemFont(ofSize: 13, weight: .regular)
    titleLabel.textColor = .labelColor
    titleLabel.lineBreakMode = .byTruncatingTail

    trailingLabel.stringValue = trailing
    trailingLabel.font = .systemFont(ofSize: 12, weight: .regular)
    trailingLabel.textColor = .secondaryLabelColor
    trailingLabel.alignment = .right
    trailingLabel.setContentHuggingPriority(.required, for: .horizontal)

    let stack = NSStackView(views: [iconView, titleLabel, NSView(), trailingLabel])
    stack.orientation = .horizontal
    stack.alignment = .centerY
    stack.spacing = 7
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)

    NSLayoutConstraint.activate([
      heightAnchor.constraint(equalToConstant: 26),
      iconView.widthAnchor.constraint(equalToConstant: 15),
      iconView.heightAnchor.constraint(equalToConstant: 15),
      stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8),
      stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
      stack.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
  }
  required init?(coder: NSCoder) { fatalError() }

  func update(title: String? = nil, trailing: String? = nil) {
    if let title { titleLabel.stringValue = title }
    if let trailing { trailingLabel.stringValue = trailing }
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
    hovered = true
    updateAppearance()
  }

  override func mouseExited(with event: NSEvent) {
    hovered = false
    updateAppearance()
  }

  override func mouseUp(with event: NSEvent) {
    let pt = convert(event.locationInWindow, from: nil)
    if bounds.contains(pt) {
      hovered = false
      updateAppearance()
      onClick?()
    }
  }

  private func updateAppearance() {
    effectiveAppearance.performAsCurrentDrawingAppearance {
      if hovered {
        layer?.backgroundColor = NSColor.controlAccentColor.cgColor
        titleLabel.textColor = .white
        trailingLabel.textColor = NSColor.white.withAlphaComponent(0.85)
        iconView.contentTintColor = .white
      } else {
        layer?.backgroundColor = NSColor.clear.cgColor
        titleLabel.textColor = .labelColor
        trailingLabel.textColor = .secondaryLabelColor
        iconView.contentTintColor = .labelColor
      }
    }
  }
}

/// macOS-style setup notification card living directly inside the dropdown:
/// collapses smoothly as it lifts off into System Settings, then expands with a green check and slides away.
private final class SetupStepCard: NSView {
  let kind: PermissionKind
  private let cardBox = NSView()
  private let iconBox = NSView()
  private let glyphView = NSImageView()
  private let titleLabel = NSTextField(labelWithString: "")
  private let subtitleLabel = NSTextField(labelWithString: "")
  private let allowButton = HoverPillButton(
    title: "Allow", baseColor: SudoBrand.gold, cornerRadius: 12)
  private let checkBadge = NSView()
  private let checkGlyph = NSImageView()
  private var heightConstraint: NSLayoutConstraint!
  private(set) var isLifted = false
  private(set) var animatingOut = false
  var onAllow: ((PermissionKind, NSRect) -> Void)?
  var onHeightChanged: (() -> Void)?

  init(kind: PermissionKind) {
    self.kind = kind
    super.init(frame: .zero)
    translatesAutoresizingMaskIntoConstraints = false
    wantsLayer = true
    layer?.masksToBounds = true

    cardBox.translatesAutoresizingMaskIntoConstraints = false
    cardBox.wantsLayer = true
    cardBox.layer?.cornerRadius = 12
    cardBox.layer?.backgroundColor = SudoBrand.cardFill.cgColor
    cardBox.layer?.borderWidth = 1
    cardBox.layer?.borderColor = SudoBrand.cardRim.cgColor

    iconBox.translatesAutoresizingMaskIntoConstraints = false
    iconBox.wantsLayer = true
    iconBox.layer?.cornerRadius = 9
    iconBox.layer?.backgroundColor = SudoBrand.goldWash.cgColor
    iconBox.layer?.borderWidth = 1
    iconBox.layer?.borderColor = SudoBrand.gold.withAlphaComponent(0.32).cgColor
    NSLayoutConstraint.activate([
      iconBox.widthAnchor.constraint(equalToConstant: 34),
      iconBox.heightAnchor.constraint(equalToConstant: 34),
    ])

    glyphView.translatesAutoresizingMaskIntoConstraints = false
    let cfg = NSImage.SymbolConfiguration(pointSize: 15, weight: .medium)
    glyphView.image = NSImage(
      systemSymbolName: kind.symbolName, accessibilityDescription: kind.cardTitle)?
      .withSymbolConfiguration(cfg)
    glyphView.contentTintColor = SudoBrand.gold
    iconBox.addSubview(glyphView)
    NSLayoutConstraint.activate([
      glyphView.centerXAnchor.constraint(equalTo: iconBox.centerXAnchor),
      glyphView.centerYAnchor.constraint(equalTo: iconBox.centerYAnchor),
    ])

    titleLabel.stringValue = kind.cardTitle
    titleLabel.font = .systemFont(ofSize: 12.5, weight: .semibold)
    titleLabel.textColor = SudoBrand.ivory
    titleLabel.lineBreakMode = .byTruncatingTail

    subtitleLabel.stringValue = kind.cardSubtitle
    subtitleLabel.font = .systemFont(ofSize: 11, weight: .regular)
    subtitleLabel.textColor = SudoBrand.ivoryMuted
    subtitleLabel.lineBreakMode = .byTruncatingTail

    let textStack = NSStackView(views: [titleLabel, subtitleLabel])
    textStack.orientation = .vertical
    textStack.alignment = .leading
    textStack.spacing = 1

    allowButton.attributedTitle = NSAttributedString(
      string: "Allow",
      attributes: [
        .foregroundColor: SudoBrand.espressoInk,
        .font: NSFont.systemFont(ofSize: 11.5, weight: .semibold),
      ])
    allowButton.translatesAutoresizingMaskIntoConstraints = false
    allowButton.target = self
    allowButton.action = #selector(allowClicked)
    NSLayoutConstraint.activate([
      allowButton.widthAnchor.constraint(equalToConstant: 56),
      allowButton.heightAnchor.constraint(equalToConstant: 24),
    ])

    checkBadge.translatesAutoresizingMaskIntoConstraints = false
    checkBadge.wantsLayer = true
    checkBadge.layer?.cornerRadius = 13
    checkBadge.layer?.backgroundColor = SudoBrand.grantedInk.cgColor
    checkBadge.isHidden = true
    NSLayoutConstraint.activate([
      checkBadge.widthAnchor.constraint(equalToConstant: 26),
      checkBadge.heightAnchor.constraint(equalToConstant: 26),
    ])

    checkGlyph.translatesAutoresizingMaskIntoConstraints = false
    let checkCfg = NSImage.SymbolConfiguration(pointSize: 13, weight: .bold)
    checkGlyph.image = NSImage(systemSymbolName: "checkmark", accessibilityDescription: "Done")?
      .withSymbolConfiguration(checkCfg)
    checkGlyph.contentTintColor = SudoBrand.espressoInk
    checkBadge.addSubview(checkGlyph)
    NSLayoutConstraint.activate([
      checkGlyph.centerXAnchor.constraint(equalTo: checkBadge.centerXAnchor),
      checkGlyph.centerYAnchor.constraint(equalTo: checkBadge.centerYAnchor),
    ])

    let row = NSStackView(views: [iconBox, textStack, NSView(), allowButton, checkBadge])
    row.orientation = .horizontal
    row.alignment = .centerY
    row.spacing = 9
    row.translatesAutoresizingMaskIntoConstraints = false
    cardBox.addSubview(row)

    addSubview(cardBox)

    heightConstraint = heightAnchor.constraint(equalToConstant: 62)
    NSLayoutConstraint.activate([
      heightConstraint,
      cardBox.leadingAnchor.constraint(equalTo: leadingAnchor),
      cardBox.trailingAnchor.constraint(equalTo: trailingAnchor),
      cardBox.topAnchor.constraint(equalTo: topAnchor),
      cardBox.bottomAnchor.constraint(equalTo: bottomAnchor),
      row.leadingAnchor.constraint(equalTo: cardBox.leadingAnchor, constant: 10),
      row.trailingAnchor.constraint(equalTo: cardBox.trailingAnchor, constant: -10),
      row.centerYAnchor.constraint(equalTo: cardBox.centerYAnchor),
    ])
  }
  required init?(coder: NSCoder) { fatalError() }

  func setLifted(_ lifted: Bool) {
    guard !animatingOut, lifted != isLifted else { return }
    isLifted = lifted
    if lifted {
      NSAnimationContext.runAnimationGroup(
        { ctx in
          ctx.duration = 0.28
          ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.4, 0.0, 0.2, 1.0)
          self.heightConstraint.animator().constant = 0
          self.animator().alphaValue = 0.0
        },
        completionHandler: { [weak self] in
          guard let self, self.isLifted, !self.animatingOut else { return }
          self.isHidden = true
          self.onHeightChanged?()
        })
    } else {
      isHidden = false
      heightConstraint.constant = 0
      alphaValue = 0.0
      NSAnimationContext.runAnimationGroup(
        { ctx in
          ctx.duration = 0.28
          ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.22, 1.0, 0.36, 1.0)
          self.heightConstraint.animator().constant = 62
          self.animator().alphaValue = 1.0
        },
        completionHandler: { [weak self] in
          self?.onHeightChanged?()
        })
    }
  }

  func playGrantedAndSlideAway(completion: @escaping () -> Void) {
    guard !animatingOut else { return }
    animatingOut = true
    let wasCollapsed = isHidden || isLifted || heightConstraint.constant < 61
    isLifted = false
    isHidden = false
    cardBox.isHidden = false
    allowButton.isHidden = true
    checkBadge.isHidden = false

    // Turn card felt-emerald green + update copy
    cardBox.layer?.backgroundColor = SudoBrand.grantedFill.cgColor
    cardBox.layer?.borderColor = SudoBrand.grantedBorder.cgColor
    iconBox.layer?.backgroundColor = SudoBrand.grantedInk.withAlphaComponent(0.2).cgColor
    iconBox.layer?.borderColor = SudoBrand.grantedBorder.cgColor
    glyphView.contentTintColor = SudoBrand.grantedInk
    subtitleLabel.stringValue = "Unlocked — you’re good to go."
    subtitleLabel.textColor = SudoBrand.grantedInk

    if wasCollapsed {
      heightConstraint.constant = 0
      alphaValue = 0.0
      NSAnimationContext.runAnimationGroup(
        { ctx in
          ctx.duration = 0.24
          ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.22, 1.0, 0.36, 1.0)
          self.heightConstraint.animator().constant = 62
          self.animator().alphaValue = 1.0
        },
        completionHandler: { [weak self] in
          self?.onHeightChanged?()
        })
    } else {
      heightConstraint.constant = 62
      alphaValue = 1.0
    }

    // Spring-bounce the checkmark badge
    if let badgeLayer = checkBadge.layer {
      let spring = CASpringAnimation(keyPath: "transform.scale")
      spring.fromValue = 0.35
      spring.toValue = 1.0
      spring.damping = 10
      spring.stiffness = 220
      spring.duration = spring.settlingDuration
      badgeLayer.add(spring, forKey: "checkPop")
    }

    // Hold briefly so user sees the green check, then slide right + fade out + collapse height to 0
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.85) { [weak self] in
      guard let self else { return }
      NSAnimationContext.runAnimationGroup(
        { ctx in
          ctx.duration = 0.32
          ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.4, 0.0, 0.2, 1.0)
          self.animator().alphaValue = 0.0
          self.heightConstraint.animator().constant = 0
          if let layer = self.layer {
            let slide = CABasicAnimation(keyPath: "transform.translation.x")
            slide.fromValue = 0
            slide.toValue = 48
            slide.duration = 0.32
            slide.fillMode = .forwards
            slide.isRemovedOnCompletion = false
            layer.add(slide, forKey: "slideOut")
          }
        },
        completionHandler: {
          self.animatingOut = false
          self.isHidden = true
          self.alphaValue = 1.0
          self.heightConstraint.constant = 62
          self.layer?.removeAnimation(forKey: "slideOut")
          self.onHeightChanged?()
          completion()
        })
    }
  }

  @objc private func allowClicked() {
    guard let win = window else { return }
    let inWin = convert(bounds, to: nil)
    let screenRect = win.convertToScreen(inWin)
    onAllow?(kind, screenRect)
  }
}

/// Inline 1-click onboarding card replacing the blocking first-run NSAlert.
private final class WelcomeSetupCard: NSView {
  private let cardBox = CardView()
  private let quickStartButton = HoverPillButton(
    title: "Quick Start (SudoLoco Cloud)", baseColor: SudoBrand.gold, cornerRadius: 9)
  private let customToggleButton = NSButton(title: "Use custom domain…", target: nil, action: nil)
  private let customSection = NSStackView()
  private let domainField = NSTextField()
  private let workerCheckbox = NSButton(
    checkboxWithTitle: "Enable Worker Push", target: nil, action: nil)
  private let errorLabel = NSTextField(wrappingLabelWithString: "")
  private let connectButton = NSButton(title: "Connect", target: nil, action: nil)
  private var customExpanded = false

  var onQuickStart: ((String, Bool) -> Void)?
  var onHeightChanged: (() -> Void)?

  override init(frame: NSRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false

    cardBox.translatesAutoresizingMaskIntoConstraints = false
    addSubview(cardBox)

    let title = NSTextField(labelWithString: "Connect to SudoLoco")
    title.font = .systemFont(ofSize: 14, weight: .semibold)
    title.textColor = .labelColor
    title.alignment = .center

    let subtitle = NSTextField(
      wrappingLabelWithString: "One click to start your encrypted Mac host and pair your iPhone.")
    subtitle.font = .systemFont(ofSize: 11.5, weight: .regular)
    subtitle.textColor = .secondaryLabelColor
    subtitle.alignment = .center

    quickStartButton.attributedTitle = NSAttributedString(
      string: "Quick Start (SudoLoco Cloud)",
      attributes: [
        .foregroundColor: SudoBrand.espressoInk,
        .font: NSFont.systemFont(ofSize: 12.5, weight: .semibold),
      ])
    quickStartButton.translatesAutoresizingMaskIntoConstraints = false
    quickStartButton.target = self
    quickStartButton.action = #selector(quickStartClicked)

    customToggleButton.isBordered = false
    customToggleButton.font = .systemFont(ofSize: 11.5, weight: .medium)
    customToggleButton.contentTintColor = .secondaryLabelColor
    customToggleButton.target = self
    customToggleButton.action = #selector(toggleCustomClicked)

    domainField.placeholderString = "phone.example.com"
    domainField.font = .systemFont(ofSize: 12)
    domainField.isBezeled = true
    domainField.bezelStyle = .roundedBezel
    domainField.usesSingleLineMode = true
    domainField.target = self
    domainField.action = #selector(connectClicked)

    workerCheckbox.controlSize = .small
    workerCheckbox.state = .on
    workerCheckbox.font = .systemFont(ofSize: 11.5)

    errorLabel.font = .systemFont(ofSize: 11, weight: .medium)
    errorLabel.textColor = .systemRed
    errorLabel.alignment = .left
    errorLabel.isHidden = true

    connectButton.bezelStyle = .rounded
    connectButton.controlSize = .small
    connectButton.target = self
    connectButton.action = #selector(connectClicked)

    let connectRow = NSStackView(views: [workerCheckbox, NSView(), connectButton])
    connectRow.orientation = .horizontal
    connectRow.alignment = .centerY
    connectRow.spacing = 6

    customSection.orientation = .vertical
    customSection.alignment = .leading
    customSection.spacing = 7
    customSection.addArrangedSubview(HairlineView())
    customSection.addArrangedSubview(domainField)
    customSection.addArrangedSubview(connectRow)
    customSection.addArrangedSubview(errorLabel)
    customSection.isHidden = true

    let stack = NSStackView(views: [
      title, subtitle, quickStartButton, customToggleButton, customSection,
    ])
    stack.orientation = .vertical
    stack.alignment = .centerX
    stack.spacing = 8
    stack.setCustomSpacing(10, after: subtitle)
    stack.setCustomSpacing(6, after: quickStartButton)
    stack.translatesAutoresizingMaskIntoConstraints = false
    cardBox.addSubview(stack)

    NSLayoutConstraint.activate([
      cardBox.topAnchor.constraint(equalTo: topAnchor),
      cardBox.bottomAnchor.constraint(equalTo: bottomAnchor),
      cardBox.leadingAnchor.constraint(equalTo: leadingAnchor),
      cardBox.trailingAnchor.constraint(equalTo: trailingAnchor),
      stack.topAnchor.constraint(equalTo: cardBox.topAnchor, constant: 14),
      stack.bottomAnchor.constraint(equalTo: cardBox.bottomAnchor, constant: -12),
      stack.leadingAnchor.constraint(equalTo: cardBox.leadingAnchor, constant: 12),
      stack.trailingAnchor.constraint(equalTo: cardBox.trailingAnchor, constant: -12),
      title.widthAnchor.constraint(equalTo: stack.widthAnchor),
      subtitle.widthAnchor.constraint(equalTo: stack.widthAnchor),
      quickStartButton.widthAnchor.constraint(equalTo: stack.widthAnchor),
      quickStartButton.heightAnchor.constraint(equalToConstant: 32),
      customSection.widthAnchor.constraint(equalTo: stack.widthAnchor),
      domainField.widthAnchor.constraint(equalTo: customSection.widthAnchor),
      connectRow.widthAnchor.constraint(equalTo: customSection.widthAnchor),
      errorLabel.widthAnchor.constraint(equalTo: customSection.widthAnchor),
    ])
    if let hairline = customSection.arrangedSubviews.first {
      hairline.widthAnchor.constraint(equalTo: customSection.widthAnchor).isActive = true
    }
  }
  required init?(coder: NSCoder) { fatalError() }

  func setError(_ message: String) {
    errorLabel.stringValue = message
    let shouldHide = message.isEmpty
    if errorLabel.isHidden != shouldHide {
      errorLabel.isHidden = shouldHide
      if !shouldHide && !customExpanded {
        customExpanded = true
        customSection.isHidden = false
        customToggleButton.title = "Hide custom domain"
      }
      onHeightChanged?()
    }
  }

  @objc private func quickStartClicked() {
    setError("")
    onQuickStart?("sudoloco-hub.newbpwn.workers.dev", true)
  }

  @objc private func toggleCustomClicked() {
    customExpanded.toggle()
    customSection.isHidden = !customExpanded
    customToggleButton.title = customExpanded ? "Hide custom domain" : "Use custom domain…"
    if customExpanded {
      window?.makeFirstResponder(domainField)
    }
    onHeightChanged?()
  }

  @objc private func connectClicked() {
    let cleaned = Settings.sanitize(domainField.stringValue)
    domainField.stringValue = cleaned
    guard Settings.valid(cleaned) else {
      setError("Enter a valid hostname (e.g. phone.example.com).")
      return
    }
    setError("")
    onQuickStart?(cleaned, workerCheckbox.state == .on)
  }
}

/// Compact inline card surfacing Remote sudo / PAM install or arming once paired.
private final class RemoteSudoCard: NSView {
  private let cardBox = NSView()
  private let iconBox = NSView()
  private let glyphView = NSImageView()
  private let titleLabel = NSTextField(labelWithString: "Enable Remote sudo")
  private let subtitleLabel = NSTextField(labelWithString: "Install system helper + PAM once.")
  private let actionButton = HoverPillButton(
    title: "Copy Setup Cmd", baseColor: SudoBrand.gold, cornerRadius: 12)
  private var actionWidthConstraint: NSLayoutConstraint!
  private var currentState: RemoteSudoState = .notInstalled

  var onCopySetupCmd: (() -> Void)?
  var onArmNow: (() -> Void)?

  override init(frame: NSRect) {
    super.init(frame: frame)
    translatesAutoresizingMaskIntoConstraints = false

    cardBox.translatesAutoresizingMaskIntoConstraints = false
    cardBox.wantsLayer = true
    cardBox.layer?.cornerRadius = 12
    cardBox.layer?.backgroundColor = SudoBrand.cardFill.cgColor
    cardBox.layer?.borderWidth = 1
    cardBox.layer?.borderColor = SudoBrand.cardRim.cgColor

    iconBox.translatesAutoresizingMaskIntoConstraints = false
    iconBox.wantsLayer = true
    iconBox.layer?.cornerRadius = 9
    iconBox.layer?.backgroundColor = SudoBrand.goldWash.cgColor
    iconBox.layer?.borderWidth = 1
    iconBox.layer?.borderColor = SudoBrand.gold.withAlphaComponent(0.32).cgColor
    NSLayoutConstraint.activate([
      iconBox.widthAnchor.constraint(equalToConstant: 34),
      iconBox.heightAnchor.constraint(equalToConstant: 34),
    ])

    glyphView.translatesAutoresizingMaskIntoConstraints = false
    let cfg = NSImage.SymbolConfiguration(pointSize: 15, weight: .medium)
    glyphView.image = NSImage(
      systemSymbolName: "terminal.fill", accessibilityDescription: "Remote sudo")?
      .withSymbolConfiguration(cfg)
    glyphView.contentTintColor = SudoBrand.gold
    iconBox.addSubview(glyphView)
    NSLayoutConstraint.activate([
      glyphView.centerXAnchor.constraint(equalTo: iconBox.centerXAnchor),
      glyphView.centerYAnchor.constraint(equalTo: iconBox.centerYAnchor),
    ])

    titleLabel.font = .systemFont(ofSize: 12.5, weight: .semibold)
    titleLabel.textColor = SudoBrand.ivory
    titleLabel.lineBreakMode = .byTruncatingTail

    subtitleLabel.font = .systemFont(ofSize: 11, weight: .regular)
    subtitleLabel.textColor = SudoBrand.ivoryMuted
    subtitleLabel.lineBreakMode = .byTruncatingTail

    let textStack = NSStackView(views: [titleLabel, subtitleLabel])
    textStack.orientation = .vertical
    textStack.alignment = .leading
    textStack.spacing = 1

    actionButton.translatesAutoresizingMaskIntoConstraints = false
    actionButton.target = self
    actionButton.action = #selector(actionClicked)
    actionWidthConstraint = actionButton.widthAnchor.constraint(equalToConstant: 102)
    NSLayoutConstraint.activate([
      actionWidthConstraint,
      actionButton.heightAnchor.constraint(equalToConstant: 24),
    ])

    let row = NSStackView(views: [iconBox, textStack, NSView(), actionButton])
    row.orientation = .horizontal
    row.alignment = .centerY
    row.spacing = 9
    row.translatesAutoresizingMaskIntoConstraints = false
    cardBox.addSubview(row)
    addSubview(cardBox)

    NSLayoutConstraint.activate([
      heightAnchor.constraint(equalToConstant: 62),
      cardBox.leadingAnchor.constraint(equalTo: leadingAnchor),
      cardBox.trailingAnchor.constraint(equalTo: trailingAnchor),
      cardBox.topAnchor.constraint(equalTo: topAnchor),
      cardBox.bottomAnchor.constraint(equalTo: bottomAnchor),
      row.leadingAnchor.constraint(equalTo: cardBox.leadingAnchor, constant: 10),
      row.trailingAnchor.constraint(equalTo: cardBox.trailingAnchor, constant: -10),
      row.centerYAnchor.constraint(equalTo: cardBox.centerYAnchor),
    ])
  }
  required init?(coder: NSCoder) { fatalError() }

  func update(sudoState: RemoteSudoState, copiedFlash: Bool) {
    currentState = sudoState
    let buttonText: String
    switch sudoState {
    case .notInstalled:
      titleLabel.stringValue = "Enable Remote sudo"
      subtitleLabel.stringValue = "Install helper + PAM once."
      buttonText = copiedFlash ? "Copied!" : "Copy Setup Cmd"
      actionButton.baseColor = copiedFlash ? SudoBrand.grantedInk : SudoBrand.gold
      actionWidthConstraint.constant = copiedFlash ? 66 : 104
    case .helperInstalledNoPAM:
      titleLabel.stringValue = "Enable Remote sudo"
      subtitleLabel.stringValue = "Helper ready — enable PAM."
      buttonText = copiedFlash ? "Copied!" : "Copy Setup Cmd"
      actionButton.baseColor = copiedFlash ? SudoBrand.grantedInk : SudoBrand.gold
      actionWidthConstraint.constant = copiedFlash ? 66 : 104
    case .readyDisarmed:
      titleLabel.stringValue = "Remote sudo Ready"
      subtitleLabel.stringValue = "Arm to approve sudo on phone."
      buttonText = "Arm Now"
      actionButton.baseColor = SudoBrand.gold
      actionWidthConstraint.constant = 72
    case .armed:
      buttonText = ""
    }
    actionButton.attributedTitle = NSAttributedString(
      string: buttonText,
      attributes: [
        .foregroundColor: SudoBrand.espressoInk,
        .font: NSFont.systemFont(ofSize: 11, weight: .semibold),
      ])
  }

  @objc private func actionClicked() {
    if currentState == .readyDisarmed {
      onArmNow?()
    } else {
      onCopySetupCmd?()
    }
  }
}

final class PopoverViewController: NSViewController {
  var callbacks = PopoverCallbacks()
  private var state = PopoverState()
  private var showingQR = false
  private var devicesExpanded = false
  private var nodeCopiedFlash = false
  private var syncing = false

  private let rootStack = NSStackView()

  // Header
  private let headerIcon = NSImageView()
  private let headerSubtitle = NSTextField(labelWithString: "iroh P2P · Connected")
  private let headerStateLabel = NSTextField(labelWithString: "Running")
  private let armedSwitch = NSSwitch()

  // Devices card
  private let devicesCard = CardView()
  private let devicesHeadline = NSTextField(labelWithString: "Ready to Pair")
  private let devicesSubline = NSTextField(labelWithString: "Mac")
  private let devicesDot = StatusDotView()
  private let devicesChevron = NSImageView()
  private let devicesListStack = NSStackView()

  // QR card
  private let qrCard = CardView()
  private let qrFrame = QRBracketFrameView()
  private let qrCaption = NSTextField(labelWithString: "")
  private let shareQRButton = NSButton(title: "Send", target: nil, action: nil)
  private let copyQRButton = NSButton(title: "Copy Link", target: nil, action: nil)
  private let rotateQRButton = NSButton(title: "Rotate QR", target: nil, action: nil)

  // Inline Pairing Confirmation card (replaces osascript popup)
  private let pairConfirmCard = CardView()
  private let pairConfirmDetail = NSTextField(labelWithString: "")
  private let pairConfirmStatus = NSTextField(labelWithString: "")
  private let pairApproveButton = HoverPillButton(
    title: "Confirm", baseColor: .systemGreen, cornerRadius: 8)
  private let pairDenyButton = HoverPillButton(
    title: "Deny",
    baseColor: NSColor.systemRed.withAlphaComponent(0.18),
    hoverColor: NSColor.systemRed.withAlphaComponent(0.28),
    cornerRadius: 8)
  private var pairConfirmAnimating = false

  // Inline macOS Setup Notification Cards (disappear with green check + slide away when granted)
  private let accessSetupCard = SetupStepCard(kind: .accessibility)
  private let screenSetupCard = SetupStepCard(kind: .screenRecording)
  private let remoteSudoCard = RemoteSudoCard()

  // Controls card
  private let controlsCard = CardView()
  private let forwardSwitch = NSSwitch()
  private let screenshotPopup = NSPopUpButton()
  private let shellSwitch = NSSwitch()
  private let testAlertButton = NSButton(title: "Send Test Alert", target: nil, action: nil)
  private let testSudoButton = NSButton(title: "Test sudo", target: nil, action: nil)
  private let verifyStatusLabel = NSTextField(labelWithString: "")

  // Biometrics card (shown only on hardware with Touch ID / biometrics)
  private let biometricCard = CardView()
  private let biometricTitle = NSTextField(labelWithString: "Touch ID Authentication")
  private let biometricSubtitle = NSTextField(
    labelWithString: "Touch ID to authenticate node changes or approve access")
  private let biometricButton = NSButton(title: "Verify with Touch ID…", target: nil, action: nil)

  // Welcome Setup & Offline cards
  private let welcomeSetupCard = WelcomeSetupCard()
  private let offlineCard = CardView()
  private let setupButton = NSButton(title: "Set Up PWA…", target: nil, action: nil)

  // Footer
  private let pairRow = PopoverActionRow(
    title: "Pair Phone via QR…", trailing: "", icon: Icons.playingCards())
  private let loginRow = PopoverActionRow(title: "Start at Login", trailing: "")
  private let refreshRow = PopoverActionRow(title: "Refresh", trailing: "⌘R")
  private let quitRow = PopoverActionRow(title: "Quit SudoLoco", trailing: "⌘Q")

  override func loadView() {
    let effect = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: 320, height: 420))
    effect.material = .popover
    effect.blendingMode = .behindWindow
    effect.state = .active

    rootStack.orientation = .vertical
    rootStack.alignment = .leading
    rootStack.spacing = 10
    rootStack.translatesAutoresizingMaskIntoConstraints = false
    effect.addSubview(rootStack)

    NSLayoutConstraint.activate([
      effect.widthAnchor.constraint(equalToConstant: 320),
      rootStack.topAnchor.constraint(equalTo: effect.topAnchor, constant: 14),
      rootStack.bottomAnchor.constraint(equalTo: effect.bottomAnchor, constant: -12),
      rootStack.leadingAnchor.constraint(equalTo: effect.leadingAnchor, constant: 14),
      rootStack.trailingAnchor.constraint(equalTo: effect.trailingAnchor, constant: -14),
    ])

    buildHeader()
    rootStack.addArrangedSubview(HairlineView())
    buildDevicesCard()
    buildSetupNotificationCards()
    buildPairConfirmCard()
    buildQRCard()
    buildControlsCard()
    buildBiometricCard()
    buildWelcomeSetupCard()
    buildOfflineCard()
    rootStack.addArrangedSubview(HairlineView())
    buildFooter()

    for child in rootStack.arrangedSubviews {
      child.widthAnchor.constraint(equalTo: rootStack.widthAnchor).isActive = true
    }

    self.view = effect
    render()
  }

  private func buildHeader() {
    headerIcon.translatesAutoresizingMaskIntoConstraints = false
    headerIcon.image = Icons.sombrero(armed: true)
    headerIcon.contentTintColor = .labelColor
    headerIcon.imageScaling = .scaleProportionallyUpOrDown
    NSLayoutConstraint.activate([
      headerIcon.widthAnchor.constraint(equalToConstant: 28),
      headerIcon.heightAnchor.constraint(equalToConstant: 28),
    ])

    let title = NSTextField(labelWithString: "SudoLoco")
    title.font = .systemFont(ofSize: 15, weight: .semibold)
    title.textColor = .labelColor

    headerSubtitle.font = .systemFont(ofSize: 11.5, weight: .regular)
    headerSubtitle.textColor = .secondaryLabelColor

    let titleStack = NSStackView(views: [title, headerSubtitle])
    titleStack.orientation = .vertical
    titleStack.alignment = .leading
    titleStack.spacing = 1

    headerStateLabel.font = .systemFont(ofSize: 12.5, weight: .medium)
    headerStateLabel.textColor = .labelColor

    armedSwitch.controlSize = .small
    armedSwitch.target = self
    armedSwitch.action = #selector(armedChanged)

    let headerRow = NSStackView(views: [headerIcon, titleStack, NSView(), headerStateLabel, armedSwitch])
    headerRow.orientation = .horizontal
    headerRow.alignment = .centerY
    headerRow.spacing = 8
    headerRow.translatesAutoresizingMaskIntoConstraints = false
    rootStack.addArrangedSubview(headerRow)
  }

  private func buildDevicesCard() {
    let meshIcon = NSImageView()
    meshIcon.translatesAutoresizingMaskIntoConstraints = false
    let cfg = NSImage.SymbolConfiguration(pointSize: 18, weight: .medium)
    meshIcon.image = NSImage(
      systemSymbolName: "point.3.connected.trianglepath.dotted",
      accessibilityDescription: "Devices")?.withSymbolConfiguration(cfg)
    meshIcon.contentTintColor = .secondaryLabelColor
    NSLayoutConstraint.activate([
      meshIcon.widthAnchor.constraint(equalToConstant: 24),
      meshIcon.heightAnchor.constraint(equalToConstant: 24),
    ])

    let caption = NSTextField(labelWithString: "Paired Devices")
    caption.font = .systemFont(ofSize: 11, weight: .medium)
    caption.textColor = .secondaryLabelColor

    devicesHeadline.font = .systemFont(ofSize: 13.5, weight: .semibold)
    devicesHeadline.textColor = .labelColor

    devicesSubline.font = .monospacedDigitSystemFont(ofSize: 11, weight: .regular)
    devicesSubline.textColor = .secondaryLabelColor
    devicesSubline.lineBreakMode = .byTruncatingTail

    let textStack = NSStackView(views: [caption, devicesHeadline, devicesSubline])
    textStack.orientation = .vertical
    textStack.alignment = .leading
    textStack.spacing = 1

    devicesChevron.translatesAutoresizingMaskIntoConstraints = false
    devicesChevron.image = NSImage(
      systemSymbolName: "chevron.right", accessibilityDescription: "Expand")
    devicesChevron.contentTintColor = .tertiaryLabelColor
    NSLayoutConstraint.activate([
      devicesChevron.widthAnchor.constraint(equalToConstant: 12),
      devicesChevron.heightAnchor.constraint(equalToConstant: 12),
    ])

    let topRow = NSStackView(views: [meshIcon, textStack, NSView(), devicesDot, devicesChevron])
    topRow.orientation = .horizontal
    topRow.alignment = .centerY
    topRow.spacing = 8
    topRow.translatesAutoresizingMaskIntoConstraints = false

    let click = NSClickGestureRecognizer(target: self, action: #selector(devicesCardClicked))
    topRow.addGestureRecognizer(click)

    devicesListStack.orientation = .vertical
    devicesListStack.alignment = .leading
    devicesListStack.spacing = 6
    devicesListStack.isHidden = true

    let cardStack = NSStackView(views: [topRow, devicesListStack])
    cardStack.orientation = .vertical
    cardStack.alignment = .leading
    cardStack.spacing = 8
    cardStack.translatesAutoresizingMaskIntoConstraints = false
    devicesCard.addSubview(cardStack)

    NSLayoutConstraint.activate([
      cardStack.topAnchor.constraint(equalTo: devicesCard.topAnchor, constant: 10),
      cardStack.bottomAnchor.constraint(equalTo: devicesCard.bottomAnchor, constant: -10),
      cardStack.leadingAnchor.constraint(equalTo: devicesCard.leadingAnchor, constant: 12),
      cardStack.trailingAnchor.constraint(equalTo: devicesCard.trailingAnchor, constant: -12),
      topRow.widthAnchor.constraint(equalTo: cardStack.widthAnchor),
      devicesListStack.widthAnchor.constraint(equalTo: cardStack.widthAnchor),
    ])

    rootStack.addArrangedSubview(devicesCard)
  }

  private func buildSetupNotificationCards() {
    accessSetupCard.onAllow = { [weak self] _, rect in self?.callbacks.onRequestAccess?(rect) }
    screenSetupCard.onAllow = { [weak self] _, rect in self?.callbacks.onRequestScreen?(rect) }
    accessSetupCard.onHeightChanged = { [weak self] in
      self?.updatePreferredContentSize(animated: true)
    }
    screenSetupCard.onHeightChanged = { [weak self] in
      self?.updatePreferredContentSize(animated: true)
    }
    accessSetupCard.isHidden = true
    screenSetupCard.isHidden = true
    remoteSudoCard.isHidden = true
    remoteSudoCard.onCopySetupCmd = { [weak self] in self?.callbacks.onCopyRemoteSudoCmd?() }
    remoteSudoCard.onArmNow = { [weak self] in self?.callbacks.onToggleArmed?(true) }
    rootStack.addArrangedSubview(accessSetupCard)
    rootStack.addArrangedSubview(screenSetupCard)
    rootStack.addArrangedSubview(remoteSudoCard)
  }

  private func buildPairConfirmCard() {
    let iconBadge = NSView()
    iconBadge.translatesAutoresizingMaskIntoConstraints = false
    iconBadge.wantsLayer = true
    iconBadge.layer?.backgroundColor = NSColor.systemGreen.withAlphaComponent(0.18).cgColor
    iconBadge.layer?.cornerRadius = 18
    NSLayoutConstraint.activate([
      iconBadge.widthAnchor.constraint(equalToConstant: 36),
      iconBadge.heightAnchor.constraint(equalToConstant: 36),
    ])

    let phoneIcon = NSImageView()
    phoneIcon.translatesAutoresizingMaskIntoConstraints = false
    let cfg = NSImage.SymbolConfiguration(pointSize: 18, weight: .semibold)
    phoneIcon.image = NSImage(
      systemSymbolName: "iphone.radiowaves.left.and.right", accessibilityDescription: "Phone")?
      .withSymbolConfiguration(cfg)
    phoneIcon.contentTintColor = .systemGreen
    iconBadge.addSubview(phoneIcon)
    NSLayoutConstraint.activate([
      phoneIcon.centerXAnchor.constraint(equalTo: iconBadge.centerXAnchor),
      phoneIcon.centerYAnchor.constraint(equalTo: iconBadge.centerYAnchor),
    ])

    let title = NSTextField(labelWithString: "Compare with your phone")
    title.font = .systemFont(ofSize: 14, weight: .semibold)
    title.textColor = .labelColor
    title.alignment = .center

    pairConfirmDetail.font = .monospacedSystemFont(ofSize: 13, weight: .medium)
    pairConfirmDetail.textColor = .labelColor
    pairConfirmDetail.maximumNumberOfLines = 4
    pairConfirmDetail.lineBreakMode = .byWordWrapping
    pairConfirmDetail.usesSingleLineMode = false
    pairConfirmDetail.alignment = .center

    pairConfirmStatus.font = .systemFont(ofSize: 12, weight: .semibold)
    pairConfirmStatus.textColor = .systemGreen
    pairConfirmStatus.alignment = .center
    pairConfirmStatus.isHidden = true

    pairApproveButton.attributedTitle = NSAttributedString(
      string: "✓  Confirm",
      attributes: [
        .foregroundColor: NSColor.white,
        .font: NSFont.systemFont(ofSize: 13, weight: .semibold),
      ])
    pairApproveButton.target = self
    pairApproveButton.action = #selector(pairApproveClicked)

    pairDenyButton.attributedTitle = NSAttributedString(
      string: "✕  Deny",
      attributes: [
        .foregroundColor: NSColor.systemRed,
        .font: NSFont.systemFont(ofSize: 13, weight: .semibold),
      ])
    pairDenyButton.target = self
    pairDenyButton.action = #selector(pairDenyClicked)

    let buttons = NSStackView(views: [pairDenyButton, pairApproveButton])
    buttons.orientation = .horizontal
    buttons.distribution = .fillEqually
    buttons.spacing = 8
    NSLayoutConstraint.activate([
      pairApproveButton.heightAnchor.constraint(equalToConstant: 32),
      pairDenyButton.heightAnchor.constraint(equalToConstant: 32),
    ])

    let stack = NSStackView(views: [iconBadge, title, pairConfirmDetail, pairConfirmStatus, buttons])
    stack.orientation = .vertical
    stack.alignment = .centerX
    stack.spacing = 7
    stack.setCustomSpacing(10, after: pairConfirmDetail)
    stack.translatesAutoresizingMaskIntoConstraints = false
    pairConfirmCard.addSubview(stack)

    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: pairConfirmCard.topAnchor, constant: 14),
      stack.bottomAnchor.constraint(equalTo: pairConfirmCard.bottomAnchor, constant: -14),
      stack.leadingAnchor.constraint(equalTo: pairConfirmCard.leadingAnchor, constant: 12),
      stack.trailingAnchor.constraint(equalTo: pairConfirmCard.trailingAnchor, constant: -12),
      buttons.widthAnchor.constraint(equalTo: stack.widthAnchor),
    ])

    pairConfirmCard.isHidden = true
    rootStack.addArrangedSubview(pairConfirmCard)
  }

  private func buildQRCard() {
    qrCaption.font = .monospacedSystemFont(ofSize: 10.5, weight: .regular)
    qrCaption.textColor = .secondaryLabelColor
    qrCaption.alignment = .center

    shareQRButton.bezelStyle = .rounded
    shareQRButton.controlSize = .small
    shareQRButton.image = NSImage(
      systemSymbolName: "square.and.arrow.up", accessibilityDescription: "Send to iPhone")
    shareQRButton.imagePosition = .imageLeading
    shareQRButton.toolTip = "Send pairing link to iPhone via AirDrop or Messages"
    shareQRButton.target = self
    shareQRButton.action = #selector(shareQRClicked)

    copyQRButton.bezelStyle = .rounded
    copyQRButton.controlSize = .small
    copyQRButton.target = self
    copyQRButton.action = #selector(copyQRClicked)

    rotateQRButton.bezelStyle = .rounded
    rotateQRButton.controlSize = .small
    rotateQRButton.target = self
    rotateQRButton.action = #selector(rotateQRClicked)

    let buttons = NSStackView(views: [shareQRButton, copyQRButton, rotateQRButton])
    buttons.orientation = .horizontal
    buttons.spacing = 6

    let stack = NSStackView(views: [qrFrame, qrCaption, buttons])
    stack.orientation = .vertical
    stack.alignment = .centerX
    stack.spacing = 7
    stack.translatesAutoresizingMaskIntoConstraints = false
    qrCard.addSubview(stack)

    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: qrCard.topAnchor, constant: 10),
      stack.bottomAnchor.constraint(equalTo: qrCard.bottomAnchor, constant: -10),
      stack.leadingAnchor.constraint(equalTo: qrCard.leadingAnchor, constant: 8),
      stack.trailingAnchor.constraint(equalTo: qrCard.trailingAnchor, constant: -8),
    ])

    rootStack.addArrangedSubview(qrCard)
  }

  private func makeControlRow(label: String, control: NSView) -> NSStackView {
    let text = NSTextField(labelWithString: label)
    text.font = .systemFont(ofSize: 12.5, weight: .medium)
    text.textColor = .labelColor
    let row = NSStackView(views: [text, NSView(), control])
    row.orientation = .horizontal
    row.alignment = .centerY
    row.translatesAutoresizingMaskIntoConstraints = false
    return row
  }

  private func buildControlsCard() {
    forwardSwitch.controlSize = .small
    forwardSwitch.target = self
    forwardSwitch.action = #selector(forwardChanged)

    screenshotPopup.controlSize = .small
    screenshotPopup.addItems(withTitles: ["Off", "Active Window", "Full Display"])
    screenshotPopup.target = self
    screenshotPopup.action = #selector(screenshotChanged)

    shellSwitch.controlSize = .small
    shellSwitch.target = self
    shellSwitch.action = #selector(shellChanged)

    let r1 = makeControlRow(label: "Forward Notifications", control: forwardSwitch)
    let r2 = makeControlRow(label: "Live Peek", control: screenshotPopup)
    let r3 = makeControlRow(label: "Quick Shell", control: shellSwitch)
    let sep1 = HairlineView()
    let sep2 = HairlineView()
    let sep3 = HairlineView()

    testAlertButton.bezelStyle = .rounded
    testAlertButton.controlSize = .small
    testAlertButton.image = NSImage(
      systemSymbolName: "bell.badge", accessibilityDescription: "Send Test Alert")
    testAlertButton.imagePosition = .imageLeading
    testAlertButton.target = self
    testAlertButton.action = #selector(testAlertClicked)

    testSudoButton.bezelStyle = .rounded
    testSudoButton.controlSize = .small
    testSudoButton.image = NSImage(
      systemSymbolName: "terminal", accessibilityDescription: "Test sudo")
    testSudoButton.imagePosition = .imageLeading
    testSudoButton.target = self
    testSudoButton.action = #selector(testSudoClicked)

    let verifyRow = NSStackView(views: [testAlertButton, testSudoButton])
    verifyRow.orientation = .horizontal
    verifyRow.distribution = .fillEqually
    verifyRow.spacing = 6

    verifyStatusLabel.font = .systemFont(ofSize: 11, weight: .medium)
    verifyStatusLabel.textColor = .secondaryLabelColor
    verifyStatusLabel.alignment = .center
    verifyStatusLabel.isHidden = true

    let stack = NSStackView(views: [r1, sep1, r2, sep2, r3, sep3, verifyRow, verifyStatusLabel])
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 8
    stack.setCustomSpacing(5, after: verifyRow)
    stack.translatesAutoresizingMaskIntoConstraints = false
    controlsCard.addSubview(stack)

    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: controlsCard.topAnchor, constant: 10),
      stack.bottomAnchor.constraint(equalTo: controlsCard.bottomAnchor, constant: -10),
      stack.leadingAnchor.constraint(equalTo: controlsCard.leadingAnchor, constant: 12),
      stack.trailingAnchor.constraint(equalTo: controlsCard.trailingAnchor, constant: -12),
      r1.widthAnchor.constraint(equalTo: stack.widthAnchor),
      r2.widthAnchor.constraint(equalTo: stack.widthAnchor),
      r3.widthAnchor.constraint(equalTo: stack.widthAnchor),
      sep1.widthAnchor.constraint(equalTo: stack.widthAnchor),
      sep2.widthAnchor.constraint(equalTo: stack.widthAnchor),
      sep3.widthAnchor.constraint(equalTo: stack.widthAnchor),
      verifyRow.widthAnchor.constraint(equalTo: stack.widthAnchor),
      verifyStatusLabel.widthAnchor.constraint(equalTo: stack.widthAnchor),
    ])

    rootStack.addArrangedSubview(controlsCard)
  }

  private func buildBiometricCard() {
    let badge = NSView()
    badge.translatesAutoresizingMaskIntoConstraints = false
    badge.wantsLayer = true
    badge.layer?.backgroundColor = NSColor.white.cgColor
    badge.layer?.cornerRadius = 18
    NSLayoutConstraint.activate([
      badge.widthAnchor.constraint(equalToConstant: 36),
      badge.heightAnchor.constraint(equalToConstant: 36),
    ])

    let fpIcon = NSImageView()
    fpIcon.translatesAutoresizingMaskIntoConstraints = false
    let cfg = NSImage.SymbolConfiguration(pointSize: 20, weight: .medium)
    fpIcon.image = NSImage(systemSymbolName: "touchid", accessibilityDescription: "Touch ID")?
      .withSymbolConfiguration(cfg)
    fpIcon.contentTintColor = .systemPink
    badge.addSubview(fpIcon)
    NSLayoutConstraint.activate([
      fpIcon.centerXAnchor.constraint(equalTo: badge.centerXAnchor),
      fpIcon.centerYAnchor.constraint(equalTo: badge.centerYAnchor),
    ])

    biometricTitle.font = .systemFont(ofSize: 13.5, weight: .semibold)
    biometricTitle.textColor = .labelColor
    biometricTitle.alignment = .center

    biometricSubtitle.font = .systemFont(ofSize: 11, weight: .regular)
    biometricSubtitle.textColor = .secondaryLabelColor
    biometricSubtitle.alignment = .center
    biometricSubtitle.maximumNumberOfLines = 2
    biometricSubtitle.lineBreakMode = .byWordWrapping

    biometricButton.bezelStyle = .rounded
    biometricButton.controlSize = .small
    biometricButton.target = self
    biometricButton.action = #selector(biometricClicked)

    let stack = NSStackView(views: [badge, biometricTitle, biometricSubtitle, biometricButton])
    stack.orientation = .vertical
    stack.alignment = .centerX
    stack.spacing = 6
    stack.setCustomSpacing(8, after: badge)
    stack.setCustomSpacing(10, after: biometricSubtitle)
    stack.translatesAutoresizingMaskIntoConstraints = false
    biometricCard.addSubview(stack)

    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: biometricCard.topAnchor, constant: 12),
      stack.bottomAnchor.constraint(equalTo: biometricCard.bottomAnchor, constant: -12),
      stack.leadingAnchor.constraint(equalTo: biometricCard.leadingAnchor, constant: 14),
      stack.trailingAnchor.constraint(equalTo: biometricCard.trailingAnchor, constant: -14),
    ])

    rootStack.addArrangedSubview(biometricCard)
  }

  private func buildWelcomeSetupCard() {
    welcomeSetupCard.onQuickStart = { [weak self] domain, worker in
      self?.callbacks.onQuickStart?(domain, worker)
    }
    welcomeSetupCard.onHeightChanged = { [weak self] in
      self?.updatePreferredContentSize(animated: true)
    }
    welcomeSetupCard.isHidden = true
    rootStack.addArrangedSubview(welcomeSetupCard)
  }

  private func buildOfflineCard() {
    let title = NSTextField(labelWithString: "Host Unavailable")
    title.font = .systemFont(ofSize: 13.5, weight: .semibold)
    title.textColor = .labelColor

    let detail = NSTextField(labelWithString: "Start the SudoLoco service or click Refresh.")
    detail.font = .systemFont(ofSize: 11.5, weight: .regular)
    detail.textColor = .secondaryLabelColor
    detail.alignment = .center

    setupButton.bezelStyle = .rounded
    setupButton.controlSize = .small
    setupButton.target = self
    setupButton.action = #selector(configureClicked)

    let stack = NSStackView(views: [title, detail, setupButton])
    stack.orientation = .vertical
    stack.alignment = .centerX
    stack.spacing = 6
    stack.translatesAutoresizingMaskIntoConstraints = false
    offlineCard.addSubview(stack)

    NSLayoutConstraint.activate([
      stack.topAnchor.constraint(equalTo: offlineCard.topAnchor, constant: 14),
      stack.bottomAnchor.constraint(equalTo: offlineCard.bottomAnchor, constant: -14),
      stack.leadingAnchor.constraint(equalTo: offlineCard.leadingAnchor, constant: 12),
      stack.trailingAnchor.constraint(equalTo: offlineCard.trailingAnchor, constant: -12),
    ])

    rootStack.addArrangedSubview(offlineCard)
  }

  private func buildFooter() {
    let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0.2.0"
    let versionLeft = NSTextField(labelWithString: "Version \(version)")
    versionLeft.font = .systemFont(ofSize: 12.5, weight: .regular)
    versionLeft.textColor = .labelColor

    let versionRight = NSTextField(labelWithString: "Up to date")
    versionRight.font = .systemFont(ofSize: 12, weight: .regular)
    versionRight.textColor = .secondaryLabelColor

    let versionRow = NSStackView(views: [versionLeft, NSView(), versionRight])
    versionRow.orientation = .horizontal
    versionRow.alignment = .centerY
    versionRow.edgeInsets = NSEdgeInsets(top: 2, left: 8, bottom: 2, right: 8)

    pairRow.onClick = { [weak self] in
      guard let self else { return }
      if self.showingQR && !self.state.peers.isEmpty {
        self.showingQR = false
        self.render(animated: true)
      } else {
        self.showingQR = true
        self.callbacks.onEnsureQR?(false)
        self.render(animated: true)
      }
    }
    loginRow.onClick = { [weak self] in self?.callbacks.onToggleLogin?() }
    refreshRow.onClick = { [weak self] in self?.callbacks.onRefresh?() }
    quitRow.onClick = { [weak self] in self?.callbacks.onQuit?() }

    let footerStack = NSStackView(views: [versionRow, pairRow, loginRow, refreshRow, quitRow])
    footerStack.orientation = .vertical
    footerStack.alignment = .leading
    footerStack.spacing = 2
    for row in footerStack.arrangedSubviews {
      row.widthAnchor.constraint(equalTo: footerStack.widthAnchor).isActive = true
    }
    rootStack.addArrangedSubview(footerStack)
  }

  func update(_ newState: PopoverState, autoShowQR: Bool = false) {
    let grew = newState.peers.count > state.peers.count && !state.peers.isEmpty
    let firstPaired = state.peers.isEmpty && !newState.peers.isEmpty
    state = newState
    if grew || firstPaired {
      showingQR = false
    } else if autoShowQR && newState.running && newState.peers.isEmpty {
      showingQR = true
    }
    if isViewLoaded { render() }
  }

  private func render(animated: Bool = false) {
    syncing = true
    defer { syncing = false }

    headerIcon.image = Icons.sombrero(armed: state.armed)
    headerSubtitle.stringValue =
      !state.running
      ? (state.needsSetup ? "First-Time Setup" : "Host Offline")
      : (state.workerURL.isEmpty ? "Direct P2P · Connected" : "iroh P2P · Connected")
    if !state.running {
      headerStateLabel.stringValue = state.needsSetup ? "Setup" : "Offline"
    } else {
      switch state.remoteSudoState {
      case .notInstalled, .helperInstalledNoPAM:
        headerStateLabel.stringValue = "Desktop"
      case .readyDisarmed:
        headerStateLabel.stringValue = "Disarmed"
      case .armed:
        headerStateLabel.stringValue = "Armed"
      }
    }
    headerStateLabel.textColor = state.running ? .labelColor : .secondaryLabelColor
    armedSwitch.state = (state.running && state.armed) ? .on : .off
    armedSwitch.isEnabled = state.running

    // Devices card
    devicesCard.isHidden = !state.running
    let count = state.peers.count
    devicesHeadline.stringValue =
      count == 0 ? "Ready to Pair" : (count == 1 ? "1 Device Paired" : "\(count) Devices Paired")
    if nodeCopiedFlash {
      devicesSubline.stringValue = "Copied Node ID!"
      devicesSubline.textColor = .systemGreen
    } else {
      let prefix = state.nodeID.isEmpty ? "" : " · \(state.nodeID.prefix(12))…"
      devicesSubline.stringValue = "\(state.hostname)\(prefix)"
      devicesSubline.textColor = .secondaryLabelColor
    }
    devicesDot.color = !state.running ? .systemRed : (state.armed ? .systemBlue : .systemOrange)
    devicesChevron.image = NSImage(
      systemSymbolName: devicesExpanded ? "chevron.down" : "chevron.right",
      accessibilityDescription: "Toggle devices")

    devicesListStack.arrangedSubviews.forEach {
      devicesListStack.removeArrangedSubview($0)
      $0.removeFromSuperview()
    }
    if devicesExpanded && !state.peers.isEmpty {
      devicesListStack.addArrangedSubview(HairlineView())
      for peer in state.peers {
        let icon = NSImageView()
        icon.image = NSImage(systemSymbolName: "iphone", accessibilityDescription: "Phone")
        icon.contentTintColor = .secondaryLabelColor
        let name = NSTextField(labelWithString: peer.name)
        name.font = .systemFont(ofSize: 12, weight: .medium)
        name.textColor = .labelColor
        let badge = NSTextField(labelWithString: peer.passkey ? "Passkey" : "Pending")
        badge.font = .systemFont(ofSize: 11, weight: .regular)
        badge.textColor = peer.passkey ? .systemGreen : .secondaryLabelColor
        let row = NSStackView(views: [icon, name, NSView(), badge])
        row.orientation = .horizontal
        row.alignment = .centerY
        row.spacing = 6
        devicesListStack.addArrangedSubview(row)
        row.widthAnchor.constraint(equalTo: devicesListStack.widthAnchor).isActive = true
      }
      devicesListStack.isHidden = false
    } else {
      devicesListStack.isHidden = true
    }

    // Center card selection
    let hasPendingConfirm = !state.pendingPairFingerprint.isEmpty
    let showQRNow = state.running && !hasPendingConfirm && (showingQR || state.peers.isEmpty)
    if !pairConfirmAnimating {
      pairConfirmCard.isHidden = !hasPendingConfirm
      pairConfirmCard.alphaValue = 1.0
      pairConfirmStatus.isHidden = true
      pairApproveButton.isEnabled = true
      pairDenyButton.isEnabled = true
    }
    if hasPendingConfirm {
      if let code = Self.pairingCode(state.pendingPairFingerprint) {
        pairConfirmDetail.stringValue = code
      } else {
        pairConfirmDetail.stringValue = "Invalid pairing fingerprint"
        pairApproveButton.isEnabled = false
      }
    }
    qrCard.isHidden = !showQRNow
    controlsCard.isHidden = !(state.running && !showQRNow && !hasPendingConfirm)
    biometricCard.isHidden = !(state.running && !showQRNow && !hasPendingConfirm && state.biometricAvailable)
    welcomeSetupCard.isHidden = !(!state.running && state.needsSetup)
    if !welcomeSetupCard.isHidden {
      welcomeSetupCard.setError(state.setupError)
    }
    offlineCard.isHidden = state.running || state.needsSetup
    setupButton.isHidden = !state.needsSetup

    if !biometricCard.isHidden {
      biometricTitle.stringValue = "\(state.biometricLabel) Authentication"
      if !state.biometricStatus.isEmpty {
        biometricSubtitle.stringValue = state.biometricStatus
      } else {
        biometricSubtitle.stringValue =
          "\(state.biometricLabel) to authenticate node changes or approve access"
      }
      biometricButton.title = "Verify with \(state.biometricLabel)…"
    }

    if showQRNow {
      qrFrame.setQRImage(state.qrImage)
      if !state.qrError.isEmpty {
        qrCaption.stringValue = state.qrError
        qrCaption.textColor = .systemOrange
      } else if !state.qrNodePrefix.isEmpty {
        qrCaption.stringValue = "Confirm \(state.qrNodePrefix)…"
        qrCaption.textColor = .secondaryLabelColor
      } else {
        qrCaption.stringValue = "Generating single-use QR…"
        qrCaption.textColor = .secondaryLabelColor
      }
      copyQRButton.title = state.copiedFlash ? "Copied!" : "Copy Link"
      copyQRButton.isEnabled = state.qrImage != nil
      shareQRButton.isEnabled = state.qrImage != nil
    }

    // Setup Notification Cards (collapse smoothly when lifted, or play green check + slide-away)
    if !accessSetupCard.animatingOut {
      let showAccess = state.running && !state.axTrusted
      let liftedAccess = state.liftedPermission == .accessibility
      if showAccess {
        if !liftedAccess && !accessSetupCard.isLifted {
          accessSetupCard.isHidden = false
        }
        accessSetupCard.setLifted(liftedAccess)
      } else {
        accessSetupCard.isHidden = true
      }
    }
    if !screenSetupCard.animatingOut {
      let showScreen = state.running && !state.peers.isEmpty && !state.screenTrusted
      let liftedScreen = state.liftedPermission == .screenRecording
      if showScreen {
        if !liftedScreen && !screenSetupCard.isLifted {
          screenSetupCard.isHidden = false
        }
        screenSetupCard.setLifted(liftedScreen)
      } else {
        screenSetupCard.isHidden = true
      }
    }
    let showRemoteSudo =
      state.running && !state.peers.isEmpty && !hasPendingConfirm && !showQRNow
      && state.remoteSudoState != .armed
    remoteSudoCard.isHidden = !showRemoteSudo
    if showRemoteSudo {
      remoteSudoCard.update(
        sudoState: state.remoteSudoState, copiedFlash: state.remoteSudoCopiedFlash)
    }

    // Controls
    forwardSwitch.state = state.forwarding ? .on : .off
    switch state.screenshotMode {
    case "active_window": screenshotPopup.selectItem(at: 1)
    case "full_display": screenshotPopup.selectItem(at: 2)
    default: screenshotPopup.selectItem(at: 0)
    }
    shellSwitch.state = state.allowShell ? .on : .off
    testAlertButton.title = state.testAlertStatus.isEmpty ? "Send Test Alert" : state.testAlertStatus
    let shortSudoStatus = state.testSudoStatus == "Testing…" || state.testSudoStatus == "✓ Approved!"
    testSudoButton.title = shortSudoStatus ? state.testSudoStatus : "Test sudo"
    testSudoButton.isEnabled = state.testSudoStatus != "Testing…"
    let longSudoStatus = !state.testSudoStatus.isEmpty && !shortSudoStatus
    verifyStatusLabel.stringValue = longSudoStatus ? state.testSudoStatus : ""
    verifyStatusLabel.isHidden = !longSudoStatus

    // Footer
    pairRow.isHidden = !state.running
    pairRow.update(
      title: (showQRNow && !state.peers.isEmpty) ? "Hide Pairing QR" : "Pair Phone via QR…")
    loginRow.update(trailing: state.loginEnabled ? "✓" : "")

    updatePreferredContentSize(animated: animated)
  }

  private func updatePreferredContentSize(animated: Bool) {
    view.layoutSubtreeIfNeeded()
    let fit = view.fittingSize
    let target = NSSize(width: 320, height: max(fit.height, 180))
    if animated {
      NSAnimationContext.runAnimationGroup { ctx in
        ctx.duration = 0.24
        ctx.allowsImplicitAnimation = true
        ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.4, 0.0, 0.2, 1.0)
        self.preferredContentSize = target
      }
    } else {
      preferredContentSize = target
    }
  }

  @objc private func armedChanged() {
    guard !syncing else { return }
    callbacks.onToggleArmed?(armedSwitch.state == .on)
  }
  @objc private func forwardChanged() {
    guard !syncing else { return }
    callbacks.onToggleForward?(forwardSwitch.state == .on)
  }
  @objc private func screenshotChanged() {
    guard !syncing else { return }
    let modes = ["off", "window", "display"]
    let idx = max(0, min(screenshotPopup.indexOfSelectedItem, modes.count - 1))
    callbacks.onSetScreenshots?(modes[idx])
  }
  @objc private func shellChanged() {
    guard !syncing else { return }
    callbacks.onToggleShell?(shellSwitch.state == .on)
  }
  @objc private func devicesCardClicked() {
    if state.peers.isEmpty {
      callbacks.onCopyNode?()
      nodeCopiedFlash = true
      devicesSubline.stringValue = "Copied Node ID!"
      devicesSubline.textColor = .systemGreen
      DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) { [weak self] in
        guard let self else { return }
        self.nodeCopiedFlash = false
        self.render()
      }
    } else {
      devicesExpanded.toggle()
      render(animated: true)
    }
  }
  @objc private func copyQRClicked() { callbacks.onCopyQR?() }
  @objc private func shareQRClicked() { callbacks.onShareQR?(shareQRButton) }
  @objc private func rotateQRClicked() { callbacks.onEnsureQR?(true) }
  func celebratePermissionGranted(_ kind: PermissionKind) {
    let card = (kind == .accessibility) ? accessSetupCard : screenSetupCard
    guard !card.isHidden || card.isLifted else { return }
    card.playGrantedAndSlideAway { [weak self] in
      self?.render()
    }
  }
  func screenRectForSetupCard(_ kind: PermissionKind) -> NSRect? {
    let card = (kind == .accessibility) ? accessSetupCard : screenSetupCard
    guard let win = view.window else { return nil }
    let target = card.isHidden ? (controlsCard.isHidden ? view : controlsCard) : card
    return win.convertToScreen(target.convert(target.bounds, to: nil))
  }
  @objc private func configureClicked() { callbacks.onConfigure?() }
  @objc private func testAlertClicked() { callbacks.onSendTestAlert?() }
  @objc private func testSudoClicked() { callbacks.onTestSudo?() }
  @objc private func biometricClicked() { callbacks.onAuthenticateBiometric?() }
  // Keep the complete fingerprint visible in the same groups as the phone.
  static func pairingCode(_ fingerprint: String) -> String? {
    guard fingerprint.utf8.count == 64,
      fingerprint.allSatisfy({ $0.isASCII && $0.isHexDigit }) else { return nil }
    var code = ""
    for (i, digit) in fingerprint.enumerated() {
      if i > 0 && i.isMultiple(of: 4) { code += i.isMultiple(of: 16) ? "\n" : " " }
      code.append(digit)
    }
    return code
  }

  @objc private func pairApproveClicked() { animatePairingDecision(approved: true) }
  @objc private func pairDenyClicked() { animatePairingDecision(approved: false) }

  private func animatePairingDecision(approved: Bool) {
    guard !pairConfirmAnimating else { return }
    let fingerprint = state.pendingPairFingerprint
    guard callbacks.onDecidePairing?(fingerprint, approved) == true else {
      pairConfirmStatus.stringValue = "Check the current code and try again."
      pairConfirmStatus.textColor = .systemRed
      pairConfirmStatus.isHidden = false
      return
    }
    pairConfirmAnimating = true
    pairApproveButton.isEnabled = false
    pairDenyButton.isEnabled = false
    pairConfirmStatus.stringValue = approved ? "✓  Confirmation Sent" : "✕  Pairing Denied"
    pairConfirmStatus.textColor = approved ? .systemGreen : .systemRed
    pairConfirmStatus.isHidden = false

    DispatchQueue.main.asyncAfter(deadline: .now() + 0.42) { [weak self] in
      guard let self else { return }
      NSAnimationContext.runAnimationGroup(
        { ctx in
          ctx.duration = 0.28
          ctx.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
          self.pairConfirmCard.animator().alphaValue = 0.0
        },
        completionHandler: {
          self.pairConfirmAnimating = false
          self.pairConfirmCard.isHidden = true
          self.pairConfirmCard.alphaValue = 1.0
          self.render(animated: true)
        })
    }
  }
}
