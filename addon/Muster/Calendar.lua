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
local ADDON, ns = ...

local Calendar = {}
ns.Calendar = Calendar
local Plan = ns.Plan

local MONTHS = 2          -- months read, this one first: muster sends three weeks
local LAND_TIMEOUT = 15   -- seconds a new event may take to show
local OPEN_TIMEOUT = 8    -- seconds an event may take to open
local STEP = 0.25

Calendar.scanned = false  -- the calendar's data came
Calendar.error = nil      -- what last went wrong, in words
local events = {}         -- what Scan read
local sending = {}        -- [key] = { at = GetTime(), night, kind }
local removing = false    -- a removal is under way: the calendar has one open event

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

local function Me()
    local name, realm = UnitName("player"), GetRealmName()
    return (name or "?") .. "-" .. (realm or "?")
end

-- The nights this character put in the calendar: [key] = { poll, title, y, m, d, hour, minute }.
function Calendar.Made()
    MusterDB.made = MusterDB.made or {}
    local me = Me()
    MusterDB.made[me] = MusterDB.made[me] or {}
    return MusterDB.made[me]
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
                    events[#events + 1] = {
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
    local made, flags = Calendar.Made(), {}
    for key in pairs(sending) do
        flags[key] = true
    end
    local work = Plan.Work(MusterDB.text, events, made, flags, Calendar.Now())
    for key, night in pairs(work.landed) do
        made[key] = { poll = MusterDB.text.poll, title = night.title, y = night.y, m = night.m, d = night.d,
            hour = night.hour, minute = night.minute }
        sending[key] = nil
        work.landed[key] = nil
    end
    for _, key in ipairs(work.forget) do
        made[key] = nil
    end
    return work
end

-- Which kind of event is made: "announcement" when the game has them and they have not failed here.
function Calendar.Kind()
    if MusterDB.kind == "signup" or type(C_Calendar.CreateGuildAnnouncementEvent) ~= "function" then
        return "signup"
    end
    return "announcement"
end

-- Makes the night's event. Call it first thing in a click: the game refuses it anywhere else.
-- Whether it was sent; it counts once the calendar shows it (Calendar.Work).
function Calendar.Create(night)
    local kind = Calendar.Kind()
    -- Recorded before the call: the game says it blocked a call while the call is still being made.
    Calendar.error = nil
    local sent = { at = GetTime(), night = night, kind = kind }
    sending[night.key] = sent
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
    if not ok then
        Calendar.Failed(night.key, kind, "The game refused it: " .. tostring(err))
        return false
    elseif sending[night.key] ~= sent then
        return false
    end
    C_Timer.After(LAND_TIMEOUT, function()
        if sending[night.key] == sent then
            Calendar.Failed(night.key, kind, "The calendar did not show it. Click again.")
        end
    end)
    return true
end

-- A night's event was not made. An announcement that fails is tried as a locked sign-up event next.
function Calendar.Failed(key, kind, why)
    sending[key] = nil
    if kind == "announcement" then
        MusterDB.kind = "signup"
        why = why .. " Trying a locked sign-up event instead: click again."
    end
    Calendar.error = why
    ns.Changed()
end

-- Takes one of this character's events out: opened first, then removed as its own menu does.
local function Remove(item, done)
    local entry = item.entry
    local waited = 0
    local function Finish(ok)
        if Plain(Try(C_Calendar.IsEventOpen)) == true then
            Try(C_Calendar.CloseEvent)
        end
        done(ok)
    end
    local function Look()
        local info = Plain(Try(C_Calendar.IsEventOpen)) == true and Try(C_Calendar.GetEventInfo)
        if type(info) == "table" and Plain(info.title) == entry.title
                and Plain(Try(C_Calendar.IsActionPending)) ~= true then
            if Plain(Try(C_Calendar.ContextMenuEventCanRemove, entry.offset, entry.day, entry.index)) == false then
                return Finish(false)
            end
            local ok = pcall(function()
                C_Calendar.ContextMenuSelectEvent(entry.offset, entry.day, entry.index)
                C_Calendar.ContextMenuEventRemove()
            end)
            return Finish(ok)
        end
        waited = waited + STEP
        if waited >= OPEN_TIMEOUT then
            return Finish(false)
        end
        C_Timer.After(STEP, Look)
    end
    if not pcall(C_Calendar.OpenEvent, entry.offset, entry.day, entry.index) then
        return done(false)
    end
    Look()
end

local triedRemove = {}  -- [key] = GetTime(): one that failed waits a while

-- Whether an event is being taken out: the calendar has one open event, so nothing is made meanwhile.
function Calendar.Removing()
    return removing
end

-- Takes out, one at a time, this character's events that muster no longer has as they are.
function Calendar.RemoveNext(work)
    if removing or WindowBusy() then
        return
    end
    for _, item in ipairs(work.remove) do
        local last = triedRemove[item.key]
        if not last or GetTime() - last > 120 then
            removing = true
            triedRemove[item.key] = GetTime()
            Remove(item, function(ok)
                removing = false
                if ok then
                    Calendar.Made()[item.key] = nil
                    triedRemove[item.key] = nil
                    print(("|cffe8b86dMuster|r: took %s on %d/%d out of the calendar (called off or changed in muster).")
                        :format(item.entry.title, item.entry.m, item.entry.d))
                else
                    Calendar.error = ("Couldn't take %s out of the calendar. Remove it there by hand.")
                        :format(item.entry.title)
                end
                Try(C_Calendar.OpenCalendar)
                ns.Changed()
            end)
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
            if a ~= ADDON then
                return
            end
            for key, sent in pairs(sending) do
                Calendar.Failed(key, sent.kind, "The game blocked it. Click again.")
            end
            return
        end
        if event == "CALENDAR_UPDATE_ERROR" or event == "CALENDAR_UPDATE_ERROR_WITH_COUNT" then
            -- The game's own words: "You have reached your limit of %d events created."
            local text = type(Plain(a)) == "string" and (_G[a] or a) or "The calendar refused it."
            if type(Plain(b)) == "number" then
                local ok, formatted = pcall(string.format, text, b)
                text = ok and formatted or text
            end
            local any = false
            for key in pairs(sending) do
                -- The game's limit is no reason to change the kind of event.
                sending[key], any = nil, true
            end
            if any then
                Calendar.error = text
            end
            ns.Changed()
            return
        end
        if event ~= "CALENDAR_ACTION_PENDING" then
            -- The calendar's data is here once it says anything about its events.
            Calendar.scanned = true
        end
        if Calendar.scanned then
            Calendar.Scan()
            ns.Changed()
        end
    end)
    -- Asks the game for the calendar's data, now and every ten minutes: another officer may add a night.
    Try(C_Calendar.OpenCalendar)
    C_Timer.NewTicker(600, function()
        Try(C_Calendar.OpenCalendar)
    end)
end
