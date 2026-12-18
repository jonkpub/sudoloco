import AppKit
import CoreImage
import LocalAuthentication
import ServiceManagement

let host = HostSession()
let headless = args.contains("--headless")
let isTestMenu = args.contains("--test-menu")
let banners = Banners()

func alert(_ title: String, _ detail: String) {
  let a = NSAlert()
  a.messageText = title
  a.informativeText = detail
  NSApp.activate(ignoringOtherApps: true)
  a.runModal()
}

enum Icons {
  private static var statusCache: [String: NSImage] = [:]

  static func status(running: Bool, armed: Bool) -> NSImage {
    let key = !running ? "unavailable" : (armed ? "armed" : "disarmed")
    if let cached = statusCache[key] { return cached }
    let image: NSImage
    if !running {
      if let symbol = NSImage(
        systemSymbolName: "exclamationmark.shield", accessibilityDescription: "SudoLoco unavailable")
      {
        symbol.isTemplate = true
        image = symbol
      } else {
        image = sombrero(armed: false)
      }
    } else {
      let drawn = sombrero(armed: armed)
      if drawn.isValid {
        image = drawn
      } else if let fallback = NSImage(
        systemSymbolName: armed ? "checkmark.shield.fill" : "shield",
        accessibilityDescription: armed ? "SudoLoco armed" : "SudoLoco disarmed")
      {
        fallback.isTemplate = true
        image = fallback
      } else {
        image = drawn
      }
    }
    statusCache[key] = image
    return image
  }

  static func playingCards() -> NSImage {
    let image = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { _ in
      let ink = NSColor.black
      func card(_ cx: CGFloat, _ cy: CGFloat, _ degrees: CGFloat) -> (
        NSBezierPath, AffineTransform
      ) {
        let path = NSBezierPath(
          roundedRect: NSRect(x: -3.9, y: -5.9, width: 7.8, height: 11.8),
          xRadius: 1.6, yRadius: 1.6)
        var t = AffineTransform()
        t.translate(x: cx, y: cy)
        t.rotate(byDegrees: degrees)
        path.transform(using: t)
        path.lineWidth = 1.3
        path.lineJoinStyle = .round
        return (path, t)
      }
      let back = card(11.5, 9.3, 14)
      let front = card(6.9, 9.0, -12)
      ink.setStroke()
      back.0.stroke()
      if let ctx = NSGraphicsContext.current?.cgContext {
        ctx.saveGState()
        ctx.setBlendMode(.clear)
        ink.setFill()
        front.0.fill()
        ctx.restoreGState()
      }
      ink.setStroke()
      front.0.stroke()
      let pip = NSBezierPath()
      pip.move(to: NSPoint(x: 0, y: 1.7))
      pip.line(to: NSPoint(x: 1.4, y: 0))
      pip.line(to: NSPoint(x: 0, y: -1.7))
      pip.line(to: NSPoint(x: -1.4, y: 0))
      pip.close()
      pip.transform(using: front.1)
      ink.setFill()
      pip.fill()
      return true
    }
    image.isTemplate = true
    guard image.isValid else {
      if let fallback = NSImage(
        systemSymbolName: "rectangle.on.rectangle", accessibilityDescription: "Pair Phone")
      {
        fallback.isTemplate = true
        return fallback
      }
      return image
    }
    return image
  }

  static func sombrero(armed: Bool) -> NSImage {
    // Canonical 24x24 Papi-in-Face-ID-brackets mark matching crates/app/src/ui/marks.rs (FACE_ID).
    let size: CGFloat = 20
    let image = NSImage(size: NSSize(width: size, height: size), flipped: true) { _ in
      guard let ctx = NSGraphicsContext.current?.cgContext else { return false }
      let s = size / 24.0
      ctx.scaleBy(x: s, y: s)
      ctx.setStrokeColor(NSColor.black.cgColor)
      ctx.setFillColor(NSColor.black.cgColor)
      ctx.setLineWidth(armed ? 1.8 : 1.55)
      ctx.setLineCap(.round)
      ctx.setLineJoin(.round)

      // 4 Face ID corner brackets
      let brackets = CGMutablePath()
      brackets.move(to: CGPoint(x: 2, y: 6))
      brackets.addQuadCurve(to: CGPoint(x: 4, y: 2), control: CGPoint(x: 2, y: 2))
      brackets.addLine(to: CGPoint(x: 6, y: 2))

      brackets.move(to: CGPoint(x: 18, y: 2))
      brackets.addQuadCurve(to: CGPoint(x: 22, y: 4), control: CGPoint(x: 22, y: 2))
      brackets.addLine(to: CGPoint(x: 22, y: 6))

      brackets.move(to: CGPoint(x: 2, y: 18))
      brackets.addQuadCurve(to: CGPoint(x: 4, y: 22), control: CGPoint(x: 2, y: 22))
      brackets.addLine(to: CGPoint(x: 6, y: 22))

      brackets.move(to: CGPoint(x: 18, y: 22))
      brackets.addQuadCurve(to: CGPoint(x: 22, y: 20), control: CGPoint(x: 22, y: 22))
      brackets.addLine(to: CGPoint(x: 22, y: 18))
      ctx.addPath(brackets)
      ctx.strokePath()

      // Sombrero crown + band + wide brim
      let hat = CGMutablePath()
      hat.move(to: CGPoint(x: 7, y: 8))
      hat.addLine(to: CGPoint(x: 8.6, y: 4))
      hat.addQuadCurve(to: CGPoint(x: 10.1, y: 3), control: CGPoint(x: 9.0, y: 3))
      hat.addLine(to: CGPoint(x: 13.9, y: 3))
      hat.addQuadCurve(to: CGPoint(x: 15.4, y: 4), control: CGPoint(x: 15.0, y: 3))
      hat.addLine(to: CGPoint(x: 17, y: 8))
      hat.move(to: CGPoint(x: 8, y: 6))
      hat.addLine(to: CGPoint(x: 16, y: 6))
      hat.move(to: CGPoint(x: 1.5, y: 8))
      hat.addLine(to: CGPoint(x: 22.5, y: 8))
      hat.addQuadCurve(to: CGPoint(x: 19.5, y: 10.5), control: CGPoint(x: 21.9, y: 10.5))
      hat.addLine(to: CGPoint(x: 4.5, y: 10.5))
      hat.addQuadCurve(to: CGPoint(x: 1.5, y: 8), control: CGPoint(x: 2.0, y: 10.5))
      ctx.addPath(hat)
      ctx.strokePath()

      // Papi face + eyes + smile + necklace
      let face = CGMutablePath()
      face.move(to: CGPoint(x: 6.5, y: 11))
      face.addQuadCurve(to: CGPoint(x: 12, y: 19), control: CGPoint(x: 7, y: 19))
      face.addQuadCurve(to: CGPoint(x: 17.5, y: 11), control: CGPoint(x: 17, y: 19))
      face.move(to: CGPoint(x: 10, y: 13))
      face.addLine(to: CGPoint(x: 10, y: 13.9))
      face.move(to: CGPoint(x: 14, y: 13))
      face.addLine(to: CGPoint(x: 14, y: 13.9))
      face.move(to: CGPoint(x: 10.8, y: 16))
      face.addQuadCurve(to: CGPoint(x: 13.2, y: 16), control: CGPoint(x: 12, y: 17))
      face.move(to: CGPoint(x: 7, y: 16))
      face.addQuadCurve(to: CGPoint(x: 12, y: 21), control: CGPoint(x: 7.5, y: 20))
      face.addQuadCurve(to: CGPoint(x: 17, y: 16), control: CGPoint(x: 16.5, y: 20))
      ctx.addPath(face)
      ctx.strokePath()

      // Padlock pendant
      let lock = CGPath(
        roundedRect: CGRect(x: 10.8, y: 19.8, width: 2.4, height: 2.4),
        cornerWidth: 0.6, cornerHeight: 0.6, transform: nil)
      ctx.addPath(lock)
      ctx.fillPath()
      return true
    }
    image.isTemplate = true
    return image
  }

  private static var qrBadgeIndex = 0
  private static let qrBadges = ["🌮", "🥃", "🌶️", "PAPI"]

  static func qrImage(_ payload: String) -> NSImage? {
    guard let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
    filter.setValue(Data(payload.utf8), forKey: "inputMessage")
    filter.setValue("H", forKey: "inputCorrectionLevel")
    guard let raw = filter.outputImage else { return nil }

    let outSize: CGFloat = 520
    let quietModules: CGFloat = 1.25
    let totalModules = raw.extent.width + quietModules * 2
    let scale = outSize / totalModules
    let scaled = raw.transformed(by: CGAffineTransform(scaleX: scale, y: scale))

    // Recolor QR: deep espresso (#141210) on warm SudoLoco ivory (#FFFBF2)
    guard let colorFilter = CIFilter(name: "CIFalseColor") else { return nil }
    colorFilter.setValue(scaled, forKey: kCIInputImageKey)
    colorFilter.setValue(CIColor(red: 0.08, green: 0.07, blue: 0.06), forKey: "inputColor0")
    colorFilter.setValue(CIColor(red: 1.0, green: 0.984, blue: 0.949), forKey: "inputColor1")
    guard let colored = colorFilter.outputImage else { return nil }

    let quietPx = quietModules * scale
    let bg = CIImage(color: CIColor(red: 1.0, green: 0.984, blue: 0.949))
      .cropped(to: colored.extent.insetBy(dx: -quietPx, dy: -quietPx))
    guard let cgQR = CIContext().createCGImage(colored.composited(over: bg), from: bg.extent)
    else { return nil }

    let badge = qrBadges[qrBadgeIndex % qrBadges.count]
    qrBadgeIndex += 1

    let size = NSSize(width: 260, height: 260)
    let image = NSImage(size: size, flipped: false) { rect in
      guard let ctx = NSGraphicsContext.current?.cgContext else { return false }
      ctx.interpolationQuality = .none
      ctx.draw(cgQR, in: rect)

      // Centered SudoLoco medallion (~21% width = ~4.4% area, well within 30% H error correction)
      let side = rect.width * 0.22
      let badgeRect = NSRect(
        x: (rect.width - side) / 2, y: (rect.height - side) / 2, width: side, height: side)
      let pill = NSBezierPath(roundedRect: badgeRect, xRadius: side * 0.28, yRadius: side * 0.28)
      NSColor(calibratedRed: 1.0, green: 0.984, blue: 0.949, alpha: 1.0).setFill()
      pill.fill()
      NSColor(calibratedRed: 0.89, green: 0.66, blue: 0.23, alpha: 1.0).setStroke()
      pill.lineWidth = 2.2
      pill.stroke()

      if badge == "PAPI" {
        let icon = sombrero(armed: true)
        icon.isTemplate = false
        let inset = side * 0.16
        icon.draw(in: badgeRect.insetBy(dx: inset, dy: inset))
      } else {
        let attrs: [NSAttributedString.Key: Any] = [
          .font: NSFont.systemFont(ofSize: side * 0.62)
        ]
        let str = NSAttributedString(string: badge, attributes: attrs)
        let strSize = str.size()
        str.draw(
          at: NSPoint(
            x: badgeRect.midX - strSize.width / 2,
            y: badgeRect.midY - strSize.height / 2 - 1))
      }
      return true
    }
    return image
  }
}

struct PendingPairing {
  let payload: String
  let url: String?
  let node: String
  let image: NSImage
}

final class InlinePairingView: NSView {
  let imageView = NSImageView(frame: .zero)
  let titleLabel = NSTextField(labelWithString: "Pair this device")
  let captionLabel = NSTextField(
    wrappingLabelWithString:
      "Scan with the installed SudoLoco web app and confirm this Mac before creating a passkey. Keep this code private."
  )
  let detailLabel = NSTextField(labelWithString: "")
  let statusLabel = NSTextField(labelWithString: "")
  let copyButton = NSButton(title: "Copy Link", target: nil, action: nil)
  let rotateButton = NSButton(title: "Rotate QR", target: nil, action: nil)
  private var hasURL = false

  init(pairing: PendingPairing, target: AnyObject, copyAction: Selector, rotateAction: Selector) {
    super.init(frame: NSRect(x: 0, y: 0, width: 360, height: 376))
    imageView.frame = NSRect(x: 68, y: 112, width: 224, height: 224)
    imageView.imageScaling = .scaleProportionallyUpOrDown
    imageView.imageFrameStyle = .none
    titleLabel.frame = NSRect(x: 18, y: 346, width: 324, height: 18)
    titleLabel.font = NSFont.systemFont(ofSize: 13, weight: .semibold)
    titleLabel.alignment = .center
    captionLabel.frame = NSRect(x: 18, y: 72, width: 324, height: 34)
    captionLabel.font = NSFont.systemFont(ofSize: 11)
    captionLabel.textColor = .secondaryLabelColor
    captionLabel.alignment = .center
    captionLabel.isSelectable = false
    detailLabel.frame = NSRect(x: 18, y: 52, width: 324, height: 16)
    detailLabel.font = NSFont.systemFont(ofSize: 11)
    detailLabel.textColor = .secondaryLabelColor
    detailLabel.alignment = .center
    statusLabel.frame = NSRect(x: 18, y: 38, width: 324, height: 12)
    statusLabel.font = NSFont.systemFont(ofSize: 10)
    statusLabel.textColor = .systemRed
    statusLabel.alignment = .center
    copyButton.frame = NSRect(x: 32, y: 8, width: 140, height: 26)
    copyButton.bezelStyle = .rounded
    copyButton.target = target
    copyButton.action = copyAction
    rotateButton.frame = NSRect(x: 188, y: 8, width: 140, height: 26)
    rotateButton.bezelStyle = .rounded
    rotateButton.target = target
    rotateButton.action = rotateAction
    let views: [NSView] = [
      imageView, titleLabel, captionLabel, detailLabel, statusLabel, copyButton, rotateButton,
    ]
    for view in views { addSubview(view) }
    update(with: pairing)
  }

  required init?(coder: NSCoder) {
    fatalError("init(coder:) has not been implemented")
  }

  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

  func update(with pairing: PendingPairing) {
    hasURL = pairing.url != nil
    imageView.image = pairing.image
    detailLabel.stringValue = "Confirm \(pairing.node.prefix(12))… before creating a passkey"
    copyButton.title = hasURL ? "Copy Link" : "Copy Pairing Data"
    statusLabel.stringValue = ""
  }

  func setStatus(_ text: String) { statusLabel.stringValue = text }

  func flashCopied() {
    copyButton.title = "Copied"
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
      guard let self else { return }
      self.copyButton.title = self.hasURL ? "Copy Link" : "Copy Pairing Data"
    }
  }
}

final class Menu: NSObject, NSApplicationDelegate, NSMenuDelegate, NSWindowDelegate, NSPopoverDelegate {
  var item: NSStatusItem?
  let menu = NSMenu()
  var signals = [DispatchSourceSignal]()
  var counter = 0
  var pendingPairing: PendingPairing?
  var autoHidePairing = false
  var pairingBaseline = 0
  var inlinePairingView: InlinePairingView?
  var onboardingWindow: NSPanel?
  var onboardingShown = false
  let popover = NSPopover()
  let popoverVC = PopoverViewController()
  var popoverQRError = ""
  var popoverCopiedFlash = false
  var popoverBiometricStatus = ""
  var handoffActivity: NSUserActivity?

  static func detectBiometrics() -> (available: Bool, label: String) {
    let ctx = LAContext()
    var err: NSError?
    guard ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &err) else {
      return (false, "")
    }
    switch ctx.biometryType {
    case .touchID: return (true, "Touch ID")
    case .faceID: return (true, "Face ID")
    case .opticID: return (true, "Optic ID")
    default: return (true, "Biometrics")
    }
  }
  func applicationDidFinishLaunching(_ note: Notification) {
    for sig in [SIGINT, SIGTERM] {
      signal(sig, SIG_IGN)
      let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
      source.setEventHandler { NSApp.terminate(nil) }
      source.resume()
      signals.append(source)
    }
    if !headless {
      item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
      menu.delegate = self
      if isTestMenu {
        item?.menu = menu
      } else {
        setupPopover()
        item?.button?.target = self
        item?.button?.action = #selector(togglePopover(_:))
      }
      item?.button?.toolTip = "SudoLoco"
      updateStatusIcon()
    }
    if !systemMode && Settings.load() == nil {
      if headless { exit(64) }
      configure()
    }
    tick()
    if !headless && !isTestMenu {
      DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
        guard let self else { return }
        if !host.running { host.refresh() }
        self.maybeShowOnboarding()
      }
    }
    if isTestMenu && overrideDir != nil {
      DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
        self.menuNeedsUpdate(self.menu)
        let titles = self.menu.items.map { $0.title }
        let valid =
          self.item?.button?.image != nil && titles.contains("Forward Notifications")
          && (titles.contains("Pair Phone via QR…") || titles.contains("Replace Pending QR…")) && titles.contains("Start at Login")
          && titles.contains("Active Window")
        host.stop()
        exit(valid ? 0 : 1)
      }
    }
    Timer.scheduledTimer(withTimeInterval: 0.9, repeats: true) { [weak self] _ in self?.tick() }
  }
  func applicationWillTerminate(_ note: Notification) { host.stop() }
  func windowWillClose(_ notification: Notification) {
    if let window = notification.object as? NSWindow, window === onboardingWindow {
      onboardingWindow = nil
    }
  }
  func updateStatusIcon() {
    let running = host.running
    let armed = running && host.status["disarmed"] as? Bool == false
    item?.button?.image = Icons.status(running: running, armed: armed)
    item?.button?.toolTip =
      !running
      ? "SudoLoco — unavailable"
      : (armed ? "SudoLoco — remote sudo armed" : "SudoLoco — remote sudo disarmed")
  }
  func pairedPeers() -> [JSON] { host.status["paired_peers"] as? [JSON] ?? [] }
  func prunePairingState() {
    let peers = pairedPeers()
    if autoHidePairing && peers.count > pairingBaseline {
      pendingPairing = nil
      autoHidePairing = false
      inlinePairingView = nil
    }
    if !peers.isEmpty { closeOnboarding() }
  }
  func tick() {
    if counter % 6 == 0 {
      do { try host.start() } catch { host.status = [:] }
    }
    updateStatusIcon()
    if host.running {
      prunePairingState()
      maybeShowOnboarding()
    }
    syncPopoverModel()
    counter += 1
    banners.poll(enabled: host.forwarding && host.running, send: host.send)
  }
  func setupPopover() {
    popover.behavior = .transient
    popover.animates = true
    popover.delegate = self
    popover.contentViewController = popoverVC

    popoverVC.callbacks = PopoverCallbacks(
      onToggleArmed: { [weak self] armed in
        guard let self else { return }
        do {
          host.status = try host.request(["toggle", "--armed", armed ? "true" : "false"])
        } catch {
          alert("Settings unchanged", "Check the service and administrator authorization.")
        }
        self.updateStatusIcon()
        self.syncPopoverModel()
      },
      onToggleForward: { [weak self] enabled in
        guard let self else { return }
        do {
          host.status = try host.request(["toggle", "--forward", enabled ? "true" : "false"])
          if enabled && host.forwarding && !AXIsProcessTrusted() { self.access() }
        } catch {
          alert("Settings unchanged", "Check the service and administrator authorization.")
        }
        self.syncPopoverModel()
      },
      onSetScreenshots: { [weak self] mode in
        guard let self else { return }
        if mode != "off" && !CGPreflightScreenCaptureAccess() {
          self.screen()
          self.syncPopoverModel()
          return
        }
        do {
          host.status = try host.request(["toggle", "--screenshots", mode])
        } catch {
          alert("Settings unchanged", "Check the service and administrator authorization.")
        }
        self.syncPopoverModel()
      },
      onToggleShell: { [weak self] _ in
        self?.shell()
        self?.syncPopoverModel()
      },
      onToggleLogin: { [weak self] in
        self?.login()
        self?.syncPopoverModel()
      },
      onEnsureQR: { [weak self] rotate in
        guard let self else { return }
        if !rotate && self.pendingPairing != nil {
          self.syncPopoverModel()
          return
        }
        do {
          let pairing = try self.makePendingPairing()
          self.pendingPairing = pairing
          self.autoHidePairing = true
          self.pairingBaseline = self.pairedPeers().count
          self.popoverQRError = ""
          self.syncPopoverModel()
        } catch {
          self.popoverQRError = "Pairing unavailable. Check host and retry."
          self.syncPopoverModel()
        }
      },
      onCopyQR: { [weak self] in
        guard let self else { return }
        self.copyPairing(nil)
        self.popoverCopiedFlash = true
        self.syncPopoverModel()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
          self?.popoverCopiedFlash = false
          self?.syncPopoverModel()
        }
      },
      onShareQR: { [weak self] anchor in
        guard let self, let pairing = self.pendingPairing else { return }
        let shareItem: Any =
          (pairing.url.flatMap { URL(string: $0) }) ?? URL(string: pairing.payload) ?? pairing.payload
        let picker = NSSharingServicePicker(items: [shareItem])
        picker.show(relativeTo: anchor.bounds, of: anchor, preferredEdge: .minY)
      },
      onCopyNode: { [weak self] in self?.copyNode() },
      onRequestAccess: { [weak self] in self?.access() },
      onRequestScreen: { [weak self] in self?.screen() },
      onConfigure: { [weak self] in
        self?.popover.performClose(nil)
        self?.configure()
        self?.syncPopoverModel()
      },
      onAuthenticateBiometric: { [weak self] in
        guard let self else { return }
        let ctx = LAContext()
        ctx.evaluatePolicy(
          .deviceOwnerAuthentication,
          localizedReason: "Authenticate SudoLoco host changes"
        ) { success, _ in
          DispatchQueue.main.async {
            self.popoverBiometricStatus =
              success ? "Verified locally just now." : "Authentication canceled."
            self.syncPopoverModel()
            DispatchQueue.main.asyncAfter(deadline: .now() + 3.0) { [weak self] in
              self?.popoverBiometricStatus = ""
              self?.syncPopoverModel()
            }
          }
        }
      },
      onRefresh: { [weak self] in self?.refresh() },
      onQuit: { NSApp.terminate(nil) }
    )
  }
  func syncPopoverModel(autoShowQR: Bool = false) {
    let s = host.status
    let peers: [(name: String, passkey: Bool)] = pairedPeers().map { peer in
      (
        name: String((peer["device_name"] as? String ?? "Device").prefix(38)),
        passkey: peer["webauthn_enrolled"] as? Bool == true
      )
    }
    let bio = Self.detectBiometrics()
    let state = PopoverState(
      running: host.running,
      armed: host.running && s["disarmed"] as? Bool == false,
      forwarding: host.forwarding,
      screenshotMode: host.rules["screenshot_mode"] as? String ?? "off",
      allowShell: UserDefaults.standard.bool(forKey: "allowShell"),
      loginEnabled: SMAppService.mainApp.status == .enabled,
      needsSetup: !systemMode && Settings.load() == nil,
      axTrusted: AXIsProcessTrusted(),
      screenTrusted: CGPreflightScreenCaptureAccess(),
      hostname: s["hostname"] as? String ?? "Mac",
      nodeID: s["iroh_node_id"] as? String ?? "",
      workerURL: s["worker_url"] as? String ?? "",
      peers: peers,
      qrImage: pendingPairing?.image,
      qrNodePrefix: pendingPairing.map { String($0.node.prefix(12)) } ?? "",
      qrError: popoverQRError,
      copiedFlash: popoverCopiedFlash,
      biometricAvailable: bio.available,
      biometricLabel: bio.available ? bio.label : "Touch ID",
      biometricStatus: popoverBiometricStatus
    )
    popoverVC.update(state, autoShowQR: autoShowQR)
  }
  @objc func togglePopover(_ sender: Any?) {
    closeOnboarding()
    guard let button = item?.button else { return }
    if popover.isShown {
      popover.performClose(sender)
    } else {
      host.refresh()
      prunePairingState()
      updateStatusIcon()
      if pairedPeers().isEmpty && pendingPairing == nil && host.running {
        popoverVC.callbacks.onEnsureQR?(false)
      }
      syncPopoverModel(autoShowQR: true)
      startHandoffForPWA()
      popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
      NSApp.activate(ignoringOtherApps: true)
    }
  }
  func popoverDidClose(_ notification: Notification) {
    handoffActivity?.invalidate()
    handoffActivity = nil
  }
  private func startHandoffForPWA() {
    handoffActivity?.invalidate()
    handoffActivity = nil
    let raw =
      (host.status["worker_url"] as? String)
      ?? (host.status["webauthn_rp_id"] as? String).map { "https://\($0)" }
    guard let raw, let url = URL(string: raw), url.scheme == "https" else { return }
    let activity = NSUserActivity(activityType: NSUserActivityTypeBrowsingWeb)
    activity.title = "Open SudoLoco Web App"
    activity.webpageURL = url
    activity.isEligibleForHandoff = true
    activity.becomeCurrent()
    handoffActivity = activity
  }
  @objc func configure() {
    let a = NSAlert()
    a.messageText = "Connect your PWA"
    a.informativeText =
      "Enter the exact HTTPS hostname of your installed SudoLoco web app. Direct mode works while the PWA is connected."
    let box = NSStackView()
    box.orientation = .vertical
    box.alignment = .leading
    let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 330, height: 26))
    field.placeholderString = "phone.example.com"
    field.widthAnchor.constraint(equalToConstant: 330).isActive = true
    let worker = NSButton(
      checkboxWithTitle: "Use the SudoLoco Worker at this host for push", target: nil, action: nil)
    box.addArrangedSubview(field)
    box.addArrangedSubview(worker)
    box.frame = NSRect(x: 0, y: 0, width: 340, height: 60)
    a.accessoryView = box
    a.addButton(withTitle: "Start Host")
    a.addButton(withTitle: "Cancel")
    NSApp.activate(ignoringOtherApps: true)
    guard a.runModal() == .alertFirstButtonReturn else { return }
    do {
      try Settings.create(
        field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
        worker: worker.state == .on)
      try host.start()
    } catch {
      alert(
        "Couldn’t start the host",
        "Use a hostname without a scheme, path or port. Existing settings are preserved.")
    }
  }
  @discardableResult
  func row(
    _ title: String, _ action: Selector? = nil, _ checked: Bool = false, _ value: String? = nil
  ) -> NSMenuItem {
    let entry = menu.addItem(withTitle: title, action: action, keyEquivalent: "")
    entry.target = self
    entry.state = checked ? .on : .off
    entry.representedObject = value
    return entry
  }
  func menuWillOpen(_ menu: NSMenu) { closeOnboarding() }
  func menuDidClose(_ menu: NSMenu) { inlinePairingView = nil }
  func menuNeedsUpdate(_ menu: NSMenu) {
    host.refresh()
    prunePairingState()
    inlinePairingView = nil
    menu.removeAllItems()
    let s = host.status
    row(host.running ? "SudoLoco  •  Running" : "SudoLoco  •  Unavailable")
    if !systemMode && Settings.load() == nil { row("Set Up PWA…", #selector(configure)) }
    if host.running {
      let node = s["iroh_node_id"] as? String ?? ""
      row("\(s["hostname"] as? String ?? "Mac")  ·  \(node.prefix(12))…", #selector(copyNode))
      row(s["worker_url"] as? String ?? "Direct P2P")
      row("PWA  ·  " + (s["webauthn_rp_id"] as? String ?? ""))
      menu.addItem(.separator())
      let peers = pairedPeers()
      row("Devices  ·  \(peers.count)")
      for peer in peers {
        row(
          String((peer["device_name"] as? String ?? "Device").prefix(38))
            + (peer["webauthn_enrolled"] as? Bool == true ? "  ·  Passkey" : "  ·  No passkey"))
      }
      let pairingActive = s["active_pairing"] as? Bool == true || pendingPairing != nil
      let pairItem = row(
        pairingActive ? "Replace Pending QR…" : "Pair Phone via QR…",
        #selector(pair))
      pairItem.image = Icons.playingCards()
      pairItem.toolTip = "Show a single-use pairing QR code"
      if let pairing = pendingPairing {
        menu.addItem(.separator())
        let view = InlinePairingView(
          pairing: pairing, target: self, copyAction: #selector(copyPairing(_:)),
          rotateAction: #selector(rotateQR(_:)))
        let qrItem = NSMenuItem(title: "Pairing QR", action: nil, keyEquivalent: "")
        qrItem.view = view
        inlinePairingView = view
        menu.addItem(qrItem)
      }
      menu.addItem(.separator())
      if systemMode {
        row("Remote sudo", #selector(toggle), s["disarmed"] as? Bool == false, "armed")
      } else {
        row("Remote sudo  ·  System install required")
      }
      row("Allow Quick Shell", #selector(shell), UserDefaults.standard.bool(forKey: "allowShell"))
      row("Forward Notifications", #selector(toggle), host.forwarding, "forward")
      if !AXIsProcessTrusted() { row("Allow Accessibility for Banners…", #selector(access)) }
      menu.addItem(.separator())
      row("Screenshots & Live Peek")
      for (label, key, value) in [
        ("Off", "off", "off"), ("Active Window", "window", "active_window"),
        ("Full Display", "display", "full_display"),
      ] {
        row(label, #selector(toggle), host.rules["screenshot_mode"] as? String == value, key)
      }
      if !CGPreflightScreenCaptureAccess() { row("Allow Screen Recording…", #selector(screen)) }
    }
    menu.addItem(.separator())
    row("Start at Login", #selector(login), SMAppService.mainApp.status == .enabled)
    row("Refresh", #selector(refresh))
    row(systemMode ? "Quit Desktop Agent" : "Quit SudoLoco", #selector(quit))
  }
  @objc func shell() {
    let enabled = UserDefaults.standard.bool(forKey: "allowShell")
    if !enabled {
      let confirmation = NSAlert()
      confirmation.messageText = "Allow shell commands from paired devices?"
      confirmation.informativeText =
        "Devices with terminal access can run commands as your Mac user. Changing this setting restarts the desktop agent."
      confirmation.addButton(withTitle: "Cancel")
      confirmation.addButton(withTitle: "Allow")
      guard confirmation.runModal() == .alertSecondButtonReturn else { return }
    }
    UserDefaults.standard.set(!enabled, forKey: "allowShell")
    host.agent?.terminate()
    host.agent?.waitUntilExit()
    refresh()
  }
  @objc func access() {
    _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
    NSWorkspace.shared.open(
      URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!)
  }
  @objc func screen() {
    _ = CGRequestScreenCaptureAccess()
    NSWorkspace.shared.open(
      URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")!)
  }
  @objc func refresh() {
    counter = 0
    tick()
  }
  @objc func quit() { NSApp.terminate(nil) }
  @objc func login() {
    do {
      if SMAppService.mainApp.status == .enabled {
        try SMAppService.mainApp.unregister()
      } else {
        try SMAppService.mainApp.register()
      }
      if SMAppService.mainApp.status == .requiresApproval {
        SMAppService.openSystemSettingsLoginItems()
      }
    } catch {
      alert(
        "Couldn’t change login settings", "Move SudoLoco to Applications and review Login Items.")
    }
  }
  @objc func copyNode() {
    if let node = host.status["iroh_node_id"] as? String {
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(node, forType: .string)
    }
  }
  @objc func toggle(_ sender: NSMenuItem) {
    guard let key = sender.representedObject as? String else { return }
    let flag = key == "armed" || key == "forward"
    do {
      host.status = try host.request([
        "toggle", flag ? "--" + key : "--screenshots", flag ? String(sender.state != .on) : key,
      ])
      if key == "forward" && host.forwarding && !AXIsProcessTrusted() { access() }
    } catch { alert("Settings unchanged", "Check the service and administrator authorization.") }
  }
  func makePendingPairing() throws -> PendingPairing {
    let data = try host.request(["qr", "--json"])
    guard let payload = data["qr_payload"] as? String,
      let node = data["iroh_node_id"] as? String,
      let image = Icons.qrImage(payload)
    else { throw Failure.invalid }
    return PendingPairing(
      payload: payload, url: data["pairing_url"] as? String, node: node, image: image)
  }
  @objc func pair() {
    do {
      let pairing = try makePendingPairing()
      pendingPairing = pairing
      autoHidePairing = true
      pairingBaseline = pairedPeers().count
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) { [weak self] in
        self?.item?.button?.performClick(nil)
      }
    } catch { alert("Pairing unavailable", "Check the host and try again.") }
  }
  @objc func copyPairing(_ sender: Any?) {
    guard let pairing = pendingPairing else { return }
    let board = NSPasteboard.general
    board.prepareForNewContents(with: .currentHostOnly)
    board.setString(pairing.payload, forType: .string)
    let n = board.changeCount
    DispatchQueue.main.asyncAfter(deadline: .now() + 60) {
      if board.changeCount == n { board.clearContents() }
    }
    inlinePairingView?.flashCopied()
  }
  @objc func rotateQR(_ sender: Any?) {
    do {
      let pairing = try makePendingPairing()
      pendingPairing = pairing
      inlinePairingView?.update(with: pairing)
    } catch {
      inlinePairingView?.setStatus("Pairing unavailable. Check the host and try again.")
    }
  }
  func maybeShowOnboarding() {
    guard !headless, !isTestMenu, !onboardingShown else { return }
    guard host.running else { return }
    onboardingShown = true
    guard pairedPeers().isEmpty else { return }
    showOnboarding()
  }
  func showOnboarding() {
    guard onboardingWindow == nil else { return }
    let panel = NSPanel(
      contentRect: NSRect(x: 0, y: 0, width: 390, height: 180),
      styleMask: [.titled, .closable], backing: .buffered, defer: false)
    panel.title = "Welcome to SudoLoco"
    panel.isReleasedWhenClosed = false
    panel.isFloatingPanel = true
    panel.level = .floating
    panel.hidesOnDeactivate = false
    panel.isMovableByWindowBackground = true
    panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
    panel.delegate = self
    let content = NSView(frame: NSRect(x: 0, y: 0, width: 390, height: 180))
    let icon = NSImageView(frame: NSRect(x: 20, y: 110, width: 40, height: 40))
    icon.image = NSImage(
      systemSymbolName: "arrow.up.right.circle.fill", accessibilityDescription: "Menu bar")
    icon.contentTintColor = .controlAccentColor
    icon.imageScaling = .scaleProportionallyUpOrDown
    let title = NSTextField(labelWithString: "Pair your phone")
    title.frame = NSRect(x: 72, y: 144, width: 298, height: 20)
    title.font = NSFont.systemFont(ofSize: 15, weight: .semibold)
    let body = NSTextField(
      wrappingLabelWithString:
        "Click the SudoLoco icon in the top menu bar to open the quick menu, then choose Pair Phone via QR. Scan the code with your installed SudoLoco web app and confirm this Mac before creating a passkey."
    )
    body.frame = NSRect(x: 72, y: 68, width: 298, height: 70)
    body.font = NSFont.systemFont(ofSize: 12)
    body.textColor = .secondaryLabelColor
    body.isSelectable = false
    let openButton = NSButton(
      title: "Open Quick Menu", target: self, action: #selector(openQuickMenuFromOnboarding))
    openButton.frame = NSRect(x: 248, y: 18, width: 122, height: 30)
    openButton.bezelStyle = .rounded
    let closeButton = NSButton(
      title: "Got It", target: self, action: #selector(dismissOnboarding))
    closeButton.frame = NSRect(x: 158, y: 18, width: 80, height: 30)
    closeButton.bezelStyle = .rounded
    let views: [NSView] = [icon, title, body, openButton, closeButton]
    for view in views { content.addSubview(view) }
    panel.contentView = content
    panel.center()
    onboardingWindow = panel
    NSApp.activate(ignoringOtherApps: true)
    panel.makeKeyAndOrderFront(nil)
  }
  func closeOnboarding() {
    guard let panel = onboardingWindow else { return }
    onboardingWindow = nil
    panel.close()
  }
  @objc func openQuickMenuFromOnboarding() {
    closeOnboarding()
    DispatchQueue.main.async { [weak self] in
      self?.item?.button?.performClick(nil)
    }
  }
  @objc func dismissOnboarding() { closeOnboarding() }
}

umask(0o077)
signal(SIGPIPE, SIG_IGN)
if args.count == 3 && args[1] == "--input" {
  Task {
    try? await applyInput(args[2])
    exit(0)
  }
  dispatchMain()
}
if args.count > 1 && ["--window", "--capture"].contains(args[1]) {
  Task {
    do {
      try await Focus.execute(args)
      exit(0)
    } catch { exit(1) }
  }
  dispatchMain()
}
if args.contains("--self-test") {
  precondition(Settings.valid("phone.example.org") && !Settings.valid("https://bad.org/path"))
  precondition(Banner(["Mail", "Test", "Body"])?.body == "Body" && Banner([""]) == nil)
  precondition(Banners.classify(["AXNotificationCenterAlert"]))
  precondition(!Banners.classify(["AXHostingView", "widget", "banner"]))
  precondition(!Banners.classify(["AXUnknown"]))
  print("Settings and banner checks passed")
  exit(0)
}
do {
  try host.prepare()
  if args.count >= 3 && args[1] == "--configure" {
    try Settings.create(args[2], worker: args.contains("--worker"))
    exit(0)
  }
  if args.count > 1 && ["status", "qr", "toggle"].contains(args[1]) {
    guard args[1] == "status" || files.fileExists(atPath: root + "/agent.sock") else {
      throw Failure.unavailable
    }
    guard args[1] != "toggle" || systemMode || !args.contains("--armed") else { exit(64) }
    let json = try host.request(Array(args.dropFirst()) + (args[1] == "toggle" ? [] : ["--json"]))
    FileHandle.standardOutput.write(
      try JSONSerialization.data(withJSONObject: json, options: .prettyPrinted))
    exit(0)
  }
} catch {
  FileHandle.standardError.write(
    Data(
      "SudoLoco could not open the profile or apply the command. Check the PWA hostname and service.\n"
        .utf8))
  exit(1)
}
if headless {
  guard systemMode || Settings.load() != nil else { exit(64) }
  var signals = [DispatchSourceSignal]()
  for sig in [SIGINT, SIGTERM] {
    signal(sig, SIG_IGN)
    let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
    source.setEventHandler {
      host.stop()
      exit(0)
    }
    source.resume()
    signals.append(source)
  }
  var ticks = 0
  let timer = DispatchSource.makeTimerSource(queue: .main)
  timer.schedule(deadline: .now(), repeating: .milliseconds(900))
  timer.setEventHandler {
    if ticks % 6 == 0 { do { try host.start() } catch { host.status = [:] } }
    ticks += 1
    banners.poll(enabled: host.running && host.forwarding, send: host.send)
  }
  timer.resume()
  withExtendedLifetime((signals, timer)) { dispatchMain() }
}
let delegate = Menu()
let app = NSApplication.shared
app.setActivationPolicy(headless ? .prohibited : .accessory)
app.delegate = delegate
app.run()
