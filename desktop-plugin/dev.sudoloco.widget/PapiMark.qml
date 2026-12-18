import QtQuick

// Canonical 24x24 Papi-in-Face-ID-brackets mark matching crates/app/src/ui/marks.rs (FACE_ID)
// and macos/main.swift (Icons.sombrero).
Canvas {
  id: root
  property color strokeColor: "#ffffff"
  property bool armed: true

  implicitWidth: 20
  implicitHeight: 20

  onStrokeColorChanged: requestPaint()
  onArmedChanged: requestPaint()
  onWidthChanged: requestPaint()
  onHeightChanged: requestPaint()

  onPaint: {
    var ctx = getContext("2d")
    ctx.reset()
    var s = Math.min(width, height) / 24.0
    ctx.save()
    ctx.translate((width - 24 * s) / 2, (height - 24 * s) / 2)
    ctx.scale(s, s)
    ctx.strokeStyle = root.strokeColor
    ctx.fillStyle = root.strokeColor
    ctx.lineCap = "round"
    ctx.lineJoin = "round"
    ctx.globalAlpha = root.armed ? 1.0 : 0.45

    // 4 Face ID corner brackets
    ctx.lineWidth = 1.65
    var corners = [
      [1.75, 5.2, 1.75, 1.75, 5.2, 1.75],
      [18.8, 1.75, 22.25, 1.75, 22.25, 5.2],
      [22.25, 18.8, 22.25, 22.25, 18.8, 22.25],
      [5.2, 22.25, 1.75, 22.25, 1.75, 18.8]
    ]
    for (var i = 0; i < corners.length; i++) {
      var c = corners[i]
      ctx.beginPath()
      ctx.moveTo(c[0], c[1])
      ctx.quadraticCurveTo(c[2], c[3], c[4], c[5])
      ctx.stroke()
    }

    // Sombrero crown + upturned brim
    ctx.lineWidth = 1.55
    ctx.beginPath()
    ctx.moveTo(7.4, 8.9)
    ctx.bezierCurveTo(7.9, 5.2, 10.2, 4.1, 12.0, 4.1)
    ctx.bezierCurveTo(13.8, 4.1, 16.1, 5.2, 16.6, 8.9)
    ctx.stroke()

    ctx.beginPath()
    ctx.moveTo(4.0, 9.0)
    ctx.bezierCurveTo(3.8, 10.8, 7.6, 11.5, 12.0, 11.5)
    ctx.bezierCurveTo(16.4, 11.5, 20.2, 10.8, 20.0, 9.0)
    ctx.bezierCurveTo(18.0, 9.7, 15.2, 9.9, 12.0, 9.9)
    ctx.bezierCurveTo(8.8, 9.9, 6.0, 9.7, 4.0, 9.0)
    ctx.closePath()
    ctx.stroke()

    // Hatband zigzag
    ctx.lineWidth = 1.1
    ctx.beginPath()
    ctx.moveTo(7.8, 8.6)
    ctx.lineTo(9.4, 7.5)
    ctx.lineTo(10.8, 8.6)
    ctx.lineTo(12.0, 7.5)
    ctx.lineTo(13.2, 8.6)
    ctx.lineTo(14.6, 7.5)
    ctx.lineTo(16.2, 8.6)
    ctx.stroke()

    // Head outline
    ctx.lineWidth = 1.5
    ctx.beginPath()
    ctx.moveTo(7.9, 11.6)
    ctx.lineTo(7.9, 15.2)
    ctx.bezierCurveTo(7.9, 17.6, 9.7, 19.2, 12.0, 19.2)
    ctx.bezierCurveTo(14.3, 19.2, 16.1, 17.6, 16.1, 15.2)
    ctx.lineTo(16.1, 11.6)
    ctx.stroke()

    // Eyes
    ctx.beginPath()
    ctx.arc(10.1, 14.0, 0.85, 0, Math.PI * 2)
    ctx.fill()
    ctx.beginPath()
    ctx.arc(13.9, 14.0, 0.85, 0, Math.PI * 2)
    ctx.fill()

    // Handlebar mustache
    ctx.lineWidth = 1.25
    ctx.beginPath()
    ctx.moveTo(12.0, 15.7)
    ctx.bezierCurveTo(11.0, 15.3, 9.4, 15.5, 8.6, 16.6)
    ctx.bezierCurveTo(9.8, 16.8, 11.1, 16.5, 12.0, 16.0)
    ctx.bezierCurveTo(12.9, 16.5, 14.2, 16.8, 15.4, 16.6)
    ctx.bezierCurveTo(14.6, 15.5, 13.0, 15.3, 12.0, 15.7)
    ctx.closePath()
    ctx.fill()

    // Smile
    ctx.lineWidth = 1.15
    ctx.beginPath()
    ctx.moveTo(10.6, 17.3)
    ctx.quadraticCurveTo(12.0, 18.2, 13.4, 17.3)
    ctx.stroke()

    // Cuban-link chain + lock pendant
    ctx.lineWidth = 1.1
    ctx.beginPath()
    ctx.moveTo(8.5, 18.7)
    ctx.quadraticCurveTo(12.0, 21.1, 15.5, 18.7)
    ctx.stroke()
    ctx.fillRect(11.1, 20.1, 1.8, 1.8)

    ctx.restore()
  }
}
