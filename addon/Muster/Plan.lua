-- Plan.lua: what to do in the game's calendar, from muster's nights and what the calendar already holds.
-- No game calls here, so it runs in the tests.
local _, ns = ...

local Plan = {}
ns.Plan = Plan

-- A moment as one number that sorts by time: year, month, day, hour, minute.
function Plan.Stamp(t)
    return (((t.y * 100 + t.m) * 100 + t.d) * 100 + t.hour) * 100 + t.minute
end

-- Whether two are the same night under the same name. The calendar may keep less of a long title than it
-- was given, so one may be the start of the other.
function Plan.Same(a, b)
    if Plan.Stamp(a) ~= Plan.Stamp(b) then
        return false
    end
    local short, long = a.title, b.title
    if #short > #long then
        short, long = long, short
    end
    return #short > 0 and long:sub(1, #short) == short
end

local function Find(calendar, night, mineOnly)
    for _, entry in ipairs(calendar) do
        if (entry.mine or not mineOnly) and Plan.Same(entry, night) then
            return entry
        end
    end
end

-- text: what Codec.Read gave (or nil, nothing pasted yet).
-- calendar: the guild's events there, { { title, y, m, d, hour, minute, mine = this character made it } }.
-- made: [key] = { poll, title, y, m, d, hour, minute }, the nights this character put there with the addon.
-- sending: [key] = true, sent a moment ago and not shown by the calendar yet.
-- now: the server's time, { y, m, d, hour, minute }.
--
-- Returns:
--   create   nights to put in the calendar, soonest first: each needs a click of the player;
--   waiting  how many were sent and have not shown yet, or wait for their old event to go first;
--   present  how many are already there, whoever made them;
--   landed   [key] = night, sent ones the calendar now shows as this character's: to keep in made;
--   remove   { { key, entry } }, this character's own that muster called off, moved, renamed or dropped;
--   forget   keys of made whose night is over.
function Plan.Work(text, calendar, made, sending, now)
    local work = { create = {}, waiting = 0, present = 0, landed = {}, remove = {}, forget = {} }
    if not text then
        return work
    end
    local today = Plan.Stamp(now)
    local wanted = {}
    for _, night in ipairs(text.nights) do
        wanted[night.key] = night
    end
    -- A night keeps one record, so a moved night's old event goes before its new one is made.
    local removing = {}
    for key, record in pairs(made) do
        local night = wanted[key]
        local entry = Find(calendar, record, true)
        if Plan.Stamp(record) <= today then
            work.forget[#work.forget + 1] = key
        elseif entry and record.poll == text.poll and not (night and not night.off and Plan.Same(night, record)) then
            -- Only for the guild the text is from: another guild's text says nothing about this one.
            work.remove[#work.remove + 1] = { key = key, entry = entry }
            removing[key] = true
        end
    end
    for _, night in ipairs(text.nights) do
        if not night.off and Plan.Stamp(night) > today then
            if removing[night.key] then
                work.waiting = work.waiting + 1
            elseif sending[night.key] then
                if Find(calendar, night, true) then
                    work.landed[night.key] = night
                    work.present = work.present + 1
                else
                    work.waiting = work.waiting + 1
                end
            elseif Find(calendar, night, false) then
                work.present = work.present + 1
            else
                work.create[#work.create + 1] = night
            end
        end
    end
    table.sort(work.create, function(a, b)
        if Plan.Stamp(a) ~= Plan.Stamp(b) then
            return Plan.Stamp(a) < Plan.Stamp(b)
        end
        return a.key < b.key
    end)
    table.sort(work.forget)
    table.sort(work.remove, function(a, b)
        return a.key < b.key
    end)
    return work
end
