-- Codec.lua: reads the text an officer copies from muster's raids tab ("copy for the game"). The format is
-- written by src/core/gameCalendar.ts and both sides are checked against addon/tests/fixture.txt:
--
--   muster1:<base64 of the lines below>
--   muster <tab> 1 <tab> poll id <tab> how many nights follow <tab> when it was copied (Unix seconds)
--   key <tab> year <tab> month <tab> day <tab> hour <tab> minute <tab> 1 if called off <tab> title <tab> description
--   end
--
-- The last line is there so a paste that was cut short can't pass for a whole one.
-- Times are the game server's. No game calls here, so it runs in the tests.
local _, ns = ...

local Codec = {}
ns.Codec = Codec

local PREFIX = "muster1:"
local ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
local VALUE = {}
for i = 1, #ALPHABET do
    VALUE[ALPHABET:byte(i)] = i - 1
end

local function Decode64(text)
    text = text:gsub("=+$", "")
    local out, bits, count = {}, 0, 0
    for i = 1, #text do
        local value = VALUE[text:byte(i)]
        if not value then
            return nil
        end
        bits, count = bits * 64 + value, count + 6
        if count >= 8 then
            count = count - 8
            local byte = math.floor(bits / 2 ^ count)
            bits = bits - byte * 2 ^ count
            out[#out + 1] = string.char(byte)
        end
    end
    return table.concat(out)
end

local function Split(line)
    local fields = {}
    for field in (line .. "\t"):gmatch("([^\t]*)\t") do
        fields[#fields + 1] = field
    end
    return fields
end

local NOT_MUSTER = "That isn't a text from muster. Copy it again from the raids tab."
local CUT_SHORT = "Only part of the text arrived. Copy it again from muster."

-- The nights in a pasted text: { poll = id, at = when it was copied, nights = { { key, title, description, y, m, d, hour, minute,
-- off } } }, or nil and why not.
function Codec.Read(text)
    if type(text) ~= "string" then
        return nil, NOT_MUSTER
    end
    text = text:gsub("%s+", "")
    if text:sub(1, #PREFIX) ~= PREFIX then
        return nil, NOT_MUSTER
    end
    local plain = Decode64(text:sub(#PREFIX + 1))
    if not plain then
        return nil, CUT_SHORT
    end
    local lines = {}
    for line in (plain .. "\n"):gmatch("([^\n]*)\n") do
        lines[#lines + 1] = line
    end
    local head = Split(lines[1] or "")
    local count, at = tonumber(head[4]), tonumber(head[5])
    if head[1] ~= "muster" or head[2] ~= "1" or not head[3] or head[3] == "" or not count or not at then
        return nil, NOT_MUSTER
    end
    if #lines - 2 ~= count or lines[#lines] ~= "end" then
        return nil, CUT_SHORT
    end
    local nights = {}
    for i = 2, #lines - 1 do
        local f = Split(lines[i])
        local night = {
            key = f[1], y = tonumber(f[2]), m = tonumber(f[3]), d = tonumber(f[4]),
            hour = tonumber(f[5]), minute = tonumber(f[6]), off = f[7] == "1",
            -- "|" starts the game's colour and link codes: never shown as written.
            title = (f[8] or ""):gsub("|", ""), description = (f[9] or ""):gsub("|", ""),
        }
        if #f ~= 9 or night.key == "" or night.title == "" or not (night.y and night.m and night.d and night.hour
                and night.minute) then
            return nil, CUT_SHORT
        end
        nights[#nights + 1] = night
    end
    return { poll = head[3], at = at, nights = nights }
end
