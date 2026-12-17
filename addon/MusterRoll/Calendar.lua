-- Calendar.lua: the game's calendar. Reads the guild's events, makes one inside a click, and takes out
-- this character's own once muster calls them off.
--
-- What WoW Forever lets an addon do here comes from the Guild Raids & Events addon's in-game probe
-- (github.com/Nedyar/GuildRaidsEvents, MIT, build 71037), not from our own testing yet:
--   - making an event works only inside a click of the player, with the call first in the click;
--   - deleting one needs no click, but the game deletes only the open event, so it is opened first.
-- Not known for Forever: whether "guild announcement" events exist (retail has them; they take no
-- sign-ups, which is what we want). When they don't, a guild sign-up event is made locked instead, which
-- that addon shows takes no answers. `/muster kind` says which is in use and changes it.
--
-- Taking an event out is the one thing here that can hurt, so it is narrow: only an event whose calendar
-- id this character's own record holds (written when the addon saw its new event arrive), still marked as
-- made by this character, checked again by id at the moment it goes, and counted gone only once the
-- calendar no longer lists it.
local ADDON, ns = ...

local Calendar = {}
ns.Calendar = Calendar
local Plan = ns.Plan

local MONTHS = 2          -- months read, this one first: muster sends three weeks
local SENT_KEPT = 600     -- seconds a new event is waited for before it is offered again
local ERROR_WITHIN = 10   -- seconds after a send in which a calendar error is taken to be about it
local OPEN_TIMEOUT = 8    -- seconds an event may take to open
local GONE_TIMEOUT = 20   -- seconds a removed event may take to leave the calendar
local RETRY = 120         -- seconds before a removal that failed is tried again
local STEP = 0.25

Calendar.scanned = false  -- the calendar's month data came
Calendar.error = nil      -- what last went wrong, in words
local events = {}         -- what Scan read
local current             -- the call to the calendar being made: the game says it blocked one during it
local removal             -- the removal under way: { key, id, title, m, d }
local leaving = {}        -- [key] = { id, title, m, d }: removals sent, until the calendar stops listing them
local triedRemove = {}    -- [key] = GetTime() of the last try

-- Inside instances the game hands addons values they may not read.
local function Plain(value)
    if issecretvalue and issecretvalue(value) then
        return nil
    end
    return value
end

local function Try(fn, ...)
    if type(fn) ~= "function" then
        return nil
    end
    local ok, a, b = pcall(fn, ...)
    if ok then
        return a, b
    end
end

local function Mine(name)
    local me = (UnitName("player") or "?") .. "-" .. (GetRealmName() or "?")
    MusterDB[name] = MusterDB[name] or {}
    MusterDB[name][me] = MusterDB[name][me] or {}
    return MusterDB[name][me]
end

-- The nights this character put in the calendar: [key] = { poll, id, title, y, m, d, hour, minute }.
function Calendar.Made()
    return Mine("made")
end

-- Those sent and not seen in the calendar yet: [key] = { at = time(), kind, before = { [id] = true } }.
-- Kept across a reload.
local function Sent()
    return Mine("sent")
end

-- A time as the calendar gives it, as Plan.Stamp counts it.
local function StampOf(t)
    if type(t) ~= "table" then
        return nil
    end
    for _, field in ipairs({ "year", "month", "monthDay", "hour", "minute" }) do
        if type(Plain(t[field])) ~= "number" then
            return nil
        end
    end
    return Plan.Stamp({ y = t.year, m = t.month, d = t.monthDay, hour = t.hour, minute = t.minute })
end

-- The server's time, as the calendar counts it.
function Calendar.Now()
    local t = C_DateAndTime.GetCurrentCalendarTime()
    return { y = t.year, m = t.month, d = t.monthDay, hour = t.hour, minute = t.minute }
end

-- Whether the game lets this character add guild events now (its rank, and no change under way).
function Calendar.CanCreate()
    return Plain(Try(C_Calendar.CanAddEvent)) == true and Plain(Try(C_Calendar.IsActionPending)) ~= true
end

-- Whether the game is still at a change just sent. It doesn't always say when it is done, so whoever waits
-- on it looks again.
function Calendar.Pending()
    return Plain(Try(C_Calendar.IsActionPending)) == true
end

-- Does what opening and shutting the calendar's window does: shuts the event left open (the one just
-- made stays open as a draft, and the game takes no new one meanwhile) and asks for the calendar's data.
-- Not while the player has that window up or an event is being taken out, which has its own open event.
function Calendar.Ask()
    if not removal and not (CalendarFrame ~= nil and CalendarFrame:IsShown())
            and Plain(Try(C_Calendar.IsEventOpen)) == true then
        Try(C_Calendar.CloseEvent)
    end
    Try(C_Calendar.OpenCalendar)
end

-- Whether an event is being taken out: the calendar has one open event, so nothing is made meanwhile.
function Calendar.Removing()
    return removal ~= nil
end

-- Whether the player is using the game's own calendar window: nothing is opened under them.
local function WindowBusy()
    return CalendarFrame ~= nil and CalendarFrame:IsShown()
end

-- Reads the guild's events of the months looked at. Offsets count from the month the calendar window
-- shows, which the player moves: this month is found from it.
function Calendar.Scan()
    local now = C_DateAndTime.GetCurrentCalendarTime()
    local shown = Try(C_Calendar.GetMonthInfo, 0)
    if type(shown) ~= "table" or not Plain(shown.year) then
        return
    end
    events = {}
    local first = (now.year - shown.year) * 12 + (now.month - shown.month)
    for offset = first, first + MONTHS - 1 do
        local month = Try(C_Calendar.GetMonthInfo, offset)
        for day = 1, type(month) == "table" and Plain(month.numDays) or 0 do
            for index = 1, Plain(Try(C_Calendar.GetNumDayEvents, offset, day)) or 0 do
                local ev = Try(C_Calendar.GetDayEvent, offset, day, index)
                local kind = type(ev) == "table" and Plain(ev.calendarType)
                local start, title = kind and ev.startTime, kind and Plain(ev.title)
                if (kind == "GUILD_EVENT" or kind == "GUILD_ANNOUNCEMENT") and type(start) == "table"
                        and type(title) == "string" and Plain(start.year) then
                    local id = Plain(ev.eventID)
                    events[#events + 1] = {
                        id = type(id) == "number" and id ~= 0 and id or nil,
                        title = title, y = start.year, m = start.month, d = start.monthDay,
                        hour = start.hour, minute = start.minute,
                        mine = Plain(ev.modStatus) == "CREATOR",
                        offset = offset, day = day, index = index,
                    }
                end
            end
        end
    end
end

-- What there is to do (Plan.Work), with what landed and what is over put away.
function Calendar.Work()
    local made, sent, flags = Calendar.Made(), Sent(), {}
    for key, item in pairs(sent) do
        local age = time() - item.at
        if age > SENT_KEPT or age < 0 then
            sent[key] = nil
        else
            flags[key] = item.before or {}
        end
    end
    local work = Plan.Work(MusterDB.text, events, made, flags, Calendar.Now())
    for key, entry in pairs(work.landed) do
        -- The time and name are muster's, as sent: a change of either in muster is then seen as one.
        for _, night in ipairs(MusterDB.text.nights) do
            if night.key == key then
                made[key] = { poll = MusterDB.text.poll, id = entry.id, title = night.title, y = night.y,
                    m = night.m, d = night.d, hour = night.hour, minute = night.minute,
                    -- As written in the event at the click, which a later paste may no longer say.
                    description = sent[key] and sent[key].description }
            end
        end
        sent[key] = nil
    end
    for _, key in ipairs(work.forget) do
        made[key] = nil
    end
    return work
end

-- Which kind of event is made: a locked guild event, which is what the game is known to take. A guild
-- announcement only when asked for ("/muster kind announcement") and the game has them: in WoW Forever the
-- call is there, but the event it makes was refused for having no title (seen 2026-12-16).
function Calendar.Kind()
    if MusterDB.kind == "announcement" and type(C_Calendar.CreateGuildAnnouncementEvent) == "function" then
        return "announcement"
    end
    return "signup"
end

-- A night's event was refused as it was made. An announcement refused is tried as a locked guild event next.
local function Refused(key, kind, why)
    Sent()[key] = nil
    if kind == "announcement" then
        MusterDB.kind = nil
        why = why .. " Trying a locked guild event instead: click again."
    end
    Calendar.error = why
end

-- Makes the night's event. Call it first thing in a click: the game refuses it anywhere else.
-- Whether it was sent; it counts once the calendar shows it (Calendar.Work).
function Calendar.Create(night)
    local kind = Calendar.Kind()
    -- This character's events already at that minute: none of them is the one about to be made.
    local before = {}
    for _, entry in ipairs(events) do
        if entry.mine and entry.id and Plan.Stamp(entry) == Plan.Stamp(night) then
            before[entry.id] = true
        end
    end
    current = {}
    local ok, err = pcall(function()
        if kind == "announcement" then
            C_Calendar.CreateGuildAnnouncementEvent()
        else
            C_Calendar.CreateGuildSignUpEvent()
        end
        C_Calendar.EventSetTitle(night.title)
        C_Calendar.EventSetType(Enum and Enum.CalendarEventType and Enum.CalendarEventType.Raid or 0)
        C_Calendar.EventSetDate(night.m, night.d, night.y)
        C_Calendar.EventSetTime(night.hour, night.minute)
        C_Calendar.EventSetDescription(night.description)
        if kind == "signup" and C_Calendar.EventSetLocked then
            -- Sign-ups are in Discord: a locked event takes none.
            C_Calendar.EventSetLocked()
        end
        C_Calendar.AddEvent()
    end)
    local blocked, refused = current.blocked, current.refused
    current = nil
    if not ok or blocked or refused then
        Refused(night.key, kind, refused or (ok and "The game blocked it.") or "The game refused it: " .. tostring(err))
        return false
    end
    Calendar.error = nil
    Sent()[night.key] = { at = time(), kind = kind, before = before, description = night.description }
    return true
end

local function EndRemoval(why)
    removal = nil
    if why then
        Calendar.error = why
    end
    ns.Changed()
end

-- Takes one of this character's events out: opened first, then removed as its own menu does.
local function StartRemove(item)
    Calendar.Scan()
    local record = Calendar.Made()[item.key]
    local entry = Plan.ById(events, item.id)
    if not record or not entry or not entry.mine or Plan.Stamp(entry) ~= Plan.Stamp(record) then
        return
    end
    local byHand = ("Couldn't take %s on %d/%d out of the calendar. Remove it there by hand.")
        :format(entry.title, entry.m, entry.d)
    for _, other in ipairs(events) do
        if other ~= entry and other.title == entry.title and Plan.Stamp(other) == Plan.Stamp(entry) then
            -- Two alike at one minute: which one is open could not be told.
            Calendar.error = byHand
            return
        end
    end
    removal = { key = item.key, id = item.id, title = entry.title, m = entry.m, d = entry.d }
    local mine = removal
    if Plain(Try(C_Calendar.IsEventOpen)) == true then
        Try(C_Calendar.CloseEvent)
    end
    if not pcall(C_Calendar.OpenEvent, entry.offset, entry.day, entry.index) then
        return EndRemoval(byHand)
    end
    local waited = 0
    local Look
    -- One look at the open event. Returns true to look again a moment later.
    local function Step()
        waited = waited + STEP
        local info = Plain(Try(C_Calendar.IsEventOpen)) == true and Try(C_Calendar.GetEventInfo)
        if type(info) == "table" and Plain(info.title) == entry.title and StampOf(info.time) == Plan.Stamp(entry)
                and Plain(Try(C_Calendar.IsActionPending)) ~= true then
            -- The day's events may have been renumbered since they were read: the one about to go is
            -- looked up again, and must still be that event and this character's.
            local ev = Try(C_Calendar.GetDayEvent, entry.offset, entry.day, entry.index)
            if type(ev) ~= "table" or Plain(ev.eventID) ~= entry.id or Plain(ev.modStatus) ~= "CREATOR"
                    or StampOf(ev.startTime) ~= Plan.Stamp(entry)
                    or Plain(Try(C_Calendar.ContextMenuEventCanRemove, entry.offset, entry.day, entry.index)) == false then
                Try(C_Calendar.CloseEvent)
                return EndRemoval(byHand)
            end
            -- The last word on whose it is: the open event must say exactly what the addon wrote in it. An
            -- event made by hand at that minute can pass for the addon's until here, when the calendar was
            -- slow to show a night just sent; it is left alone and no longer counted.
            local words = Plain(info.description)
            if type(record.description) ~= "string" or record.description == "" or words ~= record.description then
                Try(C_Calendar.CloseEvent)
                if Calendar.Made()[mine.key] == record then
                    Calendar.Made()[mine.key] = nil
                end
                return EndRemoval(("Left %s on %d/%d in the calendar: it isn't the one Muster made. "
                    .. "Remove it there by hand if it should go."):format(entry.title, entry.m, entry.d))
            end
            current = {}
            local ok = pcall(function()
                C_Calendar.ContextMenuSelectEvent(entry.offset, entry.day, entry.index)
                C_Calendar.ContextMenuEventRemove()
            end)
            local blocked = current.blocked
            current = nil
            Try(C_Calendar.CloseEvent)
            if not ok or blocked then
                return EndRemoval(byHand)
            end
            -- Gone only once the calendar no longer lists it (Settle), however long that takes. If it never
            -- goes, it is tried again later.
            leaving[mine.key] = mine
            C_Timer.After(GONE_TIMEOUT, function()
                if removal == mine then
                    EndRemoval()
                end
            end)
            Try(C_Calendar.OpenCalendar)
            return
        end
        if waited >= OPEN_TIMEOUT then
            Try(C_Calendar.CloseEvent)
            return EndRemoval(byHand)
        end
        return true
    end
    Look = function()
        if removal ~= mine then
            return
        end
        local ok, again = pcall(Step)
        if not ok then
            -- Never left half done: the buttons would stay off.
            current = nil
            Try(C_Calendar.CloseEvent)
            EndRemoval(byHand)
        elseif again then
            C_Timer.After(STEP, Look)
        end
    end
    C_Timer.After(STEP, Look)
end

-- After the calendar's data came: a removed event that is no longer listed is gone.
local function Settle()
    for key, item in pairs(leaving) do
        if not Plan.ById(events, item.id) then
            leaving[key] = nil
            triedRemove[key] = nil
            local record = Calendar.Made()[key]
            if record and record.id == item.id then
                Calendar.Made()[key] = nil
            end
            print(("|cffe8b86dMuster Roll|r: took %s on %d/%d out of the calendar (called off or changed in muster).")
                :format(item.title, item.m, item.d))
            if removal == item then
                removal = nil
            end
        end
    end
end

-- Takes out, one at a time, this character's events that muster no longer has as they are.
function Calendar.RemoveNext(work)
    if removal or WindowBusy() then
        return
    end
    for _, item in ipairs(work.remove) do
        local last = triedRemove[item.key]
        if not last or GetTime() - last > RETRY then
            triedRemove[item.key] = GetTime()
            StartRemove(item)
            return
        end
    end
end

function Calendar.Init()
    local frame = CreateFrame("Frame")
    for _, event in ipairs({ "CALENDAR_UPDATE_EVENT_LIST", "CALENDAR_NEW_EVENT", "CALENDAR_UPDATE_GUILD_EVENTS",
            "CALENDAR_UPDATE_ERROR", "CALENDAR_UPDATE_ERROR_WITH_COUNT", "CALENDAR_ACTION_PENDING",
            "ADDON_ACTION_BLOCKED", "ADDON_ACTION_FORBIDDEN" }) do
        pcall(frame.RegisterEvent, frame, event)
    end
    frame:SetScript("OnEvent", function(_, event, a, b)
        if event == "ADDON_ACTION_BLOCKED" or event == "ADDON_ACTION_FORBIDDEN" then
            -- The game says so during the call it blocked: that call alone is the one refused.
            if a == ADDON and current then
                current.blocked = true
            end
            return
        end
        if event == "CALENDAR_UPDATE_ERROR" or event == "CALENDAR_UPDATE_ERROR_WITH_COUNT" then
            -- The game's own words, such as "You have reached your limit of %d events created."
            local text = type(Plain(a)) == "string" and (_G[a] or a) or "The calendar refused it."
            if type(Plain(b)) == "number" then
                local ok, formatted = pcall(string.format, text, b)
                text = ok and formatted or text
            end
            if current then
                -- Said during the call that makes an event (the game checks a new event as it is added):
                -- that one is refused, and is not counted as sent.
                current.refused = text
                return
            end
            -- The last one sent, if that was a moment ago, is offered again; nothing else is touched, so a
            -- night sent just before it and accepted is still known as the addon's when it shows. An error
            -- long after a send is about something else, such as the player's own change in the calendar's
            -- window.
            local sent, last = Sent(), nil
            for key, item in pairs(sent) do
                if time() - item.at <= ERROR_WITHIN and (not last or item.at > sent[last].at
                        or (item.at == sent[last].at and key > last)) then
                    last = key
                end
            end
            local any = last ~= nil
            if last then
                sent[last] = nil
            end
            if any then
                Calendar.error = text
            end
            ns.Changed()
            return
        end
        if event == "CALENDAR_UPDATE_EVENT_LIST" then
            -- Only this says the months' events are here: before it, an empty calendar means nothing.
            Calendar.scanned = true
        end
        if Calendar.scanned then
            Calendar.Scan()
            Settle()
            ns.Changed()
        end
    end)
    -- Asks the game for the calendar's data, now and every ten minutes: another officer may add a night.
    Try(C_Calendar.OpenCalendar)
    C_Timer.NewTicker(600, function()
        Try(C_Calendar.OpenCalendar)
    end)
end
