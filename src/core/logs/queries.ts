// The GraphQL texts for Warcraft Logs' client API (https://www.warcraftlogs.com/api/v2/client). Values reach
// the API only as variables, and no name is ever sent: a player is asked for by actor id.
// Every query also asks for the hour's points (free inside another query).

import { FOREVER_RAID_ZONES } from './zones.ts';

const RATE = 'rateLimitData { limitPerHour pointsSpentThisHour pointsResetIn }';

/** The guild's latest reports, and its name (for the page's link preview). Variables: guild (Int). */
export const REPORT_LIST = `query Reports($guild: Int!) {
  guildData { guild(id: $guild) { name } }
  reportData { reports(guildID: $guild, limit: 20) { data { code title startTime endTime zone { id name } } } }
  ${RATE}
}`;

// Ask only for boss IDs, in one batch of codes returned by the guild list.
export function reportZones(count: number): string {
  const vars = Array.from({ length: count }, (_, i) => `$c${i}: String!`).join(', ');
  const reports = Array.from({ length: count }, (_, i) =>
    `r${i}: report(code: $c${i}) { fights(killType: Encounters) { encounterID } }`).join('\n');
  const zones = FOREVER_RAID_ZONES.map(id => `z${id}: zone(id: ${id}) { encounters { id } }`).join('\n');
  return `query ReportZones(${vars}) {
    worldData { ${zones} }
    reportData { ${reports} }
    ${RATE}
  }`;
}

/** A report's kills and wipes and its players. Variables: code (String). */
export const REPORT = `query Report($code: String!) {
  reportData { report(code: $code) {
    code title startTime endTime zone { id name }
    fights(killType: Encounters) { id name encounterID kill startTime endTime bossPercentage friendlyPlayers }
    masterData { actors(type: "Player") { id name subType server } }
  } }
  ${RATE}
}`;

/** Players with their specs for given fights (it errors without fightIDs). Variables: code, fights ([Int]). */
export const PLAYER_DETAILS = `query Players($code: String!, $fights: [Int]) {
  reportData { report(code: $code) { playerDetails(fightIDs: $fights) } }
  ${RATE}
}`;

const sheet = (output: 'DamageDone' | 'Healing') => String.raw`query Sheet($code: String!, $fights: [Int], $actor: Int!${output === 'DamageDone' ? ', $before: Float!, $pull: Float!' : ''}) {
  reportData { report(code: $code) {
    ${output === 'DamageDone' ? String.raw`
    pre: events(startTime: $before, endTime: $pull, filterExpression: "ability.name = \"Windfury Totem\" and type = \"cast\"", includeResources: true, limit: 100) { data nextPageTimestamp }
    wind: events(fightIDs: $fights, filterExpression: "ability.name = \"Windfury Totem\"", includeResources: true, limit: 1000) { data nextPageTimestamp }
    melee: events(fightIDs: $fights, dataType: DamageDone, abilityID: 1, includeResources: true, limit: 5000) { data nextPageTimestamp }` : `
    incoming: events(fightIDs: $fights, dataType: DamageTaken, includeResources: true, limit: 5000) { data nextPageTimestamp }
    restored: events(fightIDs: $fights, dataType: Healing, limit: 10000) { data nextPageTimestamp }
    taken: table(fightIDs: $fights, dataType: DamageTaken, viewBy: Ability)`}
    actions: events(fightIDs: $fights, dataType: Casts, sourceID: $actor, includeResources: true, limit: 1500) { data nextPageTimestamp }
    deaths: events(fightIDs: $fights, dataType: Deaths, limit: 100) { data nextPageTimestamp }
    totems: events(fightIDs: $fights, filterExpression: "type = \"cast\" and ability.id in (437009,1323420,36936,8835,10614,10613,8512)", includeResources: true, limit: 250) { data nextPageTimestamp }
    casts: table(fightIDs: $fights, dataType: Casts, sourceID: $actor)
    output: table(fightIDs: $fights, dataType: ${output}, sourceID: $actor)
    buffs: table(fightIDs: $fights, dataType: Buffs, sourceID: $actor)
  } }
  ${RATE}
}`;

/** One player's casts, damage by ability and buffs on one fight, by actor id (for Buffs, `sourceID` is the player
 *  wearing the buff, and it includes buffs already up at the pull, which a name filter would miss). Variables:
 *  code, fights, actor (Int). Includes six bounded event pages for the guild player. */
export const SHEET_DAMAGE = sheet('DamageDone');
/** The same for a healer, with the Healing table in place of DamageDone. */
export const SHEET_HEALING = sheet('Healing');

/** Several ranked players' sheets in one request: report i's code, the fight and the player's actor id are the
 *  variables c{i} (String), f{i} (Int) and a{i} (Int); `output` is the table their role asks for. The same three
 *  tables as `SHEET_DAMAGE`, three points each. The query text is built for n players, the values are variables. */
export function groupSheets(n: number, output: 'DamageDone' | 'Healing'): string {
  const vars = Array.from({ length: n }, (_, i) => `$c${i}: String!, $f${i}: Int!, $a${i}: Int!`).join(', ');
  const fields = Array.from(
    { length: n },
    (_, i) => `s${i}: report(code: $c${i}) {
      casts: table(fightIDs: [$f${i}], dataType: Casts, sourceID: $a${i})
      output: table(fightIDs: [$f${i}], dataType: ${output}, sourceID: $a${i})
      buffs: table(fightIDs: [$f${i}], dataType: Buffs, sourceID: $a${i})
    }`,
  ).join('\n    ');
  return `query GroupSheets(${vars}) {
  reportData {
    ${fields}
  }
  ${RATE}
}`;
}

/** The players of several reports, to find a ranked player's actor id in each. Variables c0, c1, ... (String).
 *  The query text is built for n reports, but the codes are variables. About a point per report. */
export function reportActors(n: number): string {
  const vars = Array.from({ length: n }, (_, i) => `$c${i}: String!`).join(', ');
  const fields = Array.from(
    { length: n },
    (_, i) => `r${i}: report(code: $c${i}) { masterData { actors(type: "Player") { id name subType server } } }`,
  ).join('\n    ');
  return `query Actors(${vars}) {
  reportData {
    ${fields}
  }
  ${RATE}
}`;
}

/** The first page of rankings for a boss, class, spec and metric. Variables: encounter (Int), class, spec
 *  (String), metric ("dps" or "hps"). One point for up to 100 players. */
export const RANKINGS = `query Rankings($encounter: Int!, $class: String!, $spec: String!, $metric: CharacterRankingMetricType) {
  worldData { encounter(id: $encounter) { name characterRankings(className: $class, specName: $spec, metric: $metric) } }
  ${RATE}
}`;

/** The rankings metric for a role: healing for healers, damage for everyone else. */
export const rankingMetric = (role: 'dps' | 'healer' | 'tank') => (role === 'healer' ? 'hps' : 'dps');

export const GEAR_RANKINGS = `query GearRankings($encounter:Int!, $class:String!, $spec:String!, $metric:CharacterRankingMetricType, $page:Int!) {
  worldData { encounter(id:$encounter) { characterRankings(className:$class,specName:$spec,metric:$metric,page:$page,includeCombatantInfo:true) } }
  ${RATE}
}`;
export const GEAR_SUMMARY = `query GearSummary($code:String!, $fight:Int!) {
  reportData { report(code:$code) { table(fightIDs:[$fight],dataType:Summary) } }
  ${RATE}
}`;

export const BOSS_CASTS = `query BossCasts($code:String!, $fight:Int!){
 reportData {report(code:$code){
 masterData{actors(type:"NPC"){id name}}
 events(fightIDs:[$fight],hostilityType:Enemies,dataType:Casts,includeResources:true,limit:1000){data nextPageTimestamp}
 }}
 ${RATE}
}`;

// One full-fight pair plus a pair per supported phase. The API uses report-relative milliseconds.
export function targetTables(count: number) {
  const indices = Array.from({ length: count }, (_, i) => i);
  const variables = indices.map((i) => `$start${i}:Float!, $end${i}:Float!`).join(', ');
  const fields = indices
    .map((i) => {
      const args = `fightIDs:[$fight],startTime:$start${i},endTime:$end${i},dataType:DamageDone,viewBy:Target`;
      return `player${i}:table(${args},sourceID:$actor) raid${i}:table(${args})`;
    })
    .join('\n');
  return `query Targets($code:String!, $fight:Int!, $actor:Int!, ${variables}) {reportData{report(code:$code){${fields}}} ${RATE}}`;
}

// ---------- press order (slice 1) ----------

/** Several ranked players' cast events on one fight each, for the lanes chart: report i's code, the fight and the
 *  player's actor id are the variables c{i} (String), f{i} (Int) and a{i} (Int). The fight's own start and end come
 *  with them, so the cast times are from its pull. About a point or two a player. The text is built for n players,
 *  the values are variables. */
export function pressEvents(n: number): string {
  const vars = Array.from({ length: n }, (_, i) => `$c${i}: String!, $f${i}: Int!, $a${i}: Int!`).join(', ');
  const fields = Array.from(
    { length: n },
    (_, i) => `p${i}: report(code: $c${i}) {
      fights(fightIDs: [$f${i}]) { startTime endTime }
      events(fightIDs: [$f${i}], dataType: Casts, sourceID: $a${i}, limit: 1500) { data nextPageTimestamp }
    }`,
  ).join('\n    ');
  return `query PressEvents(${vars}) {
  reportData {
    ${fields}
  }
  ${RATE}
}`;
}
// ---------- the raid's view (docs/logs-deeper.md): one request a step, a few points each ----------

/** Step 1: what damaged the raid, by ability, and (for our own fight) who died. A reference kill is asked without the deaths
 *  it would throw away. Variables: code (String), fights ([Int]). */
export const raidTaken = (deaths: boolean) => `query ${deaths ? 'RaidTaken' : 'RaidRefTaken'}($code:String!, $fights:[Int]) {
  reportData { report(code:$code) {
    taken: table(fightIDs:$fights, dataType:DamageTaken, viewBy:Ability)${deaths ? '\n    deaths: table(fightIDs:$fights, dataType:Deaths)' : ''}
  } }
  ${RATE}
}`;

/** Step 2: dispels, interrupts and the debuffs on the enemies, and (for our own kill) Warcraft Logs' reading of the fight. */
export const raidHandled = (rankings: boolean) => `query ${rankings ? 'RaidHandled' : 'RaidRefHandled'}($code:String!, $fights:[Int]) {
  reportData { report(code:$code) {
    disp: table(fightIDs:$fights, dataType:Dispels)
    ints: table(fightIDs:$fights, dataType:Interrupts)
    debuffs: table(fightIDs:$fights, dataType:Debuffs, hostilityType:Enemies)${rankings ? '\n    rankings(fightIDs:$fights)' : ''}
  } }
  ${RATE}
}`;

/** Step 3: the boss's health, the enemies' cast events (one page of 1000), and the enemies' Casts table, which names each
 *  enemy and its abilities and tells the boss from its adds. */
export const RAID_BOSS = `query RaidBoss($code:String!, $fights:[Int]) {
  reportData { report(code:$code) {
    hp: graph(fightIDs:$fights, dataType:Resources, hostilityType:Enemies, abilityID:1000)
    casts: events(fightIDs:$fights, hostilityType:Enemies, dataType:Casts, limit:1000) { data nextPageTimestamp }
    enemies: table(fightIDs:$fights, dataType:Casts, hostilityType:Enemies)
  } }
  ${RATE}
}`;

/** Step 4: up to three players' Buffs tables by actor id (for Buffs, `sourceID` is the player wearing the buff). Variables:
 *  code, fights, a0, a1, ... (Int). The query text is built for n players; the ids are variables. */
export function raidBuffs(n: number): string {
  const vars = Array.from({ length: n }, (_, i) => `$a${i}:Int!`).join(', ');
  const fields = Array.from({ length: n }, (_, i) => `b${i}: table(fightIDs:$fights, dataType:Buffs, sourceID:$a${i})`).join('\n    ');
  return `query RaidBuffs($code:String!, $fights:[Int], ${vars}) {
  reportData { report(code:$code) {
    ${fields}
  } }
  ${RATE}
}`;
}

/** The 50 fastest kills of a boss, first page. Variables: encounter (Int). */
export const RAID_REF = `query RaidRef($encounter:Int!) {
  worldData { encounter(id:$encounter) { fightRankings(metric:speed) } }
  ${RATE}
}`;

// Keep each alarm small. Only the first page needs the encounter metadata.
export const replayQuery = (more: boolean) => String.raw`query Replay($code:String!, $fights:[Int], ${more ? '$from:Float!, $end:Float!,' : ''} $first:Boolean!, $well:Boolean!) {
  reportData { report(code:$code) {
    events(fightIDs:$fights, dataType:Casts, ${more ? 'startTime:$from, endTime:$end,' : ''} includeResources:true, limit:1500) { data nextPageTimestamp }
    incoming: events(fightIDs:$fights, dataType:DamageTaken, includeResources:true, limit:1500) @include(if:$first) { data nextPageTimestamp }
    deaths: events(fightIDs:$fights, dataType:Deaths, limit:250) @include(if:$first) { data nextPageTimestamp }
    revives: events(fightIDs:$fights, filterExpression:"type = \"resurrect\"", limit:250) @include(if:$first) { data nextPageTimestamp }
    hp: graph(fightIDs:$fights, dataType:Resources, hostilityType:Enemies, abilityID:1000) @include(if:$first)
    enemies: table(fightIDs:$fights, dataType:Casts, hostilityType:Enemies) @include(if:$first)
    casts: events(fightIDs:$fights, dataType:Casts, hostilityType:Enemies, includeResources:true, limit:1000) @include(if:$first) { data nextPageTimestamp }
    power: events(fightIDs:$fights, filterExpression:"ability.name = \"Power Overwhelming\"", limit:1500) @include(if:$well) { data nextPageTimestamp }
  } }
  ${RATE}
}`;
