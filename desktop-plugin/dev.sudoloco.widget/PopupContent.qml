import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui

Column {
  id: root

  required property var host
  required property var strings
  property bool manualQR: false
  property bool devicesExpanded: false
  property int lastPeerCount: 0

  readonly property bool hostOnline: root.host.daemonRunning || root.host.irohNodeId !== ""
  readonly property bool showQRNow: root.hostOnline && (root.manualQR || root.host.pairedPeers.length === 0)

  width: parent ? parent.width : Style.space(320)
  spacing: Style.space(10)

  Connections {
    target: root.host
    function onPairedPeersChanged() {
      var n = root.host.pairedPeers.length
      if (n > root.lastPeerCount && n > 0) {
        root.manualQR = false
      }
      root.lastPeerCount = n
    }
    function onPopupOpenChanged() {
      if (root.host.popupOpen && root.hostOnline && root.host.pairedPeers.length === 0 && root.host.qrImagePath === "") {
        root.host.regenerateQr()
      }
    }
  }

  // ---- 1. Header Row (Papi Sombrero + SudoLoco + Running Switch) ----
  Item {
    id: headerRow
    width: parent.width
    height: Math.max(headerLeft.implicitHeight, headerRight.implicitHeight, Style.space(34))

    Row {
      id: headerLeft
      anchors.left: parent.left
      anchors.right: headerRight.left
      anchors.rightMargin: Style.spacing.sm
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.space(9)

      PapiMark {
        width: Style.space(26)
        height: Style.space(26)
        strokeColor: Commons.Color.popups.text
        armed: root.hostOnline && root.host.meshArmed
        anchors.verticalCenter: parent.verticalCenter
      }

      Column {
        anchors.verticalCenter: parent.verticalCenter
        spacing: Style.space(1)

        Text {
          textFormat: Text.PlainText
          text: root.strings.t("header.title")
          color: Commons.Color.popups.text
          font.family: Style.font.family
          font.pixelSize: Style.font.subtitle
          font.bold: true
        }

        Text {
          textFormat: Text.PlainText
          text: !root.hostOnline
            ? root.strings.t("mesh.mode.offline")
            : (root.host.workerUrl !== "" ? root.strings.t("mesh.mode.worker") : root.strings.t("mesh.mode.direct"))
          color: Qt.darker(Commons.Color.popups.text, 1.45)
          font.family: Style.font.family
          font.pixelSize: Style.font.caption
        }
      }
    }

    Row {
      id: headerRight
      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.space(8)

      Text {
        textFormat: Text.PlainText
        text: !root.hostOnline
          ? root.strings.t("header.status.offline")
          : (root.host.meshArmed ? root.strings.t("header.status.armed") : root.strings.t("header.status.paused"))
        color: root.hostOnline ? Commons.Color.popups.text : Qt.darker(Commons.Color.popups.text, 1.45)
        font.family: Style.font.family
        font.pixelSize: Style.font.bodySmall
        font.bold: true
        anchors.verticalCenter: parent.verticalCenter
      }

      ToggleSwitch {
        id: armedSwitch
        anchors.verticalCenter: parent.verticalCenter
        checked: root.hostOnline && root.host.meshArmed
        busy: root.host.busyAction
        enabled: root.hostOnline
        rounded: true
        foreground: Commons.Color.popups.text
        accent: Commons.Color.accent
        onToggled: root.host.toggleSetting("armed", root.host.meshArmed ? "false" : "true")
      }
    }
  }

  PanelSeparator { foreground: Commons.Color.popups.text; strength: 0.10 }

  // ---- 2. Paired Devices Card (click to expand devices) ----
  BorderSurface {
    id: devicesCard
    visible: root.hostOnline
    width: parent.width
    implicitHeight: devicesCol.implicitHeight + Style.space(20)
    color: Style.normalFillFor(Commons.Color.popups.text, Commons.Color.accent)
    borderSpec: Border.controlSpec("normal", Commons.Color.popups.border, Commons.Color.accent)
    radius: Style.space(12)

    Column {
      id: devicesCol
      anchors.left: parent.left
      anchors.right: parent.right
      anchors.top: parent.top
      anchors.margins: Style.space(10)
      spacing: Style.space(8)

      Item {
        width: parent.width
        height: Math.max(devTextCol.implicitHeight, Style.space(40))

        MouseArea {
          anchors.fill: parent
          cursorShape: root.host.pairedPeers.length > 0 ? Qt.PointingHandCursor : Qt.ArrowCursor
          onClicked: {
            if (root.host.pairedPeers.length > 0) {
              root.devicesExpanded = !root.devicesExpanded
            }
          }
        }

        Text {
          id: meshGlyph
          textFormat: Text.PlainText
          anchors.left: parent.left
          anchors.verticalCenter: parent.verticalCenter
          text: "\u{F0317}"
          color: Qt.darker(Commons.Color.popups.text, 1.35)
          font.family: Style.font.family
          font.pixelSize: Style.space(20)
        }

        Column {
          id: devTextCol
          anchors.left: meshGlyph.right
          anchors.leftMargin: Style.space(10)
          anchors.right: devRight.left
          anchors.rightMargin: Style.space(8)
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(1)

          Text {
            textFormat: Text.PlainText
            text: root.strings.t("mesh.peers")
            color: Qt.darker(Commons.Color.popups.text, 1.45)
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }

          Text {
            textFormat: Text.PlainText
            width: parent.width
            elide: Text.ElideRight
            text: {
              var n = root.host.pairedPeers.length
              if (n === 0) return root.strings.t("mesh.peers.ready")
              if (n === 1) return root.strings.t("mesh.peers.one")
              return root.strings.t("mesh.peers.many").arg(n)
            }
            color: Commons.Color.popups.text
            font.family: Style.font.family
            font.pixelSize: Style.font.body
            font.bold: true
          }

          Text {
            textFormat: Text.PlainText
            width: parent.width
            elide: Text.ElideRight
            text: (root.host.hostName !== "" ? root.host.hostName : "Linux")
              + (root.host.irohNodeId !== "" ? (" · " + root.host.shortNodeId(root.host.irohNodeId)) : "")
            color: Qt.darker(Commons.Color.popups.text, 1.45)
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }
        }

        Row {
          id: devRight
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(6)

          Rectangle {
            width: Style.space(8)
            height: width
            radius: width / 2
            color: !root.hostOnline
              ? Commons.Color.urgent
              : (root.host.meshArmed ? Commons.Color.accent : Commons.Color.warning)
            anchors.verticalCenter: parent.verticalCenter
          }

          Text {
            visible: root.host.pairedPeers.length > 0
            textFormat: Text.PlainText
            text: root.devicesExpanded ? "\u{F0140}" : "\u{F0142}"
            color: Qt.darker(Commons.Color.popups.text, 1.6)
            font.family: Style.font.family
            font.pixelSize: Style.font.bodySmall
            anchors.verticalCenter: parent.verticalCenter
          }
        }
      }

      // Expanded paired peers list
      Column {
        visible: root.devicesExpanded && root.host.pairedPeers.length > 0
        width: parent.width
        spacing: Style.space(6)

        PanelSeparator { foreground: Commons.Color.popups.text; strength: 0.08 }

        Repeater {
          model: root.host.pairedPeers

          Item {
            required property var modelData
            width: devicesCol.width
            height: Math.max(peerName.implicitHeight, peerTag.implicitHeight)

            Text {
              id: peerName
              textFormat: Text.PlainText
              anchors.left: parent.left
              anchors.right: peerTag.left
              anchors.rightMargin: Style.space(8)
              anchors.verticalCenter: parent.verticalCenter
              elide: Text.ElideRight
              text: "\u{F011C}  " + modelData.deviceName
              color: Commons.Color.popups.text
              font.family: Style.font.family
              font.pixelSize: Style.font.bodySmall
              font.bold: true
            }

            Text {
              id: peerTag
              textFormat: Text.PlainText
              anchors.right: parent.right
              anchors.verticalCenter: parent.verticalCenter
              text: modelData.passkeyEnrolled ? root.strings.t("mesh.peer.passkey") : root.strings.t("mesh.peer.paired")
              color: modelData.passkeyEnrolled ? root.host.onlineColor : Qt.darker(Commons.Color.popups.text, 1.45)
              font.family: Style.font.family
              font.pixelSize: Style.font.caption
            }
          }
        }
      }
    }
  }

  // ---- 2B. Inline Pairing Confirmation Card ----
  BorderSurface {
    id: pairConfirmCard
    visible: root.host.pendingPairFingerprint !== ""
    width: parent.width
    implicitHeight: pairConfirmCol.implicitHeight + Style.space(20)
    color: Style.normalFillFor(Commons.Color.accent, Commons.Color.accent)
    borderSpec: Border.controlSpec("normal", Commons.Color.popups.border, Commons.Color.accent)
    radius: Style.space(12)

    Column {
      id: pairConfirmCol
      anchors.left: parent.left
      anchors.right: parent.right
      anchors.top: parent.top
      anchors.margins: Style.space(10)
      spacing: Style.space(6)

      Text {
        textFormat: Text.PlainText
        width: parent.width
        text: root.strings.t("pair.confirm.title")
        color: Commons.Color.popups.text
        font.family: Style.font.family
        font.pixelSize: Style.font.body
        font.bold: true
      }

      Text {
        textFormat: Text.PlainText
        width: parent.width
        wrapMode: Text.WordWrap
        text: root.strings.t("pair.confirm.subtitle")
        color: Qt.darker(Commons.Color.popups.text, 1.35)
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
      }

      Text {
        visible: root.host.pendingPairPeer !== ""
        textFormat: Text.PlainText
        width: parent.width
        elide: Text.ElideRight
        text: "Device: " + root.host.shortNodeId(root.host.pendingPairPeer)
        color: Commons.Color.popups.text
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
      }

      Text {
        textFormat: Text.PlainText
        width: parent.width
        elide: Text.ElideRight
        text: "Fingerprint: " + root.host.shortNodeId(root.host.pendingPairFingerprint)
        color: Commons.Color.popups.text
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
        font.bold: true
      }

      Row {
        width: parent.width
        spacing: Style.spacing.controlGap

        Rectangle {
          width: Math.floor((parent.width - parent.spacing) / 2)
          height: Style.space(32)
          radius: Style.space(8)
          color: root.host.onlineColor
          opacity: root.host.busyAction ? 0.5 : (approveArea.containsMouse ? 0.88 : 1.0)

          Text {
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: root.strings.t("pair.confirm.approve")
            color: "#0e0d0c"
            font.family: Style.font.family
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }

          MouseArea {
            id: approveArea
            anchors.fill: parent
            hoverEnabled: true
            enabled: !root.host.busyAction
            cursorShape: Qt.PointingHandCursor
            onClicked: root.host.decidePendingPair(true)
          }
        }

        Rectangle {
          width: Math.ceil((parent.width - parent.spacing) / 2)
          height: Style.space(32)
          radius: Style.space(8)
          color: Commons.Color.urgent
          opacity: root.host.busyAction ? 0.5 : (denyArea.containsMouse ? 0.88 : 1.0)

          Text {
            anchors.centerIn: parent
            textFormat: Text.PlainText
            text: root.strings.t("pair.confirm.deny")
            color: "#ffffff"
            font.family: Style.font.family
            font.pixelSize: Style.font.bodySmall
            font.bold: true
          }

          MouseArea {
            id: denyArea
            anchors.fill: parent
            hoverEnabled: true
            enabled: !root.host.busyAction
            cursorShape: Qt.PointingHandCursor
            onClicked: root.host.decidePendingPair(false)
          }
        }
      }
    }
  }

  // ---- 2C. Agent Stopped Setup Card ----
  BorderSurface {
    id: agentStoppedCard
    visible: root.hostOnline && !root.host.agentRunning
    width: parent.width
    implicitHeight: agentStoppedCol.implicitHeight + Style.space(20)
    color: Style.normalFillFor(Commons.Color.warning, Commons.Color.warning)
    borderSpec: Border.controlSpec("normal", Commons.Color.popups.border, Commons.Color.warning)
    radius: Style.space(12)

    Column {
      id: agentStoppedCol
      anchors.left: parent.left
      anchors.right: parent.right
      anchors.top: parent.top
      anchors.margins: Style.space(10)
      spacing: Style.space(6)

      Text {
        textFormat: Text.PlainText
        width: parent.width
        text: root.strings.t("agent.stopped.title")
        color: Commons.Color.warning
        font.family: Style.font.family
        font.pixelSize: Style.font.bodySmall
        font.bold: true
      }

      Text {
        textFormat: Text.PlainText
        width: parent.width
        wrapMode: Text.WordWrap
        text: root.strings.t("agent.stopped.subtitle")
        color: Qt.darker(Commons.Color.popups.text, 1.35)
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
      }

      Button {
        width: parent.width
        text: root.host.sanitizePlainText(root.strings.t("agent.stopped.action"), 32)
        fontSize: Style.font.bodySmall
        bordered: true
        radius: Style.space(8)
        enabled: !root.host.busyAction
        onClicked: root.host.startAgent()
      }
    }
  }

  // ---- 3A. Scan QR Code Card (full-width + 4 corner brackets + rotating SudoLoco emblem) ----
  BorderSurface {
    id: qrCard
    visible: root.showQRNow
    width: parent.width
    implicitHeight: qrCol.implicitHeight + Style.space(20)
    color: Style.normalFillFor(Commons.Color.popups.text, Commons.Color.accent)
    borderSpec: Border.controlSpec("normal", Commons.Color.popups.border, Commons.Color.accent)
    radius: Style.space(12)

    Column {
      id: qrCol
      anchors.left: parent.left
      anchors.right: parent.right
      anchors.top: parent.top
      anchors.margins: Style.space(10)
      spacing: Style.space(7)

      // Full-width 4-corner scanner bracket frame + rounded ivory QR container
      Item {
        width: parent.width
        height: width
        anchors.horizontalCenter: parent.horizontalCenter

        Canvas {
          anchors.fill: parent
          onPaint: {
            var ctx = getContext("2d")
            ctx.reset()
            var inset = 2.5
            var r = 14
            var arm = 22
            var w = width
            var h = height
            ctx.strokeStyle = Qt.rgba(0.74, 0.64, 0.44, 0.78)
            ctx.lineWidth = 2.6
            ctx.lineCap = "round"
            ctx.lineJoin = "round"

            // Top-left
            ctx.beginPath()
            ctx.moveTo(inset, inset + r + arm)
            ctx.lineTo(inset, inset + r)
            ctx.arcTo(inset, inset, inset + r, inset, r)
            ctx.lineTo(inset + r + arm, inset)
            ctx.stroke()

            // Top-right
            ctx.beginPath()
            ctx.moveTo(w - inset - r - arm, inset)
            ctx.lineTo(w - inset - r, inset)
            ctx.arcTo(w - inset, inset, w - inset, inset + r, r)
            ctx.lineTo(w - inset, inset + r + arm)
            ctx.stroke()

            // Bottom-right
            ctx.beginPath()
            ctx.moveTo(w - inset, h - inset - r - arm)
            ctx.lineTo(w - inset, h - inset - r)
            ctx.arcTo(w - inset, h - inset, w - inset - r, h - inset, r)
            ctx.lineTo(w - inset - r - arm, h - inset)
            ctx.stroke()

            // Bottom-left
            ctx.beginPath()
            ctx.moveTo(inset + r + arm, h - inset)
            ctx.lineTo(inset + r, h - inset)
            ctx.arcTo(inset, h - inset, inset, h - inset - r, r)
            ctx.lineTo(inset, h - inset - r - arm)
            ctx.stroke()
          }
        }

        Rectangle {
          width: parent.width - Style.space(14)
          height: width
          anchors.centerIn: parent
          radius: Style.space(10)
          color: "#fffbf2"
          clip: true

          Image {
            id: qrImage
            anchors.fill: parent
            anchors.margins: Style.space(2)
            fillMode: Image.PreserveAspectFit
            cache: false
            asynchronous: false
            smooth: false
            source: root.host.isValidQrPath(root.host.qrImagePath)
              ? ("file://" + root.host.qrImagePath)
              : ""
          }

          // Centered rotating SudoLoco medallion (Papi sombrero, taco, tequila, chili)
          Rectangle {
            visible: qrImage.status === Image.Ready
            width: Math.round(parent.width * 0.19)
            height: width
            radius: width / 2
            anchors.centerIn: parent
            color: "#0e0d0c"
            border.width: 2
            border.color: "#dfb042"

            readonly property var badges: ["PAPI", "\u{1F32E}", "\u{1F943}", "\u{1F336}"]
            readonly property string currentBadge: badges[root.host.qrRevision % badges.length]

            PapiMark {
              visible: parent.currentBadge === "PAPI"
              anchors.centerIn: parent
              width: Math.round(parent.width * 0.68)
              height: width
              strokeColor: "#f5edda"
              armed: true
            }

            Text {
              visible: parent.currentBadge !== "PAPI"
              anchors.centerIn: parent
              text: parent.currentBadge
              font.pixelSize: Math.round(parent.width * 0.6)
            }
          }

          Text {
            textFormat: Text.PlainText
            visible: qrImage.status !== Image.Ready
            anchors.centerIn: parent
            width: parent.width - Style.space(16)
            horizontalAlignment: Text.AlignHCenter
            wrapMode: Text.WordWrap
            text: root.host.statusError || root.strings.t("qr.generating")
            color: "#333333"
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }
        }
      }

      Text {
        visible: root.host.irohNodeId !== ""
        textFormat: Text.PlainText
        width: parent.width
        horizontalAlignment: Text.AlignHCenter
        text: "Confirm " + root.host.shortNodeId(root.host.irohNodeId)
        color: Qt.darker(Commons.Color.popups.text, 1.45)
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
      }

      Row {
        width: parent.width
        spacing: Style.spacing.controlGap

        Button {
          width: Math.floor((parent.width - parent.spacing) / 2)
          text: root.host.sanitizePlainText(root.host.copiedRecently ? root.strings.t("qr.copied") : root.strings.t("qr.copy"), 32)
          fontSize: Style.font.bodySmall
          bordered: true
          radius: Style.space(8)
          selected: root.host.copiedRecently
          onClicked: root.host.copyPairingUrl()
        }

        Button {
          width: Math.ceil((parent.width - parent.spacing) / 2)
          text: root.host.sanitizePlainText(root.strings.t("qr.new"), 32)
          fontSize: Style.font.bodySmall
          bordered: true
          radius: Style.space(8)
          onClicked: root.host.regenerateQr()
        }
      }
    }
  }

  // ---- 3B. Controls Card (shown when paired & QR hidden) ----
  BorderSurface {
    id: controlsCard
    visible: root.hostOnline && !root.showQRNow
    width: parent.width
    implicitHeight: ctrlCol.implicitHeight + Style.space(20)
    color: Style.normalFillFor(Commons.Color.popups.text, Commons.Color.accent)
    borderSpec: Border.controlSpec("normal", Commons.Color.popups.border, Commons.Color.accent)
    radius: Style.space(12)

    Column {
      id: ctrlCol
      anchors.left: parent.left
      anchors.right: parent.right
      anchors.top: parent.top
      anchors.margins: Style.space(10)
      spacing: Style.space(8)

      // Forward Notifications
      Item {
        width: parent.width
        height: Math.max(fwdLabel.implicitHeight, fwdSwitch.implicitHeight)

        Text {
          id: fwdLabel
          textFormat: Text.PlainText
          anchors.left: parent.left
          anchors.verticalCenter: parent.verticalCenter
          text: root.strings.t("toggle.forward.label")
          color: Commons.Color.popups.text
          font.family: Style.font.family
          font.pixelSize: Style.font.bodySmall
          font.bold: true
        }

        ToggleSwitch {
          id: fwdSwitch
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          checked: root.host.forwardEnabled
          busy: root.host.busyAction
          rounded: true
          foreground: Commons.Color.popups.text
          accent: Commons.Color.accent
          onToggled: root.host.toggleSetting("forward", root.host.forwardEnabled ? "false" : "true")
        }
      }

      PanelSeparator { foreground: Commons.Color.popups.text; strength: 0.08 }

      // Live Peek / Screenshots mode selector
      Item {
        width: parent.width
        height: Math.max(peekLabel.implicitHeight, peekRow.implicitHeight)

        Text {
          id: peekLabel
          textFormat: Text.PlainText
          anchors.left: parent.left
          anchors.verticalCenter: parent.verticalCenter
          text: root.strings.t("toggle.screenshots.label")
          color: Commons.Color.popups.text
          font.family: Style.font.family
          font.pixelSize: Style.font.bodySmall
          font.bold: true
        }

        Row {
          id: peekRow
          anchors.right: parent.right
          anchors.verticalCenter: parent.verticalCenter
          spacing: Style.space(4)

          Repeater {
            model: [
              { key: "off", label: root.strings.t("toggle.screenshots.off") },
              { key: "window", label: root.strings.t("toggle.screenshots.window") },
              { key: "display", label: root.strings.t("toggle.screenshots.display") }
            ]

            Button {
              required property var modelData
              text: modelData.label
              fontSize: Style.font.caption
              horizontalPadding: Style.space(7)
              verticalPadding: Style.space(3)
              bordered: true
              radius: Style.space(6)
              selected: root.host.screenshotMode === modelData.key
              onClicked: root.host.toggleSetting("screenshots", modelData.key)
            }
          }
        }
      }

      Text {
        visible: !root.host.grimAvailable
        textFormat: Text.PlainText
        width: parent.width
        wrapMode: Text.WordWrap
        text: root.strings.t("hint.installGrim")
        color: Commons.Color.warning
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
      }

      PanelSeparator {
        visible: root.host.pairedPeers.length > 0 && root.host.notifySendAvailable
        foreground: Commons.Color.popups.text
        strength: 0.08
      }

      Button {
        visible: root.host.pairedPeers.length > 0 && root.host.notifySendAvailable
        width: parent.width
        text: root.host.sanitizePlainText(
          root.host.testNotifySent
            ? root.strings.t("notify.test.sent")
            : root.strings.t("notify.test.button"), 36)
        fontSize: Style.font.bodySmall
        bordered: true
        radius: Style.space(8)
        selected: root.host.testNotifySent
        onClicked: root.host.sendTestNotification()
      }
    }
  }

  // ---- 4. Adaptive Fingerprint Card (ONLY shown when fprintd detects hardware) ----
  BorderSurface {
    id: biometricCard
    visible: root.hostOnline && !root.showQRNow && root.host.fingerprintAvailable
    width: parent.width
    implicitHeight: bioCol.implicitHeight + Style.space(24)
    color: Style.normalFillFor(Commons.Color.popups.text, Commons.Color.accent)
    borderSpec: Border.controlSpec("normal", Commons.Color.popups.border, Commons.Color.accent)
    radius: Style.space(12)

    Column {
      id: bioCol
      anchors.left: parent.left
      anchors.right: parent.right
      anchors.top: parent.top
      anchors.margins: Style.space(12)
      spacing: Style.space(6)

      Rectangle {
        width: Style.space(36)
        height: Style.space(36)
        radius: width / 2
        color: "#ffffff"
        anchors.horizontalCenter: parent.horizontalCenter

        Text {
          textFormat: Text.PlainText
          anchors.centerIn: parent
          text: "\u{F0237}"
          color: "#e91e63"
          font.family: Style.font.family
          font.pixelSize: Style.space(22)
        }
      }

      Text {
        textFormat: Text.PlainText
        width: parent.width
        horizontalAlignment: Text.AlignHCenter
        text: root.strings.t("bio.title")
        color: Commons.Color.popups.text
        font.family: Style.font.family
        font.pixelSize: Style.font.body
        font.bold: true
      }

      Text {
        textFormat: Text.PlainText
        width: parent.width
        horizontalAlignment: Text.AlignHCenter
        wrapMode: Text.WordWrap
        text: root.host.biometricStatus !== ""
          ? root.host.biometricStatus
          : (root.host.fingerprintEnrolled ? root.strings.t("bio.subtitle") : root.strings.t("bio.unenrolled"))
        color: Qt.darker(Commons.Color.popups.text, 1.45)
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
      }

      Button {
        visible: root.host.fingerprintEnrolled
        anchors.horizontalCenter: parent.horizontalCenter
        text: root.strings.t("bio.button")
        fontSize: Style.font.bodySmall
        bordered: true
        radius: Style.space(8)
        enabled: !root.host.busyVerify
        onClicked: root.host.verifyFingerprint()
      }
    }
  }

  // Optional warning / offline note
  BorderSurface {
    visible: root.host.permissionNote !== "" || root.host.statusError !== ""
    width: parent.width
    implicitHeight: noteText.implicitHeight + Style.spacing.md * 2
    color: Style.normalFillFor(Commons.Color.warning, Commons.Color.warning)
    borderSpec: Border.controlSpec("normal", Commons.Color.popups.border, Commons.Color.warning)
    radius: Style.space(10)

    Text {
      id: noteText
      textFormat: Text.PlainText
      anchors.left: parent.left
      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      anchors.leftMargin: Style.spacing.md
      anchors.rightMargin: Style.spacing.md
      wrapMode: Text.WordWrap
      text: root.host.statusError !== "" ? root.host.statusError : root.host.permissionNote
      color: Commons.Color.warning
      font.family: Style.font.family
      font.pixelSize: Style.font.caption
    }
  }

  PanelSeparator { foreground: Commons.Color.popups.text; strength: 0.10 }

  // ---- 5. Footer Actions ----
  Column {
    width: parent.width
    spacing: Style.space(4)

    Item {
      width: parent.width
      height: Style.space(22)

      Text {
        textFormat: Text.PlainText
        anchors.left: parent.left
        anchors.leftMargin: Style.space(4)
        anchors.verticalCenter: parent.verticalCenter
        text: root.strings.t("footer.version")
        color: Commons.Color.popups.text
        font.family: Style.font.family
        font.pixelSize: Style.font.bodySmall
      }

      Text {
        textFormat: Text.PlainText
        anchors.right: parent.right
        anchors.rightMargin: Style.space(4)
        anchors.verticalCenter: parent.verticalCenter
        text: root.strings.t("footer.upToDate")
        color: Qt.darker(Commons.Color.popups.text, 1.45)
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
      }
    }

    Button {
      visible: root.hostOnline
      width: parent.width
      iconText: "\u{F0432}"
      iconSize: Style.font.body
      text: root.host.sanitizePlainText(
        (root.showQRNow && root.host.pairedPeers.length > 0)
          ? root.strings.t("pair.hide")
          : root.strings.t("pair.open"), 48)
      fontSize: Style.font.bodySmall
      bordered: false
      radius: Style.space(6)
      onClicked: {
        if (root.showQRNow && root.host.pairedPeers.length > 0) {
          root.manualQR = false
        } else {
          root.manualQR = true
          root.host.regenerateQr()
        }
      }
    }

    Button {
      width: parent.width
      iconText: "\u{F0450}"
      iconSize: Style.font.body
      iconSpinning: root.host.busyStatus
      text: root.host.sanitizePlainText(root.strings.t("header.refresh"), 48)
      fontSize: Style.font.bodySmall
      bordered: false
      radius: Style.space(6)
      onClicked: root.host.refreshStatus()
    }
  }
}
