-- Plan.lua: what to do in the game's calendar, from muster's nights and what the calendar already holds.
-- No game calls here, so it runs in the tests.
local _, ns = ...

local Plan = {}
ns.Plan = Plan

-- A moment as one number that sorts by time: year, month, day, hour, minute.
function Plan.Stamp(t)
    return (((t.y * 100 + t.m) * 100 + t.d) * 100 + t.hour) * 100 + t.minute
end

local function ById(calendar, id)
    if id == nil then
        return nil
    end
    for _, entry in ipairs(calendar) do
        if entry.id == id then
            return entry
        end
    end
end
Plan.ById = ById

-- An event at that minute under exactly that name, whoever made it.
local function Exact(calendar, night)
    for _, entry in ipairs(calendar) do
        if entry.title == night.title and Plan.Stamp(entry) == Plan.Stamp(night) then
            return entry
        end
    end
end

-- The event a night just sent became: this character's, at that minute, not one already counted and not
-- one that was there before the click (`before`, the ids then). The calendar may keep less of a title than
-- it was given, so its title may be the start of the night's. Only when exactly one fits: with two, one
-- may have been made by hand while the calendar was slow, and nothing tells them apart, so neither is taken
-- as the addon's and neither is ever taken out.
local function Landing(calendar, night, taken, before)
    local found
    for _, entry in ipairs(calendar) do
        if entry.mine and entry.id ~= nil and not taken[entry.id] and not before[entry.id]
                and Plan.Stamp(entry) == Plan.Stamp(night)
                and #entry.title > 0 and night.title:sub(1, #entry.title) == entry.title then
            if found then
                return nil
            end
            found = entry
        end
    end
    return found
end

-- Whether a pasted text is an older copy than the one already held for the same guild: taking it would
-- undo in the calendar what the newer one did.
function Plan.Stale(read, had)
    return had ~= nil and had.poll == read.poll and read.at < had.at
end

-- text: what Codec.Read gave (or nil, nothing pasted yet).
-- calendar: the guild's events there, { { id, title, y, m, d, hour, minute, mine = this character made it } }.
-- made: [key] = { poll, id, title, y, m, d, hour, minute }: the nights this character put there with the
--   addon, each with its calendar event's id. Nothing else is ever taken out.
-- sending: [key] = { [id] = true }: nights sent and not seen yet, each with the ids of this character's
--   events that were already at that minute when it was sent.
-- now: the server's time, { y, m, d, hour, minute }.
--
-- Returns:
--   create   nights to put in the calendar, soonest first: each needs a click of the player;
--   waiting  how many were just sent and have not shown yet, or wait for their old event to go first;
--   present  how many are already there, whoever made them;
--   landed   [key] = the calendar's entry for a sent night, now shown as this character's: to keep in made;
--   remove   { { key, id } }, this character's own that muster called off, moved, renamed or dropped;
--   forget   keys of made whose night is over.
function Plan.Work(text, calendar, made, sending, now)
    local work = { create = {}, waiting = 0, present = 0, landed = {}, remove = {}, forget = {} }
    if not text then
        return work
    end
    local today = Plan.Stamp(now)
    local wanted, taken = {}, {}
    for _, night in ipairs(text.nights) do
        wanted[night.key] = night
    end
    -- A night keeps one record, so a moved night's old event goes before its new one is made.
    local removing = {}
    for key, record in pairs(made) do
        local night = wanted[key]
        local entry = ById(calendar, record.id)
        if record.id ~= nil then
            taken[record.id] = true
        end
        local still = night and not night.off and night.title == record.title
            and Plan.Stamp(night) == Plan.Stamp(record)
        if Plan.Stamp(record) <= today then
            work.forget[#work.forget + 1] = key
        elseif entry and entry.mine and record.poll == text.poll and not still then
            -- Only for the guild the text is from: another guild's text says nothing about this one.
            work.remove[#work.remove + 1] = { key = key, id = record.id }
            removing[key] = true
        end
    end
    for _, night in ipairs(text.nights) do
        if not night.off and Plan.Stamp(night) > today then
            local key = night.key
            local landed = sending[key] and not removing[key] and not (made[key] and ById(calendar, made[key].id))
                and Landing(calendar, night, taken, sending[key])
            if removing[key] then
                work.waiting = work.waiting + 1
            elseif made[key] and ById(calendar, made[key].id) then
                work.present = work.present + 1
            elseif landed then
                work.landed[key] = landed
                taken[landed.id] = true
                work.present = work.present + 1
            elseif Exact(calendar, night) then
                work.present = work.present + 1
            elseif sending[key] then
                work.waiting = work.waiting + 1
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
