export const STEP = 0.02;
export const MAX_FIELD_CATS = 20;
export const WALLET_MAX_LEVEL = 8;
export const MAX_UPGRADE_LEVEL = 10;
export const MAX_TEAM_SLOTS = 11;

const BOSS_MODES = new Set(["frenzy", "bellstorm", "regen", "commoner", "frost", "guards"]);
const ABILITY_TIMER_START = { gift: 3, heal: 3, heal_cleanse: 3, mark: 8, timewarp: 4 };
const PERIODIC_ABILITIES = new Set([
  "cleanse",
  "gift",
  "heal",
  "heal_cleanse",
  "mark",
  "pendulum",
  "summon",
  "thunder",
  "time_rewind",
  "timewarp",
  "turret",
]);
const PRECISE_PERIODIC_ABILITIES = new Set([
  "gift", "mark", "turret", "cleanse", "thunder", "pendulum", "time_rewind",
]);
const MULTI_TARGET_ABILITIES = new Set([
  "area",
  "rocket",
  "launch",
  "pierce",
  "freeze",
  "lightning",
  "slow",
  "knockback",
  "ranged",
]);

export function createRng(seed) {
  let state = Number(seed) | 0;
  return () => {
    let value = Math.imul((state = (state + 0x6d2b79f5) | 0) ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 0x100000000;
  };
}

function round(value) {
  return Math.round(value);
}

function requireArray(value, label) {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value;
}

function emptyCounts() {
  return Object.create(null);
}

function bump(object, key, amount = 1) {
  object[key] = (object[key] || 0) + amount;
}

function itemLevel(items, prefix) {
  for (const item of items) {
    if (!String(item).startsWith(prefix)) continue;
    const level = Number(String(item).slice(prefix.length));
    return Number.isFinite(level)
      ? Math.min(MAX_UPGRADE_LEVEL, Math.max(0, Math.trunc(level)))
      : 0;
  }
  return 0;
}

/** Exact gameplay loop derived from the current browser battle engine.
 * Rendering, particles and UI state are intentionally omitted.
 */
export class BattleEngine {
  constructor({ catalog, stage, team, seed = 1, items = [], teamSlots = null, onEvent = null }) {
    if (!catalog || !Array.isArray(catalog.cats) || !Array.isArray(catalog.mice)) {
      throw new Error("catalog.cats and catalog.mice are required");
    }
    if (!stage || !Array.isArray(stage.waves)) {
      throw new Error("stage.waves is required");
    }
    if (!Array.isArray(team) || team.length === 0) {
      throw new Error("team must contain at least one cat");
    }
    const catalogTeamSize = catalog.rules?.team_size ?? 10;
    const teamSize = teamSlots == null ? catalogTeamSize : Number(teamSlots);
    if (!Number.isInteger(teamSize) || teamSize < 1 || teamSize > MAX_TEAM_SLOTS) {
      throw new Error(`teamSlots must be an integer from 1 to ${MAX_TEAM_SLOTS}`);
    }
    if (teamSize > catalogTeamSize + 1) {
      throw new Error("teamSlots may exceed the catalog limit by at most one borrowed slot");
    }
    if (teamSize > catalogTeamSize && Number(stage.id) !== 9101) {
      throw new Error("the borrowed extra team slot is only supported for endless stage 9101");
    }
    if (team.length > teamSize) throw new Error(`team has more than ${teamSize} slots`);

    this.catalog = catalog;
    this.stage = stage;
    this.stageEvents = stage.events ?? [];
    this.stagePulses = this.stageEvents.filter(({ kind }) => kind === "wind" || kind === "lightning")
      .map((event) => ({
        ...event,
        startTick: Math.max(0, round((event.at ?? 0) / STEP)),
        intervalTicks: event.every > 0 ? Math.max(1, round(event.every / STEP)) : 0,
      }));
    this.timeStops = this.stageEvents.filter(({ kind }) => kind === "timestop");
    this.mudZones = this.stageEvents.filter(({ kind }) => kind === "mud");
    this.timeStopped = false;
    this.team = team;
    this.teamSlots = teamSize;
    this.random = createRng(seed);
    this.onEvent = onEvent;
    this.items = new Set(items);
    this.catById = new Map(catalog.cats.map((cat) => [cat.id, cat]));
    this.mouseById = new Map(catalog.mice.map((mouse) => [mouse.id, mouse]));

    const invalidIds = team.map((entry) => entry.id).filter((id) => !this.catById.has(id));
    if (invalidIds.length) throw new Error(`unknown cats in team: ${invalidIds.join(", ")}`);
    if (stage.boss_mode != null) {
      if (!BOSS_MODES.has(stage.boss_mode)) throw new Error(`unknown boss mode: ${stage.boss_mode}`);
      if (!this.mouseById.has(stage.boss) || !stage.waves.some((wave) => wave.mouse === stage.boss)) {
        throw new Error("a weekly boss stage must spawn its declared boss");
      }
      if (stage.boss_mode === "commoner" &&
        team.some(({ id }) => !["C", "B"].includes(this.catById.get(id).tier))) {
        throw new Error("the commoner boss mode only allows C and B cats");
      }
    }

    this.time = 0;
    this.tickCount = 0;
    this.timeLimitTicks = round((stage.time_limit ?? 0) / STEP);
    this.money = (catalog.rules.start_coins ?? 150) + (this.items.has("start_coins") ? 300 : 0);
    this.walletLevel = 1;
    const cannonLevel = itemLevel(items, "cannon_lv:");
    const towerLevel = itemLevel(items, "base_lv:");
    this.cannonTime = 30 - 0.5 * cannonLevel;
    this.cannonDamage = 150 + 20 * cannonLevel;
    this.cannonCharge = this.items.has("cannon_ready") ? this.cannonTime : 0;
    this.cashRate = this.items.has("fast_coins") ? 1.3 : 1;
    this.attackBoost = this.items.has("rally") ? 1.15 : 1;
    this.catBaseMax = round(
      (catalog.rules.cat_base_hp ?? 3000) *
        (this.items.has("strong_base") ? 1.5 : 1) *
        (1 + 0.15 * towerLevel),
    );
    this.catBaseHp = this.catBaseMax;
    this.mouseBaseMax = stage.base_hp;
    this.mouseBaseHp = this.mouseBaseMax;
    this.result = "playing";
    this.bossDamage = 0;
    this.bossStartTick = null;
    this.bossHealed = 0;
    this.bossGuards = [];
    this.units = [];
    this.spawns = [];
    this.triggers = [];
    this.nextUid = 1;
    this.slotCooldowns = team.map(() => 0);
    this.actions = [];
    this.defeated = new Set();
    this.wasShielded = true;
    this.guardSpawned = false;
    this.warmAuraTimer = 0;
    this.mirageCount = 0;
    this.caravanSent = false;
    this.treasureCount = 0;
    this.timeRewindPending = false;
    this.resonancePhase = 0;
    this.stats = { deployed: 0, beaten: 0, rageTriggers: 0, catsLost: 0 };
    this.telemetry = {
      damageByCat: emptyCounts(),
      killsByCat: emptyCounts(),
      healingByCat: emptyCounts(),
      deployedByCat: emptyCounts(),
      deathsByCat: emptyCounts(),
      maxOnField: emptyCounts(),
      firstDeployAt: emptyCounts(),
      firstDeathAt: emptyCounts(),
    };
    this.deaths = [];

    for (const wave of stage.waves) {
      const mouse = this.mouseById.get(wave.mouse);
      if (!mouse) continue;
      if ((wave.trigger ?? 0) > 0) {
        this.triggers.push({ wave, mouse, fired: false });
      } else {
        this.queueWave(wave, mouse, 0);
      }
    }
    this.spawns.sort((a, b) => a.at - b.at);
  }

  get bossScore() {
    const net = Math.max(0, this.bossDamage - this.bossHealed);
    const modeFactor = this.stage.boss_mode === "regen" ? 1.2 : 1;
    const guardFactor = 1 + 0.2 * this.bossGuards.filter((guard) => guard.hp <= 0).length;
    return round(net * modeFactor * guardFactor);
  }

  get maxMoney() {
    return 600 + 400 * (this.walletLevel - 1);
  }

  get cannonTargetCount() {
    return this.units.filter((unit) => unit.side === "mouse" && !unit.dead && unit.x > 455).length;
  }

  get walletCost() {
    return this.walletLevel >= WALLET_MAX_LEVEL ? 0 : 150 * this.walletLevel;
  }

  get catCount() {
    return this.units.reduce(
      (count, unit) => count + (unit.side === "cat" && unit.dead <= 0 ? 1 : 0),
      0,
    );
  }

  get shielded() {
    return this.time < (this.stage.shield_seconds ?? 0);
  }

  queueWave(wave, mouse, offset) {
    const repeat = wave.repeat ?? 0;
    const every = wave.every ?? 0;
    for (let index = 0; index <= repeat; index++) {
      const at = offset + wave.at + index * every;
      const scale = wave.scale > 0 ? wave.scale : 1;
      const traits = wave.traits ?? [];
      for (let member = 0; member < wave.count; member++) {
        this.spawns.push({ at: at + member * wave.gap, mouse, scale, traits });
      }
    }
  }

  catsOnField() {
    const counts = emptyCounts();
    for (const unit of this.units) {
      if (unit.side === "cat" && unit.dead <= 0) bump(counts, unit.id);
    }
    return counts;
  }

  canDeploy(slot) {
    const entry = this.team[slot];
    const cat = entry && this.catById.get(entry.id);
    return Boolean(
      cat &&
        this.result === "playing" &&
        this.catCount < MAX_FIELD_CATS &&
        this.slotCooldowns[slot] <= 0 &&
        this.money >= cat.cost,
    );
  }

  deploy(slot) {
    if (!this.canDeploy(slot)) return false;
    const { id, level } = this.team[slot];
    const cat = this.catById.get(id);
    this.money -= cat.cost;
    this.slotCooldowns[slot] = cat.cooldown * (this.stage.boss_mode === "frost" ? 0.7 : 1);
    const growth = 1 + (this.catalog.rules.level_growth ?? 0.1) * (level - 1);
    const unit = this.makeUnit("cat", cat, 895, {
      hp: round(cat.hp * growth),
      atk: round(cat.atk * growth * this.attackBoost),
    });
    this.units.push(unit);
    this.actions.push({ tick: this.tickCount, type: "deploy", slot, id, level });
    this.stats.deployed++;
    bump(this.telemetry.deployedByCat, id);
    const liveCount = this.catsOnField()[id] || 0;
    this.telemetry.maxOnField[id] = Math.max(this.telemetry.maxOnField[id] || 0, liveCount);
    if (!(id in this.telemetry.firstDeployAt)) this.telemetry.firstDeployAt[id] = this.time;
    this.emit("deploy", { id, tier: cat.tier, slot, time: this.time });
    return true;
  }

  upgradeWallet() {
    if (
      this.walletLevel >= WALLET_MAX_LEVEL ||
      this.money < this.walletCost ||
      this.result !== "playing"
    ) return false;
    this.money -= this.walletCost;
    this.walletLevel++;
    this.actions.push({ tick: this.tickCount, type: "wallet", level: this.walletLevel });
    this.emit("wallet", { level: this.walletLevel, time: this.time });
    return true;
  }

  fireCannon() {
    if (this.cannonCharge < this.cannonTime || this.result !== "playing") return false;
    this.cannonCharge = 0;
    this.actions.push({ tick: this.tickCount, type: "cannon" });
    this.emit("cannon", { time: this.time });
    for (const unit of this.units) {
      if (unit.side === "mouse" && !unit.dead && unit.x > 455) {
        this.damage(unit, this.cannonDamage, null, "cannon");
        this.shove(unit, 90, 18);
      }
    }
    return true;
  }

  makeUnit(side, data, x, stats, traits = []) {
    const isMouse = side === "mouse";
    const effectiveTraits = new Set(traits);
    const unit = {
      uid: this.nextUid++,
      side,
      id: data.id,
      name: data.name,
      tier: data.tier,
      kind: null,
      x,
      hp: stats.hp,
      maxHp: stats.hp,
      atk: stats.atk,
      range: this.stage.modifier === "fog" ? Math.min(data.range, 250) : data.range,
      speed: data.speed,
      interval: data.interval,
      ability: data.ability,
      abilityValue: data.ability_value,
      auraKind: side === "cat" ? data.aura_kind : undefined,
      auraRadius: side === "cat" ? data.aura_radius : undefined,
      summon: isMouse ? data.summon ?? "m7" : "",
      summonCount: isMouse ? data.summon_count ?? 3 : 0,
      revive: isMouse ? data.revive ?? 0 : 0,
      armor: data.armor ?? 0,
      dodge: data.dodge ?? 0,
      money: isMouse ? (data.money ?? 0) : 0,
      weight: isMouse ? (data.weight ?? 0) : 0,
      knockbacks: data.knockbacks,
      thresholdsLeft: data.knockbacks,
      cooldown: 0.2,
      windup: 0,
      knockback: 0,
      knockbackFrom: x,
      knockbackTo: x,
      frozen: 0,
      rage: effectiveTraits.has("rage") || (isMouse && this.stage.chapter >= 7 && data.tier === "A"),
      frostproof: effectiveTraits.has("frostproof"),
      leap: effectiveTraits.has("leap"),
      chargeTicks: effectiveTraits.has("charge") ? 200 : 0,
      chargeFirstHit: effectiveTraits.has("charge"),
      flying: effectiveTraits.has("flying"),
      grounded: 0,
      landed: false,
      bomber: effectiveTraits.has("bomber"),
      bombRetreat: 0,
      lightningrod: effectiveTraits.has("lightningrod"),
      warm: effectiveTraits.has("warm"),
      anchor: effectiveTraits.has("anchor"),
      armorbite: effectiveTraits.has("armorbite"),
      ink: effectiveTraits.has("ink"),
      deathfreeze: effectiveTraits.has("deathfreeze"),
      poison: effectiveTraits.has("poison"),
      poisonUntil: 0,
      rewind: effectiveTraits.has("rewind"),
      rewindNext: effectiveTraits.has("rewind") ? this.tickCount + 400 : 0,
      recentDamage: [],
      mazeX: x,
      mazeNext: this.stage.twist === "pendulum_maze" ? [0, 0, 0] : null,
      split: effectiveTraits.has("split"),
      splitDepth: 0,
      phantom: false,
      rageMeter: 0,
      rageImmune: 0,
      dash: 0,
      slowed: 0,
      slowFactor: 1,
      abilityTimer:
        ABILITY_TIMER_START[data.ability] ??
        (PERIODIC_ABILITIES.has(data.ability) ? data.ability_value : 0),
      expiresAt: 0,
      turret: null,
      attackCount: 0,
      burnUntil: 0,
      burnNextTick: 0,
      burnDamage: 0,
      timeHistory: null,
      dead: 0,
      spawnedAt: this.time,
      scale: stats.scale ?? 1,
    };
    return unit;
  }

  spawnMouse(mouse, x = null, scale = 1, traits = [], isWave = false) {
    const multiplier = this.stage.scale * scale;
    const startX = x ?? (mouse.ability === "tunnel" ? 95 + mouse.ability_value : 105);
    this.units.push(
      this.makeUnit(
        "mouse",
        mouse,
        startX,
        {
          hp: round(mouse.hp * multiplier),
          atk: round(mouse.atk * multiplier),
          scale: multiplier,
        },
        traits,
      ),
    );
    const spawned = this.units.at(-1);
    if (traits.includes("decoy")) {
      const offsets = this.stage.twist === "hide_and_seek" ? [-12, 0, 12] : [-12, 12];
      for (const offset of offsets) this.spawnForestUnit(spawned, offset, true);
    }
    if (isWave && this.stage.twist === "mirage" && mouse.tier !== "S") {
      this.mirageCount++;
      if (this.mirageCount % 2 === 0) {
        const last = this.units.at(-1);
        last.phantom = true;
        last.hp = 1;
        last.maxHp = 1;
        last.money = 0;
        last.revive = 0;
      }
    }
    if (mouse.tier === "A" || mouse.tier === "S") {
      this.emit("boss", { id: mouse.id, tier: mouse.tier, time: this.time });
    }
    return spawned;
  }

  tickBoss() {
    const mode = this.stage.boss_mode;
    if (!mode) return;
    const boss = this.units.find((unit) =>
      unit.side === "mouse" && unit.id === this.stage.boss && !unit.dead && unit.hp > 0);
    if (!boss) return;
    if (this.bossStartTick === null) {
      this.bossStartTick = this.tickCount;
      if (mode === "frenzy") {
        boss.atk = round(boss.atk * 1.5);
        boss.speed *= 1.5;
      }
      const guard = mode === "guards" && this.mouseById.get("m9");
      if (guard) {
        for (const offset of [30, 60]) {
          this.bossGuards.push(this.spawnMouse(guard, boss.x + offset));
        }
      }
      return;
    }
    const elapsed = this.tickCount - this.bossStartTick;
    if (elapsed % 600 === 0) {
      const mouse = this.mouseById.get("m7");
      if (mouse) {
        const count = mode === "bellstorm" ? 8 : 4;
        for (let i = 0; i < count; i++) this.spawnMouse(mouse, boss.x + 10 + 12 * i);
        this.emit("boss-bell", { count, time: this.time });
      }
    }
    if (elapsed % 1000 === 0) {
      const damage = 3 * this.effectiveAttack(boss);
      for (const cat of this.units) {
        if (cat.side !== "cat" || cat.dead || cat.hp <= 0 || Math.abs(cat.x - boss.x) > 450) continue;
        this.damage(cat, damage, null, "boss-ultimate", true);
        this.shove(cat, 80, 18);
      }
      this.emit("boss-ultimate", { id: boss.id, time: this.time });
    }
    if (mode === "regen" && elapsed % 750 === 0) {
      const healing = (boss.maxHp - boss.hp) * 0.03;
      boss.hp += healing;
      this.bossHealed += healing;
      this.emit("boss-heal", { amount: healing, time: this.time });
    }
  }

  spawnForestUnit(base, offset, phantom) {
    const hp = phantom ? 1 : Math.max(1, round(base.maxHp * 0.3));
    const atk = phantom ? 0 : round(base.atk * 0.3);
    const unit = this.makeUnit(
      "mouse",
      {
        id: base.id,
        name: base.name,
        tier: base.tier,
        hp,
        atk,
        range: base.range,
        speed: base.speed,
        interval: base.interval,
        ability: "none",
        ability_value: 0,
        money: 0,
        armor: phantom ? 0 : base.armor,
        dodge: phantom ? 0 : base.dodge,
        weight: phantom ? 0 : base.weight,
        knockbacks: phantom ? 0 : base.knockbacks,
      },
      Math.max(95, Math.min(905, base.x + offset)),
      { hp, atk },
    );
    unit.kind = phantom ? "decoy" : "split";
    unit.phantom = phantom;
    unit.splitDepth = phantom ? 0 : base.splitDepth + 1;
    unit.split = !phantom && unit.splitDepth < (this.stage.twist === "split_hell" ? 2 : 1);
    unit.rage = false;
    this.units.push(unit);
  }

  spawnTwistUnit(kind) {
    const caravan = kind === "caravan";
    const hp = caravan ? round(this.mouseBaseMax * 0.3) : round(800 * this.stage.scale);
    const unit = this.makeUnit(
      caravan ? "neutral" : "mouse",
      {
        id: kind,
        name: "",
        tier: "C",
        hp,
        atk: 0,
        range: 0,
        speed: caravan ? 20 : 45,
        interval: 0,
        ability: "none",
        ability_value: 0,
        money: caravan ? 0 : 300,
        armor: 0,
        dodge: 0,
        weight: 0,
        knockbacks: 0,
      },
      caravan ? 900 : 500,
      { hp, atk: 0 },
    );
    unit.kind = kind;
    unit.tier = "";
    this.units.push(unit);
  }

  eventActive(event, time = this.time) {
    if (event.kind === "eclipse" && time < (event.at ?? 0)) return false;
    const cycle = event.every ?? 0;
    let last = event.last ?? 0;
    if (last === 0 && (event.kind === "wind" || event.kind === "lightning")) last = 1;
    if (cycle === 0 && last === 0) return true;
    const elapsed = time - (event.at ?? 0);
    if (elapsed < 0) return false;
    const phase = cycle > 0 ? elapsed - Math.floor(elapsed / cycle) * cycle : elapsed;
    return phase < last;
  }

  attackRange(unit, range) {
    let result = this.stage.modifier === "fog" ? Math.min(range, 250) : range;
    for (const event of this.stageEvents) {
      const limitsRange = event.kind === "sandstorm" && this.eventActive(event) ||
        event.kind === "eclipse" && unit.side === "cat" && this.eventActive(event, this.tickCount * STEP);
      if (limitsRange && !this.isLit(unit)) result = Math.min(result, event.value || 200);
    }
    return result;
  }

  isLit(unit) {
    if (unit.side !== "cat") return false;
    return this.units.some(
      (other) =>
        other.side === "cat" &&
        !other.dead &&
        other.hp > 0 &&
        other.ability === "reveal" &&
        Math.abs(other.x - unit.x) <= other.abilityValue,
    );
  }

  canTarget(attacker, target) {
    if (target.kind === "caravan") {
      return attacker.side === "mouse" &&
        (!attacker.kind || attacker.kind === "split" || attacker.kind === "marshal_guard");
    }
    if (attacker.side === "neutral" || target.side === "neutral" || attacker.kind === "treasure") return false;
    if (attacker.side === target.side) return false;
    if (attacker.side === "cat" && target.side === "mouse") {
      if (
        target.flying &&
        target.grounded <= 0 &&
        attacker.range < 100 &&
        !["area", "rocket", "lightning"].includes(attacker.ability) &&
        !this.isLit(attacker)
      ) return false;
      if (target.ink && Math.abs(target.x - attacker.x) > 200 && !this.isLit(attacker)) return false;
    }
    return true;
  }

  hasWarmAura(unit) {
    return this.units.some(
      (other) =>
        other.side === "mouse" &&
        !other.dead &&
        other.warm &&
        Math.abs(other.x - unit.x) <= 160,
    );
  }

  tickWarmAura(delta) {
    this.warmAuraTimer += delta;
    if (this.warmAuraTimer < 4) return;
    this.warmAuraTimer = 0;
    for (const unit of this.units) {
      if (unit.side === "mouse" && !unit.dead && unit.frozen > 0 && this.hasWarmAura(unit)) {
        unit.frozen = 0;
      }
    }
  }

  effectiveDodge(unit) {
    if (
      unit.side === "mouse" &&
      unit.ability === "eclipse_king" &&
      this.stageEvents.some((event) => event.kind === "eclipse" && this.eventActive(event, this.tickCount * STEP))
    ) return Math.max(unit.dodge, 0.3);
    return unit.dodge;
  }

  catAura(unit, kind) {
    let value = 0;
    for (const other of this.units) {
      if (other.side === "cat" && !other.dead && other.hp > 0 && other.ability === "aura" &&
        other.auraKind === kind && other.auraRadius > 0 && Math.abs(other.x - unit.x) <= other.auraRadius) {
        value = Math.max(value, other.abilityValue);
      }
    }
    return value;
  }

  effectiveAttack(unit) {
    if (unit.side === "cat") {
      const gift = unit.giftAtkUntil > this.tickCount ? 0.25 : 0;
      return unit.atk * (1 + Math.max(this.catAura(unit, "rally"), gift));
    }
    let attack = unit.atk;
    if (
      unit.side === "mouse" &&
      unit.ability === "eclipse_king" &&
      this.stageEvents.some((event) => event.kind === "eclipse" && this.eventActive(event, this.tickCount * STEP))
    ) attack *= unit.abilityValue || 1.5;
    if (unit.side === "mouse" && this.stage.twist === "countdown" && this.tickCount >= 9000) attack *= 3;
    return attack;
  }

  deathFreeze(unit) {
    if (!unit.deathfreeze && !unit.armorbite) return;
    for (const other of this.units) {
      if (other.side === "cat" && !other.dead && Math.abs(other.x - unit.x) <= 120) {
        this.control(other, 1.5, true);
      }
    }
  }

  enemiesInFront(unit, range) {
    if (unit.side === "mouse" && unit.bomber) return [];
    const direction = unit.side === "cat" ? -1 : 1;
    const attackRange = this.attackRange(unit, range);
    return this.units
      .filter(
        (other) =>
          other !== unit &&
          !other.dead &&
          this.canTarget(unit, other) &&
          (other.kind === "caravan" || (other.x - unit.x) * direction >= -8) &&
          Math.abs(other.x - unit.x) <= attackRange,
      )
      .sort((a, b) => {
        const caravanOrder = Number(b.kind === "caravan") - Number(a.kind === "caravan");
        return caravanOrder || Math.abs(a.x - unit.x) - Math.abs(b.x - unit.x);
      });
  }

  baseDistance(unit) {
    return unit.side === "cat" ? unit.x - 95 : 905 - unit.x;
  }

  heldBehindTreasure(unit, targets, range) {
    return targets.some((target) => target.kind !== "treasure") || this.baseDistance(unit) <= range;
  }

  conjureKitten(unit) {
    unit.attackCount++;
    if (unit.attackCount % 3 !== 0) return;
    unit.kittens = (unit.kittens ?? []).filter((kitten) =>
      !kitten.dead && kitten.hp > 0 && this.tickCount < kitten.expiresAt);
    if (unit.kittens.length >= 2) return;
    const kitten = this.makeUnit("cat", {
      id: "kitten", tier: "C", range: 40, speed: 50, interval: 1.2,
      ability: "none", ability_value: 0, knockbacks: 0,
    }, unit.x, { hp: round(unit.maxHp * 0.2), atk: round(unit.atk * 0.4) });
    kitten.kind = "kitten";
    kitten.expiresAt = this.tickCount + 500;
    unit.kittens.push(kitten);
    this.units.push(kitten);
  }

  damage(target, rawDamage, source = null, cause = "attack", ignoreDodge = false) {
    if (!target || target.dead) return false;
    if (target.side === "mouse" && target.markUntil > this.tickCount) {
      rawDamage *= 1 + (target.markValue ?? 0);
    }
    if (!ignoreDodge && this.effectiveDodge(target) > 0 && this.random() < this.effectiveDodge(target)) {
      this.emit("miss", { id: target.id, time: this.time });
      return false;
    }
    if (target.side === "cat") rawDamage *= 1 - this.catAura(target, "guard");
    const armorBite = target.side === "cat" && target.armorbite ? Math.min(400, target.maxHp * 0.04) : 0;
    const amount = Math.max(1, round(rawDamage * (1 - target.armor))) + armorBite;
    if (target.side === "mouse" && target.id === this.stage.boss) {
      this.bossDamage += Math.min(amount, target.hp);
    }
    if (target.rewind) {
      while (target.recentDamage.length && target.recentDamage[0].tick <= this.tickCount - 250) {
        target.recentDamage.shift();
      }
      const recorded = Math.min(amount, Math.max(0, target.hp));
      const last = target.recentDamage.at(-1);
      if (last?.tick === this.tickCount) last.amount += recorded;
      else target.recentDamage.push({ tick: this.tickCount, amount: recorded });
    }
    const oldRatio = target.hp / target.maxHp;
    target.hp -= amount;
    if (target.revive > 0 && target.hp < target.maxHp * 0.5) {
      target.hp = Math.min(target.maxHp, target.hp + target.maxHp * target.revive);
      target.revive = 0;
      this.emit("revive", { id: target.id, time: this.time });
    }
    if (target.ability === "land" && !target.landed && target.hp < target.maxHp * 0.5) {
      target.grounded = target.abilityValue;
      target.landed = true;
    }
    if (source?.side === "cat") bump(this.telemetry.damageByCat, source.id, amount);
    if (
      source?.side === "mouse" &&
      source.poison &&
      target.side === "cat" &&
      target.hp > 0
    ) target.poisonUntil = this.tickCount + 250;
    this.emit("hit", { side: target.side, id: target.id, amount, cause, time: this.time });

    if (target.hp <= 0) {
      target.dead = 0.7;
      target.hp = 0;
      if (target.side === "mouse") {
        this.money = Math.min(this.maxMoney, this.money + target.money);
        if (!target.kind) this.defeated.add(target.id);
        this.stats.beaten++;
        if (source?.side === "cat") bump(this.telemetry.killsByCat, source.id);
        this.deathFreeze(target);
        if (target.flying && this.stage.twist === "balloon_war") {
          const mouse = this.mouseById.get("m1");
          if (mouse) this.spawnMouse(mouse, target.x);
        }
        if (target.split) {
          this.spawnForestUnit(target, -12, false);
          this.spawnForestUnit(target, 12, false);
        }
      } else if (target.side === "cat" && !target.kind) {
        this.stats.catsLost++;
        bump(this.telemetry.deathsByCat, target.id);
        if (!(target.id in this.telemetry.firstDeathAt)) {
          this.telemetry.firstDeathAt[target.id] = this.time;
        }
        this.deaths.push({ id: target.id, time: this.time, x: target.x });
      }
      this.emit("death", { side: target.side, id: target.id, time: this.time });
      return true;
    }

    const newRatio = target.hp / target.maxHp;
    if (target.knockbacks > 0 && target.thresholdsLeft > 0) {
      const threshold = 1 - (target.knockbacks - target.thresholdsLeft + 1) / (target.knockbacks + 1);
      if (oldRatio > threshold && newRatio <= threshold) {
        target.thresholdsLeft--;
        this.push(target, 55, 14);
      }
    }
    return true;
  }

  push(unit, distance, height) {
    if (!unit || unit.dead || unit.knockbacks === 0 || unit.anchor) return false;
    if (unit.side === "mouse" && unit.chargeTicks > 0) {
      unit.chargeTicks = 0;
      unit.chargeFirstHit = false;
    }
    const direction = unit.side === "cat" ? 1 : -1;
    unit.knockback = 0.55;
    unit.knockbackFrom = unit.x;
    unit.knockbackTo = Math.max(95, Math.min(905, unit.x + direction * distance));
    unit.windup = 0;
    return true;
  }

  shove(unit, distance, height) {
    if (unit.side === "mouse" && (unit.rageImmune > 0 || unit.anchor)) return false;
    let applied = unit.side === "mouse" ? distance * Math.max(0, 1 - unit.weight / 10) : distance;
    if (unit.side === "mouse" && this.stage.modifier === "gravity") applied *= 0.5;
    if (!(applied > 0)) return false;
    this.push(unit, applied, height);
    if (unit.side === "mouse") this.addRage(unit, 10);
    return true;
  }

  control(unit, duration, direct) {
    if (unit.side === "mouse") {
      if (unit.rageImmune > 0) return false;
      if (direct && this.stage.modifier === "heatwave") duration *= 0.5;
      if (direct) {
        for (const event of this.stageEvents) {
          if (event.kind === "heatwave" && this.eventActive(event)) {
            duration *= event.value ?? 0;
          }
        }
      }
      if (direct && unit.frostproof) duration *= 0.3;
      if (direct && this.hasWarmAura(unit)) duration *= 0.5;
    }
    if (unit.side === "cat" && this.stage.modifier === "icefield") duration *= 2;
    unit.frozen = Math.max(unit.frozen, duration);
    if (unit.side === "mouse") this.addRage(unit, direct ? 12 * duration : 30);
    return true;
  }

  addRage(unit, amount) {
    if (!unit.rage || unit.rageImmune > 0) return false;
    unit.rageMeter += amount;
    if (unit.rageMeter < 100) return false;
    unit.rageMeter = 0;
    unit.rageImmune = 6;
    unit.frozen = 0;
    for (const other of this.units) {
      if (other.side === "cat" && !other.dead && Math.abs(other.x - unit.x) <= 120) {
        other.frozen = Math.max(other.frozen, 0.8);
      }
    }
    this.stats.rageTriggers++;
    this.emit("rage", { id: unit.id, time: this.time, x: unit.x });
    return true;
  }

  airWave() {
    for (const unit of this.units) {
      if (unit.side === "cat" && !unit.dead && unit.x < 500) this.push(unit, 500 - unit.x, 70);
    }
    this.emit("wave", { time: this.time });
  }

  guardedBaseHp(candidate) {
    const guard = this.stage.guard;
    if (!guard || this.defeated.has(guard)) return candidate;
    return Math.max(candidate, Math.min(this.mouseBaseHp, 0.15 * this.stage.base_hp));
  }

  hit(unit) {
    if (unit.kind === "decoy") return;
    if (unit.ability === "conjure") this.conjureKitten(unit);
    const range = this.attackRange(unit, unit.range);
    const targets = this.enemiesInFront(unit, range);
    const primary = targets[0];
    const critical = unit.ability === "crit" && this.random() < unit.abilityValue;
    let damage = this.effectiveAttack(unit) * (critical ? 2.5 : 1);
    if (unit.chargeFirstHit) {
      damage *= 2;
      unit.chargeFirstHit = false;
    }

    if (!primary) {
      if (this.baseDistance(unit) <= range) {
        if (unit.side === "cat") {
          if (!this.shielded) {
            this.mouseBaseHp = this.guardedBaseHp(this.mouseBaseHp - damage);
            this.emit("base-hit", { side: "mouse", amount: damage, time: this.time });
          }
        } else {
          this.catBaseHp -= damage;
          this.emit("base-hit", { side: "cat", amount: damage, time: this.time });
        }
      }
      return;
    }

    if (critical) this.emit("crit", { id: unit.id, time: this.time });
    if (MULTI_TARGET_ABILITIES.has(unit.ability)) {
      this.emit("ability", { ability: unit.ability, side: unit.side, id: unit.id, time: this.time });
    }

    switch (unit.ability) {
      case "area":
      case "rocket": {
        const ranged = range >= 100;
        let radius = ranged ? 60 : range;
        if (unit.ability === "rocket") radius = unit.abilityValue;
        const center = ranged || primary.kind === "caravan"
          ? primary.x
          : unit.x + (unit.side === "cat" ? -1 : 1) * range / 2;
        for (let i = 0, n = this.units.length; i < n; i++) {
          const target = this.units[i];
          if (target !== unit && !target.dead && this.canTarget(unit, target) && Math.abs(target.x - center) <= radius) {
            this.damage(target, damage, unit, unit.ability);
          }
        }
        break;
      }
      case "launch":
        for (const target of targets) {
          this.damage(target, damage, unit, "launch");
          this.shove(target, unit.abilityValue, 40);
        }
        break;
      case "pierce":
        this.damage(primary, damage, unit, "pierce");
        for (let i = 0, n = this.units.length; i < n; i++) {
          const target = this.units[i];
          const behind = (target.x - primary.x) * (unit.side === "cat" ? -1 : 1);
          if (this.canTarget(unit, target) && !target.dead && target !== primary && behind > 0 && behind <= 160) {
            this.damage(target, damage * unit.abilityValue, unit, "pierce-secondary");
          }
        }
        break;
      case "freeze":
        for (let i = 0, n = this.units.length; i < n; i++) {
          const target = this.units[i];
          if (!target.dead && this.canTarget(unit, target) && Math.abs(target.x - primary.x) <= 70) {
            this.damage(target, damage, unit, "freeze");
            this.control(target, target.tier === "S" ? unit.abilityValue / 2 : unit.abilityValue, true);
          }
        }
        break;
      case "lightning": {
        const diverted = unit.side === "cat" && this.units.some((target) =>
          target.side === "mouse" && !target.dead && target.lightningrod);
        const strike = (target, amount, cause) => {
          const factor = diverted && target.side === "mouse" && !target.lightningrod ? 0.3 : 1;
          this.damage(target, amount * factor, unit, cause);
          this.shove(target, 25, 10);
        };
        strike(primary, damage, "lightning");
        for (let i = 0, n = this.units.length; i < n; i++) {
          const target = this.units[i];
          if (target !== primary && !target.dead && this.canTarget(unit, target)) {
            strike(target, damage * unit.abilityValue, "lightning-secondary");
          }
        }
        break;
      }
      case "antiair": {
        const airborneSpecies = primary.side === "mouse" && primary.flying;
        if (this.damage(primary, damage * (airborneSpecies ? 2 : 1), unit, "antiair") && airborneSpecies) {
          primary.grounded = Math.max(primary.grounded, unit.abilityValue);
        }
        break;
      }
      case "slow":
        this.damage(primary, damage, unit, "slow");
        primary.slowed = 2.5;
        primary.slowFactor = 1 - unit.abilityValue;
        break;
      case "burn":
        if (this.damage(primary, damage, unit, "burn") && !primary.dead) {
          primary.burnUntil = this.tickCount + 150;
          primary.burnNextTick = this.tickCount + 50;
          primary.burnDamage = 0.2 * this.effectiveAttack(unit);
        }
        break;
      case "knockback": {
        const areaTargets = unit.side === "mouse" && range >= 60 ? targets : [primary];
        for (const target of areaTargets) this.damage(target, damage, unit, "knockback");
        if (this.random() < unit.abilityValue) {
          for (const target of areaTargets) this.shove(target, 70, 22);
        }
        break;
      }
      case "summon":
        for (const target of targets) this.damage(target, damage, unit, "summon");
        if (this.random() < 0.35) {
          for (const target of targets) this.push(target, 70, 22);
        }
        break;
      default:
        this.damage(primary, damage, unit, critical ? "crit" : "attack");
    }
  }

  tickAbility(unit, delta) {
    if (!PERIODIC_ABILITIES.has(unit.ability)) return;
    unit.abilityTimer -= delta;
    const timeoutTolerance = PRECISE_PERIODIC_ABILITIES.has(unit.ability) ? 1e-9 : 0;
    if (unit.abilityTimer > timeoutTolerance) return;
    if (unit.ability === "heal") {
      unit.abilityTimer = 3;
      this.emit("ability", { ability: "heal", side: unit.side, id: unit.id, time: this.time });
      for (const target of this.units) {
        if (
          target.side === unit.side &&
          !target.dead &&
          Math.abs(target.x - unit.x) <= 150 &&
          target.hp < target.maxHp
        ) {
          const before = target.hp;
          let healing = unit.abilityValue * (unit.atk / 15);
          if (target.side === "cat" && target.poisonUntil > this.tickCount) healing *= 0.4;
          target.hp = Math.min(target.maxHp, target.hp + healing);
          if (unit.side === "cat") bump(this.telemetry.healingByCat, unit.id, target.hp - before);
        }
      }
      return;
    }
    if (unit.ability === "heal_cleanse") {
      unit.abilityTimer = 3;
      this.emit("ability", { ability: "heal_cleanse", side: unit.side, id: unit.id, time: this.time });
      for (const target of this.units) {
        if (target.side !== unit.side || target.dead || Math.abs(target.x - unit.x) > 150) continue;
        target.poisonUntil = 0;
        if (target.hp <= 0 || target.hp >= target.maxHp) continue;
        const before = target.hp;
        target.hp = Math.min(
          target.maxHp,
          target.hp + unit.abilityValue * (unit.atk / 15),
        );
        if (unit.side === "cat") bump(this.telemetry.healingByCat, unit.id, target.hp - before);
      }
      return;
    }
    if (unit.ability === "timewarp") {
      unit.abilityTimer = 10;
      this.emit("ability", { ability: "timewarp", side: unit.side, id: unit.id, time: this.time });
      for (const target of this.units) {
        if (target.side !== unit.side && !target.dead && (target.kind !== "caravan" || unit.side === "mouse") &&
          Math.abs(target.x - unit.x) <= 500) {
          this.shove(target, unit.abilityValue, 30);
          this.control(target, 1.5, false);
        }
      }
      return;
    }
    if (unit.ability === "turret") {
      unit.abilityTimer = unit.abilityValue;
      if (unit.turret && !unit.turret.dead && unit.turret.hp > 0 && this.tickCount < unit.turret.expiresAt) {
        return;
      }
      const turret = this.makeUnit(
        "cat",
        {
          id: "turret",
          name: "",
          tier: "C",
          hp: 300,
          atk: round(unit.atk * 0.5),
          range: 200,
          speed: 0,
          interval: 1.5,
          ability: "none",
          ability_value: 0,
          armor: 0,
          dodge: 0,
          knockbacks: 0,
        },
        unit.x + 60,
        { hp: 300, atk: round(unit.atk * 0.5) },
      );
      turret.kind = "turret";
      turret.expiresAt = this.tickCount + 750;
      unit.turret = turret;
      this.units.push(turret);
      this.emit("ability", { ability: "turret", side: unit.side, id: unit.id, time: this.time });
      return;
    }
    if (unit.ability === "pendulum") {
      unit.abilityTimer = unit.abilityValue;
      for (const target of this.units) {
        if (target.side === "cat" && !target.dead && Math.abs(target.x - unit.x) <= unit.range) {
          this.shove(target, 40, 14);
        }
      }
      this.emit("ability", { ability: "pendulum", side: unit.side, id: unit.id, time: this.time });
      return;
    }
    if (unit.ability === "time_rewind") {
      unit.abilityTimer = unit.abilityValue;
      this.timeRewindPending = true;
      this.emit("ability", { ability: "time_rewind", side: unit.side, id: unit.id, time: this.time });
      return;
    }
    if (unit.ability === "thunder") {
      unit.abilityTimer = unit.abilityValue;
      for (const target of this.units) {
        if (target.side === "cat" && !target.dead && Math.abs(target.x - unit.x) <= 120) {
          this.damage(target, this.effectiveAttack(unit), unit, "thunder", true);
        }
      }
      this.emit("ability", { ability: "thunder", side: unit.side, id: unit.id, time: this.time });
      return;
    }
    if (unit.ability === "cleanse") {
      unit.abilityTimer = unit.abilityValue;
      for (const target of this.units) {
        if (target.side === "cat" && !target.dead && target.hp > 0 && Math.abs(target.x - unit.x) <= 150) {
          target.frozen = 0;
          target.slowed = 0;
          target.slowFactor = 1;
          target.poisonUntil = 0;
        }
      }
      this.emit("ability", { ability: "cleanse", side: unit.side, id: unit.id, time: this.time });
      return;
    }
    if (unit.ability === "mark") {
      unit.abilityTimer = 8;
      const target = this.units
        .filter((other) => other.side === "mouse" && !other.dead && !other.kind)
        .sort((a, b) => b.hp - a.hp)[0];
      if (target) {
        target.markValue = Math.max(target.markValue ?? 0, unit.abilityValue);
        target.markUntil = this.tickCount + 300;
      }
      this.emit("ability", { ability: "mark", side: unit.side, id: unit.id, time: this.time });
      return;
    }
    if (unit.ability === "gift") {
      unit.abilityTimer = 25;
      const gift = (unit.giftCount ?? 0) % 3;
      unit.giftCount = (unit.giftCount ?? 0) + 1;
      for (const target of this.units) {
        if (target.side !== unit.side || target.dead || Math.abs(target.x - unit.x) > 200) continue;
        if (gift === 0) target.giftAtkUntil = this.tickCount + 400;
        else if (gift === 1) target.giftSpeedUntil = this.tickCount + 400;
        else target.hp = Math.min(target.maxHp, target.hp + round(target.maxHp * 0.15));
      }
      this.emit("ability", { ability: "gift", side: unit.side, id: unit.id, time: this.time });
      return;
    }
    unit.abilityTimer = unit.abilityValue;
    this.emit("ability", { ability: "summon", side: unit.side, id: unit.id, time: this.time });
    const summoned = this.mouseById.get(unit.summon || "m7");
    if (!summoned) return;
    const count = unit.summonCount > 0 ? unit.summonCount : 3;
    for (let index = 0; index < count; index++) {
      this.spawnMouse(summoned, unit.x + 10 + 12 * index);
    }
  }

  tickStageEvents() {
    for (const event of this.stagePulses) {
      const first = Math.max(1, event.startTick);
      if (this.tickCount < first) continue;
      if (this.tickCount !== first && (!event.intervalTicks || (this.tickCount - event.startTick) % event.intervalTicks)) {
        continue;
      }
      if (event.kind === "wind") {
        const shift = event.value || 60;
        for (const unit of this.units) {
          if (unit.dead || unit.hp <= 0 || unit.side === "neutral" ||
            (unit.kind && !["split", "decoy", "marshal_guard"].includes(unit.kind))) continue;
          const start = unit.side === "mouse" ? 105 : 95;
          const clamp = (x) => Math.max(start, Math.min(905, x));
          const x = clamp(unit.x - shift);
          const movement = x - unit.x;
          unit.x = x;
          if (unit.knockback > 0) {
            unit.knockbackFrom = clamp(unit.knockbackFrom + movement);
            unit.knockbackTo = clamp(unit.knockbackTo + movement);
          }
        }
        this.emit("wind", { shift, time: this.time });
      } else {
        let { from = 0, to = 0 } = event;
        if (!from && !to) [from, to] = [95, 905];
        const x = from + (to - from) * this.random();
        for (const unit of [...this.units]) {
          if (unit.side !== "neutral" && !unit.dead && unit.hp > 0 && Math.abs(unit.x - x) <= 70) {
            this.damage(unit, event.value || 150, null, "stage-lightning", true);
          }
        }
        this.emit("stage-lightning", { x, time: this.time });
      }
    }
  }

  isTimeStopped(unit) {
    return this.timeStopped && (unit.side === "mouse" || (unit.side === "cat" && unit.id !== "s2" && unit.id !== "s5"));
  }

  movementFactor(unit) {
    let factor = 1;
    if (unit.side === "cat") {
      for (const zone of this.mudZones) {
        if (unit.x >= (zone.from ?? 0) && unit.x <= (zone.to ?? 0) && this.eventActive(zone, this.tickCount * STEP)) {
          factor = Math.min(factor, 1 - Math.max(0, Math.min(1, zone.value || 0.3)));
        }
      }
    }
    if (unit.side !== "neutral") {
      if (this.stage.twist === "slow_motion") factor *= 0.5;
      if (this.stage.boss_mode === "frost") factor *= 0.8;
    }
    return factor;
  }

  tickBomber(unit, charging) {
    const retreating = unit.bombRetreat > 0;
    if (retreating) {
      unit.bombRetreat = Math.max(0, unit.bombRetreat - STEP);
      if (unit.bombRetreat < 1e-9) unit.bombRetreat = 0;
    } else if (unit.cooldown <= 0 && this.units.some((cat) =>
      cat.side === "cat" && !cat.dead && cat.hp > 0 && Math.abs(cat.x - unit.x) <= 20)) {
      for (const cat of this.units) {
        if (cat.side === "cat" && !cat.dead && cat.hp > 0 && Math.abs(cat.x - unit.x) <= 80) {
          this.damage(cat, this.effectiveAttack(unit), null, "bomber", true);
        }
      }
      unit.cooldown = unit.interval;
      unit.bombRetreat = 2;
      this.emit("bomb", { id: unit.id, x: unit.x, time: this.time });
    }
    let speed = unit.speed;
    if (unit.slowed > 0) speed *= unit.slowFactor;
    if (unit.dash > 0) speed *= 1.5;
    if (charging) speed *= 2.5;
    speed *= this.movementFactor(unit);
    unit.x = Math.max(95, Math.min(905, unit.x + (retreating ? -speed : speed) * STEP));
  }

  tickPendulumMaze(unit) {
    const previous = unit.mazeX;
    unit.mazeX = unit.x;
    if (unit.dead || unit.hp <= 0 || unit.side === "neutral" || this.isTimeStopped(unit)) return;
    for (const [index, x] of [350, 500, 650].entries()) {
      if (this.tickCount < unit.mazeNext[index] || Math.max(previous, unit.x) < x - 20 ||
        Math.min(previous, unit.x) > x + 20) continue;
      unit.mazeNext[index] = this.tickCount + 250;
      this.shove(unit, 40, 14);
    }
  }

  step() {
    if (this.result !== "playing") return false;
    this.tickCount++;
    this.time += STEP;
    this.money = Math.min(this.maxMoney, this.money + (25 + 8 * (this.walletLevel - 1)) * this.cashRate * STEP);
    this.cannonCharge = Math.min(this.cannonTime, this.cannonCharge + STEP);
    for (let slot = 0; slot < this.slotCooldowns.length; slot++) {
      this.slotCooldowns[slot] = Math.max(0, this.slotCooldowns[slot] - STEP);
    }

    let queuedTrigger = false;
    for (const trigger of this.triggers) {
      if (trigger.fired) continue;
      if (100 * this.mouseBaseHp > trigger.wave.trigger * this.mouseBaseMax) continue;
      trigger.fired = true;
      queuedTrigger = true;
      this.airWave();
      this.queueWave(trigger.wave, trigger.mouse, this.time);
    }
    if (queuedTrigger) this.spawns.sort((a, b) => a.at - b.at);

    while (this.spawns.length && this.spawns[0].at <= this.time) {
      const spawn = this.spawns.shift();
      if (!spawn) continue;
      if (this.stage.guard && spawn.mouse.id === this.stage.guard) {
        if (this.guardSpawned) continue;
        this.guardSpawned = true;
      }
      this.spawnMouse(spawn.mouse, null, spawn.scale, spawn.traits, true);
    }

    if (
      this.stage.twist === "caravan" &&
      !this.caravanSent &&
      this.tickCount >= 1000
    ) {
      this.caravanSent = true;
      this.spawnTwistUnit("caravan");
    }
    if (
      this.stage.twist === "treasure_camel" &&
      this.tickCount >= (this.treasureCount + 1) * 3000
    ) {
      this.treasureCount++;
      this.spawnTwistUnit("treasure");
    }
    this.recordTimeHistory();
    const cloudLanding = this.stage.twist === "cloud_drift" && this.tickCount % 1500 === 0;
    for (const unit of this.units) {
      if (unit.dead || unit.hp <= 0) continue;
      if (unit.grounded > 0) {
        unit.grounded = Math.max(0, unit.grounded - STEP);
        if (unit.grounded < 1e-9) unit.grounded = 0;
      }
      if (cloudLanding && unit.side === "mouse" && unit.flying) unit.grounded = Math.max(unit.grounded, 5);
    }
    this.timeStopped = this.timeStops.some((event) => this.eventActive(event, this.tickCount * STEP));
    this.tickStageEvents();
    this.tickWarmAura(STEP);
    this.tickBoss();

    for (const unit of this.units) {
      unit.hurt = Math.max(0, (unit.hurt ?? 0) - 0.08);
      if (unit.dead > 0) {
        unit.dead -= STEP;
        continue;
      }
      if ((unit.kind === "turret" || unit.kind === "kitten") && this.tickCount >= unit.expiresAt) {
        unit.hp = 0;
        unit.dead = -1;
        continue;
      }
      if (unit.burnUntil > 0) {
        if (unit.burnNextTick <= unit.burnUntil && this.tickCount >= unit.burnNextTick) {
          this.damage(unit, unit.burnDamage, null, "burn-tick", true);
          unit.burnNextTick += 50;
        }
        if (this.tickCount >= unit.burnUntil) {
          unit.burnUntil = 0;
          unit.burnNextTick = 0;
        }
        if (unit.dead) continue;
      }
      this.tickRewind(unit);
      if (unit.kind === "caravan") {
        unit.x -= unit.speed * STEP;
        if (unit.x <= 80) {
          if (!this.shielded) {
            this.mouseBaseHp = this.guardedBaseHp(this.mouseBaseHp - 0.3 * this.mouseBaseMax);
            this.emit("caravan", { time: this.time, damage: 0.3 * this.mouseBaseMax });
          }
          unit.hp = 0;
          unit.dead = -1;
        }
        continue;
      }
      if (this.stage.modifier === "moon" && unit.side === "mouse" && unit.hp < unit.maxHp) {
        unit.hp = Math.min(unit.maxHp, unit.hp + 0.01 * unit.maxHp * STEP);
      }
      if (this.isTimeStopped(unit)) continue;
      const charging = unit.chargeTicks > 0;
      if (charging) unit.chargeTicks = Math.max(0, unit.chargeTicks - 1);
      if (unit.rageImmune > 0) unit.rageImmune = Math.max(0, unit.rageImmune - STEP);
      if (unit.ability === "cleanse") this.tickAbility(unit, STEP);
      if (unit.knockback > 0) {
        unit.knockback -= STEP;
        const progress = 1 - Math.max(unit.knockback, 0) / 0.55;
        unit.x = unit.knockbackFrom + (unit.knockbackTo - unit.knockbackFrom) * progress;
        continue;
      }
      if (unit.frozen > 0) {
        unit.frozen -= STEP;
        if (unit.frozen <= 0 && unit.frostproof) unit.dash = 2;
        continue;
      }
      unit.slowed = Math.max(0, unit.slowed - STEP);
      unit.dash = Math.max(0, unit.dash - STEP);
      const attackDelta = STEP * this.attackClockFactor(unit);
      unit.cooldown -= attackDelta;
      if (unit.kind === "treasure") {
        unit.x -= unit.speed * (unit.slowed > 0 ? unit.slowFactor : 1) * this.movementFactor(unit) * STEP;
        if (unit.x < 0) {
          unit.hp = 0;
          unit.dead = -1;
        }
        continue;
      }
      if (unit.ability !== "cleanse") this.tickAbility(unit, STEP);

      if (unit.side === "mouse" && unit.bomber && (unit.bombRetreat > 0 || unit.x < 905)) {
        this.tickBomber(unit, charging);
        continue;
      }

      if (unit.windup > 0) {
        const targets = this.stage.twist === "treasure_camel" ? this.enemiesInFront(unit, unit.range) : [];
        const followTreasure = targets[0]?.kind === "treasure" &&
          !this.heldBehindTreasure(unit, targets, this.attackRange(unit, unit.range));
        unit.windup -= attackDelta;
        if (unit.windup <= 0) {
          this.hit(unit);
          unit.cooldown = unit.interval;
        }
        if (!followTreasure) continue;
      }

      const range = this.attackRange(unit, unit.range);
      let targets = this.enemiesInFront(unit, range), target = targets[0];
      const leaped = unit.leap && target?.side === "cat" && unit.cooldown <= 0;
      if (leaped) {
        unit.x = Math.max(95, Math.min(865, target.x + 150));
        unit.leap = false;
        targets = this.enemiesInFront(unit, range);
        target = targets[0];
      }
      const canHitBase = !target && this.baseDistance(unit) <= range;
      if (target || canHitBase) {
        if (unit.cooldown <= 0 && unit.windup <= 0) unit.windup = 0.28;
        if (target?.kind !== "treasure" || this.heldBehindTreasure(unit, targets, range)) continue;
      }

      if (leaped || unit.kind === "turret") continue;
      let speed = unit.speed * (unit.slowed > 0 ? unit.slowFactor : 1) * (unit.dash > 0 ? 1.5 : 1);
      if (charging) speed *= 2.5;
      speed *= this.movementFactor(unit);
      unit.x += (unit.side === "cat" ? -1 : 1) * speed * STEP;
      unit.x = Math.max(95, Math.min(905, unit.x));
    }

    if (this.timeRewindPending) {
      this.rewindMice();
      this.timeRewindPending = false;
    }
    if (this.stage.twist === "pendulum_maze") {
      for (const unit of this.units) this.tickPendulumMaze(unit);
    }

    const before = this.units.length;
    this.units = this.units.filter((unit) => !(unit.hp <= 0 && unit.dead <= 0));
    if (this.units.length !== before) {
      const counts = this.catsOnField();
      for (const [id, count] of Object.entries(counts)) {
        this.telemetry.maxOnField[id] = Math.max(this.telemetry.maxOnField[id] || 0, count);
      }
    }

    if (this.mouseBaseHp <= 0) this.result = "won";
    else if (this.catBaseHp <= 0 || this.tickCount >= 60000) this.result = "lost";
    else if (this.timeLimitTicks > 0 && this.tickCount >= this.timeLimitTicks) this.result = "timeup";
    return true;
  }

  attackClockFactor(unit) {
    if (unit.side !== "cat") return 1;
    const gift = unit.giftSpeedUntil > this.tickCount ? 0.25 : 0;
    return 1 + Math.max(this.catAura(unit, "haste"), gift);
  }

  tickRewind(unit) {
    if (!unit.rewind || unit.dead || unit.hp <= 0) return;
    while (unit.recentDamage.length && unit.recentDamage[0].tick <= this.tickCount - 250) {
      unit.recentDamage.shift();
    }
    if (this.tickCount < unit.rewindNext) return;
    unit.rewindNext += 400;
    const healing = 0.5 * unit.recentDamage.reduce((sum, entry) => sum + entry.amount, 0);
    const before = unit.hp;
    unit.hp = Math.min(unit.maxHp, unit.hp + healing);
    if (unit.hp > before) this.emit("rewind", { id: unit.id, amount: unit.hp - before, time: this.time });
  }

  recordTimeHistory() {
    const needsHistory =
      this.units.some((unit) => unit.side === "mouse" && !unit.dead && unit.ability === "time_rewind") ||
      this.spawns.some((spawn) => spawn.mouse.ability === "time_rewind") ||
      this.triggers.some((trigger) => !trigger.fired && trigger.mouse.ability === "time_rewind");
    if (!needsHistory) return;
    for (const unit of this.units) {
      if (unit.side !== "mouse" || unit.dead || unit.hp <= 0) continue;
      unit.timeHistory ??= Array.from({ length: 151 }, () => ({ tick: 0, x: 0, hp: 0 }));
      unit.timeHistory[this.tickCount % 151] = {
        tick: this.tickCount,
        x: unit.x,
        hp: unit.hp,
      };
    }
  }

  rewindMice() {
    if (this.tickCount < 150) return;
    const targetTick = this.tickCount - 150;
    for (const unit of this.units) {
      if (unit.side !== "mouse" || unit.dead || unit.hp <= 0) continue;
      const snapshot = unit.timeHistory?.[targetTick % 151];
      if (!snapshot || snapshot.tick !== targetTick || snapshot.hp <= 0) continue;
      unit.x = Math.max(95, Math.min(905, snapshot.x));
      unit.hp = Math.min(unit.maxHp, snapshot.hp);
      unit.knockback = 0;
      unit.knockbackFrom = unit.x;
      unit.knockbackTo = unit.x;
      unit.mazeX = unit.x;
    }
  }

  snapshot() {
    return {
      time: this.time,
      money: Math.floor(this.money),
      maxMoney: this.maxMoney,
      walletLevel: this.walletLevel,
      walletCost: this.walletCost,
      cannon: Math.min(this.cannonCharge / this.cannonTime, 1),
      cannonTargets: this.cannonTargetCount,
      catBaseHp: Math.max(0, round(this.catBaseHp)),
      catBaseMax: this.catBaseMax,
      mouseBaseHp: Math.max(0, round(this.mouseBaseHp)),
      mouseBaseMax: this.mouseBaseMax,
      result: this.result,
      cats: this.catCount,
      onField: this.catsOnField(),
      bossDamage: round(this.bossDamage),
      ...(this.stage.boss_mode ? { bossScore: this.bossScore, bossHealing: round(this.bossHealed) } : {}),
      cooldowns: this.slotCooldowns.map((cooldown, slot) => {
        const cat = this.catById.get(this.team[slot].id);
        return cooldown > 0 ? cooldown / cat.cooldown : 0;
      }),
    };
  }

  emit(type, payload) {
    this.onEvent?.(type, payload);
  }
}
