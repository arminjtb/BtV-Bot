// Anuncio del resultado de un duelo: texto con frases de Umaru + tarjetas de ganador/perdedor.
import { AttachmentBuilder } from "discord.js";
import config from "./config.js";
import umaru from "./umaru.js";
import { LEVEL_CONFIG } from "./quizLevels.js";
import { accentForLevel, generateDuelResultCard, cleanupDuelCard } from "./duelCard.js";
import wordFails from "./wordFails.js";

export async function announceDuelResult({ channel, result, guild = null, client = null, message = null, mistakeTokens = null }) {
  if (!channel || !result) return;
  if (result.invalid) {
    const reason = result.reason === "rules"
      ? "las reglas no son las de ranked (anti-OCR, 10s, puntuación correcta y sin hardcore)"
      : result.reason === "deck-mismatch"
        ? "se jugó en un deck distinto al acordado"
        : "el deck no es válido para duelos";
    await channel.send(`⚠️ Ese duelo **no cuenta**: ${reason}.`);
    return;
  }
  if (!result.resolved) return;

  const ranked = result.mode === "ranked";
  const lines = [];
  const toneFor = id => (guild ? umaru.toneForUser(guild, id, "none") : Promise.resolve("none"));
  const targetFor = id => umaru.targetFor(id, config.UMARU.ownerId);
  const eloFor = id => result.elo?.[id] || null;
  const deltaText = id => {
    const elo = eloFor(id);
    if (!elo) return "";
    return `${elo.delta >= 0 ? "+" : ""}${elo.delta}`;
  };
  const order = Array.isArray(result.ranking) && result.ranking.length > 0 ? result.ranking : result.players;
  const varsFor = (id, otherId) => ({
    opponent: targetFor(otherId),
    rating: eloFor(id)?.after ?? "",
    delta: deltaText(id),
    streak: Math.abs(eloFor(id)?.streak || 0)
  });
  const otherFor = id => {
    const others = result.players.filter(pid => pid !== id);
    if (others.length === 0) return id;
    const myOutcome = result.outcomes?.[id];
    const different = others.find(pid => result.outcomes?.[pid] !== myOutcome);
    return different || others[0];
  };

  for (const id of order) {
    const outcome = result.outcomes?.[id] ?? (result.winnerId === id ? 1 : result.loserId === id ? 0 : 0.5);
    const otherId = otherFor(id);
    let category;
    if (outcome === 1) {
      const upset = ranked && result.elo?.upset === id;
      category = ranked ? (upset ? "duelUpset" : "duelWin") : "duelCasualWin";
    } else if (outcome === 0) {
      category = ranked ? "duelLoss" : "duelCasualLoss";
    } else {
      category = ranked ? "duelDraw" : "duelCasualDraw";
    }
    lines.push(umaru.phraseFor({ category, tone: await toneFor(id), userId: id, vars: varsFor(id, otherId) }));
    if (ranked && outcome === 1) {
      const streak = Math.abs(result.elo?.[id]?.streak || 0);
      if (streak >= 3) {
        lines.push(umaru.phraseFor({ category: "duelStreak", tone: await toneFor(id), userId: id, vars: { ...varsFor(id, otherId), streak } }));
      }
    }
  }

  const showPlacement = order.length > 2;
  const scoreLine = order
    .map(id => {
      const place = showPlacement && result.placements?.[id] ? `#${result.placements[id]} ` : "";
      return `${place}${targetFor(id)}: **${result.scores[id] ?? 0}** pts${eloFor(id) ? ` · Elo ${eloFor(id).after} (${deltaText(id)})` : ""}`;
    })
    .join("\n");
  const content = [
    `⚔️ **Duelo ${ranked ? "ranked" : "casual"} (${result.deck}) terminado**`,
    scoreLine,
    ...lines.filter(Boolean)
  ].join("\n");

  await channel.send({
    content,
    allowedMentions: { parse: [], users: result.players.filter(id => String(id) !== String(config.UMARU.ownerId)) }
  });

  // Tarjeta para cada participante (en duelo de 3 o 4 sale el top completo, ordenado por puesto).
  const totalPlayers = order.length;
  const scoreById = id => Number(result.scores?.[id] ?? 0);
  const maxDuelScore = Math.max(...order.map(scoreById));
  const minDuelScore = Math.min(...order.map(scoreById));
  const targets = order.map((id, index) => {
    const sid = String(id);
    const placement = Number(result.placements?.[sid] ?? index + 1);
    if (totalPlayers <= 2) {
      const pairOutcome = result.outcomes?.[sid];
      const outcome = pairOutcome === 1 ? "win" : pairOutcome === 0 ? "loss" : "draw";
      return { id: sid, outcome, placement, resultLabel: null };
    }
    let outcome;
    if (scoreById(sid) === maxDuelScore) {
      outcome = String(result.winnerId) === sid ? "win" : "draw";
    } else if (scoreById(sid) === minDuelScore) {
      outcome = "loss";
    } else {
      outcome = "draw";
    }
    return { id: sid, outcome, placement, resultLabel: `${placement}.º PUESTO` };
  });

  const tokenFor = id => {
    if (!mistakeTokens) return null;
    if (typeof mistakeTokens.get === "function") return mistakeTokens.get(String(id)) || null;
    return mistakeTokens[String(id)] || null;
  };

  const resultGuild = guild || message?.guild || null;
  for (const target of targets) {
    const elo = eloFor(target.id);
    if (ranked && !elo) continue;
    let cardPath = null;
    try {
      const member = await resultGuild?.members?.fetch?.(target.id).catch(() => null);
      const user = member?.user || await (client || message?.client)?.users?.fetch?.(target.id).catch(() => null);
      const hannyLevel = member ? umaru.getHannyLevel(member) : 0;
      const roleName = hannyLevel > 0 ? (LEVEL_CONFIG[`btv${hannyLevel}`]?.label || "見習い") : "見習い";
      const theme = accentForLevel(hannyLevel);
      const isTargetOwner = target.id === String(config.UMARU.ownerId);
      const displayName = isTargetOwner
        ? "お兄ちゃん"
        : (member?.displayName || user?.globalName || user?.username || `Usuario ${target.id.slice(-4)}`);
      const opponentName = result.players
        .filter(pid => String(pid) !== target.id)
        .map(pid => targetFor(pid))
        .join(", ");
      cardPath = await generateDuelResultCard({
        outcome: target.outcome,
        resultLabel: target.resultLabel,
        username: displayName,
        roleName,
        avatarUrl: user?.displayAvatarURL?.({ extension: "png", size: 256 }) || null,
        ratingBefore: ranked ? elo.before : null,
        ratingAfter: ranked ? elo.after : null,
        delta: ranked ? elo.delta : null,
        rankBefore: ranked ? (elo.rankBefore ?? null) : null,
        rankAfter: ranked ? (elo.rankAfter ?? null) : null,
        totalBefore: ranked ? (elo.totalBefore ?? null) : null,
        totalAfter: ranked ? (elo.totalAfter ?? null) : null,
        rankDelta: ranked ? (elo.rankDelta ?? null) : null,
        score: result.scores?.[target.id] ?? 0,
        opponentName,
        deckLabel: String(result.deck || "").toUpperCase(),
        modeLabel: ranked ? "Ranked" : "Casual",
        accent: theme.accent,
        accent2: theme.accent2
      });
      // Una imagen por mensaje para que se vean bien.
      const file = new AttachmentBuilder(cardPath, {
        name: totalPlayers > 2
          ? `duelo-puesto-${target.placement}.png`
          : target.outcome === "win"
            ? "duelo-ganador.png"
            : target.outcome === "loss"
              ? "duelo-perdedor.png"
              : "duelo-empate.png"
      });
      const cardPayload = {
        files: [file],
        allowedMentions: { parse: [] }
      };
      const mistakeToken = tokenFor(target.id);
      if (mistakeToken) cardPayload.components = [wordFails.buildMistakesButton(mistakeToken)];
      await channel.send(cardPayload);
    } catch (err) {
      console.warn(`[duel] No pude generar la tarjeta de ${target.outcome}:`, err?.message || err);
    } finally {
      cleanupDuelCard(cardPath);
    }
  }
}

export default { announceDuelResult };
