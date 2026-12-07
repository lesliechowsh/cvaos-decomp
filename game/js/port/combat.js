/*
 * Combat numbers ported from the decompiled engine.
 *
 * Sources:
 *   src/player/player_core.c  Player_CalculateAttackPower, Player_ApplyContactDamage
 *   src/engine/enemy_common.c Hit_ResolveDamage, ResolveDamage
 *   src/engine/obj_palette.c  Enemy_DropRewards
 *
 * All functions take plain numbers and return plain numbers; nothing here
 * touches the DOM or the renderer.
 */

/*
 * Player_CalculateAttackPower(3): category 3 is a normal weapon hit and the
 * weapon table's multiplier is 16, so the power is the current ATK
 * (base STR + equipment attack bonus).  Hard mode scales it to 80%.
 *
 * The soul categories are kept too:
 *   5 - red soul: (STR * baseAttack / 10) + (INT >> 2) + baseAttack * 6
 *   6 - skill:    baseAttack + (baseAttack >> 3) * (INT >> 1)
 */
export function playerAttackPower(category, stats, info, hardMode = false) {
  const str = Math.trunc(stats.str || 0);
  const int = Math.trunc(stats.int || 0);
  let power;
  if (category === 3) {
    // sAttackPowerMultipliers[3] = 16, and the C divides the product by 16,
    // so a weapon hit uses currentATK unchanged.
    power = stats.attack || 0;
  } else if (category === 5) {
    const base = Math.trunc((info && info.baseAttack) || 0);
    power = Math.trunc((
      Math.trunc((str * base) / 10) + (int >> 2) + base * 4 + base * 2
    ) / 16);
  } else if (category === 6) {
    const base = Math.trunc((info && info.baseAttack) || 0);
    power = base + Math.trunc((base >> 3) * (int >> 1));
  } else {
    power = Math.trunc(((stats.attack || 0) * 16) / 16);
  }
  if (hardMode) power = Math.trunc((power * 8) / 10);
  return power;
}

/*
 * Player_ApplyContactDamage: raw = attack * 4, reduced by DEF * 2, then
 * halved, minimum 1.  Resistances halve it again when the attack attribute
 * matches the player's resistance mask.
 */
export function contactDamageToPlayer(attack, defense, { resistances = 0, attributes = 0 } = {}) {
  const raw = attack * 4;
  const reduced = raw - defense * 2;
  let damage = reduced >> 1;
  if (resistances !== 0 && (attributes & resistances) !== 0) damage = reduced >> 2;
  if (damage <= 0) damage = 1;
  return damage;
}

/*
 * ResolveDamage (src/engine/enemy_common.c:772): the element stage before
 * defense.  `attributes` is the weapon's attackAttributes (1 for the
 * starting Baselard).  A hit on the template's resist mask (t[13]) gives
 * +25% when the matched bit is 1, doubles the damage for any other matched
 * bit, and adds a quarter of the enemy's current HP when bit 0x80 matches.
 * Otherwise the template's flags_1C (exported as `weak`) halves the damage
 * when the attack covers that weakness mask.
 */
export function resolveEnemyDamage(damage, template, attributes, hp = 0) {
  const resist = (template && template.resist ? template.resist : 0) & 0xffff;
  const flags1C = (template && template.weak ? template.weak : 0) & 0xffff;
  const attrs = attributes & 0xffff;
  let weakness = resist & attrs;
  if (weakness !== 0) {
    if (weakness & 0x80) damage += (hp | 0) >> 2;
    weakness &= 0x3f;
    if (weakness !== 0) {
      if (weakness === 1) damage += damage >> 2;
      else damage <<= 1;
    }
    return damage;
  }
  const mask = attrs & 0x3f;
  if (mask !== 0) {
    const resisted = flags1C & mask;
    if ((resisted & 0xfffe) !== 0) {
      if ((mask & ~1) === (resisted & 0xfffe)) return damage - (damage >> 1);
    } else if (mask === resisted) {
      return damage - (damage >> 1);
    }
  }
  return damage;
}

/*
 * Hit_ResolveDamage: ResolveDamage's element stage, then the enemy defense
 * is subtracted twice and the result scaled by (256 - defense) / 256;
 * minimum 1.  options carries { template, attributes, hp, halve }; with no
 * options the defense stage alone runs, matching the older call sites.
 * `halve` marks the flags & 2 weapon branch, where a weapon carrying
 * attackAttributes bit 0x1000 does half damage before the element stage
 * (src/engine/enemy_common.c:778-786).  Red souls (flags & 8) do not halve.
 */
export function damageToEnemy(inputDamage, defense, options = {}) {
  let damage = Math.trunc(inputDamage);
  const template = options && options.template;
  const attributes = (options.attributes || 0) & 0xffff;
  if (options.halve && (attributes & 0x1000)) damage >>= 1;
  if (template) {
    damage = resolveEnemyDamage(damage, template, attributes, options.hp || 0);
  }
  const def = Math.max(0, Math.trunc(defense || 0));
  let result = ((damage - (def >> 1)) * (256 - def)) >> 8;
  if (result <= 0) result = 1;
  return result;
}

/*
 * Enemy_DropRewards soul roll.
 *
 *   chance = 3, or 6 when the soul is not owned yet (7 in hard mode)
 *   rate   = soulRate * 8
 *   luck   = (LCK >> 4) - 0x20
 *   range  = max(rate - luck, 16)
 *   roll   = (rng() >>> 2) % range
 *
 * The soul drops when roll < chance.
 */
export function rollSoulDrop(rng, info, { owned = false, luck = 9, hardMode = false } = {}) {
  if (!info || !info.soulRate || !info.soulIndex) return false;
  let chance = owned ? 3 : 6;
  if (hardMode) chance = 7;
  const rate = Math.trunc(info.soulRate) * 8;
  const luckTerm = (Math.trunc(luck) >> 4) - 0x20;
  const range = Math.max(rate - luckTerm, 0x10);
  const roll = (rng() >>> 2) % range;
  return roll < chance;
}

/*
 * Enemy_DropRewards item roll.  The slot (dropItem1 or dropItem0) is chosen
 * first with a 0x40/0x100 roll, then the item table's dropRate is scaled by
 * four and compared against a 4-in-range chance, again adjusted by LCK.
 */
export function rollItemDrop(rng, info, { luck = 9 } = {}) {
  if (!info) return null;
  const which = ((rng() >>> 1) & 0xff) < 0x40 ? 1 : 0;
  const item = which ? info.dropItemId1 : info.dropItemId0;
  const rate = which ? info.dropRate1 : info.dropRate0;
  if (!item) return null;
  const chance = 4;
  const luckTerm = (Math.trunc(luck) >> 4) - 0x10;
  const range = Math.max(Math.trunc(rate) * 4 - luckTerm, 0x10);
  const roll = (rng() >>> 3) % range;
  return roll < chance ? { itemId: item, which } : null;
}

/*
 * Enemy_DropRewards gold roll, reached only for enemies that carry at least
 * one item in sEnemyData: (rng << 19) >> 22 <= 7 selects sGoldDrops.
 * sGoldDrops amounts are moved into the exported data as goldDrops; the
 * fallback is the table from src/data/gold_drops.c.
 */
const GOLD_FALLBACK = [1, 10, 50, 100, 500, 1000, 2000];

// sGoldDrops[index]; used by Pickup_CreateGold callers that pass a table
// index directly (candles: prop_drops.c + effects.c:819-846).
export function goldDropAt(index, goldTable) {
  const entry = goldTable && goldTable[index];
  return entry || { amount: GOLD_FALLBACK[index] || 1, index };
}

export function rollGoldDrop(rng, goldTable, { special = false } = {}) {
  const r = (rng() << 19) >>> 22;
  const threshold = special ? 0x3f : 7;
  if (r > threshold) return null;
  const index = (special ? 3 : 0) + ((rng() >>> 1) & 3);
  return goldDropAt(index, goldTable);
}

/*
 * Enemy_DropRewards' last roll: (rng << 18) >> 22 <= 7 (<= 0x3F with the
 * item that boosts it) creates a mana pickup.  The next roll picks the large
 * pickup (15% of max MP) when bits 6-7 are clear, else the small one (3%),
 * matching Pickup_CreateMana(large, jump=1).
 */
export function rollManaDrop(rng, { special = false } = {}) {
  const r = (rng() << 18) >>> 22;
  if (r > (special ? 0x3f : 7)) return null;
  const large = (rng() & 0xc0) === 0;
  return { large, percent: large ? 15 : 3 };
}

/*
 * Player_GetExperienceForLevel: level * (level + 1) * (3 * level + 8),
 * evaluated in the same order as the original.
 */
export function experienceForLevel(level) {
  return level * (level + 1) * (level * 2 + 8 + level);
}
