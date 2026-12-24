import Foundation
import CoreGraphics
import EventKit

let store = EKEventStore()
let outputLock = NSLock()
let iso = ISO8601DateFormatter()
iso.formatOptions = [.withInternetDateTime]
let dayFormatter = DateFormatter()
dayFormatter.calendar = Calendar.current
dayFormatter.locale = Locale(identifier: "en_US_POSIX")
dayFormatter.dateFormat = "yyyy-MM-dd"

func send(_ value: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: value),
          let line = String(data: data, encoding: .utf8) else { return }
    outputLock.lock()
    FileHandle.standardOutput.write(Data("\(line)\n".utf8))
    outputLock.unlock()
}

func fail(_ id: Any, _ message: String) {
    send(["id": id, "error": message])
}

func permission() -> String {
    let status = EKEventStore.authorizationStatus(for: .event)
    if #available(macOS 14.0, *) {
        switch status {
        case .fullAccess: return "granted"
        case .notDetermined: return "not-determined"
        case .writeOnly: return "write-only"
        case .denied: return "denied"
        case .restricted: return "restricted"
        @unknown default: return "denied"
        }
    }
    switch status {
    case .authorized: return "granted"
    case .notDetermined: return "not-determined"
    case .denied: return "denied"
    case .restricted: return "restricted"
    default: return "denied"
    }
}

var storeHasAccess = permission() == "granted"

func requireAccess() throws {
    guard permission() == "granted" else {
        storeHasAccess = false
        throw NSError(domain: "BrainCalendar", code: 1, userInfo: [NSLocalizedDescriptionKey: "Apple Calendar access has not been granted."])
    }
    // A store opened before access was granted stays empty until it is reset.
    if !storeHasAccess {
        store.reset()
        storeHasAccess = true
    }
}

func day(_ date: Date) -> String { dayFormatter.string(from: date) }
func shifted(_ date: Date, days: Int) -> Date { Calendar.current.date(byAdding: .day, value: days, to: date) ?? date }
func instant(_ string: String) -> Date? { iso.date(from: string) }

func hexColor(_ color: CGColor?) -> Any {
    guard let space = CGColorSpace(name: CGColorSpace.sRGB),
          let parts = color?.converted(to: space, intent: .defaultIntent, options: nil)?.components, parts.count >= 3 else { return NSNull() }
    return "#" + parts.prefix(3).map { String(format: "%02x", Int((min(max($0, 0), 1) * 255).rounded())) }.joined()
}

func source(_ calendar: EKCalendar) -> [String: Any] {
    [
        "id": calendar.calendarIdentifier,
        "name": calendar.title,
        "account": calendar.source.title,
        "readOnly": !calendar.allowsContentModifications,
        "color": hexColor(calendar.cgColor),
        "primary": calendar.calendarIdentifier == store.defaultCalendarForNewEvents?.calendarIdentifier,
    ]
}

/// Minutes before the start of the alarm nearest to it, or null when there is none.
/// EventKit returns alarms in no fixed order, so "the first" would change between reads.
func reminder(_ event: EKEvent) -> Any {
    let minutes = (event.alarms ?? []).map { alarm in
        let offset = alarm.absoluteDate.map { $0.timeIntervalSince(event.startDate) } ?? alarm.relativeOffset
        return max(0, Int((-offset / 60).rounded()))
    }
    return minutes.min() ?? NSNull()
}

func encoded(_ event: EKEvent, source: [String: Any]) -> [String: Any] {
    let allDay = event.isAllDay
    let modified = event.lastModifiedDate ?? event.creationDate ?? Date.distantPast
    return [
        "id": event.eventIdentifier ?? "",
        "calendarId": event.calendar.calendarIdentifier,
        "title": event.title ?? "(Untitled event)",
        "notes": event.notes ?? "",
        "location": event.location ?? "",
        "start": allDay ? day(event.startDate) : iso.string(from: event.startDate),
        // EventKit ends an all-day event inside its last day. Brain, like Google, names the day after.
        "end": allDay ? day(shifted(event.endDate, days: 1)) : iso.string(from: event.endDate),
        "timeZone": event.timeZone?.identifier ?? TimeZone.current.identifier,
        "allDay": allDay,
        "recurrenceRule": event.recurrenceRules?.first.map(rule) ?? NSNull(),
        "recurringEventId": event.hasRecurrenceRules ? (event.eventIdentifier ?? "") : NSNull(),
        "externalUrl": event.url?.absoluteString ?? NSNull(),
        "revision": iso.string(from: modified),
        "readOnly": (source["readOnly"] as? Bool == true) || !event.calendar.allowsContentModifications,
        "reminderMinutes": reminder(event),
    ]
}

func rule(_ value: EKRecurrenceRule) -> String {
    let frequency: String
    switch value.frequency {
    case .daily: frequency = "DAILY"
    case .weekly: frequency = "WEEKLY"
    case .monthly: frequency = "MONTHLY"
    case .yearly: frequency = "YEARLY"
    @unknown default: frequency = "UNKNOWN"
    }
    return "RRULE:FREQ=\(frequency);INTERVAL=\(value.interval)"
}

func apply(_ draft: [String: Any], to event: EKEvent, keepRecurrence: Bool) throws {
    guard let allDay = draft["allDay"] as? Bool else {
        throw NSError(domain: "BrainCalendar", code: 3, userInfo: [NSLocalizedDescriptionKey: "Missing all-day field."])
    }
    // Only what changed is written: a location can carry a map pin, and an event several
    // alarms, that this draft cannot express and must not erase.
    let previousReminder = reminder(event) as? NSObject
    let title = draft["title"] as? String ?? ""
    let notes = draft["notes"] as? String ?? ""
    let location = draft["location"] as? String ?? ""
    if (event.title ?? "") != title { event.title = title }
    if (event.notes ?? "") != notes { event.notes = notes }
    if (event.location ?? "") != location { event.location = location }
    let startString = draft["start"] as? String ?? ""
    let endString = draft["end"] as? String ?? ""
    let start = allDay ? dayFormatter.date(from: startString) : instant(startString)
    let end = allDay ? dayFormatter.date(from: endString) : instant(endString)
    guard let start, let end, start < end else {
        throw NSError(domain: "BrainCalendar", code: 4, userInfo: [NSLocalizedDescriptionKey: "Invalid event dates."])
    }
    event.isAllDay = allDay
    event.startDate = start
    event.endDate = allDay ? shifted(end, days: -1) : end
    if !allDay, let zone = TimeZone(identifier: draft["timeZone"] as? String ?? ""),
       event.isNew || zone.identifier != (event.timeZone ?? TimeZone.current).identifier {
        event.timeZone = zone
    }
    if !keepRecurrence {
        if let recurrence = draft["recurrence"] as? String {
            let frequency: EKRecurrenceFrequency
            switch recurrence {
            case "daily": frequency = .daily
            case "weekly": frequency = .weekly
            case "monthly": frequency = .monthly
            default: frequency = .yearly
            }
            event.recurrenceRules = [EKRecurrenceRule(recurrenceWith: frequency, interval: 1, end: nil)]
        } else {
            event.recurrenceRules = nil
        }
    }
    if let wanted = draft["reminderMinutes"] as? NSObject, wanted != previousReminder {
        if wanted is NSNull {
            event.alarms = nil
        } else if let minutes = (wanted as? NSNumber)?.doubleValue {
            event.alarms = [EKAlarm(relativeOffset: -minutes * 60)]
        }
    }
}

func revision(_ event: EKEvent) -> String {
    iso.string(from: event.lastModifiedDate ?? event.creationDate ?? Date.distantPast)
}

func handle(_ request: [String: Any]) {
    let id = request["id"] ?? NSNull()
    let action = request["action"] as? String ?? ""
    do {
        if action == "permission" {
            send(["id": id, "permission": permission()])
            return
        }
        if action == "request-permission" {
            let complete: (Bool, Error?) -> Void = { granted, error in
                if granted {
                    send(["id": id, "permission": permission()])
                } else {
                    send(["id": id, "permission": permission(), "error": error?.localizedDescription ?? "Apple Calendar access was not granted."])
                }
            }
            if #available(macOS 14.0, *) {
                store.requestFullAccessToEvents(completion: complete)
            } else {
                store.requestAccess(to: .event, completion: complete)
            }
            return
        }
        try requireAccess()
        if action == "calendars" {
            send(["id": id, "calendars": store.calendars(for: .event).map(source)])
            return
        }
        if action == "events" {
            guard let calendarId = request["calendarId"] as? String,
                  let startString = request["start"] as? String,
                  let endString = request["end"] as? String,
                  let start = instant(startString), let end = instant(endString),
                  let calendar = store.calendars(for: .event).first(where: { $0.calendarIdentifier == calendarId }) else {
                throw NSError(domain: "BrainCalendar", code: 5, userInfo: [NSLocalizedDescriptionKey: "Calendar or date range not found."])
            }
            let predicate = store.predicateForEvents(withStart: start, end: end, calendars: [calendar])
            let calendarSource = source(calendar)
            send(["id": id, "events": store.events(matching: predicate).map { encoded($0, source: calendarSource) }])
            return
        }
        if action == "apply" {
            guard let mutation = request["mutation"] as? [String: Any],
                  let kind = mutation["kind"] as? String else {
                throw NSError(domain: "BrainCalendar", code: 6, userInfo: [NSLocalizedDescriptionKey: "Invalid calendar mutation."])
            }
            if kind == "create" {
                guard let draft = mutation["draft"] as? [String: Any],
                      let calendarId = draft["calendarId"] as? String,
                      let calendar = store.calendars(for: .event).first(where: { $0.calendarIdentifier == calendarId }),
                      calendar.allowsContentModifications else {
                    throw NSError(domain: "BrainCalendar", code: 7, userInfo: [NSLocalizedDescriptionKey: "Choose a writable Apple calendar."])
                }
                let event = EKEvent(eventStore: store)
                event.calendar = calendar
                try apply(draft, to: event, keepRecurrence: draft["keepRecurrence"] as? Bool ?? false)
                try store.save(event, span: .thisEvent)
                send(["id": id, "event": encoded(event, source: source(calendar))])
                return
            }
            guard let raw = mutation["event"] as? [String: Any],
                  let eventId = raw["id"] as? String,
                  let storedEvent = store.event(withIdentifier: eventId) else {
                throw NSError(domain: "BrainCalendar", code: 8, userInfo: [NSLocalizedDescriptionKey: "This Apple Calendar event no longer exists. Refresh before retrying."])
            }
            var event = storedEvent
            if raw["recurringEventId"] is String {
                let startString = raw["start"] as? String ?? ""
                let allDay = raw["allDay"] as? Bool ?? false
                guard let start = allDay ? dayFormatter.date(from: startString) : instant(startString) else {
                    throw NSError(domain: "BrainCalendar", code: 13, userInfo: [NSLocalizedDescriptionKey: "The recurring occurrence has an invalid start. Refresh before retrying."])
                }
                let predicate = store.predicateForEvents(withStart: start.addingTimeInterval(-1), end: start.addingTimeInterval(86400), calendars: [event.calendar])
                guard let occurrence = store.events(matching: predicate).first(where: {
                    $0.eventIdentifier == eventId && abs($0.startDate.timeIntervalSince(start)) < 1
                }) else {
                    throw NSError(domain: "BrainCalendar", code: 14, userInfo: [NSLocalizedDescriptionKey: "This recurring occurrence is no longer available. Refresh before retrying."])
                }
                event = occurrence
            }
            let expected = raw["revision"] as? String ?? ""
            if revision(event) != expected {
                throw NSError(domain: "BrainCalendar", code: 9, userInfo: [NSLocalizedDescriptionKey: "This Apple Calendar event changed elsewhere. Refresh and review the latest version."])
            }
            let scope = mutation["scope"] as? String ?? "this"
            if scope == "series" { throw NSError(domain: "BrainCalendar", code: 10, userInfo: [NSLocalizedDescriptionKey: "Apple supports editing this or future occurrences here; the entire series is not available."]) }
            let span: EKSpan = scope == "future" ? .futureEvents : .thisEvent
            if kind == "delete" {
                let title = event.title ?? "(Untitled event)"
                try store.remove(event, span: span)
                send(["id": id, "deleted": title])
                return
            }
            guard kind == "update", let draft = mutation["draft"] as? [String: Any] else {
                throw NSError(domain: "BrainCalendar", code: 11, userInfo: [NSLocalizedDescriptionKey: "Missing calendar update."])
            }
            try apply(draft, to: event, keepRecurrence: draft["keepRecurrence"] as? Bool ?? false)
            try store.save(event, span: span)
            send(["id": id, "event": encoded(event, source: source(event.calendar))])
            return
        }
        throw NSError(domain: "BrainCalendar", code: 12, userInfo: [NSLocalizedDescriptionKey: "Unknown calendar helper request."])
    } catch {
        fail(id, error.localizedDescription)
    }
}

NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: store, queue: .main) { _ in
    send(["kind": "changed"])
}

var inputBuffer = Data()
FileHandle.standardInput.readabilityHandler = { input in
    let data = input.availableData
    if data.isEmpty {
        FileHandle.standardInput.readabilityHandler = nil
        exit(0)
    }
    inputBuffer.append(data)
    while let newline = inputBuffer.firstIndex(of: 10) {
        let line = inputBuffer[..<newline]
        inputBuffer = inputBuffer[(newline + 1)...]
        do {
            let request = try JSONSerialization.jsonObject(with: line)
            guard let object = request as? [String: Any] else { continue }
            DispatchQueue.main.async { handle(object) }
        } catch {
            send(["kind": "error", "error": error.localizedDescription])
        }
    }
}

send(["kind": "ready"])
RunLoop.main.run()
