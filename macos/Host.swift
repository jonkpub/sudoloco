import Darwin
import Foundation

typealias JSON = [String: Any]
let files = FileManager.default
let dir = Bundle.main.executableURL!.deletingLastPathComponent()
let service = "/Library/PrivilegedHelperTools/dev.sudoloco.host"
let systemDir = "/private/var/db/sudoloco"
let overrideDir: String? = {
  let testFlags: Set<String> = ["--test-menu", "--self-test", "--headless"]
  let testing = CommandLine.arguments.contains(where: { testFlags.contains($0) })
  // Only an interactive launch needs to survive macOS Quit & Reopen.
  // A CLI invocation may be using a short-lived, isolated profile.
  let command = CommandLine.arguments.dropFirst().first ?? ""
  let utility = ["--configure", "status", "qr", "toggle"].contains(command)
  if let envDir = ProcessInfo.processInfo.environment["SUDOLOCO_PROFILE"], !envDir.isEmpty {
    if !testing && !utility {
      UserDefaults.standard.set(envDir, forKey: "lastProfileDir")
    }
    return envDir
  }
  if testing {
    return nil
  }
  if let saved = UserDefaults.standard.string(forKey: "lastProfileDir"), !saved.isEmpty {
    var isDir: ObjCBool = false
    let hostConfig = URL(fileURLWithPath: saved).appendingPathComponent("host.json").path
    if files.fileExists(atPath: saved, isDirectory: &isDir), isDir.boolValue,
      files.fileExists(atPath: hostConfig)
    {
      return saved
    }
  }
  return nil
}()
let state =
  overrideDir.map { URL(fileURLWithPath: $0) }
  ?? files.homeDirectoryForCurrentUser.appendingPathComponent(".local/share/sudoloco")
let systemMode =
  overrideDir == nil
  && (try? String(contentsOfFile: systemDir + "/owner", encoding: .utf8)) == String(getuid())
let root = systemMode ? systemDir : state.path
// Pairing GUI handshake dir; must match SUDOLOCO_GUI_DIR exported by macos/system-host.
let pairGuiDir = systemMode ? systemDir + "/gui" : state.path
let config = state.appendingPathComponent("host.json")
let args = CommandLine.arguments

struct Settings: Codable {
  var domain: String
  var worker: String
  var hostname: String
  static func sanitize(_ raw: String) -> String {
    var s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if s.hasPrefix("https://") {
      s = String(s.dropFirst("https://".count))
    } else if s.hasPrefix("http://") {
      s = String(s.dropFirst("http://".count))
    }
    while s.hasSuffix("/") {
      s.removeLast()
    }
    return s
  }
  static func valid(_ domain: String) -> Bool {
    domain.utf8.count <= 253 && domain.contains(".")
      && domain.split(separator: ".", omittingEmptySubsequences: false).allSatisfy {
        $0.range(of: "^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$", options: .regularExpression) != nil
      }
  }
  static func load() -> Settings? {
    guard let data = try? Data(contentsOf: config),
      let s = try? JSONDecoder().decode(Settings.self, from: data), valid(s.domain),
      s.worker.isEmpty || s.worker == "https://" + s.domain
    else { return nil }
    return s
  }
  static func create(_ domain: String, worker: Bool) throws {
    guard valid(domain), !files.fileExists(atPath: config.path), !systemMode else {
      throw Failure.invalid
    }
    let s = Settings(
      domain: domain, worker: worker ? "https://" + domain : "",
      hostname: Host.current().localizedName ?? "Mac")
    try JSONEncoder().encode(s).write(to: config, options: .withoutOverwriting)
  }
}

enum RemoteSudoState: Equatable {
  case notInstalled
  case helperInstalledNoPAM
  case readyDisarmed
  case armed
}

enum Failure: Error { case invalid, unavailable }
final class HostSession {
  static func detectRemoteSudoState(running: Bool, disarmed: Bool) -> RemoteSudoState {
    let helperInstalled = systemMode && files.fileExists(atPath: service)
    guard helperInstalled else { return .notInstalled }

    let pamPaths = ["/etc/pam.d/sudo_local", "/etc/pam.d/sudo"]
    let pamEnabled = pamPaths.contains { path in
      guard let content = try? String(contentsOfFile: path, encoding: .utf8) else { return false }
      return content.components(separatedBy: .newlines).contains { rawLine in
        let line = rawLine.trimmingCharacters(in: .whitespaces)
        return !line.isEmpty && !line.hasPrefix("#") && line.contains("pam_sudoloco.so")
      }
    }
    guard pamEnabled else { return .helperInstalledNoPAM }
    return (running && !disarmed) ? .armed : .readyDisarmed
  }
  var daemon: Process?
  var agent: Process?
  var pipe: Pipe?
  var lock: Int32 = -1
  var status = JSON()
  var rules: JSON { status["rules"] as? JSON ?? [:] }
  var forwarding: Bool { rules["forward_enabled"] as? Bool == true }
  var running: Bool {
    (systemMode || daemon?.isRunning == true) && agent?.isRunning == true
      && files.fileExists(atPath: root + "/agent.sock") && !status.isEmpty
  }
  func prepare() throws {
    try files.createDirectory(
      at: state, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    let a = try files.attributesOfItem(atPath: state.path)
    guard a[.type] as? FileAttributeType == .typeDirectory,
      a[.ownerAccountID] as? UInt32 == getuid(),
      a[.posixPermissions] as? Int == 0o700, (root + "/agent.sock").utf8.count < 104
    else { throw Failure.invalid }
  }
  private func loadHubSecrets() -> [String: String] {
    let url = files.homeDirectoryForCurrentUser.appendingPathComponent(
      ".config/sudoloco/hub-secrets.env")
    guard let content = try? String(contentsOf: url, encoding: .utf8) else { return [:] }
    var result: [String: String] = [:]
    for rawLine in content.components(separatedBy: .newlines) {
      let trimmed = rawLine.trimmingCharacters(in: .whitespaces)
      if trimmed.isEmpty || trimmed.hasPrefix("#") { continue }
      let entry =
        trimmed.hasPrefix("export ")
        ? String(trimmed.dropFirst("export ".count)).trimmingCharacters(in: .whitespaces)
        : trimmed
      guard let eq = entry.firstIndex(of: "=") else { continue }
      let key = entry[..<eq].trimmingCharacters(in: .whitespaces)
      var val = entry[entry.index(after: eq)...].trimmingCharacters(in: .whitespaces)
      if val.count >= 2,
        (val.hasPrefix("\"") && val.hasSuffix("\"")) || (val.hasPrefix("'") && val.hasSuffix("'"))
      {
        val = String(val.dropFirst().dropLast())
      }
      if !key.isEmpty && !val.isEmpty { result[key] = val }
    }
    return result
  }
  func process(_ name: String, _ arguments: [String]) -> Process {
    let p = Process()
    p.executableURL = dir.appendingPathComponent(name)
    p.arguments = arguments
    let s = Settings.load()
    var env: [String: String] = [
      "PATH": "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin",
      "HOME": files.homeDirectoryForCurrentUser.path, "USER": NSUserName(),
      "SUDOLOCO_AGENT_UID": String(getuid()),
      "SUDOLOCO_GUI_CONFIRM": "1",
      "SUDOLOCO_SECRET_SOCKET": root + "/secret.sock",
      "SUDOLOCO_TOUCH_ID": systemMode ? "0" : "1",
      "SUDOLOCO_ALLOW_SHELL": UserDefaults.standard.bool(forKey: "allowShell") ? "1" : "0",
      "SUDOLOCO_DATA_DIR": root, "SUDOLOCO_SOCKET": root + "/pam.sock",
      "SUDOLOCO_AGENT_SOCKET": root + "/agent.sock",
      "SUDOLOCO_VAULT_AGENT_SOCKET": root + "/vault-agent.sock",
      "SUDOLOCO_HOSTNAME": s?.hostname ?? "Mac",
      "SUDOLOCO_RP_ID": s?.domain ?? "", "SUDOLOCO_WORKER_URL": s?.worker ?? "",
    ]
    if name == "sudoloco-agent" {
      let helper = "/Applications/Deadbolt.app/Contents/Helpers/deadbolt"
      if files.isExecutableFile(atPath: helper) { env["SUDOLOCO_DEADBOLT_BIN"] = helper }
    }
    var fileSecrets: [String: String]?
    for key in ["SUDOLOCO_HOST_TOKEN", "SUDOLOCO_PHONE_TOKEN"] {
      if let v = ProcessInfo.processInfo.environment[key], !v.isEmpty {
        env[key] = v
      } else {
        let secrets = fileSecrets ?? {
          let loaded = loadHubSecrets()
          fileSecrets = loaded
          return loaded
        }()
        if let v = secrets[key], !v.isEmpty { env[key] = v }
      }
    }
    p.environment = env
    p.standardInput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    p.standardOutput = FileHandle.nullDevice
    return p
  }
  func request(_ arguments: [String]) throws -> JSON {
    var data: Data
    if systemMode && arguments.first == "status" {
      let url = URL(fileURLWithPath: root + "/status")
      let date = try url.resourceValues(forKeys: [.contentModificationDateKey])
        .contentModificationDate
      guard let date, date.timeIntervalSinceNow > -12 else { throw Failure.unavailable }
      data = try Data(contentsOf: url)
    } else {
      guard systemMode || Settings.load() != nil else { throw Failure.invalid }
      let p = process("loco", arguments)
      if systemMode {
        // Only fixed menu verbs and values may reach the privileged helper.
        guard
          arguments.allSatisfy({ $0.range(of: "^[a-z-]+$", options: .regularExpression) != nil }),
          ["toggle", "qr"].contains(arguments.first)
        else { throw Failure.invalid }
        p.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        p.arguments = [
          "-e",
          "do shell script \"" + service + " " + arguments.joined(separator: " ")
            + "\" with administrator privileges",
        ]
      }
      let output = Pipe()
      p.standardOutput = output
      try p.run()
      data = output.fileHandleForReading.readDataToEndOfFile()
      p.waitUntilExit()
      guard p.terminationStatus == 0 else { throw Failure.unavailable }
    }
    guard let result = try JSONSerialization.jsonObject(with: data) as? JSON else {
      throw Failure.invalid
    }
    return result
  }
  func start() throws {
    if lock == -1 {
      lock = open(
        state.appendingPathComponent("session.lock").path, O_CREAT | O_RDWR | O_NOFOLLOW, 0o600)
      guard lock >= 0, flock(lock, LOCK_EX | LOCK_NB) == 0 else { exit(2) }
      _ = fcntl(lock, F_SETFD, FD_CLOEXEC)
    }
    if !systemMode && daemon?.isRunning != true {
      guard Settings.load() != nil else { throw Failure.invalid }
      if !files.fileExists(atPath: root + "/state.json") {
        _ = try request([
          "toggle", "--armed", "false", "--forward", "false", "--screenshots", "off",
        ])
      }
      daemon = process("loco", ["serve"])
      try daemon?.run()
    }
    if agent?.isRunning != true {
      let channel = Pipe()
      let p = process("sudoloco-agent", [])
      p.standardInput = channel
      try p.run()
      pipe = channel
      agent = p
    }
    refresh()
  }
  func refresh() { status = (try? request(["status", "--json"])) ?? [:] }
  func send(_ banner: Banner) {
    guard running, forwarding, var line = try? JSONEncoder().encode(banner) else { return }
    line.append(10)
    try? pipe?.fileHandleForWriting.write(contentsOf: line)
  }
  func stop() {
    try? pipe?.fileHandleForWriting.close()
    for p in [agent, daemon] where p?.isRunning == true { p?.terminate() }
    let deadline = Date().addingTimeInterval(4)
    for p in [agent, daemon].compactMap({ $0 }) {
      while p.isRunning && Date() < deadline { Thread.sleep(forTimeInterval: 0.05) }
      if p.isRunning { kill(p.processIdentifier, SIGKILL) }
    }
  }
}
