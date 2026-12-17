-- Professions.lua: what this character's professions hold, as a text to paste into muster's private recipe
-- checklist (the page /craft recipe edit opens). An addon can't reach the network, so the player copies it.
--
-- The text is one plain line, so it survives a one-line edit box, and is read by src/core/crafting/gamePaste.ts
-- (the same format, written down there too); addon/tests/professions.txt is the one copy both tests read:
--
--   musterp1:<Name>|<prof>:<skill>:<id>,<id>,...|<prof>:<skill>:...|end
--
-- <Name> is the character's first name as the game gives it. <prof> is muster's profession id (alchemy,
-- firstaid, ...), in alphabetical order. A profession with no recipes read has an empty list. The ids are the
-- recipes' spell ids, sorted, learned ones only. The closing "end" lets a paste that was cut short be refused.
--
-- The pure part (Text, Merge, Learn, Status) makes no game calls, so the tests run it, as Plan.lua is. The
-- game part reads the profession windows when the player opens them: the game hands an addon a profession's
-- recipes only while that window is open.
local _, ns = ...

local Professions = {}
ns.Professions = Professions

-- The game's skill line ids, as muster names them.
Professions.LINES = {
    [171] = "alchemy", [164] = "blacksmithing", [333] = "enchanting", [202] = "engineering",
    [182] = "herbalism", [165] = "leatherworking", [186] = "mining", [393] = "skinning",
    [197] = "tailoring", [185] = "cooking", [356] = "fishing", [129] = "firstaid",
}

-- Professions with no recipes muster logs: their window has nothing to read. (GATHERING in gamePaste.ts is the
-- same list, for the page's wording.)
local GATHERING = { herbalism = true, mining = true, skinning = true, fishing = true }

local function Sorted(held)
    local list = {}
    for prof, entry in pairs(held or {}) do
        if type(entry) == "table" and type(entry.skill) == "number" then
            list[#list + 1] = prof
        end
    end
    table.sort(list)
    return list
end

-- held: [prof] = { skill, recipes = { ids } or nil }. Returns nil when there is nothing to say.
function Professions.Text(name, held)
    local profs = Sorted(held)
    -- The format has no room for these in a name; the game's names have none.
    name = (name or ""):gsub("[|:,;%s%d%p]", "")
    if #profs == 0 or name == "" then
        return nil
    end
    local parts = { "musterp1:" .. name }
    for _, prof in ipairs(profs) do
        local entry = held[prof]
        local ids = {}
        for i, id in ipairs(entry.recipes or {}) do
            ids[i] = tostring(id)
        end
        parts[#parts + 1] = ("%s:%d:%s"):format(prof, entry.skill, table.concat(ids, ","))
    end
    parts[#parts + 1] = "end"
    return table.concat(parts, "|")
end

-- Takes in the skills the game lists now (found: [prof] = skill): a profession the character has dropped goes,
-- and the recipes already read stay with the profession they belong to.
function Professions.Merge(held, found, now)
    for prof in pairs(held) do
        if not found[prof] then
            held[prof] = nil
        end
    end
    for prof, skill in pairs(found) do
        local entry = held[prof] or {}
        entry.skill = skill
        entry.at = entry.at or now
        held[prof] = entry
    end
end

-- A profession window's recipes: ids of the learned ones, sorted.
function Professions.Learn(held, prof, skill, ids, now)
    local list, seen = {}, {}
    for _, id in ipairs(ids) do
        if not seen[id] then
            seen[id] = true
            list[#list + 1] = id
        end
    end
    table.sort(list)
    held[prof] = { skill = skill, recipes = list, at = now }
end

-- Which professions are read, and which still need their window opened once.
function Professions.Status(held)
    local read, needed = {}, {}
    for _, prof in ipairs(Sorted(held)) do
        if held[prof].recipes then
            read[#read + 1] = prof
        elseif not GATHERING[prof] then
            needed[#needed + 1] = prof
        end
    end
    return read, needed
end

-- The game part ------------------------------------------------------------------------------------------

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

-- This character's record: MusterDB.professions["<Name>-<Realm>"].
function Professions.Mine()
    if type(MusterDB) ~= "table" then
        return nil
    end
    local name, realm = Plain(Try(UnitName, "player")), Plain(Try(GetRealmName))
    if type(name) ~= "string" or type(realm) ~= "string" then
        -- The game is keeping them back (inside an instance): nothing is filed under a made-up name.
        return nil
    end
    local me = name .. "-" .. realm
    MusterDB.professions = MusterDB.professions or {}
    MusterDB.professions[me] = MusterDB.professions[me] or {}
    return MusterDB.professions[me]
end

-- The skill of every profession the character has, from the game's list, even ones never opened. Nothing
-- changes when the game doesn't answer, so a missing call never wipes what was read.
function Professions.Skills()
    local held = Professions.Mine()
    if not held or type(GetProfessions) ~= "function" or type(GetProfessionInfo) ~= "function" then
        return
    end
    local got = { pcall(GetProfessions) }
    if not got[1] then
        return
    end
    local found = {}
    -- Two primary, then archaeology (elsewhere), fishing, cooking and first aid, after pcall's own first
    -- value. The game leaves a slot empty (nil) between professions, so ipairs would stop at the first gap.
    for slot = 2, 7 do
        local index = Plain(got[slot])
        if type(index) == "number" then
            local ok2, name, _, skill, _, _, _, line = pcall(GetProfessionInfo, index)
            skill, line, name = ok2 and Plain(skill), ok2 and Plain(line), ok2 and Plain(name)
            local prof = type(line) == "number" and Professions.LINES[line]
            if prof and type(name) == "string" then
                -- The older profession windows name their profession and give no id.
                Professions.names[name] = prof
            end
            if prof and type(skill) == "number" and skill > 0 then
                found[prof] = skill
            end
        end
    end
    -- The game lists nothing while it loads (at login, on a loading screen): that is not a character with no
    -- professions, and must not drop what was read.
    if next(found) == nil then
        return
    end
    Professions.Merge(held, found, time())
end

-- The game's own names for the professions, as GetProfessionInfo gave them: [name] = prof.
Professions.names = {}

-- The older profession windows (seen in WoW Forever 2026-12-16: C_TradeSkillUI answers with nothing there).
-- One lists a profession's recipes, the other ("craft") enchanting's. They list only what the character
-- knows, under headings, and give each recipe as a link that holds its spell id. A heading the player has
-- folded hides its recipes from this, as does a filter or a search.
local function OldList(count, info, typeAt, link, line)
    local n, name = Plain(Try(count)), Plain(Try(line))
    local prof = type(name) == "string" and Professions.names[name]
    if type(n) ~= "number" or n < 1 or not prof or type(link) ~= "function" then
        return nil
    end
    local ids = {}
    for i = 1, n do
        local got = { pcall(info, i) }
        if got[1] and Plain(got[typeAt + 1]) ~= "header" then
            local text = Plain(Try(link, i))
            local id = type(text) == "string" and (text:match("enchant:(%d+)") or text:match("spell:(%d+)"))
            if id then
                ids[#ids + 1] = tonumber(id)
            end
        end
    end
    return prof, ids
end

function Professions.ReadOld()
    local held = Professions.Mine()
    if not held then
        return
    end
    Professions.Skills()
    if Try(IsTradeSkillLinked) == true then
        return
    end
    for _, list in ipairs({
        { GetNumTradeSkills, GetTradeSkillInfo, 2, GetTradeSkillRecipeLink, GetTradeSkillLine },
        { GetNumCrafts, GetCraftInfo, 3, GetCraftRecipeLink or GetCraftItemLink, GetCraftDisplaySkillLine or GetCraftSkillLine },
    }) do
        if type(list[1]) == "function" and type(list[2]) == "function" then
            local prof, ids = OldList(list[1], list[2], list[3], list[4], list[5])
            local skill = prof and held[prof] and held[prof].skill
            -- An empty list is a window still loading or wholly folded, not a profession with no recipes.
            if prof and type(skill) == "number" and #ids > 0 then
                -- Folded headings hide recipes: what was read before and is not listed now is kept.
                for _, id in ipairs(held[prof].recipes or {}) do
                    ids[#ids + 1] = id
                end
                Professions.Learn(held, prof, skill, ids, time())
                if ns.RecipesChanged then
                    ns.RecipesChanged()
                end
            end
        end
    end
end

-- The open profession window, if it is the player's own.
function Professions.Read()
    local api = C_TradeSkillUI
    if type(api) ~= "table" then
        return
    end
    -- Someone else's recipes (a linked list, a guild member's) are not this character's.
    if Try(api.IsTradeSkillLinked) == true or Try(api.IsTradeSkillGuild) == true then
        return
    end
    local held = Professions.Mine()
    local info = Try(api.GetBaseProfessionInfo)
    -- The open list may be a part of the profession with an id of its own (the game splits professions by
    -- era); its parent is then the profession itself.
    local prof = type(info) == "table"
        and (Professions.LINES[Plain(info.professionID)] or Professions.LINES[Plain(info.parentProfessionID)])
    local all = Try(api.GetAllRecipeIDs)
    if not held or not prof or type(all) ~= "table" or #all == 0 then
        return
    end
    Professions.Skills()
    local skill = held[prof] and held[prof].skill or Plain(info.skillLevel)
    if type(skill) ~= "number" or skill < 1 then
        return
    end
    local learned = {}
    for _, id in ipairs(all) do
        id = Plain(id)
        if type(id) == "number" then
            local recipe = Try(api.GetRecipeInfo, id)
            if type(recipe) == "table" and Plain(recipe.learned) == true then
                learned[#learned + 1] = id
            end
        end
    end
    Professions.Learn(held, prof, skill, learned, time())
    if ns.RecipesChanged then
        ns.RecipesChanged()
    end
end

-- What the game says about the open profession window, in words, for when nothing is read from it.
function Professions.Describe()
    local api = C_TradeSkillUI
    if type(api) ~= "table" then
        return "the game has no C_TradeSkillUI"
    end
    local info = Try(api.GetBaseProfessionInfo)
    local all = Try(api.GetAllRecipeIDs)
    local learned, spells = 0, 0
    for _, id in ipairs(type(all) == "table" and all or {}) do
        local recipe = Try(api.GetRecipeInfo, id)
        if type(recipe) == "table" and Plain(recipe.learned) == true then
            learned = learned + 1
        end
        if Try(IsPlayerSpell, id) == true then
            spells = spells + 1
        end
    end
    local old = {}
    for _, name in ipairs({ "GetNumTradeSkills", "GetTradeSkillLine", "GetTradeSkillRecipeLink", "GetNumCrafts",
            "GetCraftDisplaySkillLine", "GetCraftSkillLine", "GetCraftRecipeLink", "GetCraftItemLink" }) do
        local fn = _G[name]
        if type(fn) == "function" then
            local ok, value = pcall(fn, 1)
            value = ok and Plain(value)
            old[#old + 1] = name .. "=" .. (type(value) == "string" and value:gsub("|", "!") or tostring(value))
        end
    end
    local shown = {}
    for _, name in ipairs({ "TradeSkillFrame", "CraftFrame", "ProfessionsFrame" }) do
        if _G[name] and _G[name].IsShown and _G[name]:IsShown() then
            shown[#shown + 1] = name
        end
    end
    -- Appended, not part of the format: a link may hold a "%".
    local rest = "; older calls: " .. (next(old) and table.concat(old, ", ") or "none") .. "; open: "
        .. (next(shown) and table.concat(shown, ", ") or "none")
    return ("profession %s (parent %s, %s), %s recipes listed, %d learned, %d known as spells, linked %s, guild %s")
        :format(tostring(type(info) == "table" and Plain(info.professionID)),
            tostring(type(info) == "table" and Plain(info.parentProfessionID)),
            tostring(type(info) == "table" and Plain(info.professionName)),
            type(all) == "table" and tostring(#all) or "no list of", learned, spells,
            tostring(Try(api.IsTradeSkillLinked)), tostring(Try(api.IsTradeSkillGuild))) .. rest
end

function Professions.Init()
    local frame = CreateFrame("Frame")
    for _, event in ipairs({ "TRADE_SKILL_SHOW", "TRADE_SKILL_LIST_UPDATE", "TRADE_SKILL_UPDATE", "CRAFT_SHOW",
            "CRAFT_UPDATE", "SKILL_LINES_CHANGED" }) do
        pcall(frame.RegisterEvent, frame, event)
    end
    frame:SetScript("OnEvent", function(_, event)
        if event == "SKILL_LINES_CHANGED" then
            Professions.Skills()
        else
            Professions.Read()
            Professions.ReadOld()
        end
    end)
    Professions.Skills()
end
