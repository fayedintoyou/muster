-- UI.lua: the window (/muster). Paste muster's text at the top; under it, the nights the calendar doesn't
-- have yet, each with a button, since the game makes an event only inside a click.
local ADDON, ns = ...

local Codec, Calendar = ns.Codec, ns.Calendar

local ROWS = 8
local GOLD = "|cffe8b86dMuster Roll|r: "

local window, rows, summary, problem, box, hint
local pasteProblem
local prompted = false

local function When(night)
    local day = date("%a %b %d", time({ year = night.y, month = night.m, day = night.d, hour = 12 }))
    if GetCVarBool and GetCVarBool("timeMgrUseMilitaryTime") then
        return ("%s, %02d:%02d"):format(day, night.hour, night.minute)
    end
    local hour = night.hour % 12
    return ("%s, %d:%02d%s"):format(day, hour == 0 and 12 or hour, night.minute, night.hour < 12 and "am" or "pm")
end

local Refresh
local watching, clicked = false, false

-- The game holds the Add buttons off while it takes in an event, and doesn't say when it is done (seen
-- 2026-12-16: they stayed off until the calendar's window was opened and shut). So what that does is done
-- here (Calendar.Ask), a moment after the click and then every second until the buttons can go on again.
local function WatchPending()
    -- Only after a click on Add: a rank that can't add events has nothing to wait for.
    if watching or not clicked or Calendar.CanCreate() then
        return
    end
    watching = true
    local tries = 0
    local function Look()
        tries = tries + 1
        if not Calendar.CanCreate() and window and window:IsShown() and tries < 30 then
            Calendar.Ask()
            return C_Timer.After(1, Look)
        end
        watching, clicked = false, false
        Refresh()
    end
    C_Timer.After(1.5, Look)
end

Refresh = function()
    if not window or not window:IsShown() then
        return
    end
    WatchPending()
    local work = Calendar.Work()
    local canCreate, busy = Calendar.CanCreate(), Calendar.Removing()
    for i, row in ipairs(rows) do
        local night = Calendar.scanned and work.create[i] or nil
        row.night = night
        row:SetShown(night ~= nil)
        if night then
            row.text:SetText(("%s  |cffffffff%s|r"):format(When(night), night.title))
            row.button:SetEnabled(canCreate and not busy)
        end
    end
    local lines = {}
    if not MusterDB.text then
        lines[1] = "At the top of muster's organizer tab, press \"copy raid nights\", then paste it above."
    elseif not Calendar.scanned then
        lines[1] = "Reading the calendar..."
    else
        if #work.create > ROWS then
            lines[#lines + 1] = ("%d more after these."):format(#work.create - ROWS)
        end
        if work.waiting > 0 then
            lines[#lines + 1] = ("%d on the way."):format(work.waiting)
        end
        if #work.create == 0 and work.waiting == 0 then
            lines[#lines + 1] = work.present > 0 and "Every night from muster is in the calendar."
                or "muster has no nights in the next three weeks."
        elseif work.present > 0 then
            lines[#lines + 1] = ("%d already in the calendar."):format(work.present)
        end
        if #work.create > 0 and not canCreate and not busy then
            lines[#lines + 1] = "Your guild rank can't add calendar events, or the calendar is busy."
        end
    end
    summary:SetText(table.concat(lines, " "))
    problem:SetText(pasteProblem or Calendar.error or "")
end

local function Build()
    window = CreateFrame("Frame", "MusterWindow", UIParent, "BasicFrameTemplateWithInset")
    window:SetSize(440, 150 + ROWS * 26)
    window:SetPoint("CENTER")
    window:SetFrameStrata("DIALOG")
    window:SetMovable(true)
    window:EnableMouse(true)
    window:RegisterForDrag("LeftButton")
    window:SetScript("OnDragStart", window.StartMoving)
    window:SetScript("OnDragStop", window.StopMovingOrSizing)
    window:Hide()
    tinsert(UISpecialFrames, "MusterWindow")
    local title = window.TitleText or window:CreateFontString(nil, "OVERLAY", "GameFontNormal")
    if not window.TitleText then
        title:SetPoint("TOP", 0, -6)
    end
    title:SetText("Muster Roll")

    box = CreateFrame("EditBox", nil, window, "InputBoxTemplate")
    box:SetSize(400, 22)
    box:SetPoint("TOPLEFT", 22, -36)
    box:SetAutoFocus(false)
    box:SetMaxLetters(0)
    hint = box:CreateFontString(nil, "OVERLAY", "GameFontDisable")
    hint:SetPoint("LEFT", 2, 0)
    hint:SetText("paste muster's text here (Ctrl+V)")
    box:SetScript("OnEscapePressed", box.ClearFocus)
    box:SetScript("OnTextChanged", function(self)
        local text = self:GetText()
        hint:SetShown(text == "")
        if text == "" then
            return
        end
        local read, why = Codec.Read(text)
        if read and ns.Plan.Stale(read, MusterDB.text) then
            read, why = nil, "That text is older than the one already pasted. Copy it again from muster."
        end
        pasteProblem = why
        if read then
            MusterDB.text = read
            Calendar.error = nil
            -- A paste can arrive in pieces: the box empties once it has stopped changing.
            C_Timer.After(0.5, function()
                if self:GetText() == text then
                    self:SetText("")
                    self:ClearFocus()
                end
            end)
        end
        ns.Changed()
    end)

    rows = {}
    for i = 1, ROWS do
        local row = CreateFrame("Frame", nil, window)
        row:SetSize(400, 24)
        row:SetPoint("TOPLEFT", 20, -44 - i * 26)
        row.text = row:CreateFontString(nil, "OVERLAY", "GameFontNormal")
        row.text:SetPoint("LEFT", 4, 0)
        row.text:SetPoint("RIGHT", -84, 0)
        row.text:SetJustifyH("LEFT")
        row.text:SetWordWrap(false)
        row.button = CreateFrame("Button", nil, row, "UIPanelButtonTemplate")
        row.button:SetSize(76, 22)
        row.button:SetPoint("RIGHT")
        row.button:SetText("Add")
        row.button:SetScript("OnClick", function()
            -- First thing in the click, or the game refuses it.
            if row.night then
                Calendar.Create(row.night)
                clicked = true
            end
            ns.Changed()
        end)
        rows[i] = row
    end

    summary = window:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
    summary:SetPoint("BOTTOMLEFT", 24, 34)
    summary:SetPoint("BOTTOMRIGHT", -24, 34)
    summary:SetJustifyH("LEFT")
    problem = window:CreateFontString(nil, "OVERLAY", "GameFontRedSmall")
    problem:SetPoint("BOTTOMLEFT", 24, 12)
    problem:SetPoint("BOTTOMRIGHT", -24, 12)
    problem:SetJustifyH("LEFT")
    window:SetScript("OnShow", Refresh)
end

local function Show()
    if not window then
        Build()
    end
    window:Show()
    Refresh()
end

-- Something changed: the calendar's data, a paste, an event sent or refused.
function ns.Changed()
    if not MusterDB then
        return
    end
    if Calendar.scanned and MusterDB.text then
        local work = Calendar.Work()
        Calendar.RemoveNext(work)
        -- Once a session, when nights wait for a click and this character can add them.
        if not prompted and #work.create > 0 and Calendar.CanCreate() then
            prompted = true
            print(GOLD .. ("%d raid night%s from muster %s not in the calendar yet."):format(#work.create,
                #work.create == 1 and "" or "s", #work.create == 1 and "is" or "are"))
            Show()
        end
    end
    Refresh()
end

-- The recipes window (/muster recipes): the text for muster's recipe checklist, selected so Ctrl+C takes it.
local recipeWindow, recipeBox, recipeNote
local recipeText = ""

local function Names(list)
    local names = {}
    for i, prof in ipairs(list) do
        names[i] = prof == "firstaid" and "First Aid" or prof:sub(1, 1):upper() .. prof:sub(2)
    end
    return table.concat(names, ", ")
end

local function FillRecipes()
    if not recipeWindow or not recipeWindow:IsShown() then
        return
    end
    local Professions = ns.Professions
    Professions.Skills()
    local held = Professions.Mine() or {}
    recipeText = Professions.Text(UnitName and UnitName("player"), held) or ""
    recipeBox:SetText(recipeText)
    recipeBox:SetCursorPosition(0)
    recipeBox:HighlightText()
    local read, needed = Professions.Status(held)
    local lines = {}
    if #read > 0 then
        lines[#lines + 1] = "Read: " .. Names(read) .. "."
    end
    if #needed > 0 then
        lines[#lines + 1] = "Open the window of " .. Names(needed) .. " once to read it."
    end
    if recipeText == "" then
        lines[#lines + 1] = "No professions found yet. Open a profession's window once."
    end
    recipeNote:SetText(table.concat(lines, " "))
end

local function BuildRecipes()
    recipeWindow = CreateFrame("Frame", "MusterRecipesWindow", UIParent, "BasicFrameTemplateWithInset")
    recipeWindow:SetSize(440, 150)
    recipeWindow:SetPoint("CENTER")
    recipeWindow:SetFrameStrata("DIALOG")
    recipeWindow:SetMovable(true)
    recipeWindow:EnableMouse(true)
    recipeWindow:RegisterForDrag("LeftButton")
    recipeWindow:SetScript("OnDragStart", recipeWindow.StartMoving)
    recipeWindow:SetScript("OnDragStop", recipeWindow.StopMovingOrSizing)
    recipeWindow:Hide()
    tinsert(UISpecialFrames, "MusterRecipesWindow")
    local title = recipeWindow.TitleText or recipeWindow:CreateFontString(nil, "OVERLAY", "GameFontNormal")
    if not recipeWindow.TitleText then
        title:SetPoint("TOP", 0, -6)
    end
    title:SetText("Muster Roll recipes")

    recipeBox = CreateFrame("EditBox", nil, recipeWindow, "InputBoxTemplate")
    recipeBox:SetSize(400, 22)
    recipeBox:SetPoint("TOPLEFT", 22, -36)
    recipeBox:SetAutoFocus(false)
    recipeBox:SetMaxLetters(0)
    recipeBox:SetScript("OnEscapePressed", recipeBox.ClearFocus)
    -- Not HighlightText itself as the handler: the game passes the handler more than the box, which
    -- HighlightText takes for a range and refuses.
    recipeBox:SetScript("OnEditFocusGained", function(self)
        self:HighlightText()
    end)
    -- Typing in it changes nothing: the text goes back and stays selected.
    recipeBox:SetScript("OnTextChanged", function(self, user)
        if user then
            self:SetText(recipeText)
            self:HighlightText()
        end
    end)

    local how = recipeWindow:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
    how:SetPoint("TOPLEFT", 24, -66)
    how:SetPoint("TOPRIGHT", -24, -66)
    how:SetJustifyH("LEFT")
    how:SetText("Press Ctrl+C, then paste it on the page from /craft recipe edit in Discord.")
    recipeNote = recipeWindow:CreateFontString(nil, "OVERLAY", "GameFontHighlightSmall")
    recipeNote:SetPoint("TOPLEFT", 24, -86)
    recipeNote:SetPoint("TOPRIGHT", -24, -86)
    recipeNote:SetJustifyH("LEFT")
    recipeWindow:SetScript("OnShow", function()
        FillRecipes()
        if recipeBox:GetText() ~= "" then
            recipeBox:SetFocus()
            recipeBox:HighlightText()
        end
    end)
end

local function ShowRecipes()
    if not recipeWindow then
        BuildRecipes()
    end
    if recipeWindow:IsShown() then
        recipeWindow:Hide()
    else
        recipeWindow:Show()
    end
end

-- A profession's window was read while this one is open: the text is new.
function ns.RecipesChanged()
    FillRecipes()
end

SLASH_MUSTER1 = "/muster"
SlashCmdList.MUSTER = function(message)
    if (message or ""):lower():match("^%s*recipes%s+check%s*$") then
        -- With a profession window open: what the game gives, to tell why its recipes were not read.
        ns.Professions.Read()
        ns.Professions.ReadOld()
        print(GOLD .. ns.Professions.Describe())
        return
    end
    if (message or ""):lower():match("^%s*recipes%s*$") then
        return ShowRecipes()
    end
    local kind = (message or ""):lower():match("^%s*kind%s*(%a*)")
    if kind == "signup" or kind == "announcement" then
        MusterDB.kind = kind == "announcement" and "announcement" or nil
    end
    if kind then
        print(GOLD .. (Calendar.Kind() == "announcement"
            and "nights go in as guild announcements, which take no sign-ups. \"/muster kind signup\" changes it."
            or "nights go in as locked guild events, which take no sign-ups. \"/muster kind announcement\" changes it."))
        return
    end
    if window and window:IsShown() then
        window:Hide()
    else
        Show()
    end
end

local loader = CreateFrame("Frame")
loader:RegisterEvent("PLAYER_LOGIN")
loader:SetScript("OnEvent", function()
    MusterDB = MusterDB or {}
    Calendar.Init()
    ns.Professions.Init()
end)
