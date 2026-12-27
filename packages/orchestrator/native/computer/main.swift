// Lets the daemon use Mac apps in the background: one JSON request per line on stdin, one JSON answer per line on stdout.
// It never posts a global event and never moves the pointer of the person: the violet one that shows where the agent works is only drawn. An app comes to the front only when the request says so, and a picture shows only the window that is asked for.
// What an agent may do is decided in `src/services/computer.ts`. This program checks again that the app, window and element are the same.
import AppKit
import ApplicationServices
import ScreenCaptureKit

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

/// A window that is closed. An app that only answers late still has it.
func isGone(_ window: AXUIElement) -> Bool {
    var role: CFTypeRef?
    return AXUIElementCopyAttributeValue(window, "AXRole" as CFString, &role) == .invalidUIElement
}
func number(of window: AXUIElement) -> CGWindowID {
    var number: CGWindowID = 0
    return windowNumber(window, &number) == .success ? number : 0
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
/// The text of a field with its lines. Of a long one the part that is in sight, with some lines before it: in a terminal the newest output.
func longText(_ element: AXUIElement, _ value: CFTypeRef?) -> String {
    guard let text = (value as? String) ?? (value as? NSAttributedString)?.string else { return words(value) }
    let all = text as NSString, most = 6000
    if all.length <= most { return text.trimmingCharacters(in: .whitespacesAndNewlines) }
    var seen = CFRange(location: all.length, length: 0)
    if let range = get(element, "AXVisibleCharacterRange"), CFGetTypeID(range) == AXValueGetTypeID() { AXValueGetValue(range as! AXValue, .cfRange, &seen) }
    let end = min(all.length, max(most, seen.location + seen.length)), start = max(0, end - most)
    let part = all.substring(with: all.rangeOfComposedCharacterSequences(for: NSRange(location: start, length: end - start)))
    return (start > 0 ? "[…]\n" : "") + part.trimmingCharacters(in: .whitespacesAndNewlines) + (end < all.length ? "\n[…]" : "")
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
/// The green button. Its press gives the window a desktop of its own, away from the person and from its app. Making it larger is enough.
let zoomButtons: Set = ["AXZoomButton", "AXFullScreenButton"]
let windowButtons = ["AXCloseButton": "close window", "AXMinimizeButton": "minimize window", "AXZoomButton": "zoom window", "AXFullScreenButton": "zoom window"]
let namedByText: Set = ["button", "link", "row", "menuitem", "checkbox", "radio", "popup", "heading"]
let onlyWithName: Set = ["image", "text", "group", "tabs", "row", "heading", "menuitem"]

struct Control {
    let n: Int, element: AXUIElement, role: String
    var name: String
    let value: String, state: String, frame: CGRect, inPage: Bool
    var line: String { "\(n) \(role) \(name) \(value) \(state)" }
    var center: CGPoint { CGPoint(x: frame.midX, y: frame.midY) }
}
struct Scene { let window: AXUIElement, title: String, dialog: Bool, controls: [Control], areas: [(element: AXUIElement, frame: CGRect)], cut: Bool
    /// What the window shows, without the digits of clocks and counters, which change by themselves, and without the place of the cursor.
    var lines: [String] { [title] + controls.map { $0.line.replacingOccurrences(of: "focused", with: "").filter { !$0.isNumber } } }
    var hasPage: Bool { controls.contains { $0.role == "page" } }
    /// A page still loads, or something turns to show that the app is busy.
    var busy: Bool { controls.contains { $0.role == "page" && (get($0.element, "AXLoaded") as? Bool == false || get($0.element, "AXElementBusy") as? Bool == true) || $0.role == "progress" && $0.value.isEmpty } }
}

final class App {
    let pid: pid_t, bundleId: String, element: AXUIElement, running: NSRunningApplication?
    var numbers: [Ref: Int] = [:], window: AXUIElement?, awake = false, lines: [String] = [], busy = false
    let camera = Camera()
    var known: Set<CGWindowID> = []     // the windows that were open before the action, on every desktop. A new one belongs to the agent
    var acting = false, follows = false // an action goes on, and it picks another window on purpose
    var borrowed: AXUIElement?          // the window that had the focus before the agent needed it
    var last: AXUIElement?              // the window that shortcuts still go to while the app is in the background
    var lost = false                    // the window of the agent is gone, and this one was open before
    var listed = false                  // the window has listed a page
    var shot: (window: CGWindowID, size: CGSize, scale: CGFloat)?       // the window in the last picture, and how many of its pixels make a point
    var secrets: Set<Ref> = []          // fields that were password fields once. A "Show password" button must not show them to the model
    init(_ pid: pid_t, _ bundleId: String) {
        self.pid = pid; self.bundleId = bundleId; element = AXUIElementCreateApplication(pid)
        running = DispatchQueue.main.sync { NSRunningApplication(processIdentifier: pid) }      // on the main thread only: elsewhere it now and then does not know an app
    }

    /// Browsers and Electron apps list what is in their pages only for somebody who asks for it. True when this app is one of them.
    /// Chrome and its relatives know only the question of VoiceOver. They are asked to stop at the end, since it costs them time.
    func wake() -> Bool {
        if awake { return false }
        awake = true
        if AXUIElementSetAttributeValue(element, "AXManualAccessibility" as CFString, kCFBooleanTrue) == .success { return true }
        let types = running?.bundleURL.flatMap(Bundle.init(url:))?.infoDictionary?["CFBundleURLTypes"] as? [[String: Any]] ?? []
        guard types.contains(where: { ($0["CFBundleURLSchemes"] as? [String])?.contains("http") == true }), get(element, "AXEnhancedUserInterface") as? Bool != true else { return false }
        // Chrome does it, but answers that it cannot.
        AXUIElementSetAttributeValue(element, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
        woken = element
        return true
    }

    /// AXWindows leaves out windows on other Spaces, the other two do not.
    var focusedWindow: AXUIElement? { getElement(element, "AXFocusedWindow") ?? getElement(element, "AXMainWindow") }
    var windows: [AXUIElement] { return get(element, "AXWindows") as? [AXUIElement] ?? [] }
    var open: Set<CGWindowID> {
        let all = CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as? [[CFString: Any]] ?? []
        return Set(all.filter { $0[kCGWindowOwnerPID] as? pid_t == pid }.compactMap { $0[kCGWindowNumber] as? CGWindowID })
    }
    var isActive: Bool { DispatchQueue.main.sync { running?.isActive == true } }
    func isFocused(_ window: AXUIElement) -> Bool { focusedWindow.map { CFEqual($0, window) } ?? false }

    /// A dialog that blocks the app, else the window of the agent. The person may use another window of the same app meanwhile, so the agent
    /// goes to another one only when its own action opened or picked it, or when its own is gone.
    func front() throws -> AXUIElement {
        let all = windows
        if let modal = all.first(where: { get($0, "AXModal") as? Bool == true }) { return modal }
        guard let found = focusedWindow ?? all.first else { throw Fail("The app has no open window.") }
        guard let window, !CFEqual(window, found) else { return found }
        guard !isGone(window) else {
            lost = known.contains(number(of: found))
            return found
        }
        if follows || ["AXDialog", "AXSystemDialog"].contains(get(found, "AXSubrole") as? String ?? "") { return found }
        return acting && !known.contains(number(of: found)) ? found : window
    }

    /// Keys go to the window that has the focus in the app.
    func takeKeys() throws {
        guard let window, let theirs = focusedWindow, !CFEqual(window, theirs), get(theirs, "AXModal") as? Bool != true else { return }
        guard set(window, "AXMain", kCFBooleanTrue) else { throw Fail("The window did not take the keys.") }
        borrowed = theirs
        last = isActive ? nil : theirs
        for _ in 0..<20 where !isFocused(window) { pause(0.01) }
        guard isFocused(window) else { throw Fail("The window did not take the keys.") }
    }
    /// An app in the background gives shortcuts and menu entries to the window that the person used last, whatever window has the focus.
    /// There cmd+w would close a tab of the person, and Chrome would come to the front.
    func takeShortcuts() throws {
        try takeKeys()
        if let window, isActive, isFocused(window) { last = nil }
        guard let last, let window, !CFEqual(last, window), !isGone(last) else { return }
        throw Fail("Not done: it would go to another window of the person. Use the buttons and fields of your window, such as the address field with \"type\" and then return. Only if there is no other way, use \"open\" with front first.")
    }
    /// The person gets the focus back when they work in this app. Only when the action is over: a key that is still on its way would reach their window.
    func giveBack() {
        guard let theirs = borrowed else { return }
        borrowed = nil
        if let window, isActive, isFocused(window) { _ = set(theirs, "AXMain", kCFBooleanTrue) }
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
        var stack: [(AXUIElement, CGRect, Int?, Bool)] = [(root, area, nil, false)]          // element, what is in sight, the control that it is a part of
        while let (element, sight, owner, inPage) = stack.popLast() {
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
                    let (name, value, state) = describe(element, got, role, sub, secret, focus.map { CFEqual($0, element) } ?? false)
                    if role == "text", let owner {
                        if found[owner].name.count < 100, !found[owner].name.contains(name) { found[owner].name = (found[owner].name + " " + name).trimmingCharacters(in: .whitespaces) }
                    } else if !(name.isEmpty && onlyWithName.contains(role)) || namedByText.contains(role) {
                        let n = numbers[Ref(element: element)] ?? numbers.count + 1
                        numbers[Ref(element: element)] = n
                        if namedByText.contains(role) { part = found.count }
                        found.append(Control(n: n, element: element, role: role, name: name, value: value, state: state, frame: frame, inPage: inPage))
                    }
                }
            }
            if secret || kind == "AXScrollBar" { continue }
            var parts = got["AXChildren"] as? [AXUIElement] ?? []
            if parts.count > 60 {                           // of a long list, not what is far below the part in sight
                var below = 0
                let end = parts.firstIndex { part in
                    guard let frame = rect(get(part, "AXFrame")), frame.height >= 2 else { return false }
                    below = frame.minY > clip.maxY ? below + 1 : 0
                    return below == 25
                }
                if let end { parts = Array(parts[..<end]) }
            }
            if parts.count > 40, let visible = (get(element, "AXVisibleRows") ?? get(element, "AXVisibleChildren")) as? [AXUIElement], !visible.isEmpty { parts = visible }
            stack.append(contentsOf: parts.reversed().map { ($0, clip, part, inPage || kind == "AXWebArea") })
        }
        found.removeAll { $0.name.isEmpty && onlyWithName.contains($0.role) }
        return Scene(window: root, title: words(get(root, "AXTitle")), dialog: dialog, controls: found, areas: areas, cut: cut)
    }
}

func describe(_ element: AXUIElement, _ got: [String: CFTypeRef], _ role: String, _ sub: String, _ secret: Bool, _ focus: Bool) -> (String, String, String) {
    var value = words(got["AXValue"]), state: [String] = [], name = windowButtons[sub] ?? words(got["AXTitle"])
    if name.isEmpty { name = words(got["AXDescription"]) }
    if name.isEmpty, let label = got["AXTitleUIElement"], CFGetTypeID(label) == AXUIElementGetTypeID() { name = words(get(label as! AXUIElement, "AXValue")) }
    if role == "text" { name = value.isEmpty ? name : value }
    if name.isEmpty { name = words(got["AXPlaceholderValue"]) }
    if name.isEmpty { name = words(got["AXHelp"]) }
    switch role {
    case "checkbox", "radio": state.append(value == "1" ? "on" : value == "2" ? "mixed" : "off"); value = ""
    case "page": value = (got["AXURL"] as? URL)?.absoluteString ?? ""
    case "edit": value = longText(element, got["AXValue"])
    case "combobox", "popup", "slider", "stepper", "progress": break
    default: value = ""
    }
    if secret { value = "(password)" }
    if got["AXSelected"] as? Bool == true { state.append("selected") }
    // Chrome says "not open" also about what cannot open.
    if let open = got["AXExpanded"] as? Bool, open || ["popup", "combobox", "row"].contains(role) || sub == "AXDisclosureTriangle" { state.append(open ? "expanded" : "collapsed") }
    if got["AXEnabled"] as? Bool == false { state.append("disabled") }
    if focus { state.append("focused") }
    return (name, value, state.joined(separator: ", "))
}

/// Everything after the Apple menu, which belongs to macOS.
func menus(_ app: App) -> [AXUIElement] { getElement(app.element, "AXMenuBar").map { Array(children($0).dropFirst()) } ?? [] }

func show(_ app: App, _ scene: Scene) -> [String: Any] {
    let hidden = woken != nil && !scene.hasPage         // a browser lists no page while its window is on another desktop or minimised
    if app.window.map({ !CFEqual($0, scene.window) }) ?? true {
        app.listed = false
        app.shot = nil
    }
    (app.window, app.lines, app.busy, app.listed) = (scene.window, scene.lines, scene.busy, app.listed || scene.hasPage)
    if !app.acting { app.known = app.open }
    defer { app.lost = false }
    var number: CGWindowID = 0
    if windowNumber(scene.window, &number) == .success { DispatchQueue.main.async { pointer.watched = number } }
    let bundle = app.running?.bundleURL.flatMap(Bundle.init(url:))
    return ["window": scene.title, "busy": app.busy, "hidden": hidden, "lost": app.lost, "dialog": scene.dialog, "cut": scene.cut, "menus": menus(app).map { words(get($0, "AXTitle")) },
            "language": Bundle.preferredLocalizations(from: bundle?.localizations ?? [], forPreferences: Locale.preferredLanguages).first ?? "",
            "controls": scene.controls.map { ["n": $0.n, "role": $0.role, "name": $0.name, "value": $0.value, "state": $0.state, "inPage": $0.inPage] as [String: Any] }]
}

/// Before every action, and between the characters of a text. The person may work in the same app meanwhile.
func check(_ app: App) throws {
    guard AXIsProcessTrusted() else { throw Fail("macOS does not let Ujima use apps.", code: "access") }
    let open = DispatchQueue.main.sync { app.running?.isTerminated == false && app.running?.bundleIdentifier == app.bundleId }
    guard open else { throw Fail("The app is not open any more.", code: "changed") }
}

// MARK: Acting

func pause(_ seconds: Double) { Thread.sleep(forTimeInterval: seconds) }

/// Looks at the window until it is ready: something changed since the last look, nothing changes any more, and no page loads.
/// When nothing changes at all, it is ready after `still` seconds. It takes at most `limit` seconds, or `loading` while the app is busy, if that counts.
func settle(_ app: App, still: Double, quiet: Double, limit: Double, loading: Double?) -> Scene? {
    let start = Date()
    var old = app.lines, now: Scene?, last = start, changed = false
    var delay = 0.04
    while true {
        pause(delay)
        let next = try? app.scan(seconds: 0.7), time = Date()
        if let next {
            let lines = next.lines
            if lines != old, !old.isEmpty { (changed, last) = (true, time) }
            old = lines
            now = next
        }
        // Between two pages a browser lists none for a moment.
        let between = next.map { app.listed && !$0.hasPage && app.window.map { [window = $0.window] in CFEqual($0, window) } ?? false } ?? false
        let busy = next == nil || loading != nil && (next?.busy == true || between && time.timeIntervalSince(start) < 5)
        // Check fast transitions early. Scan less often during sustained loading.
        delay = busy ? min(0.24, delay * 1.6) : 0.06
        if !busy, time.timeIntervalSince(last) >= quiet, changed || time.timeIntervalSince(start) >= still { return now }
        if time.timeIntervalSince(start) >= (busy ? loading ?? limit : limit) { return now }
    }
}

/// Runs an action, waits until the window is ready and shows it as it is then.
/// When more steps follow, one look is enough: the daemon waits for the element of the next step by itself.
func act(_ app: App, _ quick: Bool, _ action: () throws -> Void) throws -> [String: Any] {
    try check(app)
    app.known = app.open
    app.acting = true
    var more = false                    // the next step of the same call needs the focus too
    defer {
        (app.acting, app.follows) = (false, false)
        if !more { app.giveBack() }
    }
    try action()
    more = quick
    var now: Scene?
    if quick { pause(0.03); now = try? app.scan(seconds: 0.7) }
    // A page starts to load only a moment after the click. What was busy before the action says nothing about it.
    if now == nil { now = settle(app, still: app.listed ? 0.45 : 0.15, quiet: 0.06, limit: 1.5, loading: app.busy ? nil : 8) }
    if now?.cut != false { now = (try? app.scan()) ?? now }          // a slow app needs more time than one short look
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
func post(_ app: App, _ event: CGEvent?, _ held: CGEventFlags = [], in window: AXUIElement? = nil, at point: CGPoint = .zero) {
    guard let event else { return }
    event.flags = held                  // always said: else the cmd of the last shortcut still counts as held, and each "t" of a text opens a tab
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
    if zoomButtons.contains(get(control.element, "AXSubrole") as? String ?? "") {
        guard actions(control.element).contains("AXZoomWindow") else { throw Fail("This window cannot become larger.") }
        AXUIElementPerformAction(control.element, "AXZoomWindow" as CFString)         // Chrome does it, but answers that it cannot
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

/// A click like the one of a mouse, for what has no press action, and for places in a picture. With an end it drags.
func click(_ app: App, _ scene: Scene, _ point: CGPoint, _ how: String, _ held: CGEventFlags, to end: CGPoint? = nil) {
    let right = how == "right"
    func mouse(_ type: CGEventType, _ at: CGPoint, _ count: Int64 = 1) {
        let event = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: at, mouseButton: right ? .right : .left)
        event?.setIntegerValueField(.mouseEventClickState, value: count)
        post(app, event, held, in: scene.window, at: at)
        pause(0.02)
    }
    mouse(.mouseMoved, point, 0)
    if how == "hover" { return pause(0.6) }
    for count in 1...(how == "double" ? 2 : 1) {
        mouse(right ? .rightMouseDown : .leftMouseDown, point, Int64(count))
        if let end {
            for step in 1...12 {
                let part = CGFloat(step) / 12
                mouse(.leftMouseDragged, CGPoint(x: point.x + (end.x - point.x) * part, y: point.y + (end.y - point.y) * part))
            }
            pause(0.1)
        }
        mouse(right ? .rightMouseUp : .leftMouseUp, end ?? point, Int64(count))
    }
}

/// A place in the last picture as a place on the screen.
func place(_ app: App, _ scene: Scene, _ x: Any?, _ y: Any?) throws -> CGPoint? {
    guard let x = (x as? NSNumber)?.doubleValue, let y = (y as? NSNumber)?.doubleValue else { return nil }
    guard let shot = app.shot else { throw Fail("Take a picture first: x and y are places in the last picture.") }
    guard number(of: scene.window) == shot.window else { throw Fail("The picture belongs to a different window. Take a new picture.") }
    guard let frame = rect(get(scene.window, "AXFrame")), abs(frame.width - shot.size.width) < 2, abs(frame.height - shot.size.height) < 2 else { throw Fail("The window has another size now. Take a new picture.") }
    let point = CGPoint(x: frame.minX + x / shot.scale, y: frame.minY + y / shot.scale)
    guard frame.contains(point) else { throw Fail("This place is outside of the picture.") }
    return point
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
            if !newline { event?.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units) }
            post(app, event, newline ? .maskShift : [])
        }
        pause(0.0015)
    }
    pause(0.03)
}

let keys: [String: CGKeyCode] = [
    "return": 36, "enter": 76, "tab": 48, "space": 49, "delete": 51, "backspace": 51, "forwarddelete": 117, "escape": 53, "esc": 53,
    "left": 123, "right": 124, "down": 125, "up": 126, "pageup": 116, "pagedown": 121, "home": 115, "end": 119,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
    "a": 0, "b": 11, "c": 8, "d": 2, "e": 14, "f": 3, "g": 5, "h": 4, "i": 34, "j": 38, "k": 40, "l": 37, "m": 46, "n": 45, "o": 31, "p": 35,
    "q": 12, "r": 15, "s": 1, "t": 17, "u": 32, "v": 9, "w": 13, "x": 7, "y": 16, "z": 6,
    "0": 29, "1": 18, "2": 19, "3": 20, "4": 21, "5": 23, "6": 22, "7": 26, "8": 28, "9": 25,
    "-": 27, "=": 24, "plus": 24, "[": 33, "]": 30, ";": 41, "'": 39, ",": 43, ".": 47, "/": 44, "\\": 42, "`": 50,
]
let holds: [String: CGEventFlags] = [
    "cmd": .maskCommand, "command": .maskCommand, "meta": .maskCommand, "ctrl": .maskControl, "control": .maskControl,
    "alt": .maskAlternate, "option": .maskAlternate, "opt": .maskAlternate, "shift": .maskShift, "fn": .maskSecondaryFn,
]
func held(_ names: [String]) throws -> CGEventFlags {
    try names.reduce(into: CGEventFlags()) { flags, name in
        guard let flag = holds[name] else { throw Fail("There is no key \"\(name)\" to hold.") }
        flags.insert(flag)
    }
}
func parts(_ name: String) -> [String] { name.lowercased().split(whereSeparator: { $0 == "+" || $0 == " " }).map(String.init) }

/// One key with the keys that are held, such as cmd+shift+t, for the field that has the focus in the app.
func key(_ app: App, _ name: String) throws {
    let names = parts(name)
    guard let last = names.last, let code = keys[last] else { throw Fail("There is no key \"\(name)\".") }
    let flags = try held(names.dropLast())
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
        post(app, event, flags)
    }
    pause(0.03)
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
    let secure = isSecure(app, target)
    // First of all, since a web view puts a value that is set into the field that has the focus.
    _ = set(target, "AXFocused", kCFBooleanTrue)
    pause(0.03)
    let number = get(target, "AXRole") as? String == "AXSlider" ? Double(text) : nil
    // A rich text field of a web page shows a value that is set, but the page is never told about it. Keys it does notice.
    let rich = get(target, "AXRole") as? String == "AXTextArea" && get(target, "AXDOMIdentifier") != nil
    if !rich, set(target, "AXValue", number.map { $0 as CFNumber } ?? text as CFString) {
        for _ in 0..<10 {                                  // a web view takes the text a moment later
            let shown = get(target, "AXValue")
            // A password field shows dots, or nothing at all.
            if number != nil || (secure ? shown == nil || (shown as? String)?.count == text.count : words(shown) == words(text as CFString)) {
                return
            }
            pause(0.02)
        }
    }
    // An app in the background often tells no focus at all, so only another field that has it is a problem.
    let elsewhere = { () -> Bool in
        guard let field = focused(app), !CFEqual(field, target), get(target, "AXFocused") as? Bool != true else { return false }
        return ["AXTextField", "AXTextArea", "AXComboBox"].contains(get(field, "AXRole") as? String)
    }
    if elsewhere(), let window = app.window, let frame = rect(get(target, "AXFrame")) {
        let scene = Scene(window: window, title: "", dialog: false, controls: [], areas: [], cut: false)
        click(app, scene, CGPoint(x: frame.midX, y: frame.midY), "", [])
        pause(0.05)
        if elsewhere() { throw Fail("The field did not take the focus.") }
    }
    var all = CFRange(location: 0, length: (get(target, "AXValue") as? String ?? "").utf16.count)
    if let range = AXValueCreate(.cfRange, &all) { _ = set(target, "AXSelectedTextRange", range) }
    try send(app, text)
}

func scroll(_ app: App, _ scene: Scene, _ point: CGPoint?, _ direction: String, _ amount: Double) throws {
    guard let (x, y) = ["up": (0.0, -1.0), "down": (0, 1), "left": (-1, 0), "right": (1, 0)][direction] else { throw Fail("Unknown direction.") }
    let inside = scene.areas.last { area in point.map(area.frame.contains) ?? false }
    let area = inside ?? scene.areas.max { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }
    pointer.go(scene, at: point ?? area.map { CGPoint(x: $0.frame.midX, y: $0.frame.midY) }, .scroll(direction))
    if let area, let bar = getElement(area.element, y != 0 ? "AXVerticalScrollBar" : "AXHorizontalScrollBar"), let old = get(bar, "AXValue") as? Double,
       let content = (get(area.element, "AXContents") as? [AXUIElement])?.first, let size = rect(get(content, "AXFrame"))?.size {
        let hidden = max(1, y != 0 ? size.height - area.frame.height : size.width - area.frame.width)
        if set(bar, "AXValue", min(1, max(0, old + (x + y) * amount * 50 / hidden)) as CFNumber) { return }
    }
    let event = CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: Int32(-y * amount * 50), wheel2: Int32(-x * amount * 50), wheel3: 0)
    let whole = area?.frame ?? rect(get(scene.window, "AXFrame")) ?? .zero
    post(app, event, in: scene.window, at: point ?? CGPoint(x: whole.midX, y: whole.midY))
}

func open(_ id: String, _ what: String?, front: Bool) throws -> [String: Any] {
    // An app that runs from an unusual folder, such as Downloads, is not always known by its identifier.
    let running = DispatchQueue.main.sync { NSRunningApplication.runningApplications(withBundleIdentifier: id).first?.bundleURL }
    guard let url = running ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) else { throw Fail("The app is not on this Mac.") }
    let config = NSWorkspace.OpenConfiguration()
    (config.activates, config.addsToRecentItems, config.promptsUserIfNeeded) = (front, false, false)
    let done = DispatchSemaphore(value: 0)
    var pid: pid_t?, failure: String?
    let opened = { (app: NSRunningApplication?, error: Error?) in pid = app?.processIdentifier; failure = error?.localizedDescription; done.signal() }
    let own = app?.bundleId == id ? app?.window.flatMap { isGone($0) ? nil : $0 } : nil
    if let what {
        // A browser opens it in the window that was used last, whatever has the focus. With the focus there too, the next look finds it.
        if let last = app?.last, !isGone(last) { _ = set(last, "AXMain", kCFBooleanTrue) }
        defer { if let app { (app.window, app.last, app.borrowed) = (nil, nil, nil) } }
        let path = (what as NSString).expandingTildeInPath
        let web = what.contains("://") ? what : "https://" + what
        guard let item = path.hasPrefix("/") ? URL(fileURLWithPath: path) : URL(string: web) else { throw Fail("This is no file and no web address.") }
        if item.isFileURL, !FileManager.default.fileExists(atPath: path) { throw Fail("There is no file \(path).") }
        NSWorkspace.shared.open([item], withApplicationAt: url, configuration: config, completionHandler: opened)
    } else {
        NSWorkspace.shared.openApplication(at: url, configuration: config, completionHandler: opened)
    }
    _ = done.wait(timeout: .now() + 10)
    guard let pid else { throw Fail(failure ?? "The app did not start.") }
    if what == nil, front, let own {
        _ = set(own, "AXMinimized", kCFBooleanFalse)
        _ = set(own, "AXMain", kCFBooleanTrue)
    }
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
    // Apps in other folders. Those inside another app or a Library folder are parts of something else.
    let query = MDQueryCreate(nil, "kMDItemContentType == 'com.apple.application-bundle'" as CFString, nil, nil)
    if let query, MDQueryExecute(query, CFOptionFlags(kMDQuerySynchronous.rawValue)) {
        for index in 0..<MDQueryGetResultCount(query) {
            let item = unsafeBitCast(MDQueryGetResultAtIndex(query, index), to: MDItem.self)
            guard let path = MDItemCopyAttribute(item, kMDItemPath) as? String, !path.contains(".app/"), !path.contains("/Library/"), !path.contains("/.") else { continue }
            if let id = MDItemCopyAttribute(item, kMDItemCFBundleIdentifier) as? String, out[id] == nil {
                out[id] = ["name": FileManager.default.displayName(atPath: path), "bundleId": id]
            }
        }
    }
    return Array(out.values)
}

/// The picture as an agent gets it. Models make a larger one smaller by themselves, and then x and y would not fit any more.
func smaller(_ picture: CGImage) -> CGImage? {
    let (width, height) = (CGFloat(picture.width), CGFloat(picture.height)), scale = min(1, 1280 / max(width, height), (1_100_000 / (width * height)).squareRoot())
    let context = CGContext(data: nil, width: Int(width * scale), height: Int(height * scale), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
    context?.interpolationQuality = .high
    context?.draw(picture, in: CGRect(x: 0, y: 0, width: Int(width * scale), height: Int(height * scale)))
    return context?.makeImage()
}

let jpeg = { (image: CGImage, quality: Double) in NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor: quality]) }

/// Takes pictures of one window, also when other windows cover it. The search for the window takes most of the time, so it is done once.
final class Camera {
    var known: (window: CGWindowID, filter: AnyObject)?

    func take(_ number: CGWindowID, _ size: CGSize, longest: CGFloat) throws -> CGImage {
        guard #available(macOS 14, *) else { throw Fail("Pictures need macOS 14 or later.") }
        var picture: CGImage?, failure = "The picture was not taken."
        func take(_ filter: SCContentFilter, _ done: DispatchSemaphore) {
            let config = SCStreamConfiguration(), scale = min(CGFloat(filter.pointPixelScale), longest / max(size.width, size.height, 1))
            (config.width, config.height, config.showsCursor) = (Int(size.width * scale), Int(size.height * scale), false)
            config.ignoreShadowsSingleWindow = true                 // so that the picture begins at the corner of the window
            SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { image, error in
                picture = image
                if let error { failure = error.localizedDescription }
                done.signal()
            }
        }
        if let known, known.window == number, let filter = known.filter as? SCContentFilter {
            let done = DispatchSemaphore(value: 0)
            take(filter, done)
            _ = done.wait(timeout: .now() + 3)
        }
        if picture == nil {
            let done = DispatchSemaphore(value: 0)
            SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: false) { content, error in
                guard let window = content?.windows.first(where: { $0.windowID == number }) else {
                    failure = error?.localizedDescription ?? "The window is not on the screen."
                    done.signal()
                    return
                }
                let filter = SCContentFilter(desktopIndependentWindow: window)
                self.known = (number, filter)
                take(filter, done)
            }
            _ = done.wait(timeout: .now() + 10)
        }
        guard let picture else { throw Fail(failure) }
        return picture
    }
}

/// Two pictures of the window of the app: a sharp one for people, and a small one for the agent.
func screenshot(_ app: App) throws -> [String: Any] {
    guard CGPreflightScreenCaptureAccess() else {
        CGRequestScreenCaptureAccess()
        throw Fail("macOS does not let Ujima take pictures.", code: "screen")
    }
    var number: CGWindowID = 0
    let window = try app.front()
    guard windowNumber(window, &number) == .success, let frame = rect(get(window, "AXFrame")) else { throw Fail("The app has no open window.") }
    app.shot = nil
    let picture: CGImage
    do {
        picture = try app.camera.take(number, frame.size, longest: 2400)
    } catch {
        // A fresh window may be in Accessibility before ScreenCaptureKit can capture it.
        guard CGPreflightScreenCaptureAccess(), !isGone(window), number != 0 else { throw error }
        pause(0.18)
        guard try CFEqual(app.front(), window) else { throw Fail("The window changed. Read it again.", code: "changed") }
        app.camera.known = nil
        picture = try app.camera.take(number, frame.size, longest: 2400)
    }
    guard let small = smaller(picture), let data = jpeg(picture, 0.92), let eyes = jpeg(small, 0.85) else { throw Fail("The picture was not taken.") }
    app.shot = (number, frame.size, CGFloat(small.width) / frame.width)
    return ["data": data.base64EncodedString(), "small": eyes.base64EncodedString(), "width": small.width, "height": small.height]
}

/// The window as it is this moment, and where the pointer of the agent is in it, for the live picture in the chat. It never asks macOS for a
/// permission, and it has a queue and a camera of its own, so no action waits for it.
let live = Camera()
func frame() throws -> [String: Any] {
    let (number, spot, act, count) = DispatchQueue.main.sync { (pointer.watched, pointer.spot, pointer.act, pointer.count) }
    let size = bounds(of: number).size
    guard number != 0, size.width > 1, CGPreflightScreenCaptureAccess() else { return [:] }
    let picture = try live.take(number, size, longest: 960)
    guard let data = jpeg(picture, 0.6) else { return [:] }
    var out: [String: Any] = ["image": data.base64EncodedString(), "width": picture.width, "height": picture.height]
    if let spot { out["pointer"] = ["x": min(1, max(0, spot.x / size.width)), "y": min(1, max(0, spot.y / size.height)), "act": act, "count": count] as [String: Any] }
    return out
}
func bounds(of number: CGWindowID) -> CGRect {
    let seen = CGWindowListCopyWindowInfo([.optionIncludingWindow], number) as? [[CFString: Any]]
    return (seen?.first?[kCGWindowBounds] as? NSDictionary).flatMap { CGRect(dictionaryRepresentation: $0) } ?? .zero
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

// MARK: The pointer of the agent, so that the person sees where it works

/// Its panel lies on the window of the app and is as large, so nothing is drawn next to that window, and what covers the window covers the pointer too.
/// Core Animation moves it outside of this process. No action waits for it.
final class Pointer {
    enum Act: Equatable {
        case look, press, double, hover, type, drag(CGPoint), scroll(String)
        var word: String { switch self { case .drag: return "drag"; case .scroll: return "scroll"; default: return "\(self)" } }
    }
    final class Flipped: NSView { override var isFlipped: Bool { true } }         // from the top left corner, like the places of the app
    let panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
    let root = CALayer(), tip = CALayer(), arrow = CAShapeLayer(), ring = CAShapeLayer()
    let tag = CALayer(), label = CATextLayer(), dots = CAReplicatorLayer(), dot = CALayer(), chevron = CAShapeLayer()
    var name = "", timer: Timer?, signEnd = Date()
    /// For the live picture in the chat: the window that the agent works in, the place in it, and what it did there. Also when the person cannot see it.
    var watched: CGWindowID = 0, spot: CGPoint?, act = "look", count = 0
    var number: CGWindowID = 0, frame = CGRect.zero         // the window of the app, from the top left corner of the first screen

    init() {
        let violet = CGColor(srgbRed: 0.5, green: 0.13, blue: 1, alpha: 1), light = CGColor(srgbRed: 0.56, green: 0.32, blue: 1, alpha: 1), white = CGColor(gray: 1, alpha: 1)
        let shape = CGMutablePath(), corners = [(0, 0), (22, 8.5), (12.5, 12.5), (8.5, 22)].map { CGPoint(x: $0.0, y: $0.1) }
        shape.move(to: CGPoint(x: 4.25, y: 11))
        for index in 0..<4 { shape.addArc(tangent1End: corners[index], tangent2End: corners[(index + 1) % 4], radius: 1.5) }
        shape.closeSubpath()
        (arrow.path, arrow.fillColor, arrow.strokeColor, arrow.lineWidth, arrow.lineJoin) = (shape, violet, white, 1.8, .round)
        ring.path = CGPath(ellipseIn: CGRect(x: -17, y: -17, width: 34, height: 34), transform: nil)
        (ring.fillColor, ring.strokeColor, ring.lineWidth, ring.opacity) = (light.copy(alpha: 0.35), light, 2, 0)
        (tag.backgroundColor, tag.cornerRadius, tag.borderColor, tag.borderWidth) = (violet, 10, white, 1.2)
        for layer in [arrow, tag] { (layer.shadowOpacity, layer.shadowRadius, layer.shadowOffset) = (0.3, 2.5, CGSize(width: 0, height: 1)) }
        (label.font, label.fontSize, label.foregroundColor, label.truncationMode) = (NSFont.systemFont(ofSize: 11, weight: .semibold), 11, white, .end)
        (dot.backgroundColor, dot.cornerRadius, dot.frame) = (white, 2, CGRect(x: 0, y: 8, width: 4, height: 4))
        (dots.instanceCount, dots.instanceDelay, dots.instanceTransform) = (3, 0.16, CATransform3DMakeTranslation(6, 0, 0))
        (chevron.fillColor, chevron.strokeColor, chevron.lineWidth, chevron.lineCap, chevron.lineJoin) = (nil, white, 2, .round, .round)
        dots.addSublayer(dot)
        for layer in [label, dots, chevron] { tag.addSublayer(layer) }
        for layer in [ring, arrow, tag] { tip.addSublayer(layer) }
        root.addSublayer(tip)
        tip.opacity = 0
        let view = Flipped()
        (view.layer, view.wantsLayer, panel.contentView) = (root, true, view)
        (panel.isOpaque, panel.backgroundColor, panel.hasShadow, panel.ignoresMouseEvents, panel.hidesOnDeactivate) = (false, .clear, false, true, false)
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient, .ignoresCycle]
    }

    /// Called right before an action. Without a place the pointer stays where it is.
    func go(_ scene: Scene, _ control: Control? = nil, at point: CGPoint? = nil, _ act: Act) {
        var window: CGWindowID = 0
        // A sheet is a window of its own, so the control knows better.
        if control.map({ windowNumber($0.element, &window) }) != .success || window == 0 { _ = windowNumber(scene.window, &window) }
        let place = point.map { CGRect(origin: $0, size: .zero) } ?? control?.frame
        DispatchQueue.main.async { self.move(window, place, act) }
    }
    /// The agent opened or read the window: its pointer comes in at once, so that the person sees where it is before it does something.
    func look(_ window: AXUIElement?) {
        var number: CGWindowID = 0
        guard let window, windowNumber(window, &number) == .success else { return }
        let area = bounds(of: number)
        if tip.opacity == 0 || self.number != number { move(number, CGRect(x: area.midX, y: area.midY, width: 0, height: 0), .look) }
    }
    /// Shows that the agent types for as long as `work` takes, and a second longer, since most fields take a text at once.
    func types(_ scene: Scene, _ control: Control? = nil, _ work: () throws -> Void) rethrows {
        go(scene, control ?? scene.controls.first { $0.state.contains("focused") && ["edit", "combobox"].contains($0.role) }, .type)
        defer { DispatchQueue.main.async { self.signEnd = Date() + 1 } }
        try work()
    }

    private func move(_ window: CGWindowID, _ place: CGRect?, _ act: Act) {
        let area = bounds(of: window)
        var to = place.map { ($0.intersects(area) ? $0.intersection(area) : $0) }.map { CGPoint(x: $0.midX, y: $0.midY) }
        if case .drag(let end) = act { to = end }
        if let to, area.width > 0 { spot = CGPoint(x: to.x - area.minX, y: to.y - area.minY) }
        (self.act, count) = (act.word, count + 1)
        let shown = tip.opacity > 0, old = (tip.presentation() ?? tip).position, corner = frame.origin
        guard place != nil || shown else { return }
        if place != nil { number = window }
        signEnd = act == .type ? .distantFuture : Date() + 1
        guard follow(to: place, under: act == .type) else { return }
        if timer == nil { timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.tick() } }

        let calm = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion, goal = tip.position
        let from = shown ? CGPoint(x: old.x + corner.x - frame.minX, y: old.y + corner.y - frame.minY) : CGPoint(x: goal.x + 70, y: goal.y + 50)
        let way = CGPoint(x: goal.x - from.x, y: goal.y - from.y), length = hypot(way.x, way.y), time = calm || length < 1 ? 0 : min(0.42, 0.2 + length / 4000)
        let path = CGMutablePath(), glide = CAKeyframeAnimation(keyPath: "position")
        path.move(to: from)
        path.addQuadCurve(to: goal, control: CGPoint(x: from.x + way.x / 2 + way.y * 0.14, y: from.y + way.y / 2 - way.x * 0.14))
        (glide.duration, glide.timingFunctions) = (time, [CAMediaTimingFunction(controlPoints: 0.3, 0, 0.15, 1)])
        for layer in [arrow, ring, dot, chevron] { layer.removeAllAnimations() }

        /// Changes one property over time, from the moment that the pointer arrives.
        func play(_ layer: CALayer, _ property: String, _ values: [CGFloat], _ duration: Double, times: Float = 1) {
            if calm, layer != ring || property != "opacity" { return }
            let animation = CAKeyframeAnimation(keyPath: property)
            (animation.values, animation.duration, animation.repeatCount, animation.beginTime, animation.fillMode) = (values, duration, times, CACurrentMediaTime() + time, .backwards)
            layer.add(animation, forKey: property)
        }
        var sign: CALayer?
        switch act {
        case .hover, .look: break
        case .press, .double, .drag:
            let times: Float = act == .double ? 2 : 1
            play(ring, "opacity", [0, 1, 1, 0], 0.45 / Double(times), times: times)
            play(ring, "transform.scale", [0.2, 1], 0.45 / Double(times), times: times)
            play(arrow, "transform.scale", [1, 0.8, 1], 0.45 / Double(times), times: times)
        case .type:
            sign = dots
            play(dot, "opacity", [1, 0.25, 1], 0.9, times: .infinity)
        case .scroll(let direction):
            sign = chevron
            let (x, y): (CGFloat, CGFloat) = ["up": (0, -1), "left": (-1, 0), "right": (1, 0)][direction] ?? (0, 1), line = CGMutablePath()
            line.addLines(between: [CGPoint(x: -3.5, y: -1.8), CGPoint(x: 0, y: 1.8), CGPoint(x: 3.5, y: -1.8)], transform: CGAffineTransform(rotationAngle: atan2(-x, y)))
            chevron.path = line
            play(chevron, "transform.translation." + (x == 0 ? "y" : "x"), [-2 * (x + y), 2 * (x + y)], 0.45, times: 2)
        }
        if case .drag(let to) = act {
            put(CGPoint(x: to.x - frame.minX, y: to.y - frame.minY))
            path.addLine(to: tip.position)
            glide.timingFunctions?.append(CAMediaTimingFunction(name: .easeInEaseOut))
            (glide.duration, glide.keyTimes) = (time + 0.35, [0, NSNumber(value: time / (time + 0.35)), 1])
        }
        glide.path = path
        tip.removeAnimation(forKey: "glide")
        if glide.duration > 0, !calm { tip.add(glide, forKey: "glide") }
        write(sign)
    }
    private func put(_ point: CGPoint) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        tip.position = point
        CATransaction.commit()
    }

    /// The label with the name of the agent and a sign for what it does. Without both there is no label.
    private func write(_ sign: CALayer?) {
        let text = min(120, ceil((name as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: 11, weight: .semibold)]).width))
        let size = CGSize(width: text + 16 + (sign == nil ? 0 : sign == chevron ? 14 : 22) - (sign != nil && name.isEmpty ? 6 : 0), height: 20)
        (dots.isHidden, chevron.isHidden, tag.isHidden) = (sign != dots, sign != chevron, sign == nil && name.isEmpty)
        (label.string, label.frame) = (name, CGRect(x: 8, y: 3, width: text + 1, height: 14))
        (dots.position, chevron.position) = (CGPoint(x: size.width - 24, y: 0), CGPoint(x: size.width - 13, y: 10))
        // Inside the window also near its right and lower edge.
        let fits = tip.position.x + 20 + size.width < frame.width
        tag.frame = CGRect(origin: CGPoint(x: fits ? 19 : -size.width - 5, y: min(17, frame.height - tip.position.y - 22)), size: size)
        let scale = NSScreen.screens.map(\.backingScaleFactor).max() ?? 2
        for layer in [arrow, ring, label, dot, chevron] { layer.contentsScale = scale }
    }

    private func tick() {
        if Date() > signEnd { signEnd = .distantFuture; write(nil) }
        _ = follow()            // until this program ends, which is when the agent is done
    }
    /// Keeps the panel right above the window of the app. The pointer shows only while the person can see its place in that window.
    private func follow(to goal: CGRect? = nil, under: Bool = false) -> Bool {
        let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[CFString: Any]] ?? []
        let bounds = { (window: [CFString: Any]) in (window[kCGWindowBounds] as? NSDictionary).flatMap { CGRect(dictionaryRepresentation: $0) } ?? .zero }
        guard let index = all.firstIndex(where: { $0[kCGWindowNumber] as? Int == Int(number) }), let top = NSScreen.screens.first?.frame.maxY else { tip.opacity = 0; return false }
        if frame != bounds(all[index]) {
            frame = bounds(all[index])
            panel.setFrame(NSRect(x: frame.minX, y: top - frame.maxY, width: frame.width, height: frame.height), display: false)
        }
        if let goal, (goal.midX + goal.midY).isFinite {
            let seen = goal.intersects(frame) ? goal.intersection(frame) : goal
            // In a field at the lower edge, so that the text stays readable.
            put(CGPoint(x: seen.midX - frame.minX, y: (under ? seen.maxY - min(8, seen.height / 2) : seen.midY) - frame.minY))
        }
        let spot = CGPoint(x: frame.minX + tip.position.x, y: frame.minY + tip.position.y)
        let above = all[..<index].filter { $0[kCGWindowOwnerPID] as? pid_t != getpid() || $0[kCGWindowNumber] as? Int == panel.windowNumber }
        // Only normal windows: some programs keep a clear one over the whole screen. The higher ones cover the pointer by themselves.
        let covered = above.contains { $0[kCGWindowOwnerPID] as? pid_t != getpid() && $0[kCGWindowLayer] as? Int == 0 && $0[kCGWindowAlpha] as? Double ?? 1 > 0.1 && bounds($0).contains(spot) }
        tip.opacity = !covered && frame.contains(spot) ? 1 : 0
        if above.last?[kCGWindowNumber] as? Int != panel.windowNumber { panel.order(.above, relativeTo: Int(number)) }
        return true
    }
}

// MARK: Requests

var app: App?
var woken: AXUIElement?         // a browser that lists its pages for us

func answer(_ request: [String: Any]) throws -> [String: Any] {
    let command = request["cmd"] as? String ?? "", id = request["bundleId"] as? String ?? ""
    switch command {
    case "status": return ["trusted": AXIsProcessTrusted(), "pictures": CGPreflightScreenCaptureAccess()]
    case "ask":         // only after the person pressed the button for it: this makes macOS show its own question and lists us
        let pictures = request["text"] as? String == "pictures"
        if pictures { CGRequestScreenCaptureAccess() } else { AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary) }
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_" + (pictures ? "ScreenCapture" : "Accessibility"))!)
        return [:]
    case "frame": return try frame()
    case "apps": return ["apps": DispatchQueue.main.sync(execute: list)]
    case "open": return try open(id, request["text"] as? String, front: request["front"] as? Bool == true)
    case "pill":
        // Before the first look, so that the person sees at once where the agent is.
        if let pid = request["pid"] as? Int, app?.pid != pid_t(pid) { app = App(pid_t(pid), id) }
        DispatchQueue.main.async { [window = app?.window ?? (try? app?.front())] in
            let first = pointer.watched == 0
            pill.show(request["text"] as? String, window)
            pointer.name = request["name"] as? String ?? ""
            pointer.look(window)
            var number: CGWindowID = 0
            if let window, pointer.watched == 0, windowNumber(window, &number) == .success { pointer.watched = number }
            if first { frames.async { _ = try? frame() } }         // the first picture of a window takes a second, and the chat asks for it soon
        }
        return [:]
    default: break
    }
    guard let pid = request["pid"] as? Int, !id.isEmpty else { throw Fail("The app is missing.") }
    if app?.pid != pid_t(pid) || app?.bundleId != id || app?.running?.isTerminated != false { app = App(pid_t(pid), id) }
    guard let app else { throw Fail("The app is missing.") }
    if command == "screenshot" { return try screenshot(app) }          // also while the person uses the app: it changes nothing
    try check(app)
    let quick = request["quick"] as? Bool == true
    switch command {
    case "look":
        app.giveBack()                  // a call with several steps can end in the middle
        let start = Date(), woken = app.wake()
        let first = app.numbers.isEmpty
        var scene = try app.scan()
        // A web view lists its elements only a moment after the first question.
        while first, !woken, scene.controls.count < 8, Date().timeIntervalSince(start) < 1 { pause(0.1); scene = try app.scan() }
        while woken, Date().timeIntervalSince(start) < 4, !scene.controls.contains(where: { $0.role == "page" }) { pause(0.1); scene = try app.scan() }
        return show(app, scene)
    case "wait":            // until the window is ready, at most so many seconds
        let most = request["seconds"] as? Double ?? 10
        defer { app.giveBack() }
        guard let scene = settle(app, still: 0.65, quiet: 0.2, limit: most, loading: most) else { throw Fail("The app has no open window.") }
        return show(app, scene)
    case "press": let (scene, control) = try find(app, request); return try act(app, quick) { pointer.go(scene, control, .press); try press(app, scene, control) }
    case "type":
        let text = request["text"] as? String ?? ""
        if request["n"] == nil { let scene = try same(app); return try act(app, quick) { try app.takeKeys(); try pointer.types(scene) { try send(app, text) } } }       // where the cursor is
        let (scene, control) = try find(app, request)
        return try act(app, quick) { try app.takeKeys(); try pointer.types(scene, control) { try type(app, control.element, text) } }
    case "click", "drag":
        let on = request["n"] == nil ? nil : try find(app, request), scene = try on?.0 ?? same(app)
        guard let from = try on?.1.center ?? place(app, scene, request["x"], request["y"]) else { throw Fail("Say where, with n, or with x and y.") }
        let end = try place(app, scene, request["toX"], request["toY"]), flags = try held(parts(request["hold"] as? String ?? ""))
        if command == "drag", end == nil { throw Fail("Say where to drag it, with toX and toY.") }
        let how = request["how"] as? String ?? "", to = command == "drag" ? end : nil
        return try act(app, quick) { pointer.go(scene, on?.1, at: from, to.map { .drag($0) } ?? (how == "hover" ? .hover : how == "double" ? .double : .press)); click(app, scene, from, how, flags, to: to) }
    case "choose": let (scene, control) = try find(app, request); return try act(app, quick) { try app.takeKeys(); pointer.go(scene, control, .press); try choose(app, control.element, request["text"] as? String ?? "") }
    case "menu":            // it works on the window that has the focus, and can pick another one
        _ = try same(app)
        let path = request["path"] as? [String] ?? [], picks = path.first == menus(app).dropLast().last.map { words(get($0, "AXTitle")) }      // the Window menu
        return try act(app, quick) { try woken != nil && !picks ? app.takeShortcuts() : app.takeKeys(); app.follows = true; try menu(app, path) }
    case "key":
        let scene = try same(app), name = request["text"] as? String ?? ""
        return try act(app, quick) { try parts(name).contains { ["cmd", "command", "meta"].contains($0) } ? app.takeShortcuts() : app.takeKeys(); app.follows = parts(name).last == "`"; try pointer.types(scene) { try key(app, name) } }
    case "scroll":
        let on = request["n"] == nil ? nil : try find(app, request), scene = try on?.0 ?? same(app), point = try on?.1.center ?? place(app, scene, request["x"], request["y"])
        return try act(app, quick) { try scroll(app, scene, point, request["direction"] as? String ?? "down", request["amount"] as? Double ?? 6) }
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
    if let woken { AXUIElementSetAttributeValue(woken, "AXEnhancedUserInterface" as CFString, kCFBooleanFalse) }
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
NSApplication.shared.setActivationPolicy(.accessory)                     // can show the pill and the pointer, without a Dock icon
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1)         // for every question, so a frozen app cannot freeze us
let pill = Pill(), pointer = Pointer()
let queue = DispatchQueue(label: "requests"), frames = DispatchQueue(label: "frames")
Thread { while let line = readLine() { (line.contains("\"cmd\":\"frame\"") ? frames : queue).async { reply(line) } }; quit() }.start()
NSApplication.shared.run()
