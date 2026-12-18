import QtQuick
import Quickshell
import Quickshell.Io
import qs.Commons
import qs.Commons as Commons
import qs.Ui

BarWidget {
  id: root
  moduleName: "dev.sudoloco.widget"

  implicitWidth: barButton.implicitWidth
  implicitHeight: barButton.implicitHeight

  // Public state properties (avoid reserved Item names like state/visible/enabled/width/opacity)
  property bool popupOpen: false
  property bool meshArmed: false
  property bool forwardEnabled: false
  property string screenshotMode: "off"
  property bool fingerprintAvailable: false
  property bool fingerprintEnrolled: false
  property string biometricStatus: ""
  property bool busyVerify: false
  property string hostName: ""
  property string irohNodeId: ""
  property string workerMode: "Direct P2P"
  property string workerUrl: ""
  property var pairedPeers: []
  property bool demoPreview: false
  property bool daemonRunning: false
  property bool agentRunning: false
  property bool pamWired: false
  property bool grimAvailable: false
  property bool notifySendAvailable: false
  property string pendingPairPeer: ""
  property string pendingPairFingerprint: ""
  property bool testNotifySent: false
  property string permissionNote: ""
  property string pairingUrl: ""
  property string qrImagePath: ""
  property int qrRevision: 0
  property bool busyStatus: false
  property bool busyAction: false
  property bool copiedRecently: false
  property string statusError: ""
  property bool refreshQueued: false

  readonly property string helperPath: String(Qt.resolvedUrl("sudoloco-widget-helper.sh")).replace(/^file:\/\//, "")
  readonly property color onlineColor: "#5ec269"
  readonly property color indicatorDotColor: !root.meshArmed
    ? Commons.Color.urgent
    : (root.pairedPeers.length > 0 ? root.onlineColor : Commons.Color.warning)

  Commons.Translations {
    id: strings
    directory: Qt.resolvedUrl("i18n")
  }

  function close() {
    root.popupOpen = false
  }

  function sanitizePlainText(value, maxLen) {
    var limit = typeof maxLen === "number" && maxLen > 0 ? maxLen : 120
    var cleaned = String(value === undefined || value === null ? "" : value)
      .replace(/[\x00-\x1f\x7f]/g, " ")
      .replace(/[<>&]/g, "")
      .replace(/\s+/g, " ")
      .replace(/^\s+|\s+$/g, "")
    if (cleaned.length > limit) {
      return cleaned.slice(0, Math.max(1, limit - 1)) + "…"
    }
    return cleaned
  }

  function shortNodeId(id) {
    var clean = sanitizePlainText(id, 96).replace(/[^a-zA-Z0-9_-]/g, "")
    if (clean.length <= 14) return clean
    return clean.slice(0, 6) + "…" + clean.slice(clean.length - 6)
  }

  function isValidQrPath(path) {
    var p = String(path || "").replace(/^\s+|\s+$/g, "")
    if (p.indexOf("..") !== -1) return false
    var base = Quickshell.env("XDG_STATE_HOME") || (Quickshell.env("HOME") + "/.local/state")
    return p === base + "/sudoloco/pair.png"
  }

  function isValidPairingUrl(url) {
    var u = String(url || "").replace(/^\s+|\s+$/g, "")
    if (u.length < 8 || u.length > 1024) return false
    return /^https?:\/\/[A-Za-z0-9._~:/?#@!$&()*+,;=%-]+$/.test(u)
  }

  function reloadQrImage(path) {
    if (!isValidQrPath(path)) return
    root.qrImagePath = ""
    root.qrRevision += 1
    Qt.callLater(function() {
      root.qrImagePath = path
    })
  }

  function applyStatusJson(raw) {
    var text = String(raw || "").slice(0, 65536).trim()
    if (!text) return
    var data
    try {
      data = JSON.parse(text)
    } catch (e) {
      root.statusError = strings.t("error.helper")
      return
    }
    if (!data || typeof data !== "object") {
      root.statusError = strings.t("error.helper")
      return
    }
    if (data.error) {
      root.statusError = sanitizePlainText(data.error, 100)
      return
    }

    root.statusError = ""
    root.meshArmed = data.armed !== false
    root.forwardEnabled = data.forward_enabled !== false
    root.screenshotMode = sanitizePlainText(data.screenshot_mode || "off", 24)
    root.fingerprintAvailable = data.fingerprint_available === true
    root.fingerprintEnrolled = data.fingerprint_enrolled === true
    root.hostName = sanitizePlainText(data.hostname || "", 48)
    root.irohNodeId = sanitizePlainText(data.iroh_node_id || "", 96).replace(/[^a-zA-Z0-9_-]/g, "")
    root.workerUrl = isValidPairingUrl(data.worker_url) ? String(data.worker_url) : ""
    var modeText = sanitizePlainText(data.worker_mode || "", 32)
    root.workerMode = modeText !== "" ? modeText : (root.workerUrl !== "" ? strings.t("mesh.mode.worker") : strings.t("mesh.mode.direct"))
    root.demoPreview = data.demo_preview === true
    root.daemonRunning = data.daemon_running === true
    root.agentRunning = data.agent_running === true
    root.pamWired = data.pam_wired === true
    root.grimAvailable = data.grim_available === true
    root.notifySendAvailable = data.notify_send_available === true
    if (data.pending_pair && typeof data.pending_pair === "object" && typeof data.pending_pair.fingerprint === "string") {
      var fp = sanitizePlainText(data.pending_pair.fingerprint, 128).replace(/[^0-9a-fA-F]/g, "")
      if (fp.length >= 16) {
        root.pendingPairPeer = sanitizePlainText(data.pending_pair.peer_node_id || "", 96).replace(/[^a-zA-Z0-9_-]/g, "")
        root.pendingPairFingerprint = fp
      } else {
        root.pendingPairPeer = ""
        root.pendingPairFingerprint = ""
      }
    } else {
      root.pendingPairPeer = ""
      root.pendingPairFingerprint = ""
    }
    root.permissionNote = sanitizePlainText(data.permission_note || "", 120)

    if (isValidPairingUrl(data.pairing_url)) {
      root.pairingUrl = String(data.pairing_url)
    }

    var nextPeers = []
    if (Array.isArray(data.paired_peers)) {
      var cap = Math.min(data.paired_peers.length, 6)
      for (var i = 0; i < cap; i++) {
        var p = data.paired_peers[i]
        if (!p || typeof p !== "object") continue
        nextPeers.push({
          deviceName: sanitizePlainText(p.device_name || "Phone", 40),
          peerNodeId: sanitizePlainText(p.peer_node_id || "", 96).replace(/[^a-zA-Z0-9_-]/g, ""),
          passkeyEnrolled: p.passkey_enrolled === true,
          online: p.online === true
        })
      }
    }
    root.pairedPeers = nextPeers

    if (isValidQrPath(data.qr_png) && root.qrImagePath !== data.qr_png) {
      root.qrImagePath = String(data.qr_png)
    }
  }

  function applyQrJson(raw) {
    var text = String(raw || "").slice(0, 16384).trim()
    if (!text) return
    var data
    try {
      data = JSON.parse(text)
    } catch (e) {
      return
    }
    if (!data || typeof data !== "object") return
    if (isValidPairingUrl(data.url)) {
      root.pairingUrl = String(data.url)
    }
    if (isValidQrPath(data.qr_png)) {
      root.reloadQrImage(String(data.qr_png))
    }
  }

  function refreshStatus() {
    if (statusProc.running) {
      root.refreshQueued = true
      return
    }
    root.busyStatus = true
    statusProc.command = [root.helperPath, "status"]
    statusProc.running = true
  }

  function toggleSetting(key, value) {
    if (actionProc.running) return
    root.busyAction = true
    if (key === "armed") root.meshArmed = (value === "true")
    else if (key === "forward") root.forwardEnabled = (value === "true")
    else if (key === "screenshots") root.screenshotMode = value

    actionProc.command = [root.helperPath, "toggle", key, value]
    actionProc.running = true
  }

  function verifyFingerprint() {
    if (!root.fingerprintAvailable || verifyProc.running) return
    root.busyVerify = true
    root.biometricStatus = strings.t("bio.touch")
    verifyProc.command = [root.helperPath, "verify-fp"]
    verifyProc.running = true
  }

  function regenerateQr() {
    if (qrProc.running) return
    root.qrImagePath = ""
    root.pairingUrl = ""
    root.statusError = ""
    root.busyAction = true
    qrProc.command = [root.helperPath, "qr"]
    qrProc.running = true
  }

  function copyPairingUrl() {
    if (!isValidPairingUrl(root.pairingUrl) || copyProc.running) return
    copyProc.command = [root.helperPath, "copy-url"]
    copyProc.running = true
  }

  function startAgent() {
    if (actionProc.running) return
    root.busyAction = true
    root.statusError = ""
    actionProc.command = [root.helperPath, "start-agent"]
    actionProc.running = true
  }

  function sendTestNotification() {
    if (!root.notifySendAvailable || notifyProc.running) return
    notifyProc.command = [root.helperPath, "test-notify"]
    notifyProc.running = true
  }

  function decidePendingPair(approved) {
    if (pairDecisionProc.running) return
    var fp = String(root.pendingPairFingerprint || "").replace(/[^0-9a-fA-F]/g, "")
    if (fp.length < 16 || fp.length > 128) return
    root.busyAction = true
    root.statusError = ""
    pairDecisionProc.command = [root.helperPath, "pair-decision", approved ? "approve" : "deny", fp]
    pairDecisionProc.running = true
  }

  Component.onCompleted: root.refreshStatus()
  onPopupOpenChanged: {
    if (popupOpen) root.refreshStatus()
  }

  // Only runs briefly after the user clicks Copy Link; zero idle timers.
  Timer {
    id: copiedResetTimer
    interval: 1800
    repeat: false
    running: false
    onTriggered: root.copiedRecently = false
  }

  Timer {
    id: bioResetTimer
    interval: 3000
    repeat: false
    running: false
    onTriggered: root.biometricStatus = ""
  }

  Timer {
    id: notifyResetTimer
    interval: 2200
    repeat: false
    running: false
    onTriggered: root.testNotifySent = false
  }

  // Polls only while popup is open and awaiting pairing or confirmation; zero idle timers when closed.
  Timer {
    id: pairingPollTimer
    interval: 1000
    repeat: true
    running: root.popupOpen && (root.pairedPeers.length === 0 || root.pendingPairFingerprint !== "")
    onTriggered: root.refreshStatus()
  }

  Process {
    id: statusProc
    stdout: StdioCollector { id: statusOut; waitForEnd: true }
    onExited: function(exitCode) {
      root.busyStatus = false
      if (exitCode === 0) {
        root.applyStatusJson(statusOut.text)
      } else {
        root.statusError = strings.t("error.helper")
      }
      if (root.refreshQueued) {
        root.refreshQueued = false
        Qt.callLater(root.refreshStatus)
      }
    }
  }

  Process {
    id: actionProc
    stdout: StdioCollector { id: actionOut; waitForEnd: true }
    onExited: function(exitCode) {
      root.busyAction = false
      if (exitCode === 0) {
        root.applyStatusJson(actionOut.text)
      } else {
        root.statusError = strings.t("error.helper")
      }
    }
  }

  Process {
    id: qrProc
    stdout: StdioCollector { id: qrOut; waitForEnd: true }
    onExited: function(exitCode) {
      root.busyAction = false
      if (exitCode === 0) {
        root.applyQrJson(qrOut.text)
      } else {
        root.statusError = strings.t("error.pair")
      }
    }
  }

  Process {
    id: copyProc
    stdout: StdioCollector { id: copyOut; waitForEnd: true }
    onExited: function(exitCode) {
      if (exitCode === 0) {
        root.copiedRecently = true
        copiedResetTimer.restart()
      }
    }
  }

  Process {
    id: verifyProc
    stdout: StdioCollector { id: verifyOut; waitForEnd: true }
    onExited: function(exitCode) {
      root.busyVerify = false
      root.biometricStatus = exitCode === 0 ? strings.t("bio.verified") : strings.t("bio.failed")
      bioResetTimer.restart()
    }
  }

  Process {
    id: notifyProc
    stdout: StdioCollector { id: notifyOut; waitForEnd: true }
    onExited: function(exitCode) {
      if (exitCode === 0) {
        root.testNotifySent = true
        notifyResetTimer.restart()
      }
    }
  }

  Process {
    id: pairDecisionProc
    stdout: StdioCollector { id: pairDecisionOut; waitForEnd: true }
    onExited: function(exitCode) {
      root.busyAction = false
      if (exitCode === 0) {
        root.pendingPairPeer = ""
        root.pendingPairFingerprint = ""
        root.refreshStatus()
      } else {
        root.statusError = strings.t("error.helper")
      }
    }
  }

  BarIconButton {
    id: barButton
    anchors.fill: parent
    bar: root.bar
    text: "  "
    active: root.popupOpen || !root.meshArmed
    activeColor: !root.meshArmed ? Commons.Color.urgent : Commons.Color.accent
    tooltipText: {
      var label = root.hostName !== "" ? root.hostName : strings.t("header.title")
      if (!root.meshArmed) return root.sanitizePlainText(strings.t("bar.tooltip.disarmed"), 96)
      if (root.demoPreview) return root.sanitizePlainText(strings.t("bar.tooltip.preview").arg(label), 96)
      return root.sanitizePlainText(strings.t("bar.tooltip.armed").arg(label), 96)
    }
    onPressed: function(mouseButton) {
      if (mouseButton === Qt.MiddleButton) {
        root.refreshStatus()
      } else {
        root.popupOpen = !root.popupOpen
      }
    }

    PapiMark {
      anchors.centerIn: parent
      width: Style.space(18)
      height: Style.space(18)
      strokeColor: !root.meshArmed ? Commons.Color.urgent : Commons.Color.bar.text
      armed: root.meshArmed
    }

    // Subtle status dot in the corner of the bar slot
    Rectangle {
      id: barStatusDot
      width: Math.max(4, Style.space(5))
      height: width
      radius: width / 2
      color: root.indicatorDotColor
      border.width: 1
      border.color: Commons.Color.bar.background
      anchors.right: parent.right
      anchors.bottom: parent.bottom
      anchors.rightMargin: Style.space(4)
      anchors.bottomMargin: Style.space(4)

      Behavior on color {
        ColorAnimation { duration: Style.duration(160) }
      }
    }
  }

  PopupCard {
    id: popup
    anchorItem: root
    bar: root.bar
    owner: root
    open: root.popupOpen
    contentWidth: popup.fittedContentWidth(Style.space(344))
    contentHeight: popup.fittedContentHeight(popupContent.implicitHeight)

    PopupContent {
      id: popupContent
      host: root
      strings: strings
    }
  }
}
