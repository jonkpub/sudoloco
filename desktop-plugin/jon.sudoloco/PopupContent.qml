import QtQuick
import qs.Commons
import qs.Commons as Commons
import qs.Ui

Column {
  id: root

  required property var host
  required property var strings

  width: parent ? parent.width : Style.space(310)
  spacing: Style.spacing.md

  // ---- Top Header Row ----
  Item {
    id: headerRow
    width: parent.width
    height: Math.max(titleGroup.implicitHeight, headerControls.implicitHeight)

    Row {
      id: titleGroup
      anchors.left: parent.left
      anchors.right: headerControls.left
      anchors.rightMargin: Style.spacing.controlGap
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.spacing.md

      Text {
        textFormat: Text.PlainText
        text: "\u{F0237}"
        color: root.host.meshArmed ? Commons.Color.accent : Commons.Color.urgent
        font.family: Style.font.family
        font.pixelSize: Style.font.icon
        anchors.verticalCenter: parent.verticalCenter
      }

      Text {
        textFormat: Text.PlainText
        text: root.strings.t("header.title")
        color: Commons.Color.popups.text
        font.family: Style.font.family
        font.pixelSize: Style.font.subtitle
        font.bold: true
        anchors.verticalCenter: parent.verticalCenter
      }

      BorderSurface {
        visible: root.host.demoPreview
        color: Style.normalFillFor(Commons.Color.warning, Commons.Color.warning)
        borderSpec: Border.controlSpec("normal", Commons.Color.warning, Commons.Color.warning)
        radius: Style.cornerRadius > 0 ? Math.round(height / 2) : 0
        implicitWidth: previewLabel.implicitWidth + Style.space(10)
        implicitHeight: previewLabel.implicitHeight + Style.space(4)
        anchors.verticalCenter: parent.verticalCenter

        Text {
          id: previewLabel
          textFormat: Text.PlainText
          anchors.centerIn: parent
          text: root.strings.t("header.preview")
          color: Commons.Color.warning
          font.family: Style.font.family
          font.pixelSize: Style.font.caption
          font.bold: true
        }
      }
    }

    Row {
      id: headerControls
      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.spacing.sm

      BorderSurface {
        id: armedPill
        readonly property color pillColor: root.host.meshArmed ? root.host.onlineColor : Commons.Color.urgent
        color: Style.normalFillFor(pillColor, pillColor)
        borderSpec: Border.controlSpec("normal", pillColor, pillColor)
        radius: Style.cornerRadius > 0 ? Math.round(height / 2) : 0
        implicitWidth: pillRow.implicitWidth + Style.space(14)
        implicitHeight: pillRow.implicitHeight + Style.space(6)
        anchors.verticalCenter: parent.verticalCenter

        Row {
          id: pillRow
          anchors.centerIn: parent
          spacing: Style.space(5)

          Rectangle {
            width: Math.max(5, Style.space(6))
            height: width
            radius: width / 2
            color: armedPill.pillColor
            anchors.verticalCenter: parent.verticalCenter
          }

          Text {
            textFormat: Text.PlainText
            text: root.host.meshArmed ? root.strings.t("header.status.armed") : root.strings.t("header.status.paused")
            color: armedPill.pillColor
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
            font.bold: true
            anchors.verticalCenter: parent.verticalCenter
          }
        }
      }

      Button {
        id: refreshBtn
        iconText: "\u{F0450}"
        iconSize: Style.font.body
        iconSpinning: root.host.busyStatus
        bordered: true
        horizontalPadding: Style.space(6)
        verticalPadding: Style.space(4)
        tooltipText: root.host.sanitizePlainText(root.strings.t("header.refresh"), 64)
        anchors.verticalCenter: parent.verticalCenter
        onClicked: root.host.refreshStatus()
      }
    }
  }

  PanelSeparator { foreground: Commons.Color.popups.text }

  // ---- iroh Mesh Section ----
  PanelSectionHeader {
    width: parent.width
    foreground: Commons.Color.popups.text
    text: root.strings.t("section.mesh")
  }

  BorderSurface {
    id: meshCard
    width: parent.width
    implicitHeight: meshCol.implicitHeight + Style.spacing.lg * 2
    color: Style.normalFillFor(Commons.Color.popups.text, Commons.Color.accent)
    borderSpec: Border.controlSpec("normal", Commons.Color.popups.text, Commons.Color.accent)
    radius: Style.cornerRadius

    Column {
      id: meshCol
      anchors.left: parent.left
      anchors.right: parent.right
      anchors.top: parent.top
      anchors.margins: Style.spacing.lg
      spacing: Style.spacing.sm

      // NodeID row
      Item {
        width: parent.width
        height: Math.max(nodeLabel.implicitHeight, nodeVal.implicitHeight)

        Text {
          id: nodeLabel
          textFormat: Text.PlainText
          anchors.left: parent.left
          anchors.verticalCenter: parent.verticalCenter
          text: root.strings.t("mesh.nodeId")
          color: Qt.darker(Commons.Color.popups.text, 1.45)
          font.family: Style.font.family
          font.pixelSize: Style.font.bodySmall
        }

        Text {
          id: nodeVal
          textFormat: Text.PlainText
          anchors.right: parent.right
          anchors.left: nodeLabel.right
          anchors.leftMargin: Style.spacing.controlGap
          anchors.verticalCenter: parent.verticalCenter
          horizontalAlignment: Text.AlignRight
          elide: Text.ElideRight
          text: root.host.irohNodeId !== ""
            ? (root.host.hostName !== "" ? root.host.hostName + " · " + root.host.shortNodeId(root.host.irohNodeId) : root.host.shortNodeId(root.host.irohNodeId))
            : "—"
          color: Commons.Color.popups.text
          font.family: Style.font.family
          font.pixelSize: Style.font.bodySmall
          font.bold: true
        }
      }

      // Worker / Control Plane row
      Item {
        width: parent.width
        height: Math.max(modeLabel.implicitHeight, modeVal.implicitHeight)

        Text {
          id: modeLabel
          textFormat: Text.PlainText
          anchors.left: parent.left
          anchors.verticalCenter: parent.verticalCenter
          text: root.strings.t("mesh.controlPlane")
          color: Qt.darker(Commons.Color.popups.text, 1.45)
          font.family: Style.font.family
          font.pixelSize: Style.font.bodySmall
        }

        Text {
          id: modeVal
          textFormat: Text.PlainText
          anchors.right: parent.right
          anchors.left: modeLabel.right
          anchors.leftMargin: Style.spacing.controlGap
          anchors.verticalCenter: parent.verticalCenter
          horizontalAlignment: Text.AlignRight
          elide: Text.ElideRight
          text: {
            var modeStr = root.host.workerMode !== "" ? root.host.workerMode : root.strings.t("mesh.mode.direct")
            return root.host.v1Active ? modeStr + " · " + root.strings.t("mesh.v1Active") : modeStr
          }
          color: Commons.Color.popups.text
          font.family: Style.font.family
          font.pixelSize: Style.font.bodySmall
        }
      }

      PanelSeparator {
        foreground: Commons.Color.popups.text
        strength: 0.08
      }

      // Paired peers list
      Text {
        textFormat: Text.PlainText
        width: parent.width
        text: root.strings.t("mesh.peers")
        color: Qt.darker(Commons.Color.popups.text, 1.45)
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
        font.bold: true
      }

      Text {
        visible: root.host.pairedPeers.length === 0
        textFormat: Text.PlainText
        width: parent.width
        wrapMode: Text.WordWrap
        text: root.strings.t("mesh.peers.empty")
        color: Qt.darker(Commons.Color.popups.text, 1.4)
        font.family: Style.font.family
        font.pixelSize: Style.font.bodySmall
      }

      Repeater {
        model: root.host.pairedPeers

        Item {
          required property var modelData
          width: meshCol.width
          height: Math.max(peerLeft.implicitHeight, peerBadge.implicitHeight)

          Row {
            id: peerLeft
            anchors.left: parent.left
            anchors.right: peerBadge.left
            anchors.rightMargin: Style.spacing.sm
            anchors.verticalCenter: parent.verticalCenter
            spacing: Style.spacing.md

            Rectangle {
              width: Math.max(6, Style.space(7))
              height: width
              radius: width / 2
              color: modelData.online ? root.host.onlineColor : Commons.Color.muted
              anchors.verticalCenter: parent.verticalCenter
            }

            Text {
              textFormat: Text.PlainText
              text: modelData.deviceName
              color: Commons.Color.popups.text
              font.family: Style.font.family
              font.pixelSize: Style.font.bodySmall
              font.bold: true
              elide: Text.ElideRight
              width: Math.min(implicitWidth, Math.max(40, peerLeft.width - Style.space(18)))
              anchors.verticalCenter: parent.verticalCenter
            }
          }

          Text {
            id: peerBadge
            textFormat: Text.PlainText
            anchors.right: parent.right
            anchors.verticalCenter: parent.verticalCenter
            text: (modelData.passkeyEnrolled ? root.strings.t("mesh.peer.passkey") : root.strings.t("mesh.peer.paired"))
              + (modelData.peerNodeId ? " · " + root.host.shortNodeId(modelData.peerNodeId) : "")
            color: Qt.darker(Commons.Color.popups.text, 1.4)
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
          }
        }
      }
    }
  }

  // Optional permission / helper note
  BorderSurface {
    visible: root.host.permissionNote !== "" || root.host.statusError !== ""
    width: parent.width
    implicitHeight: noteText.implicitHeight + Style.spacing.sm * 2
    color: Style.normalFillFor(Commons.Color.warning, Commons.Color.warning)
    borderSpec: Border.controlSpec("normal", Commons.Color.warning, Commons.Color.warning)
    radius: Style.cornerRadius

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

  PanelSeparator { foreground: Commons.Color.popups.text }

  // ---- Quick Toggles Section ----
  PanelSectionHeader {
    width: parent.width
    foreground: Commons.Color.popups.text
    text: root.strings.t("section.controls")
  }

  // Toggle 1: Remote sudo (Armed / Disarmed)
  Item {
    width: parent.width
    height: Math.max(armedTextCol.implicitHeight, armedSwitch.implicitHeight)

    Column {
      id: armedTextCol
      anchors.left: parent.left
      anchors.right: armedSwitch.left
      anchors.rightMargin: Style.spacing.controlGap
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.space(1)

      Text {
        textFormat: Text.PlainText
        width: parent.width
        elide: Text.ElideRight
        text: root.strings.t("toggle.armed.label")
        color: Commons.Color.popups.text
        font.family: Style.font.family
        font.pixelSize: Style.font.body
      }

      Text {
        textFormat: Text.PlainText
        width: parent.width
        elide: Text.ElideRight
        text: root.host.meshArmed ? root.strings.t("toggle.armed.on") : root.strings.t("toggle.armed.off")
        color: root.host.meshArmed ? root.host.onlineColor : Commons.Color.urgent
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
      }
    }

    ToggleSwitch {
      id: armedSwitch
      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      checked: root.host.meshArmed
      busy: root.host.busyAction
      foreground: Commons.Color.popups.text
      accent: Commons.Color.accent
      onToggled: root.host.toggleSetting("armed", root.host.meshArmed ? "false" : "true")
    }
  }

  // Toggle 2: Notification Forwarding (On / Muted)
  Item {
    width: parent.width
    height: Math.max(fwdTextCol.implicitHeight, fwdSwitch.implicitHeight)

    Column {
      id: fwdTextCol
      anchors.left: parent.left
      anchors.right: fwdSwitch.left
      anchors.rightMargin: Style.spacing.controlGap
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.space(1)

      Text {
        textFormat: Text.PlainText
        width: parent.width
        elide: Text.ElideRight
        text: root.strings.t("toggle.forward.label")
        color: Commons.Color.popups.text
        font.family: Style.font.family
        font.pixelSize: Style.font.body
      }

      Text {
        textFormat: Text.PlainText
        width: parent.width
        elide: Text.ElideRight
        text: root.host.forwardEnabled ? root.strings.t("toggle.forward.on") : root.strings.t("toggle.forward.off")
        color: Qt.darker(Commons.Color.popups.text, 1.4)
        font.family: Style.font.family
        font.pixelSize: Style.font.caption
      }
    }

    ToggleSwitch {
      id: fwdSwitch
      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      checked: root.host.forwardEnabled
      busy: root.host.busyAction
      foreground: Commons.Color.popups.text
      accent: Commons.Color.accent
      onToggled: root.host.toggleSetting("forward", root.host.forwardEnabled ? "false" : "true")
    }
  }

  // Toggle 3: Screenshots (Window / Display / Off)
  Item {
    width: parent.width
    height: Math.max(ssLabel.implicitHeight, ssSegmentRow.implicitHeight)

    Text {
      id: ssLabel
      textFormat: Text.PlainText
      anchors.left: parent.left
      anchors.right: ssSegmentRow.left
      anchors.rightMargin: Style.spacing.controlGap
      anchors.verticalCenter: parent.verticalCenter
      elide: Text.ElideRight
      text: root.strings.t("toggle.screenshots.label")
      color: Commons.Color.popups.text
      font.family: Style.font.family
      font.pixelSize: Style.font.body
    }

    Row {
      id: ssSegmentRow
      anchors.right: parent.right
      anchors.verticalCenter: parent.verticalCenter
      spacing: Style.spacing.xs

      Button {
        text: root.host.sanitizePlainText(root.strings.t("toggle.screenshots.window"), 20)
        fontSize: Style.font.caption
        horizontalPadding: Style.space(8)
        verticalPadding: Style.space(4)
        bordered: true
        selected: root.host.screenshotMode === "window"
        onClicked: root.host.toggleSetting("screenshots", "window")
      }

      Button {
        text: root.host.sanitizePlainText(root.strings.t("toggle.screenshots.display"), 20)
        fontSize: Style.font.caption
        horizontalPadding: Style.space(8)
        verticalPadding: Style.space(4)
        bordered: true
        selected: root.host.screenshotMode === "display"
        onClicked: root.host.toggleSetting("screenshots", "display")
      }

      Button {
        text: root.host.sanitizePlainText(root.strings.t("toggle.screenshots.off"), 20)
        fontSize: Style.font.caption
        horizontalPadding: Style.space(8)
        verticalPadding: Style.space(4)
        bordered: true
        selected: root.host.screenshotMode === "off"
        onClicked: root.host.toggleSetting("screenshots", "off")
      }
    }
  }

  PanelSeparator { foreground: Commons.Color.popups.text }

  // ---- Phone Setup QR Section ----
  PanelSectionHeader {
    width: parent.width
    foreground: Commons.Color.popups.text
    text: root.strings.t("section.pairing")
  }

  // White quiet-zone card wrapper around QR PNG so cameras scan cleanly on dark themes
  Rectangle {
    id: qrCard
    width: Style.space(148)
    height: Style.space(148)
    anchors.horizontalCenter: parent.horizontalCenter
    radius: Style.cornerRadius > 0 ? Math.min(Style.cornerRadius, Style.space(8)) : Style.space(6)
    color: "#ffffff"
    border.width: 1
    border.color: Qt.rgba(1, 1, 1, 0.2)

    Image {
      id: qrImage
      anchors.fill: parent
      anchors.margins: Style.space(8)
      fillMode: Image.PreserveAspectFit
      cache: false
      asynchronous: false
      smooth: false
      source: root.host.isValidQrPath(root.host.qrImagePath)
        ? ("file://" + root.host.qrImagePath + (root.host.qrRevision > 0 ? "" : ""))
        : ""
    }

    Text {
      textFormat: Text.PlainText
      visible: qrImage.status !== Image.Ready
      anchors.centerIn: parent
      width: parent.width - Style.space(16)
      horizontalAlignment: Text.AlignHCenter
      wrapMode: Text.WordWrap
      text: root.strings.t("qr.generating")
      color: "#222222"
      font.family: Style.font.family
      font.pixelSize: Style.font.caption
    }
  }

  Text {
    textFormat: Text.PlainText
    width: parent.width
    horizontalAlignment: Text.AlignHCenter
    wrapMode: Text.WordWrap
    text: root.strings.t("qr.steps")
    color: Qt.darker(Commons.Color.popups.text, 1.35)
    font.family: Style.font.family
    font.pixelSize: Style.font.caption
  }

  Row {
    id: qrButtonRow
    width: parent.width
    spacing: Style.spacing.controlGap

    Button {
      width: Math.floor((parent.width - parent.spacing) / 2)
      iconText: "\u{F0432}"
      iconSize: Style.font.body
      text: root.host.sanitizePlainText(root.strings.t("qr.new"), 32)
      fontSize: Style.font.bodySmall
      bordered: true
      onClicked: root.host.regenerateQr()
    }

    Button {
      width: Math.ceil((parent.width - parent.spacing) / 2)
      iconText: root.host.copiedRecently ? "\u{F012C}" : "\u{F018F}"
      iconSize: Style.font.body
      text: root.host.sanitizePlainText(root.host.copiedRecently ? root.strings.t("qr.copied") : root.strings.t("qr.copy"), 32)
      fontSize: Style.font.bodySmall
      bordered: true
      selected: root.host.copiedRecently
      onClicked: root.host.copyPairingUrl()
    }
  }
}
