-- The addon outside the game, with LuaJIT (Lua 5.1, like WoW). From the repository's root:
--   luajit addon/tests/run.lua
-- It reads addon/tests/fixture.txt, the text muster's own test produces (src/core/gameCalendar.test.ts),
-- and runs the addon's real files against a small stand-in for the game's calendar. The stand-in follows
-- what the Guild Raids & Events addon found of WoW Forever: an event is made only inside a click.

local ns = {}
local function Load(file)
    assert(loadfile("addon/Muster/" .. file))("Muster", ns)
end

local say = print
local failed = 0
local function check(name, got, want)
    if got ~= want then
        failed = failed + 1
        say(("FAIL %s: got %s, wanted %s"):format(name, tostring(got), tostring(want)))
    end
end

-- The game ------------------------------------------------------------------------------------------

local world = { events = {}, clock = 0, wall = 1000000, timers = {}, said = {}, inClick = false, nextId = 100 }
local handler, draft, open, selected

local function Fire(event, ...)
    handler(nil, event, ...)
end

-- The events of a day, in the order the calendar numbers them.
local function Day(offset, day)
    local month, year = 12 + offset, 2026
    if month > 12 then
        month, year = month - 12, year + 1
    end
    local list = {}
    for _, ev in ipairs(world.events) do
        if ev.y == year and ev.m == month and ev.d == day then
            list[#list + 1] = ev
        end
    end
    return list
end

local function Draft(kind)
    return function()
        draft = { kind = kind, mine = true }
    end
end

C_Calendar = {
    OpenCalendar = function() Fire("CALENDAR_UPDATE_EVENT_LIST") end,
    CanAddEvent = function() return true end,
    IsActionPending = function() return false end,
    GetMonthInfo = function(offset)
        return offset == 0 and { year = 2026, month = 12, numDays = 31 } or { year = 2027, month = 1, numDays = 31 }
    end,
    GetNumDayEvents = function(offset, day) return #Day(offset, day) end,
    GetDayEvent = function(offset, day, index)
        local ev = Day(offset, day)[index]
        if not ev then
            return nil
        end
        return { title = ev.title, calendarType = ev.kind, modStatus = ev.mine and "CREATOR" or "", eventID = ev.id,
            startTime = { year = ev.y, month = ev.m, monthDay = ev.d, hour = ev.hour, minute = ev.minute } }
    end,
    CreateGuildAnnouncementEvent = Draft("GUILD_ANNOUNCEMENT"),
    CreateGuildSignUpEvent = Draft("GUILD_EVENT"),
    EventSetTitle = function(title) draft.title = title end,
    EventSetType = function() end,
    EventSetDate = function(m, d, y) draft.m, draft.d, draft.y = m, d, y end,
    EventSetTime = function(hour, minute) draft.hour, draft.minute = hour, minute end,
    EventSetDescription = function(text) draft.description = text end,
    EventSetLocked = function() draft.locked = true end,
    AddEvent = function()
        if not world.inClick then
            return Fire("ADDON_ACTION_BLOCKED", "Muster", "AddEvent()")
        end
        if draft.kind == "GUILD_ANNOUNCEMENT" and world.noAnnouncements then
            -- As WoW Forever did: said while the event is added, not after.
            return Fire("CALENDAR_UPDATE_ERROR", "Enter a title.")
        end
        world.nextId = world.nextId + 1
        draft.id = world.nextId
        world.events[#world.events + 1] = draft
        if not world.slow then
            Fire("CALENDAR_UPDATE_EVENT_LIST")
        end
    end,
    OpenEvent = function(offset, day, index) open = Day(offset, day)[index] end,
    IsEventOpen = function() return open ~= nil end,
    GetEventInfo = function()
        return { title = open.title, description = open.description,
            time = { year = open.y, month = open.m, monthDay = open.d, hour = open.hour, minute = open.minute } }
    end,
    CloseEvent = function() open = nil end,
    ContextMenuEventCanRemove = function() return true end,
    ContextMenuSelectEvent = function(offset, day, index) selected = Day(offset, day)[index] end,
    ContextMenuEventRemove = function()
        for i, ev in ipairs(world.events) do
            if ev == selected then
                table.remove(world.events, i)
            end
        end
        Fire("CALENDAR_UPDATE_EVENT_LIST")
    end,
}
C_DateAndTime = { GetCurrentCalendarTime = function()
    return { year = 2026, month = 12, monthDay = 15, hour = 12, minute = 0 }
end }
C_Timer = {
    After = function(_, fn) world.timers[#world.timers + 1] = fn end,
    NewTicker = function() end,
}
Enum = { CalendarEventType = { Raid = 0 } }
function CreateFrame()
    return { RegisterEvent = function() end, SetScript = function(_, _, fn) handler = fn end }
end
function GetTime() return world.clock end
function time() return world.wall end
function UnitName() return "Faye" end
function GetRealmName() return "Blackwater" end
function print(text) world.said[#world.said + 1] = text end

local function Click(fn)
    world.inClick = true
    fn()
    world.inClick = false
end

-- Runs what was put off with C_Timer.After, and what that put off in turn.
local function RunTimers()
    while #world.timers > 0 do
        table.remove(world.timers, 1)()
    end
end

-- The tests -----------------------------------------------------------------------------------------

Load("Codec.lua")
Load("Plan.lua")
Load("Calendar.lua")
function ns.Changed() end
local Codec, Calendar = ns.Codec, ns.Calendar

local file = assert(io.open("addon/tests/fixture.txt"))
local fixture = file:read("*a")
file:close()

-- muster's text reads as muster wrote it.
local text = assert(Codec.Read(fixture))
check("poll", text.poll, "hub1")
check("nights", #text.nights, 5)
check("older copy", ns.Plan.Stale({ poll = "hub1", at = text.at - 60 }, text), true)
check("newer copy", ns.Plan.Stale({ poll = "hub1", at = text.at + 60 }, text), false)
check("first title", text.nights[1].title, "Barrow Deeps cffff0000Murky r a")
check("first description", text.nights[1].description, "Sign up in #murky on Discord. Bring flasks.")
check("first hour", text.nights[1].hour, 20)
check("called off", text.nights[2].off, true)

-- A paste cut short, at any length, is refused rather than read as fewer nights.
-- (The "=" that pad the end carry nothing: without them the text is still whole.)
local whole = fixture:gsub("%s+", ""):gsub("=+$", "")
for length = 0, #whole - 1 do
    if Codec.Read(whole:sub(1, length)) then
        check("cut at " .. length, "read", "refused")
        break
    end
end
check("not muster's", Codec.Read("hello"), nil)

MusterDB = { text = text }
Calendar.Init()
check("scanned", Calendar.scanned, true)

-- Another officer already added Sunday's raid: it isn't asked for again.
world.events[1] = { id = 7, kind = "GUILD_EVENT", title = "Hyjal Summit", y = 2026, m = 12, d = 20, hour = 18, minute = 30 }
Fire("CALENDAR_UPDATE_EVENT_LIST")
local work = Calendar.Work()
check("to create", #work.create, 2)
check("soonest", work.create[1].key, "barrow/2026-12-18")
check("then", work.create[2].key, "hyjal1/2027-01-03")
check("present", work.present, 1)

-- Outside a click the game refuses, and nothing counts as made.
Calendar.Create(work.create[2])
check("refused outside a click", #world.events, 1)
check("says so", Calendar.error ~= nil, true)
check("nothing recorded", next(Calendar.Made()), nil)
check("offered again", #Calendar.Work().create, 2)
MusterDB.kind = nil

-- This character made an event by hand at Friday's minute, its name the start of muster's: it must never
-- be taken for the one the addon makes, or it would be taken out when muster calls the night off.
world.events[2] = { id = 50, kind = "GUILD_EVENT", mine = true, title = "Barrow Deeps", y = 2026, m = 12, d = 18,
    hour = 20, minute = 0 }
Fire("CALENDAR_UPDATE_EVENT_LIST")

-- An announcement the game refuses as it is added counts as refused, not as on its way, and the next
-- click makes a locked guild event.
MusterDB.kind = "announcement"
world.noAnnouncements = true
Click(function() Calendar.Create(work.create[1]) end)
check("refused as it was added", Calendar.error:find("Enter a title.", 1, true) ~= nil, true)
check("not counted as sent", Calendar.Work().waiting, 0)

-- In a click it goes in as a locked guild event, in server time, and is remembered as ours.
Click(function() Calendar.Create(work.create[1]) end)
local made = world.events[3]
check("kind", made.kind, "GUILD_EVENT")
check("locked", made.locked, true)
check("when", ("%d/%d/%d %d:%02d"):format(made.m, made.d, made.y, made.hour, made.minute), "12/18/2026 20:00")
check("description", made.description, "Sign up in #murky on Discord. Bring flasks.")
work = Calendar.Work()
check("one left", #work.create, 1)
check("remembered by its own id", Calendar.Made()["barrow/2026-12-18"].id, made.id)

Click(function() Calendar.Create(work.create[1]) end)
check("all in", #Calendar.Work().create, 0)

-- muster calls Friday off. While our event is being opened, another officer adds one earlier that day,
-- which renumbers the day's events: nothing is taken out, since the one about to go is no longer ours.
text.nights[1].off = true
work = Calendar.Work()
check("to remove", #work.remove, 1)
Calendar.RemoveNext(work)
table.insert(world.events, 1, { id = 8, kind = "GUILD_EVENT", title = "Officer meeting", y = 2026, m = 12, d = 18,
    hour = 12, minute = 0 })
RunTimers()
check("nothing removed on a mismatch", #world.events, 5)
check("still recorded", Calendar.Made()["barrow/2026-12-18"] ~= nil, true)

-- A while later it is read afresh and goes, with no click; the other officers' stay.
world.clock = world.clock + 200
Fire("CALENDAR_UPDATE_EVENT_LIST")
Calendar.RemoveNext(Calendar.Work())
RunTimers()
check("removed", #world.events, 4)
check("theirs and the hand-made one stay", world.events[1].title .. ", " .. world.events[2].title .. ", "
    .. world.events[3].title, "Officer meeting, Hyjal Summit, Barrow Deeps")
check("forgotten", Calendar.Made()["barrow/2026-12-18"], nil)
check("said so", world.said[#world.said]:find("took Barrow Deeps", 1, true) ~= nil, true)

-- A text from another guild says nothing about this guild's nights.
MusterDB.text = { poll = "other", at = text.at + 120, nights = {} }
check("other guild removes nothing", #Calendar.Work().remove, 0)

-- The calendar is slow to show a night just sent, and meanwhile the player makes the same night by hand
-- in the game's own window. Nothing tells the two apart, so neither is taken as the addon's: taking the
-- wrong one would have the addon take out a hand-made event later.
local count
local function Night(key, day)
    return { key = key, title = "Late raid", description = "", y = 2026, m = 12, d = day, hour = 21, minute = 0,
        off = false }
end
MusterDB.text = { poll = "late", at = text.at + 240, nights = { Night("late/1", 20), Night("late/2", 21) } }
world.slow = true
Click(function() Calendar.Create(MusterDB.text.nights[1]) end)
world.events[#world.events + 1] = { id = 60, kind = "GUILD_EVENT", mine = true, title = "Late raid", y = 2026, m = 12,
    d = 20, hour = 21, minute = 0 }
Fire("CALENDAR_UPDATE_EVENT_LIST")
Calendar.Work()
check("two alike: neither is ours", Calendar.Made()["late/1"], nil)
MusterDB.text.nights[1].off = true
check("two alike: neither is taken out", #Calendar.Work().remove, 0)

-- The hand-made one shows alone first, so it passes for the addon's. It still isn't taken out: what the
-- addon wrote in its own event is checked on the open event before anything goes.
MusterDB.text = { poll = "first", at = text.at + 300, nights = { Night("first/1", 24) } }
MusterDB.text.nights[1].description = "Sign up in #signups on Discord. Bring flasks."
Click(function() Calendar.Create(MusterDB.text.nights[1]) end)
table.remove(world.events)
world.events[#world.events + 1] = { id = 70, kind = "GUILD_EVENT", mine = true, title = "Late raid", y = 2026, m = 12,
    d = 24, hour = 21, minute = 0, description = "Sign up in #signups on Discord." }
Fire("CALENDAR_UPDATE_EVENT_LIST")
Calendar.Work()
MusterDB.text.nights[1].off = true
count = #world.events
Calendar.RemoveNext(Calendar.Work())
RunTimers()
check("a hand-made event taken for ours stays", #world.events, count)
check("and is no longer counted", Calendar.Made()["first/1"], nil)

-- Two nights sent seconds apart, and the game refuses the second: the first is still waited for, and is
-- the addon's once it shows.
MusterDB.text = { poll = "pair", at = text.at + 360, nights = { Night("pair/1", 22), Night("pair/2", 23) } }
count = #world.events
Click(function() Calendar.Create(MusterDB.text.nights[1]) end)
world.wall = world.wall + 3
Click(function() Calendar.Create(MusterDB.text.nights[2]) end)
table.remove(world.events)
Fire("CALENDAR_UPDATE_ERROR", "CALENDAR_ERROR_EVENTS_EXCEEDED")
Fire("CALENDAR_UPDATE_EVENT_LIST")
check("the refused one is offered again", Calendar.Work().create[1].key, "pair/2")
check("the other is ours", (Calendar.Made()["pair/1"] or {}).id, world.events[count + 1].id)
world.slow = false

say(failed == 0 and "addon tests passed" or (failed .. " failed"))
os.exit(failed == 0 and 0 or 1)
