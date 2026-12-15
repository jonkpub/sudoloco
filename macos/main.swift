import AppKit
import CoreImage
import ServiceManagement

let host = HostSession()
let headless = args.contains("--headless")
let banners = Banners()

func alert(_ title: String, _ detail: String) {
  let a = NSAlert()
  a.messageText = title
  a.informativeText = detail
  NSApp.activate(ignoringOtherApps: true)
  a.runModal()
}

final class Menu: NSObject, NSApplicationDelegate, NSMenuDelegate {
  var item: NSStatusItem?
  let menu = NSMenu()
  var signals = [DispatchSourceSignal]()
  var counter = 0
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
      item?.menu = menu
      item?.button?.toolTip = "SudoLoco"
    }
    if !systemMode && Settings.load() == nil {
      if headless { exit(64) }
      configure()
    }
    tick()
    if args.contains("--test-menu") && overrideDir != nil {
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
  func tick() {
    if counter % 6 == 0 {
      do { try host.start() } catch { host.status = [:] }
      let symbol =
        !host.running
        ? "exclamationmark.shield"
        : (host.status["disarmed"] as? Bool == false ? "checkmark.shield.fill" : "shield")
      item?.button?.image = NSImage(systemSymbolName: symbol, accessibilityDescription: "SudoLoco")
    }
    counter += 1
    banners.poll(enabled: host.forwarding && host.running, send: host.send)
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
  func row(
    _ title: String, _ action: Selector? = nil, _ checked: Bool = false, _ value: String? = nil
  ) {
    let entry = menu.addItem(withTitle: title, action: action, keyEquivalent: "")
    entry.target = self
    entry.state = checked ? .on : .off
    entry.representedObject = value
  }
  func menuNeedsUpdate(_ menu: NSMenu) {
    host.refresh()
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
      let peers = s["paired_peers"] as? [JSON] ?? []
      row("Devices  ·  \(peers.count)")
      for peer in peers {
        row(
          String((peer["device_name"] as? String ?? "Device").prefix(38))
            + (peer["webauthn_enrolled"] as? Bool == true ? "  ·  Passkey" : "  ·  No passkey"))
      }
      row(
        s["active_pairing"] as? Bool == true ? "Replace Pending QR…" : "Pair Phone via QR…",
        #selector(pair))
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
  @objc func pair() {
    do {
      let data = try host.request(["qr", "--json"])
      guard let payload = data["qr_payload"] as? String, let node = data["iroh_node_id"] as? String,
        let filter = CIFilter(name: "CIQRCodeGenerator")
      else { throw Failure.invalid }
      filter.setValue(Data(payload.utf8), forKey: "inputMessage")
      filter.setValue("L", forKey: "inputCorrectionLevel")
      guard let code = filter.outputImage else { throw Failure.invalid }
      let qr = code.transformed(by: CGAffineTransform(scaleX: 3, y: 3))
      let canvas = CIImage(color: .white).cropped(to: qr.extent.insetBy(dx: -15, dy: -15))
      guard let image = CIContext().createCGImage(qr.composited(over: canvas), from: canvas.extent)
      else { throw Failure.invalid }
      let a = NSAlert()
      a.messageText = "Pair this device"
      a.informativeText =
        "Scan in the installed PWA and confirm \(node.prefix(12))… before creating a passkey. Keep this code private."
      let view = NSImageView(frame: NSRect(x: 0, y: 0, width: 350, height: 350))
      view.imageScaling = .scaleProportionallyUpOrDown
      view.image = NSImage(cgImage: image, size: .zero)
      a.accessoryView = view
      a.addButton(withTitle: "Done")
      a.addButton(withTitle: "New QR")
      a.addButton(withTitle: data["pairing_url"] is String ? "Copy Link" : "Copy Pairing Data")
      NSApp.activate(ignoringOtherApps: true)
      let response = a.runModal()
      if response == .alertSecondButtonReturn { DispatchQueue.main.async { self.pair() } }
      if response == .alertThirdButtonReturn {
        let board = NSPasteboard.general
        board.prepareForNewContents(with: .currentHostOnly)
        board.setString(payload, forType: .string)
        let n = board.changeCount
        DispatchQueue.main.asyncAfter(deadline: .now() + 60) {
          if board.changeCount == n { board.clearContents() }
        }
      }
    } catch { alert("Pairing unavailable", "Check the host and try again.") }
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
