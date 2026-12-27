// GPT for Safari icons for the signed application and Safari toolbar.
// Usage: swift scripts/make-icons.swift <extension icons dir> <AppIcon.appiconset dir>
import AppKit

func png(size: Int, to path: String, draw: (CGContext, CGFloat) -> Void) {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8,
                               samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    let ctx = NSGraphicsContext.current!.cgContext
    ctx.setShouldAntialias(true)
    draw(ctx, CGFloat(size))
    NSGraphicsContext.restoreGraphicsState()
    try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: path))
}

let space = CGColorSpaceCreateDeviceRGB()
func color(_ r: CGFloat, _ g: CGFloat, _ b: CGFloat, _ a: CGFloat = 1) -> CGColor { CGColor(red: r, green: g, blue: b, alpha: a) }

// One solid chat bubble with two lines cut out, including at toolbar sizes.
func bubble(_ ctx: CGContext, size: CGFloat, app: Bool) {
    ctx.saveGState()
    ctx.translateBy(x: size / 2, y: size / 2)
    let scale = size * (app ? 0.64 : 1) / 32
    ctx.scaleBy(x: scale, y: scale)
    ctx.translateBy(x: -16, y: -16)
    ctx.setFillColor(app ? color(1, 1, 1) : color(0, 0, 0))
    let path = CGMutablePath()
    path.move(to: CGPoint(x: 9, y: 29))
    path.addLine(to: CGPoint(x: 23, y: 29))
    path.addCurve(to: CGPoint(x: 30, y: 22), control1: CGPoint(x: 27.4, y: 29), control2: CGPoint(x: 30, y: 26.4))
    path.addLine(to: CGPoint(x: 30, y: 14))
    path.addCurve(to: CGPoint(x: 23, y: 7), control1: CGPoint(x: 30, y: 9.6), control2: CGPoint(x: 27.4, y: 7))
    path.addLine(to: CGPoint(x: 15, y: 7))
    path.addLine(to: CGPoint(x: 8.5, y: 2.2))
    path.addQuadCurve(to: CGPoint(x: 7, y: 3), control: CGPoint(x: 7, y: 1.2))
    path.addLine(to: CGPoint(x: 7, y: 7.2))
    path.addCurve(to: CGPoint(x: 2, y: 14), control1: CGPoint(x: 3.9, y: 8), control2: CGPoint(x: 2, y: 10.4))
    path.addLine(to: CGPoint(x: 2, y: 22))
    path.addCurve(to: CGPoint(x: 9, y: 29), control1: CGPoint(x: 2, y: 26.4), control2: CGPoint(x: 4.6, y: 29))
    path.closeSubpath()
    let lineHeight: CGFloat = size <= 32 ? 3.2 : 2.7
    for (y, width): (CGFloat, CGFloat) in [(21, 16), (15, 10)] {
        path.addRoundedRect(in: CGRect(x: 8, y: y - lineHeight / 2, width: width, height: lineHeight),
                            cornerWidth: lineHeight / 2, cornerHeight: lineHeight / 2)
    }
    ctx.addPath(path)
    ctx.fillPath(using: .evenOdd)
    ctx.restoreGState()
}

func drawAppIcon(_ ctx: CGContext, _ s: CGFloat) {
    // macOS icon grid: the body is ~80% of the canvas with continuous corners.
    let inset = s * 0.098
    let body = CGRect(x: inset, y: inset, width: s - 2 * inset, height: s - 2 * inset)
    let shape = CGPath(roundedRect: body, cornerWidth: body.width * 0.225, cornerHeight: body.width * 0.225, transform: nil)
    ctx.saveGState()
    ctx.setShadow(offset: CGSize(width: 0, height: -s * 0.012), blur: s * 0.03, color: color(0, 0, 0, 0.3))
    ctx.addPath(shape); ctx.setFillColor(color(0.08, 0.08, 0.08)); ctx.fillPath()
    ctx.restoreGState()
    ctx.saveGState()
    ctx.addPath(shape); ctx.clip()
    let bg = CGGradient(colorsSpace: space, colors: [color(0.21, 0.21, 0.21), color(0.08, 0.08, 0.08), color(0.015, 0.015, 0.015)] as CFArray, locations: [0, 0.5, 1])!
    ctx.drawLinearGradient(bg, start: CGPoint(x: body.minX, y: body.maxY), end: CGPoint(x: body.maxX, y: body.minY), options: [])
    let sheen = CGGradient(colorsSpace: space, colors: [color(1, 1, 1, 0.075), color(1, 1, 1, 0)] as CFArray, locations: [0, 1])!
    ctx.drawLinearGradient(sheen, start: CGPoint(x: s / 2, y: body.maxY), end: CGPoint(x: s / 2, y: body.midY), options: [])
    ctx.restoreGState()
    ctx.addPath(shape); ctx.setStrokeColor(color(1, 1, 1, 0.18)); ctx.setLineWidth(max(1, s * 0.004)); ctx.strokePath()
    bubble(ctx, size: s, app: true)
}

func drawMark(_ ctx: CGContext, _ s: CGFloat) {
    bubble(ctx, size: s, app: false)
}

let args = CommandLine.arguments
let extDir = args[1], appIconDir = args[2]
for sz in [48, 96, 128, 256, 512] { png(size: sz, to: "\(extDir)/icon-\(sz).png", draw: drawMark) }
for sz in [16, 32] { png(size: sz, to: "\(extDir)/toolbar-\(sz).png", draw: drawMark) }
for sz in [16, 32, 64, 128, 256, 512, 1024] { png(size: sz, to: "\(appIconDir)/app-\(sz).png", draw: drawAppIcon) }
