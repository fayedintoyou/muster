// The GraphQL texts for Warcraft Logs' client API (https://www.warcraftlogs.com/api/v2/client). Values reach
// the API only as variables; the one thing built as text is a filter expression, by the helpers below.
// Every query also asks for the hour's points (free inside another query).

const RATE = 'rateLimitData { limitPerHour pointsSpentThisHour pointsResetIn }';

/** The guild's latest reports. Variables: guild (Int). */
export const REPORT_LIST = `query Reports($guild: Int!) {
  reportData { reports(guildID: $guild, limit: 20) { data { code title startTime endTime zone { id name } } } }
  ${RATE}
}`;

/** A report's kills and wipes and its players. Variables: code (String). */
export const REPORT = `query Report($code: String!) {
  reportData { report(code: $code) {
    code title startTime endTime zone { id name }
    fights(killType: Encounters) { id name encounterID kill startTime endTime bossPercentage }
    masterData { actors(type: "Player") { id name subType server } }
  } }
  ${RATE}
}`;

/** Players with their specs for given fights (it errors without fightIDs). Variables: code, fights ([Int]). */
export const PLAYER_DETAILS = `query Players($code: String!, $fights: [Int]) {
  reportData { report(code: $code) { playerDetails(fightIDs: $fights) } }
  ${RATE}
}`;

const sheet = (output: 'DamageDone' | 'Healing') => `query Sheet($code: String!, $fights: [Int], $source: String, $target: String) {
  reportData { report(code: $code) {
    casts: table(fightIDs: $fights, dataType: Casts, viewBy: Ability, filterExpression: $source)
    output: table(fightIDs: $fights, dataType: ${output}, viewBy: Ability, filterExpression: $source)
    buffs: table(fightIDs: $fights, dataType: Buffs, filterExpression: $target)
  } }
  ${RATE}
}`;

/** One player's casts, damage by ability and buffs on one fight. Variables: code, fights, source and target
 *  (the filter expressions from sourceFilter and targetFilter). Three points. */
export const SHEET_DAMAGE = sheet('DamageDone');
/** The same for a healer, with the Healing table in place of DamageDone. */
export const SHEET_HEALING = sheet('Healing');

/** The first page of rankings for a boss, class, spec and metric. Variables: encounter (Int), class, spec
 *  (String), metric ("dps" or "hps"). One point for up to 100 players. */
export const RANKINGS = `query Rankings($encounter: Int!, $class: String!, $spec: String!, $metric: CharacterRankingMetricType) {
  worldData { encounter(id: $encounter) { name characterRankings(className: $class, specName: $spec, metric: $metric) } }
  ${RATE}
}`;

/** Quotes and escapes a name for a filter expression. Refuses control characters rather than guessing. */
function quoteName(name: string): string {
  if (name.length === 0 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) {
    throw new Error('name is empty or has a control character');
  }
  return `"${name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** `source.name = "<name>"`, for casts and damage or healing done by that player. */
export const sourceFilter = (name: string) => `source.name = ${quoteName(name)}`;
/** `target.name = "<name>"`, for buffs on that player. */
export const targetFilter = (name: string) => `target.name = ${quoteName(name)}`;

/** The rankings metric for a role: healing for healers, damage for everyone else. */
export const rankingMetric = (role: 'dps' | 'healer' | 'tank') => (role === 'healer' ? 'hps' : 'dps');
