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
  private static let qrBadges = ["PAPI", "🌮", "🥃", "🌶️"]

  /// Draws the canonical Papi Sombrero + gold Cuban chain & padlock for the dark QR medallion.
  private static func drawMedallionPapi(in rect: NSRect, ctx: CGContext) {
    ctx.saveGState()
    let scale = min(rect.width, rect.height) / 24.0
    ctx.translateBy(
      x: rect.minX + (rect.width - 24 * scale) / 2,
      y: rect.minY + (rect.height - 24 * scale) / 2)
    ctx.scaleBy(x: scale, y: scale)
    // Flip Y so SVG coordinates (top-down) map cleanly into AppKit flipped=false context
    ctx.translateBy(x: 0, y: 24)
    ctx.scaleBy(x: 1, y: -1)

    let ivory = NSColor(calibratedRed: 0.96, green: 0.933, blue: 0.847, alpha: 1.0).cgColor
    let gold = NSColor(calibratedRed: 0.875, green: 0.690, blue: 0.259, alpha: 1.0).cgColor
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)

    // Sombrero crown + upturned brim (ivory)
    ctx.setStrokeColor(ivory)
    ctx.setFillColor(ivory)
    ctx.setLineWidth(1.55)
    ctx.beginPath()
    ctx.move(to: CGPoint(x: 7.4, y: 8.9))
    ctx.addCurve(
      to: CGPoint(x: 12.0, y: 4.1),
      control1: CGPoint(x: 7.9, y: 5.2), control2: CGPoint(x: 10.2, y: 4.1))
    ctx.addCurve(
      to: CGPoint(x: 16.6, y: 8.9),
      control1: CGPoint(x: 13.8, y: 4.1), control2: CGPoint(x: 16.1, y: 5.2))
    ctx.strokePath()

    ctx.beginPath()
    ctx.move(to: CGPoint(x: 3.4, y: 9.0))
    ctx.addCurve(
      to: CGPoint(x: 12.0, y: 11.6),
      control1: CGPoint(x: 3.2, y: 10.9), control2: CGPoint(x: 7.4, y: 11.6))
    ctx.addCurve(
      to: CGPoint(x: 20.6, y: 9.0),
      control1: CGPoint(x: 16.6, y: 11.6), control2: CGPoint(x: 20.8, y: 10.9))
    ctx.addCurve(
      to: CGPoint(x: 12.0, y: 9.9),
      control1: CGPoint(x: 18.4, y: 9.7), control2: CGPoint(x: 15.4, y: 9.9))
    ctx.addCurve(
      to: CGPoint(x: 3.4, y: 9.0),
      control1: CGPoint(x: 8.6, y: 9.9), control2: CGPoint(x: 5.6, y: 9.7))
    ctx.closePath()
    ctx.strokePath()

    // Head outline (ivory)
    ctx.setLineWidth(1.45)
    ctx.beginPath()
    ctx.move(to: CGPoint(x: 7.9, y: 11.6))
    ctx.addLine(to: CGPoint(x: 7.9, y: 15.2))
    ctx.addCurve(
      to: CGPoint(x: 12.0, y: 19.0),
      control1: CGPoint(x: 7.9, y: 17.5), control2: CGPoint(x: 9.7, y: 19.0))
    ctx.addCurve(
      to: CGPoint(x: 16.1, y: 15.2),
      control1: CGPoint(x: 14.3, y: 19.0), control2: CGPoint(x: 16.1, y: 17.5))
    ctx.addLine(to: CGPoint(x: 16.1, y: 11.6))
    ctx.strokePath()

    // Eyes + mouth (ivory)
    ctx.fillEllipse(in: CGRect(x: 9.25, y: 13.15, width: 1.7, height: 1.7))
    ctx.fillEllipse(in: CGRect(x: 13.05, y: 13.15, width: 1.7, height: 1.7))
    ctx.setLineWidth(1.3)
    ctx.beginPath()
    ctx.move(to: CGPoint(x: 10.6, y: 16.7))
    ctx.addLine(to: CGPoint(x: 13.4, y: 16.7))
    ctx.strokePath()

    // Gold Cuban-link chain + padlock pendant
    ctx.setStrokeColor(gold)
    ctx.setFillColor(gold)
    ctx.setLineWidth(1.35)
    ctx.beginPath()
    ctx.move(to: CGPoint(x: 7.8, y: 18.1))
    ctx.addQuadCurve(to: CGPoint(x: 16.2, y: 18.1), control: CGPoint(x: 12.0, y: 21.8))
    ctx.strokePath()
    let lock = CGPath(
      roundedRect: CGRect(x: 10.6, y: 19.9, width: 2.8, height: 2.8),
      cornerWidth: 0.7, cornerHeight: 0.7, transform: nil)
    ctx.addPath(lock)
    ctx.fillPath()
    ctx.restoreGState()
  }

  static func qrImage(_ payload: String) -> NSImage? {
    guard let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
    filter.setValue(Data(payload.utf8), forKey: "inputMessage")
    // "M" (15% recovery) keeps the QR grid smaller & blocks noticeably larger while
    // still giving >5x safety margin over the ~2.8% circular center medallion.
    filter.setValue("M", forKey: "inputCorrectionLevel")
    guard let raw = filter.outputImage else { return nil }

    let rawN = Int(raw.extent.width)
    guard rawN > 16 else { return nil }
    guard let cgRaw = CIContext().createCGImage(raw, from: raw.extent) else { return nil }

    // Extract 1-bit module grid. CIQRCodeGenerator includes a 1-module white quiet zone
    // on all 4 sides, so strip that 1-module border to get the exact m x m QR matrix.
    var rawBitmap = [UInt8](repeating: 255, count: rawN * rawN)
    guard let grayCtx = CGContext(
      data: &rawBitmap, width: rawN, height: rawN, bitsPerComponent: 8, bytesPerRow: rawN,
      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
    else { return nil }
    grayCtx.draw(cgRaw, in: CGRect(x: 0, y: 0, width: rawN, height: rawN))

    let n = rawN - 2
    func isDark(_ col: Int, _ row: Int) -> Bool {
      guard col >= 0, col < n, row >= 0, row < n else { return false }
      return rawBitmap[(row + 1) * rawN + (col + 1)] < 128
    }
    func inFinder(_ col: Int, _ row: Int) -> Bool {
      (col < 7 && row < 7) || (col >= n - 7 && row < 7) || (col < 7 && row >= n - 7)
    }

    let badge = qrBadges[qrBadgeIndex % qrBadges.count]
    qrBadgeIndex += 1

    let size = NSSize(width: 262, height: 262)
    let image = NSImage(size: size, flipped: false) { rect in
      guard let ctx = NSGraphicsContext.current?.cgContext else { return false }

      let obsidian = NSColor(calibratedRed: 0.055, green: 0.051, blue: 0.047, alpha: 1.0)
      let ivory = NSColor(calibratedRed: 1.0, green: 0.984, blue: 0.949, alpha: 1.0)
      let finderDarkGold = NSColor(calibratedRed: 0.42, green: 0.27, blue: 0.03, alpha: 1.0)
      let medalGold = NSColor(calibratedRed: 0.875, green: 0.690, blue: 0.259, alpha: 1.0)

      // High-contrast warm SudoLoco ivory background (scans instantaneously on iOS Safari jsQR)
      ivory.setFill()
      NSBezierPath(roundedRect: rect, xRadius: 10, yRadius: 10).fill()

      let quiet: CGFloat = 2.0
      let cell = rect.width / (CGFloat(n) + quiet * 2)
      let origin = quiet * cell

      // Center medallion exclusion radius (in module coordinates)
      let center = CGFloat(n) / 2.0
      let clearRadius = CGFloat(n) * 0.095

      func activeData(_ col: Int, _ row: Int) -> Bool {
        if inFinder(col, row) || !isDark(col, row) { return false }
        let dx = (CGFloat(col) + 0.5) - center
        let dy = (CGFloat(row) + 0.5) - center
        return hypot(dx, dy) >= clearRadius
      }

      // Draw chunky connected obsidian blocks: merge edges into adjacent neighbors
      // and round only exposed outer corners (no polka-dot gaps).
      obsidian.setFill()
      let rad = cell * 0.32
      let half = cell * 0.5
      let eps: CGFloat = 0.2
      for row in 0..<n {
        for col in 0..<n {
          if !activeData(col, row) { continue }
          let x = origin + CGFloat(col) * cell
          let y = rect.height - origin - CGFloat(row + 1) * cell
          let mRect = CGRect(x: x - eps, y: y - eps, width: cell + eps * 2, height: cell + eps * 2)
          ctx.addPath(CGPath(roundedRect: mRect, cornerWidth: rad, cornerHeight: rad, transform: nil))

          // Fill half-bridges toward any active neighbor so connected modules form solid chunky bars
          if activeData(col + 1, row) {
            ctx.addRect(CGRect(x: x + half, y: y - eps, width: half + eps, height: cell + eps * 2))
          }
          if activeData(col - 1, row) {
            ctx.addRect(CGRect(x: x - eps, y: y - eps, width: half + eps, height: cell + eps * 2))
          }
          if activeData(col, row - 1) { // top neighbor (higher y in AppKit)
            ctx.addRect(CGRect(x: x - eps, y: y + half, width: cell + eps * 2, height: half + eps))
          }
          if activeData(col, row + 1) { // bottom neighbor (lower y in AppKit)
            ctx.addRect(CGRect(x: x - eps, y: y - eps, width: cell + eps * 2, height: half + eps))
          }
        }
      }
      ctx.fillPath()

      // Draw 3 chunky SudoLoco rounded finder eyes aligned 1:1 with the stripped n x n grid
      let finders = [(0, 0), (n - 7, 0), (0, n - 7)]
      for (fc, fr) in finders {
        let fx = origin + CGFloat(fc) * cell
        let fy = rect.height - origin - CGFloat(fr + 7) * cell
        let outerRect = CGRect(x: fx, y: fy, width: 7 * cell, height: 7 * cell)
        let ringRect = outerRect.insetBy(dx: cell * 0.5, dy: cell * 0.5)
        let ringPath = CGPath(
          roundedRect: ringRect, cornerWidth: cell * 1.4, cornerHeight: cell * 1.4, transform: nil)
        ctx.setStrokeColor(obsidian.cgColor)
        ctx.setLineWidth(cell * 1.0)
        ctx.addPath(ringPath)
        ctx.strokePath()

        let innerRect = CGRect(x: fx + 2 * cell, y: fy + 2 * cell, width: 3 * cell, height: 3 * cell)
        let innerPath = CGPath(
          roundedRect: innerRect, cornerWidth: cell * 0.65, cornerHeight: cell * 0.65, transform: nil)
        ctx.setFillColor(finderDarkGold.cgColor)
        ctx.addPath(innerPath)
        ctx.fillPath()
      }

      // Centered dark circular medallion (~19% diameter = ~2.8% area) with gold border
      let diameter = rect.width * 0.19
      let badgeRect = NSRect(
        x: (rect.width - diameter) / 2, y: (rect.height - diameter) / 2,
        width: diameter, height: diameter)
      let circle = NSBezierPath(ovalIn: badgeRect)
      obsidian.setFill()
      circle.fill()
      medalGold.setStroke()
      circle.lineWidth = 2.2
      circle.stroke()

      if badge == "PAPI" {
        drawMedallionPapi(in: badgeRect.insetBy(dx: diameter * 0.14, dy: diameter * 0.14), ctx: ctx)
      } else {
        let attrs: [NSAttributedString.Key: Any] = [
          .font: NSFont.systemFont(ofSize: diameter * 0.56)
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

final class Menu: NSObject, NSApplicationDelegate, NSMenuDelegate, NSPopoverDelegate {
  var item: NSStatusItem?
  let menu = NSMenu()
  var signals = [DispatchSourceSignal]()
  var counter = 0
  var pendingPairing: PendingPairing?
  var autoHidePairing = false
  var pairingBaseline = 0
  var inlinePairingView: InlinePairingView?
  let popover = NSPopover()
  let popoverVC = PopoverViewController()
  var popoverQRError = ""
  var popoverCopiedFlash = false
  var popoverBiometricStatus = ""
  var popoverSetupError = ""
  var remoteSudoCopiedFlash = false
  var testAlertStatus = ""
  var testSudoStatus = ""
  var handoffActivity: NSUserActivity?
  var outsideClickMonitor: Any?
  var localKeyMonitor: Any?
  let permissionGuide = PermissionGuideController()
  var pendingPairPeer = ""
  var pendingPairFingerprint = ""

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
      if !isTestMenu {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in
          guard let self, !self.popover.isShown else { return }
          self.togglePopover(nil)
        }
      }
    }
    tick()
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
  func updateStatusIcon() {
    let running = host.running
    let armed = running && host.status["disarmed"] as? Bool == false
    guard let button = item?.button else { return }
    button.image = Icons.status(running: running, armed: armed)

    let needsSetup = !systemMode && Settings.load() == nil
    var pendingCount = 0
    if needsSetup { pendingCount += 1 }
    if running {
      if !AXIsProcessTrusted() { pendingCount += 1 }
      if !CGPreflightScreenCaptureAccess() { pendingCount += 1 }
      if !pendingPairFingerprint.isEmpty { pendingCount += 1 }
    }

    if pendingCount > 0 {
      button.imagePosition = .imageLeading
      button.title = " \(pendingCount)"
      button.toolTip = "SudoLoco — \(pendingCount) setup item(s) waiting"
    } else {
      button.imagePosition = .imageOnly
      button.title = ""
      button.toolTip =
        !running
        ? "SudoLoco — unavailable"
        : (armed ? "SudoLoco — remote sudo armed" : "SudoLoco — remote sudo disarmed")
    }
  }
  func pairedPeers() -> [JSON] { host.status["paired_peers"] as? [JSON] ?? [] }
  func prunePairingState() {
    let peers = pairedPeers()
    if autoHidePairing && peers.count > pairingBaseline {
      pendingPairing = nil
      autoHidePairing = false
      inlinePairingView = nil
    }
  }
  func tick() {
    if counter % 6 == 0 {
      do { try host.start() } catch { host.status = [:] }
    }
    updateStatusIcon()
    if host.running {
      prunePairingState()
      pollPendingPairConfirmation()
      if popover.isShown && pairedPeers().isEmpty && pendingPairing == nil && popoverQRError.isEmpty {
        popoverVC.callbacks.onEnsureQR?(false)
      }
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
        let shareURL = pairing.url.flatMap(URL.init(string:)) ?? URL(string: pairing.payload)
        let shareItem: Any = shareURL ?? pairing.payload
        let picker = NSSharingServicePicker(items: [shareItem])
        picker.show(relativeTo: anchor.bounds, of: anchor, preferredEdge: .minY)
      },
      onCopyNode: { [weak self] in self?.copyNode() },
      onRequestAccess: { [weak self] rect in self?.liftPermission(.accessibility, from: rect) },
      onRequestScreen: { [weak self] rect in self?.liftPermission(.screenRecording, from: rect) },
      onConfigure: { [weak self] in
        self?.popover.performClose(nil)
        self?.configure()
        self?.syncPopoverModel()
      },
      onQuickStart: { [weak self] rawDomain, useWorker in
        guard let self else { return }
        let domain = Settings.sanitize(rawDomain)
        guard Settings.valid(domain) else {
          self.popoverSetupError = "Enter a valid hostname (e.g. phone.example.com)."
          self.syncPopoverModel()
          return
        }
        do {
          if Settings.load() == nil {
            try Settings.create(domain, worker: useWorker)
          }
          self.popoverSetupError = ""
          try? host.start()
          self.counter = 1
          self.updateStatusIcon()
          self.popoverVC.callbacks.onEnsureQR?(false)
          self.syncPopoverModel(autoShowQR: true)
          DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { [weak self] in
            guard let self else { return }
            host.refresh()
            if host.running && self.pairedPeers().isEmpty && self.pendingPairing == nil {
              self.popoverVC.callbacks.onEnsureQR?(false)
            }
            self.updateStatusIcon()
            self.syncPopoverModel(autoShowQR: true)
          }
        } catch {
          self.popoverSetupError = "Couldn’t save host settings. Check hostname and retry."
          self.syncPopoverModel()
        }
      },
      onCopyRemoteSudoCmd: { [weak self] in
        guard let self else { return }
        let bundled = Bundle.main.resourceURL?.appendingPathComponent("System/install-system.sh")
        let sibling = Bundle.main.bundleURL.deletingLastPathComponent()
          .appendingPathComponent("System/install-system.sh")
        let scriptPath: String
        if let bundled, files.fileExists(atPath: bundled.path) {
          scriptPath = bundled.path
        } else if files.fileExists(atPath: sibling.path) {
          scriptPath = sibling.path
        } else {
          scriptPath = bundled?.path ?? sibling.path
        }
        let sudoState = HostSession.detectRemoteSudoState(
          running: host.running, disarmed: host.status["disarmed"] as? Bool ?? true)
        let domain =
          Settings.load()?.domain
          ?? (host.status["webauthn_rp_id"] as? String)
          ?? "sudoloco-hub.newbpwn.workers.dev"
        let workerURL = Settings.load()?.worker ?? (host.status["worker_url"] as? String ?? "")
        let workerFlag = workerURL.isEmpty ? "" : " --worker"
        let cmd: String
        if sudoState == .helperInstalledNoPAM {
          cmd = "sudo bash \"\(scriptPath)\" enable-pam"
        } else {
          cmd =
            "sudo bash \"\(scriptPath)\" install \(domain)\(workerFlag) && sudo bash \"\(scriptPath)\" enable-pam"
        }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(cmd, forType: .string)
        self.remoteSudoCopiedFlash = true
        self.syncPopoverModel()
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.8) { [weak self] in
          self?.remoteSudoCopiedFlash = false
          self?.syncPopoverModel()
        }
      },
      onSendTestAlert: { [weak self] in
        guard let self else { return }
        if !host.forwarding {
          if let updated = try? host.request(["toggle", "--forward", "true"]) {
            host.status = updated
          }
        }
        let hostname =
          host.status["hostname"] as? String ?? Host.current().localizedName ?? "Mac"
        if let banner = Banner([
          "SudoLoco", "Connected to \(hostname)", "Your Mac → iPhone alerts are live!",
        ]) {
          host.send(banner)
        }
        self.testAlertStatus = "✓ Sent!"
        self.syncPopoverModel()
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) { [weak self] in
          self?.testAlertStatus = ""
          self?.syncPopoverModel()
        }
      },
      onTestSudo: { [weak self] in
        guard let self else { return }
        let sudoState = HostSession.detectRemoteSudoState(
          running: host.running, disarmed: host.status["disarmed"] as? Bool ?? true)
        guard sudoState == .armed else {
          self.testSudoStatus =
            (sudoState == .readyDisarmed) ? "Arm Remote sudo first" : "Enable Remote sudo first"
          self.syncPopoverModel()
          DispatchQueue.main.asyncAfter(deadline: .now() + 2.2) { [weak self] in
            self?.testSudoStatus = ""
            self?.syncPopoverModel()
          }
          return
        }
        self.testSudoStatus = "Testing…"
        self.syncPopoverModel()
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
          let proc = Process()
          proc.executableURL = URL(fileURLWithPath: "/usr/bin/sudo")
          proc.arguments = ["-k", "true"]
          proc.standardInput = FileHandle.nullDevice
          proc.standardOutput = FileHandle.nullDevice
          proc.standardError = FileHandle.nullDevice
          var approved = false
          do {
            try proc.run()
            proc.waitUntilExit()
            approved = (proc.terminationStatus == 0)
          } catch {
            approved = false
          }
          DispatchQueue.main.async {
            guard let self else { return }
            self.testSudoStatus = approved ? "✓ Approved!" : "Denied / Timed out"
            self.syncPopoverModel()
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
              self?.testSudoStatus = ""
              self?.syncPopoverModel()
            }
          }
        }
      },
      onAuthenticateBiometric: { [weak self] in
        guard let self else { return }
        let ctx = LAContext()
        ctx.evaluatePolicy(
          .deviceOwnerAuthentication,
          localizedReason: "Authenticate SudoLoco host changes"
        ) { [weak self] success, _ in
          DispatchQueue.main.async {
            guard let self else { return }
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
      onDecidePairing: { [weak self] fingerprint, approved in
        self?.writePairingDecision(fingerprint, approved: approved) ?? false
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
    let remoteSudoState = HostSession.detectRemoteSudoState(
      running: host.running, disarmed: s["disarmed"] as? Bool ?? true)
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
      biometricStatus: popoverBiometricStatus,
      pendingPairPeer: pendingPairPeer,
      pendingPairFingerprint: pendingPairFingerprint,
      liftedPermission: permissionGuide.activeKind,
      setupError: popoverSetupError,
      remoteSudoState: remoteSudoState,
      remoteSudoCopiedFlash: remoteSudoCopiedFlash,
      testAlertStatus: testAlertStatus,
      testSudoStatus: testSudoStatus
    )
    popoverVC.update(state, autoShowQR: autoShowQR)
  }
  private func pollPendingPairConfirmation() {
    let reqPath = pairGuiDir + "/pending_pair.json"
    guard let data = try? Data(contentsOf: URL(fileURLWithPath: reqPath)),
      let json = try? JSONSerialization.jsonObject(with: data) as? JSON,
      let peer = json["peer_node_id"] as? String,
      let fp = json["fingerprint"] as? String, !fp.isEmpty
    else {
      if !pendingPairFingerprint.isEmpty {
        pendingPairPeer = ""
        pendingPairFingerprint = ""
      }
      return
    }
    let isNew = (fp != pendingPairFingerprint)
    pendingPairPeer = peer
    pendingPairFingerprint = fp
    if isNew && !popover.isShown, let button = item?.button {
      syncPopoverModel()
      popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
      NSApp.activate(ignoringOtherApps: true)
      installDismissMonitors()
    }
  }
  private func writePairingDecision(_ fp: String, approved: Bool) -> Bool {
    guard !fp.isEmpty, fp == pendingPairFingerprint,
      !approved || PopoverViewController.pairingCode(fp) != nil else { return false }
    let decPath = pairGuiDir + "/pending_pair_decision.json"
    let payload: JSON = ["fingerprint": fp, "approved": approved]
    guard let data = try? JSONSerialization.data(withJSONObject: payload),
      files.createFile(atPath: decPath, contents: data, attributes: [.posixPermissions: 0o600])
    else { return false }
    pendingPairPeer = ""
    pendingPairFingerprint = ""
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.55) { [weak self] in
      host.refresh()
      self?.prunePairingState()
      self?.updateStatusIcon()
      self?.syncPopoverModel()
    }
    return true
  }
  @objc func togglePopover(_ sender: Any?) {
    dismissPermissionGuide()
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
      installDismissMonitors()
    }
  }
  private func installDismissMonitors() {
    removeDismissMonitors()
    outsideClickMonitor = NSEvent.addGlobalMonitorForEvents(
      matching: [.leftMouseDown, .rightMouseDown]
    ) { [weak self] _ in
      guard let self, self.popover.isShown else { return }
      // Keep the dropdown pinned open while a setup card is lifted out to System Settings!
      if self.permissionGuide.isActive { return }
      self.popover.performClose(nil)
    }
    localKeyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
      guard let self, self.popover.isShown else { return event }
      if event.keyCode == 53 {
        if self.permissionGuide.isActive {
          self.permissionGuide.glideBackAndClose(granted: false)
          return nil
        }
        self.popover.performClose(nil)
        return nil
      }
      if event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command {
        switch event.charactersIgnoringModifiers?.lowercased() {
        case "r":
          self.refresh()
          return nil
        case "q":
          NSApp.terminate(nil)
          return nil
        default:
          break
        }
      }
      return event
    }
  }
  private func removeDismissMonitors() {
    if let m = outsideClickMonitor {
      NSEvent.removeMonitor(m)
      outsideClickMonitor = nil
    }
    if let m = localKeyMonitor {
      NSEvent.removeMonitor(m)
      localKeyMonitor = nil
    }
  }
  func popoverDidClose(_ notification: Notification) {
    removeDismissMonitors()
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
  func menuWillOpen(_ menu: NSMenu) { dismissPermissionGuide() }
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
  func liftPermission(_ kind: PermissionKind, from sourceRect: NSRect?) {
    // Keep the dropdown pinned open while guiding the user in System Settings!
    popover.behavior = .applicationDefined
    let rect = sourceRect ?? popoverVC.screenRectForSetupCard(kind)

    if kind == .accessibility {
      _ = AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": false] as CFDictionary)
    } else {
      _ = CGRequestScreenCaptureAccess()
    }

    permissionGuide.onGranted = { [weak self] grantedKind in
      guard let self else { return }
      self.popover.behavior = .transient
      self.updateStatusIcon()
      self.popoverVC.celebratePermissionGranted(grantedKind)
      self.syncPopoverModel()
    }
    permissionGuide.onReturn = { [weak self] _ in
      guard let self else { return }
      self.popover.behavior = .transient
      self.syncPopoverModel()
    }
    permissionGuide.show(kind: kind, from: rect)
    syncPopoverModel()
  }
  @objc func access() {
    liftPermission(.accessibility, from: nil)
  }
  @objc func screen() {
    liftPermission(.screenRecording, from: nil)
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
  func dismissPermissionGuide() {
    permissionGuide.closeImmediate()
    popover.behavior = .transient
  }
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
if args.count > 1 && ["--window", "--windows", "--capture"].contains(args[1]) {
  Task {
    do {
      try await Focus.execute(args)
      exit(0)
    } catch { exit(1) }
  }
  dispatchMain()
}
if args.contains("--self-test") {
  let fingerprint = String(repeating: "0123456789abcdef", count: 4)
  let rows = Array(repeating: "0123 4567 89ab cdef", count: 4).joined(separator: "\n")
  precondition(PopoverViewController.pairingCode(fingerprint) == rows)
  precondition(PopoverViewController.pairingCode(String(fingerprint.dropLast())) == nil)
  precondition(PopoverViewController.pairingCode(String(repeating: "z", count: 64)) == nil)
  precondition(Settings.valid("phone.example.org") && !Settings.valid("https://bad.org/path"))
  precondition(Banner(["Mail", "Test", "Body"])?.body == "Body" && Banner([""]) == nil)
  precondition(Banners.classify(["AXNotificationCenterAlert"]))
  precondition(!Banners.classify(["AXHostingView", "widget", "banner"]))
  precondition(!Banners.classify(["AXUnknown"]))
  // Verify every rotating styled QR emblem decodes cleanly via CoreImage CIDetector.
  let samplePayload =
    "https://phone.example.org/#/pair?node=" + String(repeating: "a", count: 64)
    + "&pub=" + String(repeating: "A", count: 43)
    + "&token=" + String(repeating: "B", count: 43) + "&rp=phone.example.org"
  let qrDetector = CIDetector(
    ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])!
  for idx in 0..<4 {
    guard let img = Icons.qrImage(samplePayload),
      let tiff = img.tiffRepresentation,
      let ci = CIImage(data: tiff)
    else { fatalError("Failed to render QR badge \(idx)") }
    let features = qrDetector.features(in: ci).compactMap { ($0 as? CIQRCodeFeature)?.messageString }
    precondition(features == [samplePayload], "QR badge \(idx) failed to decode: \(features)")
  }
  print("Settings, banner, and 4/4 styled QR scan checks passed")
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
