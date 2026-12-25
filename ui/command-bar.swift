import AppKit
import Darwin
import Foundation

@_silgen_name("proc_pidpath")
private func c_proc_pidpath(_ pid: Int32, _ buffer: UnsafeMutableRawPointer, _ buffersize: UInt32) -> Int32

// MARK: - Protocol Models

struct BridgeRowMod: Decodable, Equatable {
    let subtitle: String
    let badge: String
    let iconSymbol: String
    let destructive: Bool?
}

struct BridgeRow: Decodable, Equatable {
    let uid: String
    let kind: String
    let title: String
    let subtitle: String
    let badge: String
    let badgeTone: String
    let iconType: String
    let iconSrc: String
    let iconTone: String
    let hint: String
    let autocomplete: String?
    let mods: [String: BridgeRowMod]?
}

struct BridgeToast: Decodable {
    let text: String
    let tone: String
}

struct BridgeIncoming: Decodable {
    let type: String
    let reqId: Int?
    let scope: String?
    let browserLabel: String?
    let resultCountLabel: String?
    let emptyPlaceholder: String?
    let selectIndex: Int?
    let rows: [BridgeRow]?
    let updateQuery: String?
    let toast: BridgeToast?
    let text: String?
    let tone: String?
}

// MARK: - Semantic Colours

private func semanticColor(for tone: String) -> NSColor {
    switch tone {
    case "green": return .systemGreen
    case "purple": return .systemPurple
    case "indigo": return .systemIndigo
    case "orange": return .systemOrange
    case "teal": return .systemTeal
    case "blue": return .systemBlue
    case "red": return .systemRed
    case "pink": return .systemPink
    default: return .secondaryLabelColor
    }
}

private func selectedBadgeColor(for tone: String) -> NSColor {
    switch tone {
    case "green":  return NSColor(srgbRed: 0.40, green: 1.00, blue: 0.60, alpha: 1.0)
    case "orange": return NSColor(srgbRed: 1.00, green: 0.79, blue: 0.30, alpha: 1.0)
    case "purple": return NSColor(srgbRed: 0.93, green: 0.47, blue: 1.00, alpha: 1.0)
    case "indigo": return NSColor(srgbRed: 0.76, green: 0.65, blue: 1.00, alpha: 1.0)
    case "teal":   return NSColor(srgbRed: 0.36, green: 0.93, blue: 1.00, alpha: 1.0)
    case "blue":   return NSColor(srgbRed: 0.48, green: 0.83, blue: 1.00, alpha: 1.0)
    case "pink":   return NSColor(srgbRed: 1.00, green: 0.54, blue: 0.77, alpha: 1.0)
    case "red":    return NSColor(srgbRed: 1.00, green: 0.54, blue: 0.50, alpha: 1.0)
    default:       return NSColor.white.withAlphaComponent(0.92)
    }
}

// MARK: - Single-Instance PID Toggle

private final class SingleInstanceGuard {
    private let cacheDirPath: String
    private let pidFileURL: URL
    private let lockFileURL: URL
    private let myPid = getpid()

    init() {
        let envCache = ProcessInfo.processInfo.environment["alfred_workflow_cache"] ?? ""
        let cachePath: String
        if !envCache.isEmpty {
            cachePath = envCache
        } else {
            cachePath = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent("Library/Caches/com.keyao.chrome-command-bar").path
        }
        try? FileManager.default.createDirectory(
            atPath: cachePath,
            withIntermediateDirectories: true,
            attributes: [.posixPermissions: 0o700]
        )
        self.cacheDirPath = cachePath
        self.pidFileURL = URL(fileURLWithPath: cachePath).appendingPathComponent("command-bar.pid")
        self.lockFileURL = URL(fileURLWithPath: cachePath).appendingPathComponent("command-bar.lock")
    }

    var cacheDir: String { cacheDirPath }

    /// Serializes concurrent cold starts so two instances never race PID handoff.
    func claimExclusiveInstance() {
        let lockFd = open(lockFileURL.path, O_CREAT | O_RDWR, 0o600)
        if lockFd >= 0 {
            _ = flock(lockFd, LOCK_EX)
        }
        defer {
            if lockFd >= 0 {
                _ = flock(lockFd, LOCK_UN)
                Darwin.close(lockFd)
            }
        }
        terminateExistingIfRunning()
        claim()
    }

    private func terminateExistingIfRunning() {
        guard let raw = try? String(contentsOf: pidFileURL, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
              let existingPid = Int32(raw),
              existingPid > 0,
              existingPid != myPid else {
            return
        }

        var pathBuf = [CChar](repeating: 0, count: 4096)
        let len = c_proc_pidpath(existingPid, &pathBuf, UInt32(pathBuf.count))
        if len > 0 {
            let procPath = String(cString: pathBuf)
            let procName = URL(fileURLWithPath: procPath).lastPathComponent
            if procName.hasPrefix("command-bar") && kill(existingPid, 0) == 0 {
                kill(existingPid, SIGTERM)
            }
        }
    }

    private func claim() {
        let tmpPath = pidFileURL.path + ".\(myPid).tmp"
        let fd = open(tmpPath, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { return }
        let content = "\(myPid)\n"
        _ = content.withCString { ptr in
            Darwin.write(fd, ptr, strlen(ptr))
        }
        Darwin.close(fd)
        if rename(tmpPath, pidFileURL.path) != 0 {
            unlink(tmpPath)
        }
    }

    func release() {
        if let raw = try? String(contentsOf: pidFileURL, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
           Int32(raw) == myPid {
            try? FileManager.default.removeItem(at: pidFileURL)
        }
    }
}

// MARK: - Custom Views

private final class CommandBarPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }
}

@available(macOS 26.0, *)
private final class LiquidGlassBackdropView: NSGlassEffectView {
    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        style = .regular
        updateGlassTint()
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        updateGlassTint()
    }

    private func updateGlassTint() {
        effectiveAppearance.performAsCurrentDrawingAppearance {
            let isDark = self.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            // Apple's built-in Liquid Glass tintColor preserves specular refraction & depth
            // while keeping list text crisp over busy webpages in both Light and Dark Mode.
            self.tintColor = isDark
                ? NSColor(calibratedWhite: 0.12, alpha: 0.46)
                : NSColor.white.withAlphaComponent(0.42)
        }
    }
}

private final class PillView: NSView {
    var fillColor: NSColor = .clear { didSet { needsDisplay = true } }
    var strokeColor: NSColor? = nil { didSet { needsDisplay = true } }
    var cornerRadiusValue: CGFloat = 5 { didSet { needsDisplay = true } }
    var strokeWidth: CGFloat = 0 { didSet { needsDisplay = true } }

    override var wantsUpdateLayer: Bool { true }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        translatesAutoresizingMaskIntoConstraints = false
        wantsLayer = true
    }

    required init?(coder: NSCoder) { fatalError() }

    override func updateLayer() {
        layer?.cornerRadius = cornerRadiusValue
        layer?.backgroundColor = fillColor.cgColor
        layer?.borderWidth = strokeWidth
        layer?.borderColor = strokeColor?.cgColor
    }
}

private func makePill(
    label: NSTextField,
    cornerRadius: CGFloat,
    padX: CGFloat,
    padY: CGFloat,
    borderWidth: CGFloat = 0
) -> (view: PillView, padL: NSLayoutConstraint, padR: NSLayoutConstraint, padT: NSLayoutConstraint, padB: NSLayoutConstraint) {
    let pill = PillView()
    pill.cornerRadiusValue = cornerRadius
    pill.strokeWidth = borderWidth
    pill.setContentHuggingPriority(.required, for: .horizontal)
    pill.setContentCompressionResistancePriority(.required, for: .horizontal)
    label.translatesAutoresizingMaskIntoConstraints = false
    label.setContentHuggingPriority(.required, for: .horizontal)
    label.setContentCompressionResistancePriority(.required, for: .horizontal)
    pill.addSubview(label)
    let padL = label.leadingAnchor.constraint(equalTo: pill.leadingAnchor, constant: padX)
    let padR = label.trailingAnchor.constraint(equalTo: pill.trailingAnchor, constant: -padX)
    let padT = label.topAnchor.constraint(equalTo: pill.topAnchor, constant: padY)
    let padB = label.bottomAnchor.constraint(equalTo: pill.bottomAnchor, constant: -padY)
    NSLayoutConstraint.activate([padL, padR, padT, padB])
    return (pill, padL, padR, padT, padB)
}

private final class FooterHintsView: NSView {
    private static let keycapFill = NSColor(name: nil) { app in
        app.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            ? NSColor.white.withAlphaComponent(0.11)
            : NSColor.black.withAlphaComponent(0.055)
    }
    private static let keycapBorder = NSColor(name: nil) { app in
        app.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            ? NSColor.white.withAlphaComponent(0.14)
            : NSColor.black.withAlphaComponent(0.09)
    }

    private let stack = NSStackView()
    private var lastHint = ""
    private var lastScale: CGFloat = 0

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        translatesAutoresizingMaskIntoConstraints = false
        stack.orientation = .horizontal
        stack.alignment = .centerY
        stack.spacing = 10
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: leadingAnchor),
            stack.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor),
            stack.topAnchor.constraint(equalTo: topAnchor),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
    }

    required init?(coder: NSCoder) { fatalError() }

    func update(hint: String, scale: CGFloat) {
        guard hint != lastHint || abs(scale - lastScale) > 0.01 else { return }
        lastHint = hint
        lastScale = scale

        stack.arrangedSubviews.forEach {
            stack.removeArrangedSubview($0)
            $0.removeFromSuperview()
        }

        let keyFont = NSFont.systemFont(ofSize: round(9.5 * scale * 2) / 2, weight: .semibold)
        let descFont = NSFont.systemFont(ofSize: round(10.5 * scale * 2) / 2, weight: .regular)
        let padX = round(4.5 * scale)
        let padY = round(1.5 * scale)

        for part in hint.components(separatedBy: " · ") {
            let trimmed = part.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty else { continue }
            let pair = NSStackView()
            pair.orientation = .horizontal
            pair.alignment = .centerY
            pair.spacing = round(4 * scale)

            if let sp = trimmed.firstIndex(of: " ") {
                let keyLbl = NSTextField(labelWithString: String(trimmed[..<sp]))
                keyLbl.font = keyFont
                keyLbl.textColor = .secondaryLabelColor
                keyLbl.alignment = .center
                let cap = makePill(label: keyLbl, cornerRadius: round(4 * scale), padX: padX, padY: padY, borderWidth: 0.5).view
                cap.fillColor = Self.keycapFill
                cap.strokeColor = Self.keycapBorder
                pair.addArrangedSubview(cap)

                let desc = NSTextField(labelWithString: String(trimmed[trimmed.index(after: sp)...]))
                desc.font = descFont
                desc.textColor = .tertiaryLabelColor
                desc.setContentHuggingPriority(.required, for: .horizontal)
                pair.addArrangedSubview(desc)
            } else {
                let desc = NSTextField(labelWithString: trimmed)
                desc.font = descFont
                desc.textColor = .tertiaryLabelColor
                pair.addArrangedSubview(desc)
            }
            stack.addArrangedSubview(pair)
        }
    }
}

private final class HoverableTableView: NSTableView {
    var onHoverRowChanged: ((Int) -> Void)?
    private var hoverTrackingArea: NSTrackingArea?
    private var lastHoveredRow: Int = -1

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let existing = hoverTrackingArea { removeTrackingArea(existing) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self)
        addTrackingArea(area)
        hoverTrackingArea = area
    }

    override func mouseMoved(with event: NSEvent) {
        let r = row(at: convert(event.locationInWindow, from: nil))
        if r != lastHoveredRow { lastHoveredRow = r; onHoverRowChanged?(r) }
    }

    override func mouseExited(with event: NSEvent) {
        if lastHoveredRow != -1 { lastHoveredRow = -1; onHoverRowChanged?(-1) }
    }

    func resetHover() { lastHoveredRow = -1 }
}

private final class CommandRowView: NSTableRowView {
    var isDestructivePreview: Bool = false {
        didSet {
            if oldValue != isDestructivePreview {
                needsDisplay = true
            }
        }
    }
    var isHovered: Bool = false {
        didSet {
            if oldValue != isHovered {
                needsDisplay = true
            }
        }
    }

    override func drawBackground(in dirtyRect: NSRect) {
        super.drawBackground(in: dirtyRect)
        guard isHovered, !isSelected else { return }
        let insetRect = bounds.insetBy(dx: 10, dy: 2)
        let path = NSBezierPath(roundedRect: insetRect, xRadius: 10, yRadius: 10)
        NSColor.labelColor.withAlphaComponent(0.055).setFill()
        path.fill()
    }

    override func drawSelection(in dirtyRect: NSRect) {
        guard selectionHighlightStyle != .none else { return }
        let insetRect = bounds.insetBy(dx: 10, dy: 2)
        let path = NSBezierPath(roundedRect: insetRect, xRadius: 10, yRadius: 10)
        (isDestructivePreview ? NSColor.systemRed : NSColor.controlAccentColor).setFill()
        path.fill()
        // Subtle Apple Tahoe specular rim on the elevated selection pill
        let strokeRect = insetRect.insetBy(dx: 0.5, dy: 0.5)
        let strokePath = NSBezierPath(roundedRect: strokeRect, xRadius: 9.5, yRadius: 9.5)
        strokePath.lineWidth = 0.5
        NSColor.white.withAlphaComponent(0.18).setStroke()
        strokePath.stroke()
    }

    override var isEmphasized: Bool {
        get { true }
        set {}
    }
}

private final class CommandCellView: NSTableCellView {
    private let iconPlate = PillView()
    private let iconView = NSImageView()
    private let titleLabel = NSTextField(labelWithString: "")
    private let subLabel = NSTextField(labelWithString: "")
    private let badgeLabel = NSTextField(labelWithString: "")
    private var badgePill: PillView!
    private var badgePadL: NSLayoutConstraint!
    private var badgePadR: NSLayoutConstraint!
    private var badgePadT: NSLayoutConstraint!
    private var badgePadB: NSLayoutConstraint!
    private var plateWidthConstraint: NSLayoutConstraint!
    private var plateHeightConstraint: NSLayoutConstraint!
    private var iconWidthConstraint: NSLayoutConstraint!
    private var iconHeightConstraint: NSLayoutConstraint!
    private var appliedScale: CGFloat = 0

    private var currentRow: BridgeRow?
    private var defaultImage: NSImage?
    private var highlightTokens: [String] = []
    private var lastSelected: Bool = false
    private var lastActiveMod: BridgeRowMod?

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        setup()
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        updatePlateAndBadgeColors()
    }

    private func setup() {
        iconPlate.cornerRadiusValue = 6
        iconView.translatesAutoresizingMaskIntoConstraints = false
        iconView.imageScaling = .scaleProportionallyUpOrDown
        iconPlate.addSubview(iconView)

        for label in [titleLabel, subLabel] {
            label.translatesAutoresizingMaskIntoConstraints = false
            label.lineBreakMode = .byTruncatingTail
            label.maximumNumberOfLines = 1
            label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        }

        badgeLabel.alignment = .center
        badgeLabel.lineBreakMode = .byClipping
        badgeLabel.maximumNumberOfLines = 1
        let bp = makePill(label: badgeLabel, cornerRadius: 5.5, padX: 7, padY: 2)
        badgePill = bp.view
        badgePadL = bp.padL
        badgePadR = bp.padR
        badgePadT = bp.padT
        badgePadB = bp.padB

        let textStack = NSStackView(views: [titleLabel, subLabel])
        textStack.orientation = .vertical
        textStack.alignment = .leading
        textStack.spacing = 2
        textStack.translatesAutoresizingMaskIntoConstraints = false
        textStack.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

        addSubview(iconPlate)
        addSubview(textStack)
        addSubview(badgePill)

        plateWidthConstraint = iconPlate.widthAnchor.constraint(equalToConstant: 24)
        plateHeightConstraint = iconPlate.heightAnchor.constraint(equalToConstant: 24)
        iconWidthConstraint = iconView.widthAnchor.constraint(equalToConstant: 18)
        iconHeightConstraint = iconView.heightAnchor.constraint(equalToConstant: 18)
        applyScale(1.0)

        NSLayoutConstraint.activate([
            iconPlate.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 18),
            iconPlate.centerYAnchor.constraint(equalTo: centerYAnchor),
            plateWidthConstraint,
            plateHeightConstraint,

            iconView.centerXAnchor.constraint(equalTo: iconPlate.centerXAnchor),
            iconView.centerYAnchor.constraint(equalTo: iconPlate.centerYAnchor),
            iconWidthConstraint,
            iconHeightConstraint,

            textStack.leadingAnchor.constraint(equalTo: iconPlate.trailingAnchor, constant: 10),
            textStack.centerYAnchor.constraint(equalTo: centerYAnchor),
            textStack.trailingAnchor.constraint(lessThanOrEqualTo: badgePill.leadingAnchor, constant: -10),

            badgePill.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -18),
            badgePill.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
    }

    func applyScale(_ scale: CGFloat) {
        guard abs(scale - appliedScale) > 0.01 else { return }
        appliedScale = scale
        let plateDim = round(24 * scale)
        let iconDim = round(18 * scale)
        plateWidthConstraint.constant = plateDim
        plateHeightConstraint.constant = plateDim
        iconPlate.cornerRadiusValue = round(6 * scale)
        iconWidthConstraint.constant = iconDim
        iconHeightConstraint.constant = iconDim
        badgePill.cornerRadiusValue = round(5.5 * scale)
        badgePadL.constant = round(7 * scale)
        badgePadR.constant = -round(7 * scale)
        badgePadT.constant = round(2 * scale)
        badgePadB.constant = -round(2 * scale)
        titleLabel.font = NSFont.systemFont(ofSize: round(13.5 * scale * 2) / 2, weight: .medium)
        subLabel.font = NSFont.systemFont(ofSize: round(11 * scale * 2) / 2, weight: .regular)
        badgeLabel.font = NSFont.systemFont(ofSize: round(10.5 * scale * 2) / 2, weight: .medium)
    }

    func configure(
        row: BridgeRow,
        image: NSImage?,
        selected: Bool,
        scale: CGFloat = 1.0,
        activeMod: BridgeRowMod? = nil,
        modImage: NSImage? = nil,
        highlightTokens: [String] = []
    ) {
        self.currentRow = row
        self.defaultImage = image
        self.highlightTokens = highlightTokens
        applyScale(scale)
        applySelectionColors(selected: selected, activeMod: activeMod, modImage: modImage)
    }

    private func renderTitle(selected: Bool) {
        guard let row = currentRow else { return }
        let titleSize = round(13.5 * max(1.0, appliedScale) * 2) / 2
        guard !highlightTokens.isEmpty else {
            titleLabel.font = NSFont.systemFont(ofSize: titleSize, weight: .medium)
            titleLabel.textColor = selected ? .white : .labelColor
            titleLabel.stringValue = row.title
            return
        }

        let baseColor: NSColor = selected
            ? NSColor.white.withAlphaComponent(0.84)
            : NSColor.labelColor.withAlphaComponent(0.74)
        let matchColor: NSColor = selected ? .white : .labelColor
        let attr = NSMutableAttributedString(
            string: row.title,
            attributes: [.font: NSFont.systemFont(ofSize: titleSize, weight: .regular), .foregroundColor: baseColor]
        )
        let nsTitle = row.title as NSString
        let boldFont = NSFont.systemFont(ofSize: titleSize, weight: .semibold)
        for token in highlightTokens where !token.isEmpty {
            var range = NSRange(location: 0, length: nsTitle.length)
            while range.location < nsTitle.length {
                let found = nsTitle.range(of: token, options: [.caseInsensitive, .diacriticInsensitive], range: range)
                if found.location == NSNotFound { break }
                attr.addAttributes([.font: boldFont, .foregroundColor: matchColor], range: found)
                let nextLoc = found.location + found.length
                range = NSRange(location: nextLoc, length: nsTitle.length - nextLoc)
            }
        }
        titleLabel.attributedStringValue = attr
    }

    private func updatePlateAndBadgeColors() {
        guard let row = currentRow else { return }
        let isDark = effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua

        // Favicon contrast squircle (Dark Mode & selected rows only; transparent for SF Symbols)
        let isFileFavicon = (row.iconType == "file" && !(lastSelected && lastActiveMod != nil))
        if isFileFavicon && (lastSelected || isDark) {
            iconPlate.fillColor = NSColor.white.withAlphaComponent(lastSelected ? 0.24 : 0.14)
            iconPlate.strokeWidth = 0.5
            iconPlate.strokeColor = NSColor.white.withAlphaComponent(lastSelected ? 0.20 : 0.12)
        } else {
            iconPlate.fillColor = .clear
            iconPlate.strokeWidth = 0
            iconPlate.strokeColor = nil
        }

        // Badge pill fill: recessed dark sapphire tint on selected rows gives vivid
        // saturation and high contrast for all colored badge labels (purple, gold, green, cyan)
        if lastSelected {
            badgePill.fillColor = NSColor.black.withAlphaComponent(0.22)
        } else {
            let alpha: CGFloat = row.badgeTone == "muted" ? (isDark ? 0.12 : 0.08) : (isDark ? 0.17 : 0.11)
            badgePill.fillColor = semanticColor(for: row.badgeTone).withAlphaComponent(alpha)
        }
    }

    func applySelectionColors(selected: Bool, activeMod: BridgeRowMod? = nil, modImage: NSImage? = nil) {
        guard let row = currentRow else { return }
        lastSelected = selected
        lastActiveMod = activeMod
        renderTitle(selected: selected)

        if selected, let mod = activeMod {
            subLabel.stringValue = mod.subtitle
            badgeLabel.stringValue = mod.badge
            iconView.image = modImage ?? defaultImage
            subLabel.textColor = NSColor.white.withAlphaComponent(0.92)
            badgeLabel.textColor = .white
            iconView.contentTintColor = .white
        } else if selected {
            subLabel.stringValue = row.subtitle
            badgeLabel.stringValue = row.badge
            iconView.image = defaultImage
            subLabel.textColor = NSColor.white.withAlphaComponent(0.84)
            badgeLabel.textColor = selectedBadgeColor(for: row.badgeTone)
            iconView.contentTintColor = row.iconType == "symbol" ? .white : nil
        } else {
            subLabel.stringValue = row.subtitle
            badgeLabel.stringValue = row.badge
            iconView.image = defaultImage
            subLabel.textColor = .secondaryLabelColor
            badgeLabel.textColor = semanticColor(for: row.badgeTone)
            iconView.contentTintColor = row.iconType == "symbol" ? semanticColor(for: row.iconTone) : nil
        }
        updatePlateAndBadgeColors()
    }
}

// MARK: - Controller

@MainActor
private final class CommandBarController: NSObject, NSApplicationDelegate, NSWindowDelegate, NSTextFieldDelegate, NSTableViewDataSource, NSTableViewDelegate {
    private let instanceGuard = SingleInstanceGuard()

    private static let scopeIds = ["all", "tabs", "bookmarks", "history", "commands"]
    private static let scopeTitles = ["All", "Tabs", "Bookmarks", "History", "Commands"]

    private var panel: CommandBarPanel!
    private var searchField: NSTextField!
    private var browserLabel: NSTextField!
    private var countLabel: NSTextField!
    private var footerHintsView: FooterHintsView!
    private var toastLabel: NSTextField!
    private var emptyLabel: NSTextField!
    private var tableView: HoverableTableView!
    private var scopeButtons: [NSButton] = []
    private var magView: NSImageView!
    private var searchRowHeightConstraint: NSLayoutConstraint!
    private var magWidthConstraint: NSLayoutConstraint!
    private var magHeightConstraint: NSLayoutConstraint!
    private var bottomDividerBottomConstraint: NSLayoutConstraint!
    private var footerCenterYConstraint: NSLayoutConstraint!
    private var toastCenterYConstraint: NSLayoutConstraint!
    private var toastMaxWidthConstraint: NSLayoutConstraint!
    private var uiScale: CGFloat = 0
    private var panelMaxHeight: CGFloat = 492
    private var hoveredRow: Int = -1

    private var bridgeProcess: Process?
    private var bridgeStdin: FileHandle?
    private var bridgeStdout: FileHandle?
    private var stdoutBuffer = Data()

    private var rows: [BridgeRow] = []
    private var activeScope: String = "all"
    private var currentFocusedApp: String = ProcessInfo.processInfo.environment["focused_app"] ?? ""
    private var reqCounter: Int = 0
    private var lastAppliedReqId: Int = 0
    private var suppressSearchEvent = false
    private var userMovedSelection = false
    private var isProgrammaticSelection = false
    private var isPanelVisible = false
    private var hasActivated = false
    private var isTerminating = false
    private var pendingClosingAction = false
    private var closingGeneration: Int = 0
    private var toastTimer: Timer?
    private var idleTimer: Timer?
    private var keyMonitor: Any?
    private var flagsMonitor: Any?
    private var activeModifier: String? = nil

    private let idleTimeoutSeconds: TimeInterval = 30 * 60

    private var fileImageCache: [String: NSImage] = [:]
    private var symbolImageCache: [String: NSImage] = [:]
    private lazy var faviconsRootPrefix: String = {
        URL(fileURLWithPath: instanceGuard.cacheDir)
            .appendingPathComponent("favicons-v2")
            .resolvingSymlinksInPath()
            .path + "/"
    }()

    private var sigTermSource: DispatchSourceSignal?
    private var sigIntSource: DispatchSourceSignal?
    private var sigUsr1Source: DispatchSourceSignal?
    private var spaceObserver: NSObjectProtocol?
    private var appActivateObserver: NSObjectProtocol?

    func applicationDidFinishLaunching(_ notification: Notification) {
        instanceGuard.claimExclusiveInstance()
        applyConfiguredAppearance()
        setupSignalHandlers()
        setupWorkspaceObservers()
        // Spawn Node bridge BEFORE building UI so Node startup overlaps AppKit window creation
        startBridgeProcess()
        buildPanel()
        loadInitialSnapshotIfAvailable(forBundleId: currentFocusedApp)
        installKeyMonitor()
        presentPanel()
    }

    private func applyConfiguredAppearance() {
        let mode = (ProcessInfo.processInfo.environment["panel_theme"] ?? "auto")
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
        switch mode {
        case "dark":
            NSApp.appearance = NSAppearance(named: .darkAqua)
        case "light":
            NSApp.appearance = NSAppearance(named: .aqua)
        default:
            NSApp.appearance = nil
        }
    }

    private func presentPanel() {
        idleTimer?.invalidate()
        idleTimer = nil
        isPanelVisible = true
        hasActivated = false
        pendingClosingAction = false
        activeModifier = nil
        userMovedSelection = false

        positionPanelOnActiveScreen()
        NSApp.activate(ignoringOtherApps: true)
        panel.layoutIfNeeded()

        if !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            panel.alphaValue = 0.0
            panel.makeKeyAndOrderFront(nil)
            panel.makeFirstResponder(searchField)
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.10
                ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
                panel.animator().alphaValue = 1.0
            }
        } else {
            panel.alphaValue = 1.0
            panel.makeKeyAndOrderFront(nil)
            panel.makeFirstResponder(searchField)
        }

        // Fallback in case applicationDidBecomeActive already fired synchronously
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { [weak self] in
            guard let self, self.isPanelVisible else { return }
            self.hasActivated = true
        }
    }

    private func clearToast() {
        toastTimer?.invalidate()
        toastLabel?.stringValue = ""
        toastLabel?.alphaValue = 1.0
    }

    private func wakeFromSleep() {
        guard !isTerminating else { return }
        if isPanelVisible {
            hidePanel(restoreBrowserFocus: true)
            return
        }

        // Cancel any lingering close-action state before loading snapshot for the fresh wake
        pendingClosingAction = false
        closingGeneration += 1

        // Read updated focused_app written by Alfred's Option+X launcher
        let wakeAppFile = URL(fileURLWithPath: instanceGuard.cacheDir).appendingPathComponent("wake-app")
        let nextFocused: String
        if let raw = try? String(contentsOf: wakeAppFile, encoding: .utf8)
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !raw.isEmpty {
            nextFocused = raw
        } else {
            nextFocused = currentFocusedApp
        }
        let browserChanged = nextFocused.lowercased() != currentFocusedApp.lowercased()
        currentFocusedApp = nextFocused

        // Respawn bridge transparently if it ever exited
        if bridgeProcess == nil || bridgeProcess?.isRunning == false {
            startBridgeProcess()
        }

        // Drop any stale in-flight search responses from the previous session
        reqCounter += 1
        lastAppliedReqId = reqCounter

        // Reset query, scope, toast, and selection cleanly for the fresh wake
        suppressSearchEvent = true
        searchField.stringValue = ""
        suppressSearchEvent = false
        activeScope = "all"
        updateScopePills()
        clearToast()
        clearHover()
        activeModifier = nil
        userMovedSelection = false

        if browserChanged {
            if !loadInitialSnapshotIfAvailable(forBundleId: currentFocusedApp) {
                rows = []
                tableView.reloadData()
            }
        } else if !rows.isEmpty {
            selectRowProgrammatically(0)
        }

        presentPanel()
        sendBridge([
            "type": "wake",
            "focusedApp": currentFocusedApp,
        ])
    }

    private func hidePanel(restoreBrowserFocus: Bool, sendSleep: Bool = true) {
        guard !isTerminating else { return }
        if isPanelVisible {
            isPanelVisible = false
            hasActivated = false
            activeModifier = nil
            clearToast()
            clearHover()
            panel?.orderOut(nil)
            panel?.alphaValue = 1.0
            if restoreBrowserFocus {
                reactivateFocusedBrowser()
            }
            NSApp.hide(nil)
        }
        if sendSleep {
            pendingClosingAction = false
            sendBridge(["type": "sleep"])
        }
        armIdleExitTimer()
    }

    private func armIdleExitTimer() {
        idleTimer?.invalidate()
        idleTimer = Timer.scheduledTimer(withTimeInterval: idleTimeoutSeconds, repeats: false) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, !self.isPanelVisible, !self.isTerminating else { return }
                self.terminateApp()
            }
        }
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        if isPanelVisible {
            hasActivated = true
        }
    }

    private func dismissOnFocusLoss() {
        guard isPanelVisible, hasActivated, !isTerminating else { return }
        hidePanel(restoreBrowserFocus: false, sendSleep: !pendingClosingAction)
    }

    func applicationDidResignActive(_ notification: Notification) {
        dismissOnFocusLoss()
    }

    private static let bundleToBrowserId: [String: String] = [
        "com.google.chrome": "chrome",
        "com.google.chrome.canary": "chrome-canary",
        "com.google.chrome.dev": "chrome-dev",
        "com.google.chrome.beta": "chrome-beta",
        "org.chromium.chromium": "chromium",
        "com.brave.browser": "brave",
    ]

    @discardableResult
    private func loadInitialSnapshotIfAvailable(forBundleId rawBundleId: String) -> Bool {
        let focused = rawBundleId.lowercased()
        guard let browserId = Self.bundleToBrowserId[focused] else { return false }
        let snapPath = URL(fileURLWithPath: instanceGuard.cacheDir)
            .appendingPathComponent("bridge-snapshot-\(browserId).json")
        guard let data = try? Data(contentsOf: snapPath) else { return false }
        handleBridgeLine(data)
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        cleanup()
    }

    func windowDidResignKey(_ notification: Notification) {
        dismissOnFocusLoss()
    }

    private func makeSignalSource(_ sig: Int32, handler: @escaping () -> Void) -> DispatchSourceSignal {
        signal(sig, SIG_IGN)
        let source = DispatchSource.makeSignalSource(signal: sig, queue: .main)
        source.setEventHandler(handler: handler)
        source.resume()
        return source
    }

    private func setupSignalHandlers() {
        signal(SIGPIPE, SIG_IGN)
        sigTermSource = makeSignalSource(SIGTERM) { [weak self] in self?.terminateApp() }
        sigIntSource = makeSignalSource(SIGINT) { [weak self] in self?.terminateApp() }
        sigUsr1Source = makeSignalSource(SIGUSR1) { [weak self] in self?.wakeFromSleep() }
    }

    private func setupWorkspaceObservers() {
        let wsCenter = NSWorkspace.shared.notificationCenter
        spaceObserver = wsCenter.addObserver(
            forName: NSWorkspace.activeSpaceDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.isPanelVisible, self.hasActivated, !self.isTerminating else { return }
                self.hidePanel(restoreBrowserFocus: false)
            }
        }
        appActivateObserver = wsCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification,
            object: nil,
            queue: .main
        ) { [weak self] note in
            let pid = (note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication)?.processIdentifier
            MainActor.assumeIsolated {
                guard let self, pid != getpid() else { return }
                self.dismissOnFocusLoss()
            }
        }
    }

    private func cleanup() {
        if let obs = spaceObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(obs)
            spaceObserver = nil
        }
        if let obs = appActivateObserver {
            NSWorkspace.shared.notificationCenter.removeObserver(obs)
            appActivateObserver = nil
        }
        if let monitor = keyMonitor {
            NSEvent.removeMonitor(monitor)
            keyMonitor = nil
        }
        if let monitor = flagsMonitor {
            NSEvent.removeMonitor(monitor)
            flagsMonitor = nil
        }
        toastTimer?.invalidate()
        toastTimer = nil
        idleTimer?.invalidate()
        idleTimer = nil
        try? bridgeStdin?.close()
        bridgeStdin = nil
        bridgeStdout?.readabilityHandler = nil
        try? bridgeStdout?.close()
        bridgeStdout = nil
        if let proc = bridgeProcess, proc.isRunning {
            proc.terminate()
        }
        bridgeProcess = nil
        instanceGuard.release()
    }

    private func reactivateFocusedBrowser() {
        guard !currentFocusedApp.isEmpty else { return }
        if let app = NSRunningApplication.runningApplications(withBundleIdentifier: currentFocusedApp).first {
            app.activate(options: [])
        }
    }

    private func terminateApp() {
        guard !isTerminating else { return }
        isTerminating = true
        isPanelVisible = false
        panel?.orderOut(nil)
        cleanup()
        NSApp.terminate(nil)
    }

    // MARK: - UI Construction

    private func computeScreenScale(for visible: NSRect) -> CGFloat {
        if visible.width <= 1800 {
            return 1.0
        }
        // Smoothly scale up on 27"-40" / 4K-6K monitors so the panel stays readable & proportional
        return min(1.55, max(1.0, visible.width / 2300.0 + 0.22))
    }

    private func layoutMetrics(for scale: CGFloat) -> (searchH: CGFloat, bottomH: CGFloat, rowH: CGFloat, chromeH: CGFloat) {
        let searchH = round(48 * scale)
        let scopeH = round(22 * scale)
        let bottomH = round(32 * scale)
        let rowH = round(42 * scale)
        let chromeH: CGFloat = 4 + searchH + 2 + scopeH + 10 + 1 + 12 + 1 + bottomH + 4
        return (searchH, bottomH, rowH, chromeH)
    }

    private func applyUiScale(_ scale: CGFloat) {
        guard abs(scale - uiScale) > 0.01 else { return }
        uiScale = scale

        let m = layoutMetrics(for: scale)
        let magDim = round(17.5 * scale)
        searchRowHeightConstraint.constant = m.searchH
        magWidthConstraint.constant = magDim
        magHeightConstraint.constant = magDim
        bottomDividerBottomConstraint.constant = -m.bottomH
        footerCenterYConstraint.constant = -round(m.bottomH / 2)
        toastCenterYConstraint.constant = -round(m.bottomH / 2)
        toastMaxWidthConstraint.constant = round(260 * scale)

        if let sym = NSImage(systemSymbolName: "magnifyingglass", accessibilityDescription: nil) {
            let cfg = NSImage.SymbolConfiguration(pointSize: round(16.5 * scale), weight: .regular)
            let configured = sym.withSymbolConfiguration(cfg) ?? sym
            configured.isTemplate = true
            magView.image = configured
        }

        searchField.font = NSFont.systemFont(ofSize: round(18.5 * scale * 2) / 2, weight: .regular)
        browserLabel.font = NSFont.monospacedDigitSystemFont(ofSize: round(11 * scale * 2) / 2, weight: .medium)
        countLabel.font = NSFont.monospacedDigitSystemFont(ofSize: round(11 * scale * 2) / 2, weight: .regular)
        toastLabel.font = NSFont.systemFont(ofSize: round(11 * scale * 2) / 2, weight: .medium)
        emptyLabel.font = NSFont.systemFont(ofSize: round(13 * scale * 2) / 2, weight: .regular)
        updateFooterForSelection()

        let btnSize: NSControl.ControlSize = scale >= 1.3 ? .large : scale >= 1.08 ? .regular : .small
        scopeButtons.forEach { $0.controlSize = btnSize }
        updateScopePills()

        tableView.rowHeight = m.rowH
        if !rows.isEmpty {
            let sel = tableView.selectedRow
            tableView.reloadData()
            if sel >= 0 && sel < rows.count { selectRowProgrammatically(sel) }
        }
    }

    private func desiredPanelHeight(forRowCount count: Int, scale: CGFloat) -> CGFloat {
        let m = layoutMetrics(for: scale)
        return min(m.chromeH + m.rowH * CGFloat(max(3, min(count, 10))), panelMaxHeight)
    }

    private func updatePanelHeightForRowCount(_ count: Int) {
        guard let panel else { return }
        let newHeight = desiredPanelHeight(forRowCount: count, scale: max(1.0, uiScale))
        let current = panel.frame
        guard abs(newHeight - current.height) > 1 else { return }
        panel.setFrame(
            NSRect(x: current.origin.x, y: round(current.maxY - newHeight), width: current.width, height: newHeight),
            display: true,
            animate: false
        )
    }

    private func positionPanelOnActiveScreen() {
        let mouseLoc = NSEvent.mouseLocation
        let targetScreen = NSScreen.screens.first(where: { NSMouseInRect(mouseLoc, $0.frame, false) }) ?? NSScreen.main
        let visible = targetScreen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let scale = computeScreenScale(for: visible)
        applyUiScale(scale)

        let m = layoutMetrics(for: scale)
        let width = min(round(700 * scale), round(visible.width * 0.65))
        panelMaxHeight = min(m.chromeH + m.rowH * 10, round(visible.height * 0.72))
        let height = desiredPanelHeight(forRowCount: rows.isEmpty ? 10 : rows.count, scale: scale)
        let originX = round(visible.midX - width / 2)
        let topY = round(visible.maxY - min(round(120 * scale), visible.height * 0.14))
        panel?.setFrame(NSRect(x: originX, y: round(topY - height), width: width, height: height), display: false)
    }

    private func buildPanel() {
        let width: CGFloat = 680
        let height: CGFloat = 492

        // Titled + fullSizeContentView with hidden titlebar/buttons lets WindowServer draw
        // genuine macOS rounded corners, rim highlight, and drop shadow with zero corner artifacts.
        panel = CommandBarPanel(
            contentRect: NSRect(x: 0, y: 0, width: width, height: height),
            styleMask: [.titled, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        panel.delegate = self
        panel.isReleasedWhenClosed = false
        panel.titleVisibility = .hidden
        panel.titlebarAppearsTransparent = true
        panel.standardWindowButton(.closeButton)?.isHidden = true
        panel.standardWindowButton(.miniaturizeButton)?.isHidden = true
        panel.standardWindowButton(.zoomButton)?.isHidden = true
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.backgroundColor = .clear
        panel.isOpaque = false
        panel.hasShadow = true
        panel.hidesOnDeactivate = true
        panel.isMovableByWindowBackground = true
        // Open on current Space, never follow user when swiping to another desktop Space
        panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary, .transient]

        let surface = NSView(frame: NSRect(x: 0, y: 0, width: width, height: height))
        if #available(macOS 26.0, *) {
            let glass = LiquidGlassBackdropView(frame: NSRect(x: 0, y: 0, width: width, height: height))
            glass.contentView = surface
            panel.contentView = glass
        } else {
            let effect = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: width, height: height))
            effect.material = .hudWindow
            effect.blendingMode = .behindWindow
            effect.state = .active
            surface.translatesAutoresizingMaskIntoConstraints = false
            effect.addSubview(surface)
            NSLayoutConstraint.activate([
                surface.topAnchor.constraint(equalTo: effect.topAnchor),
                surface.leadingAnchor.constraint(equalTo: effect.leadingAnchor),
                surface.trailingAnchor.constraint(equalTo: effect.trailingAnchor),
                surface.bottomAnchor.constraint(equalTo: effect.bottomAnchor),
            ])
            panel.contentView = effect
        }

        // --- Spotlight-Style Open Frosted Search Header ---
        let searchRow = NSView()
        searchRow.translatesAutoresizingMaskIntoConstraints = false

        magView = NSImageView()
        magView.translatesAutoresizingMaskIntoConstraints = false
        magView.contentTintColor = .secondaryLabelColor

        searchField = NSTextField()
        searchField.translatesAutoresizingMaskIntoConstraints = false
        searchField.isBordered = false
        searchField.drawsBackground = false
        searchField.focusRingType = .none
        searchField.placeholderString = "Search tabs, bookmarks, history, or commands…"
        searchField.delegate = self
        searchField.cell?.usesSingleLineMode = true
        searchField.cell?.isScrollable = true

        browserLabel = makeLabel("Chrome", color: .tertiaryLabelColor, align: .right, hug: true)

        searchRow.addSubview(magView)
        searchRow.addSubview(searchField)
        searchRow.addSubview(browserLabel)

        // --- Native macOS Accessory Scope Bar (neutral glass capsule on active, hover-only on inactive) ---
        scopeButtons = Self.scopeTitles.enumerated().map { idx, title in
            let btn = NSButton(title: title, target: self, action: #selector(handleScopeButtonClick(_:)))
            btn.tag = idx
            btn.bezelStyle = .accessoryBar
            btn.setButtonType(.momentaryPushIn)
            btn.translatesAutoresizingMaskIntoConstraints = false
            return btn
        }
        let scopeStack = NSStackView(views: scopeButtons)
        scopeStack.orientation = .horizontal
        scopeStack.spacing = 4
        scopeStack.translatesAutoresizingMaskIntoConstraints = false

        countLabel = makeLabel("", color: .tertiaryLabelColor, align: .right, hug: true)

        let topDivider = makeDivider()

        // --- Results Table ---
        let scrollView = NSScrollView()
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        scrollView.drawsBackground = false
        scrollView.borderType = .noBorder
        scrollView.hasVerticalScroller = true
        scrollView.autohidesScrollers = true

        tableView = HoverableTableView()
        tableView.style = .plain
        tableView.backgroundColor = .clear
        tableView.headerView = nil
        tableView.intercellSpacing = NSSize(width: 0, height: 0)
        tableView.rowHeight = 38
        tableView.selectionHighlightStyle = .regular
        tableView.focusRingType = .none
        tableView.allowsEmptySelection = false
        tableView.allowsMultipleSelection = false
        tableView.dataSource = self
        tableView.delegate = self
        tableView.target = self
        tableView.doubleAction = #selector(handleTableDoubleClick)
        tableView.onHoverRowChanged = { [weak self] row in
            self?.setHoveredRow(row)
        }

        let col = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("main"))
        col.resizingMask = .autoresizingMask
        tableView.addTableColumn(col)
        scrollView.documentView = tableView

        emptyLabel = makeLabel("", color: .secondaryLabelColor, align: .center)
        emptyLabel.isHidden = true

        let bottomDivider = makeDivider()

        // --- Native Keycap Status Footer ---
        footerHintsView = FooterHintsView()
        footerHintsView.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

        toastLabel = makeLabel("", color: .systemGreen, align: .right, hug: true)
        toastLabel.lineBreakMode = .byTruncatingTail

        surface.addSubview(searchRow)
        surface.addSubview(scopeStack)
        surface.addSubview(countLabel)
        surface.addSubview(topDivider)
        surface.addSubview(scrollView)
        surface.addSubview(emptyLabel)
        surface.addSubview(bottomDivider)
        surface.addSubview(footerHintsView)
        surface.addSubview(toastLabel)

        searchRowHeightConstraint = searchRow.heightAnchor.constraint(equalToConstant: 42)
        magWidthConstraint = magView.widthAnchor.constraint(equalToConstant: 16)
        magHeightConstraint = magView.heightAnchor.constraint(equalToConstant: 16)
        bottomDividerBottomConstraint = bottomDivider.bottomAnchor.constraint(equalTo: surface.bottomAnchor, constant: -28)
        footerCenterYConstraint = footerHintsView.centerYAnchor.constraint(equalTo: surface.bottomAnchor, constant: -14)
        toastCenterYConstraint = toastLabel.centerYAnchor.constraint(equalTo: surface.bottomAnchor, constant: -14)
        toastMaxWidthConstraint = toastLabel.widthAnchor.constraint(lessThanOrEqualToConstant: 260)

        NSLayoutConstraint.activate([
            searchRow.topAnchor.constraint(equalTo: surface.topAnchor, constant: 4),
            searchRow.leadingAnchor.constraint(equalTo: surface.leadingAnchor),
            searchRow.trailingAnchor.constraint(equalTo: surface.trailingAnchor),
            searchRowHeightConstraint,

            magView.leadingAnchor.constraint(equalTo: searchRow.leadingAnchor, constant: 18),
            magView.centerYAnchor.constraint(equalTo: searchRow.centerYAnchor),
            magWidthConstraint,
            magHeightConstraint,

            searchField.leadingAnchor.constraint(equalTo: magView.trailingAnchor, constant: 10),
            searchField.centerYAnchor.constraint(equalTo: searchRow.centerYAnchor),
            searchField.trailingAnchor.constraint(equalTo: browserLabel.leadingAnchor, constant: -10),

            browserLabel.trailingAnchor.constraint(equalTo: searchRow.trailingAnchor, constant: -18),
            browserLabel.centerYAnchor.constraint(equalTo: searchRow.centerYAnchor),

            scopeStack.topAnchor.constraint(equalTo: searchRow.bottomAnchor, constant: 2),
            scopeStack.leadingAnchor.constraint(equalTo: surface.leadingAnchor, constant: 16),

            countLabel.centerYAnchor.constraint(equalTo: scopeStack.centerYAnchor),
            countLabel.trailingAnchor.constraint(equalTo: surface.trailingAnchor, constant: -18),

            topDivider.topAnchor.constraint(equalTo: scopeStack.bottomAnchor, constant: 10),
            topDivider.leadingAnchor.constraint(equalTo: surface.leadingAnchor, constant: 16),
            topDivider.trailingAnchor.constraint(equalTo: surface.trailingAnchor, constant: -16),
            topDivider.heightAnchor.constraint(equalToConstant: 1),

            scrollView.topAnchor.constraint(equalTo: topDivider.bottomAnchor, constant: 6),
            scrollView.leadingAnchor.constraint(equalTo: surface.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: surface.trailingAnchor),
            scrollView.bottomAnchor.constraint(equalTo: bottomDivider.topAnchor, constant: -6),

            emptyLabel.centerXAnchor.constraint(equalTo: scrollView.centerXAnchor),
            emptyLabel.centerYAnchor.constraint(equalTo: scrollView.centerYAnchor),
            emptyLabel.widthAnchor.constraint(lessThanOrEqualTo: scrollView.widthAnchor, constant: -40),

            bottomDivider.leadingAnchor.constraint(equalTo: surface.leadingAnchor, constant: 16),
            bottomDivider.trailingAnchor.constraint(equalTo: surface.trailingAnchor, constant: -16),
            bottomDividerBottomConstraint,
            bottomDivider.heightAnchor.constraint(equalToConstant: 1),

            footerHintsView.leadingAnchor.constraint(equalTo: surface.leadingAnchor, constant: 18),
            footerCenterYConstraint,
            footerHintsView.trailingAnchor.constraint(lessThanOrEqualTo: toastLabel.leadingAnchor, constant: -10),

            toastLabel.trailingAnchor.constraint(equalTo: surface.trailingAnchor, constant: -18),
            toastCenterYConstraint,
            toastMaxWidthConstraint,
        ])
        applyUiScale(1.0)
    }

    private func makeLabel(_ text: String, color: NSColor, align: NSTextAlignment = .left, hug: Bool = false) -> NSTextField {
        let label = NSTextField(labelWithString: text)
        label.translatesAutoresizingMaskIntoConstraints = false
        label.textColor = color
        label.alignment = align
        if hug {
            label.setContentHuggingPriority(.required, for: .horizontal)
            label.setContentCompressionResistancePriority(.required, for: .horizontal)
        }
        return label
    }

    private func makeDivider() -> NSBox {
        let box = NSBox()
        box.boxType = .separator
        box.alphaValue = 0.65
        box.translatesAutoresizingMaskIntoConstraints = false
        return box
    }

    // MARK: - Keyboard Monitor (Zero Shortcut Conflicts)

    private func installKeyMonitor() {
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            guard let self else { return event }
            return self.handleKeyDown(event)
        }
        flagsMonitor = NSEvent.addLocalMonitorForEvents(matching: .flagsChanged) { [weak self] event in
            guard let self else { return event }
            self.handleFlagsChanged(event)
            return event
        }
    }

    private func handleFlagsChanged(_ event: NSEvent) {
        let flags = event.modifierFlags.intersection([.command, .option, .control, .shift])
        let nextMod: String?
        if flags == .option {
            nextMod = "alt"
        } else if flags == .command {
            nextMod = "cmd"
        } else if flags == .control {
            nextMod = "ctrl"
        } else if flags == .shift {
            nextMod = "shift"
        } else {
            nextMod = nil
        }
        if nextMod != activeModifier {
            activeModifier = nextMod
            refreshSelectedCellStyles()
        }
    }

    private func handleKeyDown(_ event: NSEvent) -> NSEvent? {
        if let editor = searchField.currentEditor() as? NSTextView, editor.hasMarkedText() {
            return event
        }

        let flags = event.modifierFlags.intersection([.command, .option, .control, .shift])
        let code = event.keyCode
        let ch = event.charactersIgnoringModifiers?.lowercased() ?? ""

        // Layout-aware Command editing & navigation shortcuts
        if flags == .command {
            switch ch {
            case "a": focusSearchFieldPreservingCaret(); NSApp.sendAction(#selector(NSText.selectAll(_:)), to: nil, from: nil); return nil
            case "c": NSApp.sendAction(#selector(NSText.copy(_:)), to: nil, from: nil); return nil
            case "x": NSApp.sendAction(#selector(NSText.cut(_:)), to: nil, from: nil); return nil
            case "v": pastePlainTextIntoSearchField(); return nil
            case "z": NSApp.sendAction(Selector(("undo:")), to: nil, from: nil); return nil
            case "w": triggerAction(slot: "close-tab"); return nil
            case "l": panel.makeFirstResponder(searchField); searchField.selectText(nil); return nil
            default: break
            }
        } else if flags == [.command, .shift] && ch == "z" {
            NSApp.sendAction(Selector(("redo:")), to: nil, from: nil); return nil
        }

        switch (flags, code) {
        case (_, 53), (.option, 7):                 hidePanel(restoreBrowserFocus: true); return nil
        case ([], 126), (.control, 35):             moveSelection(delta: -1); return nil
        case ([], 125), (.control, 45):             moveSelection(delta: 1); return nil
        case ([], 48), (.command, 30):              sendCycleScope(direction: "next"); return nil
        case (.shift, 48), (.command, 33):          sendCycleScope(direction: "prev"); return nil
        case (.command, 18):                        sendSetScope("all"); return nil
        case (.command, 19):                        sendSetScope("tabs"); return nil
        case (.command, 20):                        sendSetScope("bookmarks"); return nil
        case (.command, 21):                        sendSetScope("history"); return nil
        case (.command, 23):                        sendSetScope("commands"); return nil
        case ([], 36), ([], 76):                    triggerAction(slot: "primary"); return nil
        case (.option, 36), (.option, 76):          triggerAction(slot: "alt"); return nil
        case (.command, 36), (.command, 76):        triggerAction(slot: "cmd"); return nil
        case (.control, 36), (.control, 76):        triggerAction(slot: "ctrl"); return nil
        case (.shift, 36), (.shift, 76):            triggerAction(slot: "shift"); return nil
        default:                                    return event
        }
    }

    private func pastePlainTextIntoSearchField() {
        focusSearchFieldPreservingCaret()
        guard let raw = NSPasteboard.general.string(forType: .string) else { return }
        let cleaned = raw
            .components(separatedBy: .whitespacesAndNewlines)
            .filter { !$0.isEmpty }
            .joined(separator: " ")
        guard !cleaned.isEmpty else { return }
        let capped = cleaned.count > 500 ? String(cleaned.prefix(500)) : cleaned
        if let editor = searchField.currentEditor() as? NSTextView {
            editor.insertText(capped, replacementRange: editor.selectedRange())
        } else {
            searchField.stringValue += capped
            controlTextDidChange(Notification(name: NSControl.textDidChangeNotification, object: searchField))
        }
    }

    // MARK: - Bridge Child Process (NDJSON)

    private func startBridgeProcess() {
        try? bridgeStdin?.close()
        bridgeStdin = nil
        bridgeStdout?.readabilityHandler = nil
        try? bridgeStdout?.close()
        bridgeStdout = nil
        stdoutBuffer.removeAll(keepingCapacity: false)

        let env = ProcessInfo.processInfo.environment
        let nodeBin = env["CCB_NODE_BIN"] ?? "/opt/homebrew/bin/node"
        let bridgePath = env["CCB_BRIDGE_TS"] ?? resolveDefaultBridgePath()

        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodeBin)
        proc.arguments = ["--no-warnings", bridgePath]
        proc.environment = env

        let stdinPipe = Pipe()
        let stdoutPipe = Pipe()
        proc.standardInput = stdinPipe
        proc.standardOutput = stdoutPipe
        proc.standardError = FileHandle.nullDevice

        let readHandle = stdoutPipe.fileHandleForReading
        readHandle.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            if chunk.isEmpty {
                handle.readabilityHandler = nil
                return
            }
            DispatchQueue.main.async {
                self?.consumeStdout(chunk)
            }
        }

        do {
            try proc.run()
            self.bridgeProcess = proc
            self.bridgeStdin = stdinPipe.fileHandleForWriting
            self.bridgeStdout = readHandle
        } catch {
            readHandle.readabilityHandler = nil
            showToast("Failed to start Node bridge", tone: "red")
        }
    }

    private func resolveDefaultBridgePath() -> String {
        let exeURL = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        let candidate = exeURL.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("src/bridge.ts")
        return candidate.path
    }

    private func sendBridge(_ payload: [String: Any]) {
        guard let stdin = bridgeStdin,
              let data = try? JSONSerialization.data(withJSONObject: payload),
              var line = String(data: data, encoding: .utf8) else {
            return
        }
        line.append("\n")
        if let out = line.data(using: .utf8) {
            try? stdin.write(contentsOf: out)
        }
    }

    private func consumeStdout(_ chunk: Data) {
        stdoutBuffer.append(chunk)
        let newline = UInt8(ascii: "\n")
        while let idx = stdoutBuffer.firstIndex(of: newline) {
            let lineData = stdoutBuffer.subdata(in: 0..<idx)
            stdoutBuffer.removeSubrange(0...idx)
            if lineData.isEmpty { continue }
            handleBridgeLine(lineData)
        }
        if stdoutBuffer.count > 8 * 1024 * 1024 {
            stdoutBuffer.removeAll(keepingCapacity: false)
        }
    }

    private func handleBridgeLine(_ data: Data) {
        guard let msg = try? JSONDecoder().decode(BridgeIncoming.self, from: data) else { return }

        switch msg.type {
        case "close":
            // Only honor "close" if a closing action is still pending (never close a freshly woken panel)
            if pendingClosingAction {
                hidePanel(restoreBrowserFocus: false, sendSleep: true)
            }

        case "toast":
            if isPanelVisible {
                pendingClosingAction = false
            }
            if let text = msg.text {
                showToast(text, tone: msg.tone ?? "green")
            }

        case "results":
            // Never let a background JXA results payload cancel a pending closing action
            if !isPanelVisible && pendingClosingAction {
                return
            }
            if isPanelVisible {
                pendingClosingAction = false
            }
            if let reqId = msg.reqId, reqId < lastAppliedReqId {
                return
            }
            if let reqId = msg.reqId {
                lastAppliedReqId = reqId
            }

            if let updatedQuery = msg.updateQuery {
                suppressSearchEvent = true
                searchField.stringValue = updatedQuery
                if let editor = searchField.currentEditor() {
                    editor.selectedRange = NSRange(location: updatedQuery.utf16.count, length: 0)
                }
                suppressSearchEvent = false
            }

            if let scope = msg.scope {
                activeScope = scope
                updateScopePills()
            }
            if let bLabel = msg.browserLabel {
                browserLabel.stringValue = bLabel
            }
            if let cLabel = msg.resultCountLabel {
                countLabel.stringValue = cLabel
            }
            if let placeholder = msg.emptyPlaceholder {
                emptyLabel.stringValue = placeholder
            }

            let newRows = msg.rows ?? []
            let oldRows = self.rows
            let rowsChanged = (newRows != oldRows)
            if rowsChanged {
                let prevSelectedUid: String? = {
                    let idx = tableView.selectedRow
                    return (idx >= 0 && idx < oldRows.count) ? oldRows[idx].uid : nil
                }()

                self.rows = newRows
                emptyLabel.isHidden = !newRows.isEmpty

                let targetIdx: Int
                if newRows.isEmpty {
                    targetIdx = -1
                } else if let explicit = msg.selectIndex {
                    targetIdx = max(0, min(explicit, newRows.count - 1))
                } else if msg.reqId == nil, userMovedSelection, let prevUid = prevSelectedUid,
                          let preserved = newRows.firstIndex(where: { $0.uid == prevUid }) {
                    targetIdx = preserved
                } else {
                    targetIdx = 0
                }

                // In-place cell patch when row count is unchanged avoids NSTableView reload flash
                if !oldRows.isEmpty && newRows.count == oldRows.count {
                    let prevSelected = tableView.selectedRow
                    if targetIdx >= 0 && targetIdx != prevSelected {
                        selectRowProgrammatically(targetIdx)
                    }
                    forEachVisibleRow { r in
                        if msg.reqId != nil || newRows[r] != oldRows[r] || r == prevSelected || r == targetIdx {
                            styleVisibleRow(at: r, selected: targetIdx, reconfigure: true)
                        }
                    }
                    if targetIdx >= 0 {
                        updateFooterForSelection()
                    }
                } else {
                    tableView.reloadData()
                    updatePanelHeightForRowCount(newRows.count)
                    if targetIdx >= 0 {
                        selectRowProgrammatically(targetIdx)
                    } else {
                        footerHintsView.update(hint: "⇥ Scope · ⌘1–5 Filter · ⎋ Close", scale: max(1.0, uiScale))
                    }
                }
            } else {
                emptyLabel.isHidden = !newRows.isEmpty
                updatePanelHeightForRowCount(newRows.count)
                if !newRows.isEmpty && !userMovedSelection && tableView.selectedRow != 0 {
                    selectRowProgrammatically(0)
                }
                if msg.reqId != nil && !newRows.isEmpty {
                    let sel = tableView.selectedRow
                    forEachVisibleRow { styleVisibleRow(at: $0, selected: sel, reconfigure: true) }
                }
            }

            if let toast = msg.toast {
                showToast(toast.text, tone: toast.tone)
            }

        default:
            break
        }
    }

    // MARK: - Actions & Search

    func controlTextDidChange(_ obj: Notification) {
        guard !suppressSearchEvent else { return }
        userMovedSelection = false
        reqCounter += 1
        sendBridge([
            "type": "search",
            "reqId": reqCounter,
            "query": searchField.stringValue,
            "scope": activeScope,
        ])
    }

    @objc private func handleScopeButtonClick(_ sender: NSButton) {
        let idx = sender.tag
        guard idx >= 0, idx < Self.scopeIds.count else { return }
        activeScope = Self.scopeIds[idx]
        updateScopePills()
        sendSetScope(activeScope)
        focusSearchFieldPreservingCaret()
    }

    private func focusSearchFieldPreservingCaret() {
        if let editor = searchField.currentEditor(), panel.firstResponder === editor {
            return
        }
        panel.makeFirstResponder(searchField)
        if let editor = searchField.currentEditor() {
            let end = searchField.stringValue.utf16.count
            editor.selectedRange = NSRange(location: end, length: 0)
        }
    }

    private func sendSetScope(_ scope: String) {
        userMovedSelection = false
        reqCounter += 1
        sendBridge([
            "type": "set-scope",
            "reqId": reqCounter,
            "scope": scope,
            "query": searchField.stringValue,
        ])
    }

    private func sendCycleScope(direction: String) {
        userMovedSelection = false
        reqCounter += 1
        sendBridge([
            "type": "cycle-scope",
            "reqId": reqCounter,
            "direction": direction,
            "scope": activeScope,
            "query": searchField.stringValue,
        ])
    }

    private func triggerAction(slot: String) {
        let rowIdx = tableView.selectedRow
        guard rowIdx >= 0, rowIdx < rows.count else { return }
        let row = rows[rowIdx]
        let mayActivateBrowser = (slot == "primary" || slot == "ctrl" || slot == "shift")
        if mayActivateBrowser && !(slot == "primary" && row.kind == "site-search" && row.autocomplete != nil) {
            pendingClosingAction = true
            closingGeneration += 1
            let gen = closingGeneration
            let staysOpenCommand = (row.kind == "command" && (row.uid.hasSuffix(":copy-url") || row.uid.hasSuffix(":copy-markdown") || row.uid.hasSuffix(":close-duplicate-tabs")))
            if !staysOpenCommand {
                hidePanel(restoreBrowserFocus: false, sendSleep: false)
            }
            // Safety fallback so sleep/idle timer still arms if bridge didn't emit "close"
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
                guard let self, self.pendingClosingAction, self.closingGeneration == gen else { return }
                self.pendingClosingAction = false
                if !self.isPanelVisible {
                    self.sendBridge(["type": "sleep"])
                    self.armIdleExitTimer()
                }
            }
        }
        sendBridge([
            "type": "action",
            "slot": slot,
            "uid": row.uid,
            "index": rowIdx,
            "query": searchField.stringValue,
            "scope": activeScope,
        ])
    }

    @objc private func handleTableDoubleClick() {
        triggerAction(slot: "primary")
    }

    private func selectRowProgrammatically(_ index: Int) {
        guard index >= 0, index < rows.count else { return }
        isProgrammaticSelection = true
        tableView.selectRowIndexes(IndexSet(integer: index), byExtendingSelection: false)
        tableView.scrollRowToVisible(index)
        isProgrammaticSelection = false
        refreshSelectedCellStyles()
        updateFooterForSelection()
    }

    private func moveSelection(delta: Int) {
        guard !rows.isEmpty else { return }
        userMovedSelection = true
        let current = tableView.selectedRow
        let next: Int
        if current < 0 {
            next = delta > 0 ? 0 : rows.count - 1
        } else {
            next = (current + delta + rows.count) % rows.count
        }
        selectRowProgrammatically(next)
    }

    private func updateScopePills() {
        let idx = Self.scopeIds.firstIndex(of: activeScope) ?? 0
        let scale = max(1.0, uiScale)
        let fontSize = round(12 * scale * 2) / 2
        for btn in scopeButtons {
            let isActive = (btn.tag == idx)
            btn.isBordered = true
            btn.showsBorderOnlyWhileMouseInside = !isActive
            btn.attributedTitle = NSAttributedString(
                string: Self.scopeTitles[btn.tag],
                attributes: [
                    .font: NSFont.systemFont(ofSize: fontSize, weight: isActive ? .semibold : .regular),
                    .foregroundColor: isActive ? NSColor.labelColor : NSColor.secondaryLabelColor,
                ]
            )
        }
    }

    private func currentHighlightTokens() -> [String] {
        var raw = searchField?.stringValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !raw.isEmpty else { return [] }
        if raw.hasPrefix("@") {
            let scopeAliases: Set<String> = [
                "@t", "@tab", "@tabs", "@b", "@bm", "@bookmark", "@bookmarks",
                "@h", "@hist", "@history", "@c", "@cmd", "@command", "@commands",
            ]
            if let sp = raw.firstIndex(of: " ") {
                if scopeAliases.contains(raw[..<sp].lowercased()) {
                    raw = String(raw[raw.index(after: sp)...]).trimmingCharacters(in: .whitespaces)
                }
            } else if scopeAliases.contains(raw.lowercased()) {
                return []
            }
        }
        guard !raw.isEmpty else { return [] }
        return raw.components(separatedBy: .whitespaces).filter { $0.count >= 1 }
    }

    private func setHoveredRow(_ nextRow: Int) {
        let prev = hoveredRow
        hoveredRow = nextRow
        if prev >= 0, prev < rows.count,
           let rv = tableView.rowView(atRow: prev, makeIfNecessary: false) as? CommandRowView {
            rv.isHovered = false
        }
        if nextRow >= 0, nextRow < rows.count,
           let rv = tableView.rowView(atRow: nextRow, makeIfNecessary: false) as? CommandRowView {
            rv.isHovered = true
        }
    }

    private func clearHover() {
        setHoveredRow(-1)
        tableView?.resetHover()
    }

    private func updateFooterForSelection() {
        let scale = max(1.0, uiScale)
        let idx = tableView.selectedRow
        if idx >= 0, idx < rows.count {
            footerHintsView.update(hint: rows[idx].hint, scale: scale)
        } else {
            footerHintsView.update(hint: "↩ Open · ⌥↩ Close Tab · ⌘↩ Copy URL · ⇥ Scope", scale: scale)
        }
    }

    private func showToast(_ text: String, tone: String) {
        guard let toastLabel else { return }
        NSHapticFeedbackManager.defaultPerformer.perform(.generic, performanceTime: .now)
        toastTimer?.invalidate()
        toastLabel.stringValue = text
        toastLabel.textColor = semanticColor(for: tone)
        toastLabel.alphaValue = 1.0

        toastTimer = Timer.scheduledTimer(withTimeInterval: 1.4, repeats: false) { [weak self] _ in
            DispatchQueue.main.async {
                NSAnimationContext.runAnimationGroup { ctx in
                    ctx.duration = 0.2
                    self?.toastLabel.animator().alphaValue = 0.0
                } completionHandler: {
                    DispatchQueue.main.async {
                        if self?.toastLabel.alphaValue == 0.0 {
                            self?.toastLabel.stringValue = ""
                            self?.toastLabel.alphaValue = 1.0
                        }
                    }
                }
            }
        }
    }

    // MARK: - Image Cache

    private func symbolImage(named symbolName: String) -> NSImage? {
        let pt = round(14 * uiScale)
        let cacheKey = "\(symbolName)@\(Int(pt))"
        if let cached = symbolImageCache[cacheKey] { return cached }
        if let sym = NSImage(systemSymbolName: symbolName, accessibilityDescription: nil) {
            let cfg = NSImage.SymbolConfiguration(pointSize: pt, weight: .medium)
            let configured = sym.withSymbolConfiguration(cfg) ?? sym
            configured.isTemplate = true
            symbolImageCache[cacheKey] = configured
            return configured
        }
        return nil
    }

    private func imageForRow(_ row: BridgeRow) -> NSImage? {
        if row.iconType == "file" {
            if let cached = fileImageCache[row.iconSrc] { return cached }
            let resolvedPath = URL(fileURLWithPath: row.iconSrc).resolvingSymlinksInPath().path
            if resolvedPath.hasPrefix(faviconsRootPrefix), let img = NSImage(contentsOfFile: resolvedPath) {
                img.isTemplate = false
                if fileImageCache.count >= 200 {
                    fileImageCache.removeAll(keepingCapacity: true)
                }
                fileImageCache[row.iconSrc] = img
                return img
            }
        }
        let symbolName = row.iconType == "symbol" ? row.iconSrc : "globe"
        return symbolImage(named: symbolName)
    }

    private func activeModForRow(_ row: BridgeRow, isSelected: Bool) -> BridgeRowMod? {
        guard isSelected, let modKey = activeModifier else { return nil }
        return row.mods?[modKey]
    }

    // MARK: - NSTableViewDataSource / Delegate

    func numberOfRows(in tableView: NSTableView) -> Int {
        rows.count
    }

    func tableView(_ tableView: NSTableView, rowViewForRow row: Int) -> NSTableRowView? {
        let rv = CommandRowView()
        rv.isHovered = (row == hoveredRow)
        if row >= 0, row < rows.count, row == tableView.selectedRow {
            rv.isDestructivePreview = (activeModForRow(rows[row], isSelected: true)?.destructive == true)
        }
        return rv
    }

    func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
        guard row >= 0, row < rows.count else { return nil }
        let id = NSUserInterfaceItemIdentifier("CommandCell")
        let cell = (tableView.makeView(withIdentifier: id, owner: self) as? CommandCellView) ?? {
            let c = CommandCellView()
            c.identifier = id
            return c
        }()
        let item = rows[row]
        let isSelected = (row == tableView.selectedRow)
        let mod = activeModForRow(item, isSelected: isSelected)
        let modImg = mod.flatMap { symbolImage(named: $0.iconSymbol) }
        cell.configure(
            row: item,
            image: imageForRow(item),
            selected: isSelected,
            scale: uiScale,
            activeMod: mod,
            modImage: modImg,
            highlightTokens: currentHighlightTokens()
        )
        return cell
    }

    func tableViewSelectionDidChange(_ notification: Notification) {
        if !isProgrammaticSelection {
            userMovedSelection = true
        }
        refreshSelectedCellStyles()
        updateFooterForSelection()
        focusSearchFieldPreservingCaret()
    }

    private func styleVisibleRow(at r: Int, selected: Int, reconfigure: Bool) {
        let isSelected = (r == selected)
        let item = rows[r]
        let mod = activeModForRow(item, isSelected: isSelected)
        let modImg = mod.flatMap { symbolImage(named: $0.iconSymbol) }
        if let rowView = tableView.rowView(atRow: r, makeIfNecessary: isSelected) as? CommandRowView {
            rowView.isDestructivePreview = (isSelected && (mod?.destructive == true))
        }
        if let cell = tableView.view(atColumn: 0, row: r, makeIfNecessary: false) as? CommandCellView {
            if reconfigure {
                cell.configure(
                    row: item,
                    image: imageForRow(item),
                    selected: isSelected,
                    scale: uiScale,
                    activeMod: mod,
                    modImage: modImg,
                    highlightTokens: currentHighlightTokens()
                )
            } else {
                cell.applySelectionColors(selected: isSelected, activeMod: mod, modImage: modImg)
            }
        }
    }

    private func forEachVisibleRow(_ body: (Int) -> Void) {
        let visibleRange = tableView.rows(in: tableView.visibleRect)
        let start = max(0, visibleRange.location)
        let end = min(rows.count, visibleRange.location + visibleRange.length)
        guard start < end else { return }
        for r in start..<end { body(r) }
    }

    private func refreshSelectedCellStyles() {
        let selected = tableView.selectedRow
        forEachVisibleRow { styleVisibleRow(at: $0, selected: selected, reconfigure: false) }
    }
}

// MARK: - Entry Point

MainActor.assumeIsolated {
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let controller = CommandBarController()
    app.delegate = controller
    app.run()
}
