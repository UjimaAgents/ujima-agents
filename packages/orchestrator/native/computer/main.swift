// Lets the daemon use Mac apps in the background: one JSON request per line on stdin, one JSON answer per line on stdout.
// It never posts a global event, never activates an app, never moves the pointer and never takes a picture.
// What an agent may do is decided in `src/services/computer.ts`. This program checks again that the app, window and element are the same.
import AppKit
import ApplicationServices

// Not documented by Apple: the number of an accessibility window, the place of an event inside its window,
// and a permission of our own. Without the last one macOS asks for the terminal that started Ujima, and gives it to every program there.
@_silgen_name("_AXUIElementGetWindow") func windowNumber(_ element: AXUIElement, _ number: UnsafeMutablePointer<CGWindowID>) -> AXError
@_silgen_name("CGEventSetWindowLocation") func setWindowLocation(_ event: CGEvent, _ point: CGPoint)
@_silgen_name("responsibility_spawnattrs_setdisclaim") func disclaim(_ attributes: UnsafeMutablePointer<posix_spawnattr_t?>, _ on: Int32) -> Int32

struct Fail: Error {
    let code: String, text: String
    init(_ text: String, code: String = "failed") { self.text = text; self.code = code }
}

// MARK: Accessibility

/// An element as a dictionary key.
struct Ref: Hashable {
    let element: AXUIElement
    static func == (a: Ref, b: Ref) -> Bool { CFEqual(a.element, b.element) }
    func hash(into hasher: inout Hasher) { hasher.combine(CFHash(element)) }
}

func get(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
func getElement(_ element: AXUIElement, _ name: String) -> AXUIElement? {
    guard let value = get(element, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}
func children(_ element: AXUIElement) -> [AXUIElement] { get(element, "AXChildren") as? [AXUIElement] ?? [] }
func set(_ element: AXUIElement, _ name: String, _ value: CFTypeRef) -> Bool {
    var can = DarwinBoolean(false)
    guard AXUIElementIsAttributeSettable(element, name as CFString, &can) == .success, can.boolValue else { return false }
    return AXUIElementSetAttributeValue(element, name as CFString, value) == .success
}

let wanted = ["AXRole", "AXSubrole", "AXTitle", "AXDescription", "AXValue", "AXFrame", "AXChildren", "AXEnabled", "AXSelected", "AXExpanded",
              "AXPlaceholderValue", "AXTitleUIElement", "AXHelp", "AXURL"]

/// All wanted attributes in one round trip. What the element does not have is left out.
func readAll(_ element: AXUIElement) -> [String: CFTypeRef] {
    var list: CFArray?
    guard AXUIElementCopyMultipleAttributeValues(element, wanted as CFArray, [], &list) == .success, let values = list as [AnyObject]? else { return [:] }
    var out: [String: CFTypeRef] = [:]
    for (name, value) in zip(wanted, values) where !(value is NSNull) {
        if CFGetTypeID(value) == AXValueGetTypeID(), AXValueGetType(value as! AXValue) == .axError { continue }
        out[name] = value
    }
    return out
}

func rect(_ value: CFTypeRef?) -> CGRect? {
    guard let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var out = CGRect.zero
    return AXValueGetValue(value as! AXValue, .cgRect, &out) ? out : nil
}
func words(_ value: CFTypeRef?) -> String {
    let text = (value as? String) ?? (value as? NSAttributedString)?.string ?? (value as? NSNumber).map { "\($0)" } ?? ""
    return String(text.split(whereSeparator: \.isWhitespace).joined(separator: " ").prefix(4000))
}
func actions(_ element: AXUIElement) -> [String] {
    var names: CFArray?
    return AXUIElementCopyActionNames(element, &names) == .success ? names as? [String] ?? [] : []
}
func isSecure(_ app: App, _ element: AXUIElement) -> Bool { get(element, "AXSubrole") as? String == "AXSecureTextField" || app.secrets.contains(Ref(element: element)) }
func focused(_ app: App) -> AXUIElement? { getElement(app.element, "AXFocusedUIElement") }

// MARK: Looking

let roles = ["AXButton": "button", "AXMenuButton": "popup", "AXDisclosureTriangle": "button", "AXCheckBox": "checkbox", "AXRadioButton": "radio",
             "AXPopUpButton": "popup", "AXComboBox": "combobox", "AXTextField": "edit", "AXTextArea": "edit", "AXWebArea": "page", "AXLink": "link",
             "AXImage": "image", "AXStaticText": "text", "AXHeading": "heading", "AXMenuItem": "menuitem", "AXSlider": "slider",
             "AXIncrementor": "stepper", "AXRow": "row", "AXProgressIndicator": "progress", "AXTabGroup": "tabs", "AXGroup": "group"]
let windowButtons = ["AXCloseButton": "close window", "AXMinimizeButton": "minimize window", "AXZoomButton": "zoom window", "AXFullScreenButton": "full screen"]
let namedByText: Set = ["button", "link", "row", "menuitem", "checkbox", "radio", "popup", "heading"]
let onlyWithName: Set = ["image", "text", "group", "tabs", "row", "heading", "menuitem"]

struct Control {
    let n: Int, element: AXUIElement, role: String
    var name: String
    let value: String, state: String, frame: CGRect
    var line: String { "\(n) \(role) \(name) \(value) \(state)" }
    var center: CGPoint { CGPoint(x: frame.midX, y: frame.midY) }
}
struct Scene { let window: AXUIElement, title: String, dialog: Bool, controls: [Control], areas: [(element: AXUIElement, frame: CGRect)], cut: Bool }

final class App {
    let pid: pid_t, bundleId: String, element: AXUIElement, running: NSRunningApplication?
    var numbers: [Ref: Int] = [:], window: AXUIElement?, awake = false
    var began = Date()                  // what the person did in the app after this makes the agent stop
    var secrets: Set<Ref> = []          // fields that were password fields once. A "Show password" button must not open them
    init(_ pid: pid_t, _ bundleId: String) {
        self.pid = pid; self.bundleId = bundleId; element = AXUIElementCreateApplication(pid)
        running = DispatchQueue.main.sync { NSRunningApplication(processIdentifier: pid) }      // on the main thread only: elsewhere it now and then does not know an app
    }

    /// Browsers and Electron apps list their controls only for somebody who asks for it. True when this app is one of them.
    func wake() -> Bool {
        if awake { return false }
        awake = true
        return AXUIElementSetAttributeValue(element, "AXManualAccessibility" as CFString, kCFBooleanTrue) == .success
    }

    /// A dialog that blocks the app, else the window that keys would go to. AXWindows leaves out windows on other Spaces, the other two do not.
    func front() throws -> AXUIElement {
        let all = get(element, "AXWindows") as? [AXUIElement] ?? []
        if let modal = all.first(where: { get($0, "AXModal") as? Bool == true }) { return modal }
        guard let found = getElement(element, "AXFocusedWindow") ?? getElement(element, "AXMainWindow") ?? all.first else { throw Fail("The app has no open window.") }
        return found
    }

    /// The file dialogs of macOS and the like are parts of other programs inside the window. Only the web view of the app itself is not foreign.
    func isForeign(_ element: AXUIElement) -> Bool {
        var owner: pid_t = 0
        guard AXUIElementGetPid(element, &owner) == .success else { return true }
        if owner == pid { return false }
        var path = [CChar](repeating: 0, count: 4096)
        proc_pidpath(owner, &path, 4096)
        return !String(cString: path).contains("/com.apple.WebKit.WebContent")
    }

    func scan(limit: Int = 400, seconds: Double = 2) throws -> Scene {
        let root = try front(), end = Date().addingTimeInterval(seconds), focus = focused(self)
        guard let area = rect(get(root, "AXFrame")) else { throw Fail("The app did not answer.") }
        var found: [Control] = [], areas: [(AXUIElement, CGRect)] = [], cut = false
        var dialog = get(root, "AXModal") as? Bool == true || ["AXDialog", "AXSystemDialog"].contains(get(root, "AXSubrole") as? String)
        var stack: [(AXUIElement, CGRect, Int?)] = [(root, area, nil)]          // element, what is in sight, the control that it is a part of
        while let (element, sight, owner) = stack.popLast() {
            if found.count >= limit || Date() > end { cut = true; break }
            if isForeign(element) { continue }
            let got = readAll(element), kind = got["AXRole"] as? String ?? "", sub = got["AXSubrole"] as? String ?? ""
            if kind == "AXSheet" { dialog = true }
            if sub == "AXSecureTextField" { secrets.insert(Ref(element: element)) }
            let secret = !secrets.isEmpty && secrets.contains(Ref(element: element))
            var clip = sight, part = owner
            if let frame = rect(got["AXFrame"]), frame.width >= 2, frame.height >= 2 {
                if kind == "AXMenu" || kind == "AXSheet" { clip = .infinite }     // these may stick out of the window
                if !clip.intersects(frame) { continue }                          // scrolled out of sight, and what is in it too
                if kind == "AXScrollArea" || kind == "AXWebArea" { clip = clip.intersection(frame) }
                if kind == "AXScrollArea" { areas.append((element, clip)) }
                if let role = roles[kind] {
                    let (name, value, state) = describe(got, role, sub, secret, focus.map { CFEqual($0, element) } ?? false)
                    if role == "text", let owner {
                        if found[owner].name.count < 100, !found[owner].name.contains(name) { found[owner].name = (found[owner].name + " " + name).trimmingCharacters(in: .whitespaces) }
                    } else if !(name.isEmpty && onlyWithName.contains(role)) || namedByText.contains(role) {
                        let n = numbers[Ref(element: element)] ?? numbers.count + 1
                        numbers[Ref(element: element)] = n
                        if namedByText.contains(role) { part = found.count }
                        found.append(Control(n: n, element: element, role: role, name: name, value: value, state: state, frame: frame))
                    }
                }
            }
            if secret || kind == "AXScrollBar" { continue }
            var parts = got["AXChildren"] as? [AXUIElement] ?? []
            if parts.count > 40, let visible = (get(element, "AXVisibleRows") ?? get(element, "AXVisibleChildren")) as? [AXUIElement], !visible.isEmpty { parts = visible }
            stack.append(contentsOf: parts.reversed().map { ($0, clip, part) })
        }
        found.removeAll { $0.name.isEmpty && onlyWithName.contains($0.role) }
        return Scene(window: root, title: words(get(root, "AXTitle")), dialog: dialog, controls: found, areas: areas, cut: cut)
    }
}

func describe(_ got: [String: CFTypeRef], _ role: String, _ sub: String, _ secret: Bool, _ focus: Bool) -> (String, String, String) {
    var value = words(got["AXValue"]), state: [String] = [], name = words(got["AXTitle"])
    if name.isEmpty { name = words(got["AXDescription"]) }
    if name.isEmpty, let label = got["AXTitleUIElement"], CFGetTypeID(label) == AXUIElementGetTypeID() { name = words(get(label as! AXUIElement, "AXValue")) }
    if role == "text" { name = value.isEmpty ? name : value }
    if name.isEmpty { name = words(got["AXPlaceholderValue"]) }
    if name.isEmpty { name = words(got["AXHelp"]) }
    if name.isEmpty { name = windowButtons[sub] ?? "" }
    switch role {
    case "checkbox", "radio": state.append(value == "1" ? "on" : value == "2" ? "mixed" : "off"); value = ""
    case "page": value = (got["AXURL"] as? URL)?.absoluteString ?? ""
    case "edit", "combobox", "popup", "slider", "stepper", "progress": break
    default: value = ""
    }
    if secret { value = "(password)" }
    if got["AXSelected"] as? Bool == true { state.append("selected") }
    if let open = got["AXExpanded"] as? Bool { state.append(open ? "expanded" : "collapsed") }
    if got["AXEnabled"] as? Bool == false { state.append("disabled") }
    if focus { state.append("focused") }
    return (name, value, state.joined(separator: ", "))
}

/// Everything after the Apple menu, which belongs to macOS.
func menus(_ app: App) -> [AXUIElement] { getElement(app.element, "AXMenuBar").map { Array(children($0).dropFirst()) } ?? [] }

func show(_ app: App, _ scene: Scene) -> [String: Any] {
    app.window = scene.window
    let bundle = app.running?.bundleURL.flatMap(Bundle.init(url:))
    return ["window": scene.title, "dialog": scene.dialog, "cut": scene.cut, "menus": menus(app).map { words(get($0, "AXTitle")) },
            "language": Bundle.preferredLocalizations(from: bundle?.localizations ?? [], forPreferences: Locale.preferredLanguages).first ?? "",
            "controls": scene.controls.map { ["n": $0.n, "role": $0.role, "name": $0.name, "value": $0.value, "state": $0.state] as [String: Any] }]
}

// MARK: The person

var visits: [pid_t: Date] = [:]         // when the person last came to an app
func lastInput() -> Date {
    let kinds: [CGEventType] = [.leftMouseDown, .rightMouseDown, .keyDown, .scrollWheel]
    return Date().addingTimeInterval(-(kinds.map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }.min() ?? 0))
}

/// Before every action, and between the characters of a text.
func check(_ app: App) throws {
    guard AXIsProcessTrusted() else { throw Fail("macOS does not let Ujima use apps.", code: "access") }
    let (open, visited, front) = DispatchQueue.main.sync {
        (app.running?.isTerminated == false && app.running?.bundleIdentifier == app.bundleId, visits[app.pid], NSWorkspace.shared.frontmostApplication?.processIdentifier)
    }
    guard open else { throw Fail("The app is not open any more.", code: "changed") }
    if (front == app.pid && lastInput() > app.began) || (visited.map { $0 > app.began } ?? false) { throw Fail("The person uses the app now.", code: "person") }
}

// MARK: Acting

func pause(_ seconds: Double) { Thread.sleep(forTimeInterval: seconds) }

/// Runs an action, waits until the tree is quiet (at most 1.5 s) and shows the window as it is then.
func act(_ app: App, _ action: () throws -> Void) throws -> [String: Any] {
    try check(app)
    try action()
    let start = Date()
    var now: Scene?, quiet = 0
    while quiet < 2, Date().timeIntervalSince(start) < 1.5 {
        pause(0.1)
        let next = try? app.scan(seconds: 0.7)
        quiet = next?.controls.map(\.line) == now?.controls.map(\.line) && now != nil ? quiet + 1 : 0
        now = next
    }
    guard let now else { app.window = nil; return ["window": "", "controls": [Any](), "menus": [Any]()] }
    return show(app, now)
}

/// The window as it is now, if it is still the one that the agent read.
func same(_ app: App) throws -> Scene {
    let scene = try app.scan()
    guard let window = app.window, CFEqual(window, scene.window) else { throw Fail("Another window is in front now.", code: "changed") }
    return scene
}

/// The control with this number, if it is still what the agent read.
func find(_ app: App, _ request: [String: Any]) throws -> (Scene, Control) {
    let scene = try same(app)
    guard let now = scene.controls.first(where: { $0.n == request["n"] as? Int }) else { throw Fail("It is not in the window any more.", code: "changed") }
    guard now.role == request["role"] as? String, now.name == request["name"] as? String else { throw Fail("It is now the \(now.role) \"\(now.name)\".", code: "changed") }
    if now.state.contains("disabled") { throw Fail("It is disabled.") }
    return (scene, now)
}

/// Without a window an app cannot tell which one is meant, since the window server did not route the event.
func post(_ app: App, _ event: CGEvent?, in window: AXUIElement? = nil, at point: CGPoint = .zero) {
    guard let event else { return }
    var number: CGWindowID = 0
    if let window, let frame = rect(get(window, "AXFrame")), windowNumber(window, &number) == .success {
        event.location = point
        for field in [51, 91, 92] { event.setIntegerValueField(CGEventField(rawValue: UInt32(field))!, value: Int64(number)) }      // 51 is the one AppKit reads
        setWindowLocation(event, CGPoint(x: point.x - frame.minX, y: point.y - frame.minY))
    }
    event.postToPid(app.pid)
}
let source = CGEventSource(stateID: .privateState)       // so that keys the person holds down do not mix in

func press(_ app: App, _ scene: Scene, _ control: Control) throws {
    // A row is only selected. Its name is content, so a press that opens or sends something would go unasked.
    if control.role == "row" {
        guard set(control.element, "AXSelected", kCFBooleanTrue) else { throw Fail("This row cannot be selected.") }
        return
    }
    // On web pages the box around a text often takes the click, not the text.
    for element in [control.element, getElement(control.element, "AXParent")].compactMap({ $0 }) {
        guard let action = ["AXPress", "AXPick"].first(where: actions(element).contains) else { continue }
        let error = AXUIElementPerformAction(element, action as CFString)
        // An app that opens a dialog or menu inside the action answers late. The press has happened, so it is never sent twice.
        guard error == .success || error == .cannotComplete else { throw Fail("The app did not take the press.") }
        return
    }
    if control.role == "edit", set(control.element, "AXFocused", kCFBooleanTrue) { return }
    for type in [CGEventType.leftMouseDown, .leftMouseUp] {
        let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: control.center, mouseButton: .left)
        event?.setIntegerValueField(.mouseEventClickState, value: 1)
        post(app, event, in: scene.window, at: control.center)
        pause(0.02)
    }
}

/// The text without characters that are keys: a tab moves on to the next control, where a space would press it, and a carriage return sends.
func typeable(_ text: String) -> [Character] {
    text.compactMap { character in
        if character.isNewline { return "\n" }
        if character == "\t" { return " " }
        return character.unicodeScalars.contains { $0.properties.generalCategory == .control || (0xF700...0xF8FF).contains($0.value) } ? nil : character
    }
}

/// Characters as key events. A line break goes as shift+return, because return alone sends the message in a chat.
func send(_ app: App, _ text: String) throws {
    for (index, character) in typeable(text).enumerated() {
        if index % 20 == 0 { try check(app) }
        let units = Array(String(character).utf16), newline = character == "\n"
        for down in [true, false] {
            let event = CGEvent(keyboardEventSource: source, virtualKey: newline ? 36 : 0, keyDown: down)
            if newline { event?.flags = .maskShift } else { event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units) }
            post(app, event)
        }
        pause(0.004)
    }
    pause(0.1)
}

var openMenu: AXUIElement?              // it takes the keyboard from the person, so it must not outlive us

/// Picks an entry of a popup in one go.
func choose(_ app: App, _ popup: AXUIElement, _ text: String) throws {
    if get(popup, "AXDOMIdentifier") != nil {                  // on a web page the first letters select an entry, and no menu opens
        guard set(popup, "AXFocused", kCFBooleanTrue) else { throw Fail("The list did not take the focus.") }
        pause(0.05)
        try send(app, text)
        let now = words(get(popup, "AXValue"))
        guard now == text else { throw Fail("There is no \"\(text)\". It is now \"\(now)\".") }
        return
    }
    AXUIElementPerformAction(popup, "AXPress" as CFString)
    for _ in 0..<50 {
        if let menu = children(popup).first(where: { get($0, "AXRole") as? String == "AXMenu" }) {
            openMenu = menu
            defer { openMenu = nil }
            let items = children(menu).map { ($0, words(get($0, "AXTitle"))) }
            if let item = items.first(where: { $0.1 == text }) { AXUIElementPerformAction(item.0, "AXPress" as CFString); return }
            AXUIElementPerformAction(menu, "AXCancel" as CFString)
            throw Fail("There is no \"\(text)\", only: " + items.map(\.1).filter { !$0.isEmpty }.joined(separator: ", "))
        }
        pause(0.01)
    }
    throw Fail("The list did not open.")
}

/// Presses an entry of the menu bar. The menu itself stays closed.
func menu(_ app: App, _ path: [String]) throws {
    let plain = { (text: String) in text.replacingOccurrences(of: "...", with: "…") }
    var level = menus(app), item: AXUIElement?
    for title in path {
        guard let next = level.first(where: { plain(words(get($0, "AXTitle"))) == plain(title) }) else {
            throw Fail("There is no \"\(title)\", only: " + level.map { words(get($0, "AXTitle")) }.filter { !$0.isEmpty }.joined(separator: ", "))
        }
        item = next
        level = children(next).first.map(children) ?? []
    }
    guard let item, level.isEmpty else { throw Fail("Choose one of: " + level.map { words(get($0, "AXTitle")) }.filter { !$0.isEmpty }.joined(separator: ", ")) }
    if get(item, "AXEnabled") as? Bool == false { throw Fail("It is disabled.") }
    let error = AXUIElementPerformAction(item, "AXPress" as CFString)
    guard error == .success || error == .cannotComplete else { throw Fail("The app did not take the choice.") }
}

func type(_ app: App, _ target: AXUIElement, _ text: String) throws {
    if isSecure(app, target) { throw Fail("Only the person may fill in a password field.", code: "password") }
    let number = get(target, "AXRole") as? String == "AXSlider" ? Double(text) : nil
    // A rich text field of a web page shows a value that is set, but the page is never told about it. Keys it does notice.
    let rich = get(target, "AXRole") as? String == "AXTextArea" && get(target, "AXDOMIdentifier") != nil
    if !rich, set(target, "AXValue", number.map { $0 as CFNumber } ?? text as CFString) {
        for _ in 0..<10 {                                  // a web view takes the text a moment later
            if number != nil || words(get(target, "AXValue")) == words(text as CFString) { return }
            pause(0.02)
        }
    }
    _ = set(target, "AXFocused", kCFBooleanTrue)
    pause(0.05)
    guard let field = focused(app), CFEqual(field, target), !isSecure(app, field) else { throw Fail("The field did not take the focus.") }
    var all = CFRange(location: 0, length: (get(target, "AXValue") as? String ?? "").utf16.count)
    if let range = AXValueCreate(.cfRange, &all) { _ = set(target, "AXSelectedTextRange", range) }
    try send(app, text)
}

func scroll(_ app: App, _ scene: Scene, _ point: CGPoint?, _ direction: String, _ amount: Double) throws {
    guard let (x, y) = ["up": (0.0, -1.0), "down": (0, 1), "left": (-1, 0), "right": (1, 0)][direction] else { throw Fail("Unknown direction.") }
    let inside = scene.areas.last { area in point.map(area.frame.contains) ?? false }
    let area = inside ?? scene.areas.max { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }
    if let area, let bar = getElement(area.element, y != 0 ? "AXVerticalScrollBar" : "AXHorizontalScrollBar"), let old = get(bar, "AXValue") as? Double,
       let content = (get(area.element, "AXContents") as? [AXUIElement])?.first, let size = rect(get(content, "AXFrame"))?.size {
        let hidden = max(1, y != 0 ? size.height - area.frame.height : size.width - area.frame.width)
        if set(bar, "AXValue", min(1, max(0, old + (x + y) * amount * 50 / hidden)) as CFNumber) { return }
    }
    let event = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: Int32(-y * amount * 50), wheel2: Int32(-x * amount * 50), wheel3: 0)
    let whole = area?.frame ?? rect(get(scene.window, "AXFrame")) ?? .zero
    post(app, event, in: scene.window, at: point ?? CGPoint(x: whole.midX, y: whole.midY))
}

func open(_ id: String) throws -> [String: Any] {
    // An app that runs from an unusual folder, such as Downloads, is not always known by its identifier.
    let running = DispatchQueue.main.sync { NSRunningApplication.runningApplications(withBundleIdentifier: id).first?.bundleURL }
    guard let url = running ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) else { throw Fail("The app is not on this Mac.") }
    let config = NSWorkspace.OpenConfiguration()
    (config.activates, config.addsToRecentItems, config.promptsUserIfNeeded) = (false, false, false)
    let done = DispatchSemaphore(value: 0)
    var pid: pid_t?, failure: String?
    NSWorkspace.shared.openApplication(at: url, configuration: config) { app, error in pid = app?.processIdentifier; failure = error?.localizedDescription; done.signal() }
    _ = done.wait(timeout: .now() + 10)
    guard let pid else { throw Fail(failure ?? "The app did not start.") }
    return ["pid": Int(pid)]
}

/// The apps that are open, and those in the usual folders.
func list() -> [[String: Any]] {
    var out: [String: [String: Any]] = [:]
    let folders = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities", NSHomeDirectory() + "/Applications"]
    for url in folders.flatMap({ (try? FileManager.default.contentsOfDirectory(at: URL(fileURLWithPath: $0), includingPropertiesForKeys: nil)) ?? [] }) where url.pathExtension == "app" {
        if let id = Bundle(url: url)?.bundleIdentifier { out[id] = ["name": FileManager.default.displayName(atPath: url.path), "bundleId": id] }
    }
    for app in NSWorkspace.shared.runningApplications where app.activationPolicy == .regular {
        if let id = app.bundleIdentifier { out[id] = ["name": app.localizedName ?? id, "bundleId": id, "pid": Int(app.processIdentifier)] }
    }
    return Array(out.values)
}

// MARK: "Kofi uses this app", on top of the window, with a button to stop

final class Pill: NSObject {
    let panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
    let label = NSTextField(labelWithString: ""), button = NSButton(title: "Stop", target: nil, action: nil)
    var window: AXUIElement?, timer: Timer?

    override init() {
        super.init()
        let box = NSStackView(views: [label, button])
        box.edgeInsets = NSEdgeInsets(top: 8, left: 18, bottom: 8, right: 10)
        box.spacing = 12
        box.appearance = NSAppearance(named: .darkAqua)
        box.wantsLayer = true
        box.layer?.backgroundColor = NSColor(white: 0.1, alpha: 1).cgColor
        box.layer?.cornerRadius = 20
        label.font = .systemFont(ofSize: 14, weight: .bold)
        button.bezelStyle = .rounded
        (button.target, button.action) = (self, #selector(stop))
        (panel.isOpaque, panel.backgroundColor, panel.hasShadow, panel.contentView) = (false, .clear, true, box)
        panel.isReleasedWhenClosed = false
    }
    @objc func stop() { write(["event": "stop"]); quit() }

    func show(_ text: String?, _ window: AXUIElement?) {
        self.window = text == nil ? nil : window
        label.stringValue = text ?? ""
        if self.window != nil, timer == nil { timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in self?.follow() } }
        follow()
    }
    func follow() {
        var number: CGWindowID = 0
        guard let window, let frame = rect(get(window, "AXFrame")), windowNumber(window, &number) == .success,
              let seen = CGWindowListCopyWindowInfo([.optionIncludingWindow], number) as? [[String: Any]], seen.first?[kCGWindowIsOnscreen as String] as? Bool == true,
              let screen = NSScreen.screens.first else {
            panel.orderOut(nil)
            if window == nil { timer?.invalidate(); timer = nil }
            return
        }
        let size = panel.contentView?.fittingSize ?? .zero
        panel.setFrame(NSRect(x: frame.maxX - size.width - 24, y: screen.frame.maxY - frame.minY - size.height / 2, width: size.width, height: size.height), display: true)
        panel.order(.above, relativeTo: Int(number))        // next to its window, so it never covers what the person works on
    }
}

// MARK: Requests

var app: App?

func answer(_ request: [String: Any]) throws -> [String: Any] {
    let command = request["cmd"] as? String ?? "", id = request["bundleId"] as? String ?? ""
    switch command {
    case "status": return ["trusted": AXIsProcessTrusted()]
    case "ask":         // only after the person pressed the button for it: this makes macOS show its own question and lists us
        AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")!)
        return [:]
    case "apps": return ["apps": DispatchQueue.main.sync(execute: list)]
    case "open": return try open(id)
    case "pill":
        DispatchQueue.main.async { [window = app?.window] in pill.show(request["text"] as? String, window) }
        return [:]
    default: break
    }
    guard let pid = request["pid"] as? Int, !id.isEmpty else { throw Fail("The app is missing.") }
    if app?.pid != pid_t(pid) || app?.bundleId != id || app?.running?.isTerminated != false { app = App(pid_t(pid), id) }
    guard let app else { throw Fail("The app is missing.") }
    if request["fresh"] as? Bool == true { app.began = Date() }
    try check(app)
    switch command {
    case "look":
        let start = Date(), woken = app.wake()
        var scene = try app.scan()
        while woken, Date().timeIntervalSince(start) < 4, !scene.controls.contains(where: { $0.role == "page" }) { pause(0.1); scene = try app.scan() }
        return show(app, scene)
    case "press": let (scene, control) = try find(app, request); return try act(app) { try press(app, scene, control) }
    case "type": let (_, control) = try find(app, request); return try act(app) { try type(app, control.element, request["text"] as? String ?? "") }
    case "choose": let (_, control) = try find(app, request); return try act(app) { try choose(app, control.element, request["text"] as? String ?? "") }
    case "menu": _ = try same(app); return try act(app) { try menu(app, request["path"] as? [String] ?? []) }
    case "scroll":
        let on = request["n"] == nil ? nil : try find(app, request), scene = try on?.0 ?? same(app)
        return try act(app) { try scroll(app, scene, on?.1.center, request["direction"] as? String ?? "down", request["amount"] as? Double ?? 6) }
    default: throw Fail("Unknown command.")
    }
}

let output = NSLock()
func write(_ message: [String: Any]) {
    output.lock(); defer { output.unlock() }
    FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: message) + Data("\n".utf8))
}
func reply(_ line: String) {
    let request = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? [String: Any] ?? [:]
    var out: [String: Any]
    do { out = try answer(request) } catch { out = ["error": (error as? Fail)?.text ?? error.localizedDescription, "code": (error as? Fail)?.code ?? "failed"] }
    out["id"] = request["id"] ?? NSNull()
    write(out)
}
/// The daemon closes stdin to stop an action. It works at once, whatever the other threads do.
func quit() -> Never {
    if let openMenu { AXUIElementPerformAction(openMenu, "AXCancel" as CFString) }
    _exit(0)
}

// Start again as a program that macOS asks for by its own name.
if CommandLine.arguments.last != "serve", let path = Bundle.main.executablePath {
    var attributes: posix_spawnattr_t?
    posix_spawnattr_init(&attributes)
    posix_spawnattr_setflags(&attributes, Int16(POSIX_SPAWN_SETEXEC))
    _ = disclaim(&attributes, 1)
    var arguments = [strdup(path), strdup("serve"), nil]
    posix_spawn(nil, path, nil, &attributes, &arguments, environ)
    exit(1)
}

signal(SIGPIPE, SIG_IGN)
NSApplication.shared.setActivationPolicy(.accessory)                     // can show the pill, without a Dock icon
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1)         // for every question, so a frozen app cannot freeze us
let pill = Pill()
NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { note in
    guard let to = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication else { return }
    if lastInput().timeIntervalSinceNow > -1 { visits[to.processIdentifier] = Date() }      // an app can also come to the front by itself
}
let queue = DispatchQueue(label: "requests")
Thread { while let line = readLine() { queue.async { reply(line) } }; quit() }.start()
NSApplication.shared.run()
