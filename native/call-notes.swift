// Mitschrift von Anrufen und Besprechungen auf dem Gerät (macOS 26+): Speech (SpeechAnalyzer,
// SpeechTranscriber) schreibt die Tonspuren mit, Apple Foundation Models fasst sie zusammen.
// Läuft als Hilfsprozess der App: eine Anfrage je Zeile auf stdin, eine Antwort je Zeile auf stdout.
//
//   → {"id":"1","op":"status","locale":"de-DE"}
//   ← {"id":"1","speech":"ready|download|unsupported|unavailable","model":"ready|language|<Grund>"}
//   → {"id":"2","op":"transcribe","file":"/…/me.wav","locale":"de-DE"}
//   ← {"id":"2","progress":"download"}                     nur, wenn erst das Sprachmodell lädt
//   ← {"id":"2","segments":[{"start":1.2,"end":3.4,"text":"…"}]}
//   → {"id":"3","op":"summarize","text":"Kim: …\nTim: …","locale":"de-DE"}
//   ← {"id":"3","summary":{"overview":"…","points":[],"decisions":[],"tasks":[]}}
//
// Fehler: {"id":"…","error":"<Code>","message":"…"}, auch auf unlesbare Zeilen (id dann leer, wenn sie
// fehlt). Beim Start meldet er {"ready":true}. Mit --live schreibt er stattdessen während des Anrufs mit
// (Abschnitt „Live“ unten).
// Ton und Text verlassen das Gerät nicht.
import AVFoundation
import Foundation
import FoundationModels
import Speech

// ---------- Protokoll ----------

struct Request: Decodable {
  let id: String
  let op: String
  let locale: String?
  let file: String?
  let text: String?
}

// Für die Antwort auf eine Zeile, die kein vollständiger Request ist
struct RequestId: Decodable {
  let id: String?
}

struct Segment: Codable {
  let start: Double
  let end: Double
  let text: String
}

struct Summary: Codable {
  var overview: String
  var points: [String]
  var decisions: [String]
  var tasks: [String]
}

struct Reply: Encodable {
  let id: String
  var speech: String?
  var model: String?
  var progress: String?
  var segments: [Segment]?
  var summary: Summary?
  var error: String?
  var message: String?
}

struct Hello: Encodable {
  let ready: Bool
}

struct Failure: Error {
  let code: String
  let message: String
}

let encoder = JSONEncoder()
// Im Live-Modus schreiben beide Spuren aus eigenen Tasks: eine Zeile nach der anderen
let emitLock = NSLock()

func emit<T: Encodable>(_ value: T) {
  guard let data = try? encoder.encode(value), let text = String(data: data, encoding: .utf8) else { return }
  emitLock.lock()
  defer { emitLock.unlock() }
  print(text)
  fflush(stdout)
}

func isGerman(_ locale: Locale) -> Bool {
  locale.language.languageCode?.identifier == "de"
}

// ---------- Mitschrift ----------

func speechStatus(_ locale: Locale) async -> String {
  guard SpeechTranscriber.isAvailable else { return "unavailable" }
  guard let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else { return "unsupported" }
  let installed = await SpeechTranscriber.installedLocales
  return installed.contains(where: { $0.identifier(.bcp47) == supported.identifier(.bcp47) }) ? "ready" : "download"
}

func transcribe(file: String, locale: Locale, onDownload: () -> Void) async throws -> [Segment] {
  guard SpeechTranscriber.isAvailable else { throw Failure(code: "speech-unavailable", message: "SpeechTranscriber is not available on this Mac") }
  guard let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else {
    throw Failure(code: "locale-unsupported", message: "No speech model for \(locale.identifier)")
  }
  let transcriber = SpeechTranscriber(locale: supported, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])
  // Sprachmodell laden, falls es noch fehlt (einmalig, das System verwaltet es danach)
  if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
    onDownload()
    try await request.downloadAndInstall()
  }
  let audio = try AVAudioFile(forReading: URL(fileURLWithPath: file))
  let analyzer = SpeechAnalyzer(modules: [transcriber])
  // Ergebnisse lesen, während der Analyzer die Datei verarbeitet. Ohne volatile Ergebnisse kommt
  // jede Phrase genau einmal, mit ihrem Zeitraum in der Datei.
  let collect = Task { () throws -> [Segment] in
    var out: [Segment] = []
    for try await result in transcriber.results { out += sentences(of: result) }
    return out
  }
  if let last = try await analyzer.analyzeSequence(from: audio) {
    try await analyzer.finalizeAndFinish(through: last)
  } else {
    await analyzer.cancelAndFinishNow()
  }
  return try await collect.value
}

// Satzende: . ? ! am Ende des Worts, aber nicht nach einer Zahl („am 15. Januar“)
func endsSentence(_ word: String) -> Bool {
  let w = word.trimmingCharacters(in: .whitespacesAndNewlines)
  guard let last = w.last, ".?!".contains(last) else { return false }
  if last == ".", let before = w.dropLast().last, before.isNumber { return false }
  return true
}

// Ein Ergebnis kann viele Sätze lang sein (Deutsch: oft alles bis zur nächsten längeren Pause). Die
// App ordnet Sätze Sprechern zu und mischt beide Spuren nach der Zeit, daher hier je Satz ein
// Segment, mit den Zeiten der Wörter. Ohne Wortzeiten bleibt es beim ganzen Ergebnis.
// Ein Satz über zwei Ergebnisse beginnt im zweiten mit dem Komma („, dass …“)
func tidy(_ text: String) -> String {
  String(text.trimmingCharacters(in: .whitespacesAndNewlines).drop(while: { ",;:".contains($0) }))
    .trimmingCharacters(in: .whitespaces)
}

func sentences(of result: SpeechTranscriber.Result) -> [Segment] {
  let whole = tidy(String(result.text.characters))
  guard !whole.isEmpty else { return [] }
  let rs = result.range.start.seconds
  let re = result.range.end.seconds
  let start = rs.isFinite ? rs : 0
  let end = re.isFinite ? max(re, start) : start
  var out: [Segment] = []
  var text = ""
  var from: Double?
  var to: Double?
  func flush() {
    let t = tidy(text)
    if !t.isEmpty {
      let f = from ?? out.last?.end ?? start
      out.append(Segment(start: f, end: max(f, to ?? f), text: t))
    }
    text = ""
    from = nil
    to = nil
  }
  for run in result.text.runs {
    let word = String(result.text[run.range].characters)
    text += word
    if let r = run.audioTimeRange {
      let s = r.start.seconds
      let e = r.end.seconds
      if s.isFinite, from == nil { from = s }
      if e.isFinite { to = e }
    }
    if endsSentence(word) { flush() }
  }
  flush()
  // Keine Wortzeiten: ein Segment wie bisher
  if out.count <= 1 || out.allSatisfy({ $0.end <= $0.start }) {
    return [Segment(start: start, end: end, text: whole)]
  }
  return out
}

// ---------- Zusammenfassung ----------

@Generable
struct CallSummary {
  @Guide(description: "Worum es ging, in zwei bis vier Sätzen.")
  var overview: String
  @Guide(description: "Die wichtigsten Inhalte aus dem ganzen Gespräch, nicht nur vom Anfang, als kurze Stichpunkte.", .maximumCount(8))
  var points: [String]
  @Guide(description: "Getroffene Entscheidungen. Leer, wenn nichts entschieden wurde.", .maximumCount(6))
  var decisions: [String]
  @Guide(description: "Vereinbarte Aufgaben: wer sie übernimmt, was zu tun ist und bis wann, soweit es gesagt wurde. Leer, wenn es keine gibt.", .maximumCount(8))
  var tasks: [String]
}

@Generable
struct ChunkNotes {
  @Guide(description: "Inhalte des ganzen Abschnitts, vom Anfang bis zum Ende, als kurze Stichpunkte mit Namen, Zahlen, Entscheidungen, Aufgaben und Fristen. Zusammengefasst, nicht Zeile für Zeile abgeschrieben.", .maximumCount(12))
  var notes: [String]
}

// Das Modell auf dem Gerät hat ein Kontextfenster von 4096 Tokens für Anweisungen, Text und Antwort
// zusammen (TN3193), lateinische Schrift etwa drei bis vier Zeichen je Token. Längere Mitschriften
// fasst es abschnittsweise zusammen und dann die Stichpunkte aller Abschnitte. Kleine Abschnitte, weil
// es bei 5000 Zeichen meist nur den Anfang abschrieb und Entscheidungen am Ende fehlten (macOS 27.2).
let chunkChars = 2500
let finalChars = 7000

// Obergrenze für die Antwort. Ohne sie schreibt das Modell manchmal endlos weiter, bis das Fenster
// voll ist (auf macOS 27.2 gesehen: ein Stichpunkt ohne Ende).
let notesTokens = 700
let briefTokens = 400
let finalTokens = 900

func instructions(_ german: Bool, final: Bool, brief: Bool = false) -> String {
  let text = fullInstructions(german, final: final)
  guard brief else { return text }
  // Zweiter Versuch, nachdem die Antwort an der Obergrenze abbrach
  return text + (german ? " Fasse dich kurz: wenige Wörter je Stichpunkt." : " Keep it short: a few words per bullet point.")
}

func fullInstructions(_ german: Bool, final: Bool) -> String {
  if german {
    return final
      ? "Du fasst die Mitschrift eines Anrufs oder einer Besprechung zusammen. Jede Zeile hat die Form „Name: Text“, oder sie ist schon ein Stichpunkt. Der Name vor dem Doppelpunkt ist die Person, die spricht. Wer eine Aufgabe übernimmt, ergibt sich aus dem Gesagten. Berücksichtige den ganzen Text bis zum Ende. Bleib bei dem, was gesagt wurde, und erfinde nichts. Antworte auf Deutsch."
      : "Du bekommst einen Abschnitt aus der Mitschrift eines Anrufs oder einer Besprechung. Jede Zeile hat die Form „Name: Text“, oder sie ist schon ein Stichpunkt. Der Name vor dem Doppelpunkt ist die Person, die spricht. Halte die Inhalte des ganzen Abschnitts als Stichpunkte fest. Bleib bei dem, was gesagt wurde. Antworte auf Deutsch."
  }
  return final
    ? "You summarize the transcript of a call or meeting. Each line has the form \"Name: text\", or it is already a bullet point. The name before the colon is the person speaking. Who takes on a task follows from what was said. Cover the whole text up to the end. Stick to what was said and do not invent anything. Answer in English."
    : "You get one section of the transcript of a call or meeting. Each line has the form \"Name: text\", or it is already a bullet point. The name before the colon is the person speaking. Write down the content of the whole section as bullet points. Stick to what was said. Answer in English."
}

// Teilt an Zeilengrenzen, überlange Zeilen hart
func chunks(_ text: String, max: Int) -> [String] {
  var out: [String] = []
  var current = ""
  for raw in text.split(separator: "\n", omittingEmptySubsequences: true) {
    var line = String(raw)
    while line.count > max {
      let cut = line.index(line.startIndex, offsetBy: max)
      if !current.isEmpty { out.append(current); current = "" }
      out.append(String(line[..<cut]))
      line = String(line[cut...])
    }
    if current.count + line.count + 1 > max, !current.isEmpty {
      out.append(current)
      current = ""
    }
    current += current.isEmpty ? line : "\n" + line
  }
  if !current.isEmpty { out.append(current) }
  return out
}

// Mitschriften sind fremde Rede: Die erlaubenden Leitplanken gelten fürs Umformen von Text, den der
// Nutzer nicht selbst geschrieben hat (Zusammenfassen)
let summaryModel = SystemLanguageModel(guardrails: .permissiveContentTransformations)

// Zu viel für das Kontextfenster: mit weniger Text noch einmal. Ab macOS 27 wirft FoundationModels
// LanguageModelError (GenerationError ist dort veraltet und kommt nicht mehr), ein volles Fenster also
// als LanguageModelError.contextSizeExceeded. LanguageModelError gibt es erst im SDK von Xcode 27
// (Swift 6.4), daher die Abfrage auf den Compiler.
func isOverflow(_ error: Error) -> Bool {
  if case LanguageModelSession.GenerationError.exceededContextWindowSize = error { return true }
  #if compiler(>=6.4)
  if #available(macOS 27.0, *), let e = error as? LanguageModelError, case .contextSizeExceeded = e { return true }
  #endif
  return false
}

// Die Antwort ließ sich nicht in die Struktur lesen, etwa weil sie an maximumResponseTokens abbrach
// (das selbst wirft keinen Fehler): macOS 26 decodingFailure, ab macOS 27 GeneratedContent.ParsingError
func isCutOff(_ error: Error) -> Bool {
  if case LanguageModelSession.GenerationError.decodingFailure = error { return true }
  #if compiler(>=6.4)
  if #available(macOS 27.0, *), error is GeneratedContent.ParsingError { return true }
  #endif
  return false
}

// Schleife des Modells: Es wiederholt bis zur Obergrenze der Antwort dieselben Worte („…, Tabelle wird
// weitergeleitet, Tabelle wird weitergeleitet, …“, macOS 27.2). Folgt ein Stück aus mindestens drei
// Wörtern dreimal direkt aufeinander, endet der Stichpunkt nach dem ersten. Wiederholungen mit anderem
// Text dazwischen („… für Finanzen bis Montag, … für Vertrieb bis Mittwoch“) bleiben.
func cutLoop(_ text: String) -> String {
  let words = text.split(separator: " ", omittingEmptySubsequences: true).map { String($0) }
  let low = words.map { $0.lowercased() }
  let n = words.count
  guard n >= 12 else { return text }
  for start in 0..<n {
    var length = 3
    while start + 3 * length <= n {
      let a = low[start..<(start + length)]
      if a.elementsEqual(low[(start + length)..<(start + 2 * length)]), a.elementsEqual(low[(start + 2 * length)..<(start + 3 * length)]) {
        return words[..<(start + length)].joined(separator: " ").trimmingCharacters(in: CharacterSet(charactersIn: " ,;")) + " …"
      }
      length += 1
    }
  }
  return text
}

// Stichpunkte ohne eigenes „- “ davor, das kommt beim Zusammensetzen dazu. Nur Zeichen mit Leerzeichen
// dahinter: „-5%“ bleibt. Doppelte fallen weg, Schleifen werden gekürzt.
func clean(_ items: [String]) -> [String] {
  var seen = Set<String>()
  return items.compactMap { item in
    var t = item.trimmingCharacters(in: .whitespacesAndNewlines)
    while let first = t.first, "-–•*".contains(first), t.dropFirst().first?.isWhitespace == true {
      t = String(t.dropFirst()).trimmingCharacters(in: .whitespaces)
    }
    // Nur ein Aufzählungszeichen ohne Text
    if t.isEmpty || t.allSatisfy({ "-–•*".contains($0) }) { return nil }
    guard seen.insert(t.lowercased()).inserted else { return nil }
    return cutLoop(t)
  }
}

func notes(for text: String, german: Bool, depth: Int = 0, brief: Bool = false) async throws -> [String] {
  let session = LanguageModelSession(model: summaryModel, instructions: instructions(german, final: false, brief: brief))
  do {
    let options = GenerationOptions(maximumResponseTokens: brief ? briefTokens : notesTokens)
    return clean(try await session.respond(to: text, generating: ChunkNotes.self, options: options).content.notes)
  } catch where isCutOff(error) && !brief {
    // Antwort brach ab: denselben Abschnitt kürzer zusammenfassen lassen
    return try await notes(for: text, german: german, depth: depth, brief: true)
  } catch where isOverflow(error) || isCutOff(error) {
    // Zu dicht für das Fenster, oder auch kurz gefasst zu lang: halbieren
    guard depth < 3 else {
      throw isOverflow(error)
        ? Failure(code: "context", message: "Section too long for the model")
        : Failure(code: "model", message: "Notes cut off at the response limit")
    }
    let half = chunks(text, max: max(500, text.count / 2))
    var out: [String] = []
    for part in half { out += try await notes(for: part, german: german, depth: depth + 1, brief: brief) }
    return out
  }
}

func summarize(_ text: String, locale: Locale) async throws -> Summary {
  // Ohne Text erfindet das Modell eine Besprechung
  guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw Failure(code: "bad-request", message: "text empty") }
  switch summaryModel.availability {
  case .available: break
  case .unavailable(let why): throw Failure(code: "model-unavailable", message: String(describing: why))
  }
  guard summaryModel.supportsLocale(locale) else { throw Failure(code: "model-language", message: "No summary model for \(locale.identifier)") }
  let german = isGerman(locale)
  var material = text
  var rounds = 0
  var short = false
  reduce: while material.count > finalChars, rounds < 4 {
    var bullets: [String] = []
    do {
      for part in chunks(material, max: chunkChars) { bullets += try await notes(for: part, german: german, brief: short) }
    } catch let f as Failure where f.code == "context" || f.code == "model" {
      // Ein Abschnitt ließ sich auch geteilt nicht fassen: mit dem bisherigen Stand weiter, der letzte
      // Schritt verdichtet oder meldet „context“
      break reduce
    }
    let next = bullets.map { "- \($0)" }.joined(separator: "\n")
    rounds += 1
    // Kaum kürzer, weil das Modell Zeilen abschrieb: nächste Runde knapper, und wenn auch das nicht
    // hilft, aufhören. Den Rest übernimmt der letzte Schritt (verdichten oder Fehler „context“).
    let shrank = next.count <= material.count * 9 / 10
    if next.count < material.count { material = next }
    if !shrank {
      if short { break reduce }
      short = true
    }
  }
  var input = material
  var brief = false
  var overflow = false
  for attempt in 1...3 {
    let session = LanguageModelSession(model: summaryModel, instructions: instructions(german, final: true, brief: brief))
    do {
      let options = GenerationOptions(maximumResponseTokens: finalTokens)
      let s = try await session.respond(to: input, generating: CallSummary.self, options: options).content
      return Summary(
        overview: s.overview.trimmingCharacters(in: .whitespacesAndNewlines),
        points: clean(s.points),
        decisions: clean(s.decisions),
        tasks: clean(s.tasks)
      )
    } catch where isOverflow(error) {
      overflow = true
      if attempt == 3 { break }
      // Noch zu lang: weiter verdichten statt das Ende abzuschneiden, dort stehen oft die Entscheidungen
      var bullets: [String] = []
      for part in chunks(input, max: max(1000, input.count / 2)) { bullets += try await notes(for: part, german: german) }
      input = bullets.map { "- \($0)" }.joined(separator: "\n")
    } catch where isCutOff(error) {
      // Antwort brach an der Obergrenze ab: kürzer antworten lassen
      overflow = false
      brief = true
    }
  }
  throw overflow
    ? Failure(code: "context", message: "Transcript too long for the model")
    : Failure(code: "model", message: "Summary cut off at the response limit")
}

// ---------- Ablauf ----------

func errorCode(_ error: Error) -> (String, String) {
  if let f = error as? Failure { return (f.code, f.message) }
  #if compiler(>=6.4)
  if #available(macOS 27.0, *) {
    if let e = error as? LanguageModelError {
      switch e {
      case .contextSizeExceeded: return ("context", String(describing: e))
      case .timeout: return ("timeout", String(describing: e))
      case .guardrailViolation, .refusal: return ("guardrail", String(describing: e))
      case .unsupportedLanguageOrLocale: return ("model-language", String(describing: e))
      default: return ("model", String(describing: e))
      }
    }
    if let e = error as? SystemLanguageModel.Error { return ("model-unavailable", String(describing: e)) }
  }
  #endif
  if let g = error as? LanguageModelSession.GenerationError {
    switch g {
    case .guardrailViolation: return ("guardrail", String(describing: g))
    case .unsupportedLanguageOrLocale: return ("model-language", String(describing: g))
    case .assetsUnavailable: return ("model-unavailable", String(describing: g))
    case .exceededContextWindowSize: return ("context", String(describing: g))
    default: return ("model", String(describing: g))
    }
  }
  return ("failed", String(describing: error))
}

// ---------- Live (Aufruf mit --live) ----------
//
// Eigener Prozess für den Text während des Anrufs. Der Hauptmodus arbeitet eine Anfrage nach der
// anderen ab und nähme während einer Mitschrift keinen Ton an. Hier kommen beide Spuren als Strom,
// Speech liefert vorläufige Ergebnisse, während jemand spricht, und das endgültige nach einer Pause.
//
//   → {"id":"1","op":"start","locale":"de-DE"}
//   ← {"id":"1","progress":"download"}                     nur, wenn erst das Sprachmodell lädt
//   ← {"id":"1","live":true}
//   → {"op":"audio","me":"<Base64>","others":"<Base64>"}   16 kHz, 16 Bit, mono, gleich lang; keine Antwort
//   ← {"track":"me","final":false,"segments":[{"start":0.4,"end":1.2,"text":"Hallo"}]}
//   → {"id":"2","op":"stop"}
//   ← {"id":"2","live":false}                              nach den letzten endgültigen Ergebnissen
//
// Zeiten in Sekunden ab dem ersten Ton nach dem Start. Fehler wie im Hauptmodus.

struct LiveRequest: Decodable {
  let id: String?
  let op: String
  let locale: String?
  let me: String?
  let others: String?
}

struct LiveReply: Encodable {
  let id: String
  var live: Bool?
  var progress: String?
  var error: String?
  var message: String?
}

struct LiveResult: Encodable {
  let track: String
  let final: Bool
  let segments: [Segment]
}

// So kommt der Ton aus der App
let liveInput = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true)!

// Vorläufiges Ergebnis: ein Segment über alles, Satzgrenzen kommen erst mit dem endgültigen
func whole(_ result: SpeechTranscriber.Result) -> [Segment] {
  let text = tidy(String(result.text.characters))
  guard !text.isEmpty else { return [] }
  let s = result.range.start.seconds
  let e = result.range.end.seconds
  let start = s.isFinite ? s : 0
  return [Segment(start: start, end: e.isFinite ? max(e, start) : start, text: text)]
}

final class LiveTrack {
  let name: String
  let analyzer: SpeechAnalyzer
  let input: AsyncStream<AnalyzerInput>.Continuation
  let format: AVAudioFormat
  let converter: AVAudioConverter?
  let results: Task<Void, Never>

  // fastResults: Ohne sammelt Speech gut 4 s (Englisch) bis 12 s Ton (Deutsch), bevor das erste vorläufige
  // Ergebnis kommt (macOS 27.2). Mit nach rund einer Sekunde, danach alle 0,25 bis 1 s.
  init(name: String, locale: Locale) async throws {
    let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [.audioTimeRange])
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) ?? liveInput
    let (stream, input) = AsyncStream<AnalyzerInput>.makeStream()
    if format == liveInput {
      converter = nil
    } else {
      guard let c = AVAudioConverter(from: liveInput, to: format) else { throw Failure(code: "failed", message: "No converter to \(format)") }
      // Ohne Vorlauf: Sonst fehlen bei jedem Stück ein paar Samples am Anfang
      c.primeMethod = .none
      converter = c
    }
    // Ergebnisse lesen, während der Ton kommt. Eigener Task außerhalb des Main Actors: Die Schleife
    // dort wartet blockierend auf die nächste Zeile.
    results = Task.detached {
      do {
        for try await result in transcriber.results {
          emit(LiveResult(track: name, final: result.isFinal, segments: result.isFinal ? sentences(of: result) : whole(result)))
        }
      } catch {
        let (code, message) = errorCode(error)
        emit(LiveReply(id: "", error: code, message: "\(name): \(message)"))
      }
    }
    try await analyzer.start(inputSequence: stream)
    self.name = name
    self.analyzer = analyzer
    self.input = input
    self.format = format
  }

  func feed(_ pcm: Data) {
    let frames = AVAudioFrameCount(pcm.count / 2)
    guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: liveInput, frameCapacity: frames) else { return }
    buffer.frameLength = frames
    pcm.withUnsafeBytes { raw in
      guard let src = raw.baseAddress, let dst = buffer.int16ChannelData?[0] else { return }
      memcpy(dst, src, Int(frames) * 2)
    }
    guard let converter else {
      input.yield(AnalyzerInput(buffer: buffer))
      return
    }
    let capacity = AVAudioFrameCount((Double(frames) * format.sampleRate / liveInput.sampleRate).rounded(.up)) + 32
    guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return }
    var given = false
    var error: NSError?
    let status = converter.convert(to: out, error: &error) { _, state in
      if given {
        state.pointee = .noDataNow
        return nil
      }
      given = true
      state.pointee = .haveData
      return buffer
    }
    if status != .error, out.frameLength > 0 { input.yield(AnalyzerInput(buffer: out)) }
  }

  // Stille am Ende, sonst verliert Speech das letzte Wort (wie padWav in der App), dann abschließen
  func finish() async {
    feed(Data(count: 16_000 * 2))
    input.finish()
    do {
      try await analyzer.finalizeAndFinishThroughEndOfInput()
    } catch {
      await analyzer.cancelAndFinishNow()
    }
    await results.value
  }
}

final class LiveSession {
  let me: LiveTrack
  let others: LiveTrack

  init(locale: Locale, onDownload: () -> Void) async throws {
    guard SpeechTranscriber.isAvailable else { throw Failure(code: "speech-unavailable", message: "SpeechTranscriber is not available on this Mac") }
    guard let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else {
      throw Failure(code: "locale-unsupported", message: "No speech model for \(locale.identifier)")
    }
    let probe = SpeechTranscriber(locale: supported, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [.audioTimeRange])
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [probe]) {
      onDownload()
      try await request.downloadAndInstall()
    }
    me = try await LiveTrack(name: "me", locale: supported)
    others = try await LiveTrack(name: "others", locale: supported)
  }

  func finish() async {
    async let a: Void = me.finish()
    async let b: Void = others.finish()
    _ = await (a, b)
  }
}

func liveMain() async {
  emit(Hello(ready: true))
  var session: LiveSession?
  while let line = readLine() {
    let data = Data(line.utf8)
    guard let request = try? JSONDecoder().decode(LiveRequest.self, from: data) else {
      let id = (try? JSONDecoder().decode(RequestId.self, from: data))?.id ?? ""
      emit(LiveReply(id: id, error: "bad-request", message: "invalid request"))
      continue
    }
    switch request.op {
    case "audio":
      // Ton vor dem Start oder nach dem Ende: übergehen, die App schickt ihn erst nach „live“
      guard let session, let me = request.me.flatMap({ Data(base64Encoded: $0) }), let others = request.others.flatMap({ Data(base64Encoded: $0) }) else { continue }
      session.me.feed(me)
      session.others.feed(others)
    case "start":
      let id = request.id ?? ""
      if let old = session {
        await old.finish()
        session = nil
      }
      do {
        session = try await LiveSession(locale: Locale(identifier: request.locale ?? "de-DE")) {
          emit(LiveReply(id: id, progress: "download"))
        }
        emit(LiveReply(id: id, live: true))
      } catch {
        let (code, message) = errorCode(error)
        emit(LiveReply(id: id, error: code, message: message))
      }
    case "stop":
      await session?.finish()
      session = nil
      emit(LiveReply(id: request.id ?? "", live: false))
    default:
      emit(LiveReply(id: request.id ?? "", error: "bad-request", message: "unknown op \(request.op)"))
    }
  }
  await session?.finish()
}

@main
struct CallNotes {
  static func main() async {
    if CommandLine.arguments.contains("--live") {
      await liveMain()
      return
    }
    emit(Hello(ready: true))
    while let line = readLine() {
      let data = Data(line.utf8)
      guard let request = try? JSONDecoder().decode(Request.self, from: data) else {
        // Unlesbar oder unvollständig: trotzdem antworten, sonst wartet die App bis zum Zeitlimit
        let id = (try? JSONDecoder().decode(RequestId.self, from: data))?.id ?? ""
        emit(Reply(id: id, error: "bad-request", message: "invalid request"))
        continue
      }
      let locale = Locale(identifier: request.locale ?? "de-DE")
      var reply = Reply(id: request.id)
      do {
        switch request.op {
        case "status":
          reply.speech = await speechStatus(locale)
          switch summaryModel.availability {
          case .available: reply.model = summaryModel.supportsLocale(locale) ? "ready" : "language"
          case .unavailable(let why): reply.model = String(describing: why)
          }
        case "transcribe":
          guard let file = request.file else { throw Failure(code: "bad-request", message: "file missing") }
          reply.segments = try await transcribe(file: file, locale: locale) {
            emit(Reply(id: request.id, progress: "download"))
          }
        case "summarize":
          guard let text = request.text else { throw Failure(code: "bad-request", message: "text missing") }
          reply.summary = try await summarize(text, locale: locale)
        default:
          throw Failure(code: "bad-request", message: "unknown op \(request.op)")
        }
      } catch {
        let (code, message) = errorCode(error)
        reply.error = code
        reply.message = message
      }
      emit(reply)
    }
  }
}
