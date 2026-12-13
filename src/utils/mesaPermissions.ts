import { ActionLogEntry, Combat, MesaRole, NPC, UserAccount } from '../types/rpg';
import { TacticalFogMask, TacticalToken } from '../types/tactical';
import { HexCoord, Point, isPointInPolygon } from './tacticalMath';

/**
 * Apenas o papel 'mestre' pode ver informações secretas (rolagens ocultas, NPCs ocultos,
 * notas do mestre e tokens sob névoa/camada GM). Tanto 'jogador' quanto 'visualizador'
 * não têm acesso a segredos.
 */
export function canSeeMasterSecrets(role: MesaRole): boolean {
  return role === 'mestre';
}

/**
 * Resolve o nome do usuário cadastrante de uma entrada de log.
 * Prioriza `authorName`, depois um valor nominal em `author` (quando não é papel genérico),
 * depois extração de "— por <Nome>" na descrição (dados legados), e por fim fallback de papel.
 */
export function resolveLogAuthorName(entry: Partial<ActionLogEntry> | null | undefined): string {
  if (!entry) return 'Sistema';

  const explicitName = typeof entry.authorName === 'string' ? entry.authorName.trim() : '';
  if (explicitName) return explicitName;

  const rawAuthor = typeof entry.author === 'string' ? entry.author.trim() : '';
  const lowerAuthor = rawAuthor.toLowerCase();
  if (
    rawAuthor &&
    lowerAuthor !== 'mestre' &&
    lowerAuthor !== 'assistente' &&
    lowerAuthor !== 'jogador'
  ) {
    return rawAuthor;
  }

  // Fallback legado: extrair "— por Nome" da descrição (ex: edições automáticas / magias)
  if (typeof entry.description === 'string') {
    const match = entry.description.match(/—\s*por\s+([^|.\n]+)$/i);
    if (match && match[1]?.trim()) {
      return match[1].trim();
    }
  }

  if (lowerAuthor === 'mestre') return 'Mestre';
  if (lowerAuthor === 'assistente' || lowerAuthor === 'jogador') {
    const pName = typeof entry.playerName === 'string' ? entry.playerName.trim() : '';
    return pName || 'Jogador';
  }

  const pName = typeof entry.playerName === 'string' ? entry.playerName.trim() : '';
  if (pName) return pName;

  return 'Mestre';
}

/**
 * Coleta e filtra as entradas de log visíveis para o papel atual ('mestre', 'jogador' ou 'visualizador').
 * Usada diretamente pelo GeneralCombatLog para garantir consistência de visibilidade.
 */
export function filterVisibleLogEntries(params: {
  activeCombat: Combat | undefined;
  additionalCharacters?: NPC[];
  sessionEvents?: ActionLogEntry[];
  currentUserRole: MesaRole;
}): any[] {
  const { activeCombat, additionalCharacters, sessionEvents = [], currentUserRole } = params;
  const isMaster = canSeeMasterSecrets(currentUserRole);

  const isNoCombat =
    !activeCombat ||
    activeCombat.id === 'combat-vazio' ||
    activeCombat.name?.toLowerCase().includes('vazio') ||
    activeCombat.name?.toLowerCase().trim() === 'sem combate' ||
    activeCombat.name?.toLowerCase().trim() === 'roleplay';

  const combinedCharacters = [
    ...(additionalCharacters || []),
    ...(isNoCombat
      ? []
      : activeCombat?.npcs?.filter((n) => !additionalCharacters?.some((p) => p.id === n.id)) || []),
  ];

  const list: any[] = [];
  const seenIds = new Set<string>();

  // 1. Eventos e rolagens gerais da Mesa de RPG
  const baseEvents = [...(sessionEvents || []), ...(activeCombat?.events || [])];
  for (const ev of baseEvents) {
    if (!isMaster && (ev.isSecret || (ev as any).hiddenFromPlayers)) {
      continue;
    }
    if (!seenIds.has(ev.id)) {
      seenIds.add(ev.id);
      let comment = ev.comment;
      if (!comment && ev.npcId) {
        const char = combinedCharacters.find((c) => c.id === ev.npcId);
        const histEntry = char?.history?.find((h: any) => h.id === ev.id);
        if (histEntry?.comment) {
          comment = histEntry.comment;
        }
      }
      const resolvedAuthorName = resolveLogAuthorName(ev);
      list.push({
        ...ev,
        comment,
        authorName: resolvedAuthorName,
        npcName: ev.npcName || resolvedAuthorName || 'Mestre',
        npcCharacterType: ev.npcCharacterType || 'npc',
      });
    }
  }

  // 2. Histórico individual dos combatentes
  for (const npc of combinedCharacters) {
    const isPlayerChar = npc.characterType === 'player';

    // Personagens são sempre visíveis; NPCs respeitam isVisibleToPlayer
    if (!isMaster && !isPlayerChar && npc.isVisibleToPlayer === false) {
      continue;
    }

    for (const entry of npc.history || []) {
      if (!isMaster && (entry.isSecret || (entry as any).hiddenFromPlayers)) {
        continue;
      }

      // Alterações de status feitas pelo mestre nos NPCs não refletem para jogadores/visualizadores
      if (!isMaster && !isPlayerChar && entry.author === 'mestre' && entry.type !== 'roll') {
        continue;
      }

      if (!seenIds.has(entry.id)) {
        seenIds.add(entry.id);
        const resolvedAuthorName = resolveLogAuthorName({
          ...entry,
          playerName: entry.playerName || npc.playerName,
        });
        list.push({
          ...entry,
          authorName: resolvedAuthorName,
          npcId: npc.id,
          npcName: npc.name || 'Personagem',
          npcAvatar: npc.avatar,
          npcPreset: npc.avatarPreset,
          npcCharacterType: npc.characterType || 'npc',
          playerName: npc.playerName || '',
        });
      } else {
        const existing = list.find((x) => x.id === entry.id);
        if (existing) {
          if (!existing.comment && entry.comment) {
            existing.comment = entry.comment;
          }
          if ((!existing.authorName || existing.authorName === 'Mestre' || existing.authorName === 'Jogador') && entry.authorName) {
            existing.authorName = entry.authorName.trim();
          }
        }
      }
    }
  }

  return list;
}

/**
 * Verifica se um ponto (no espaço relativo do mapa) está coberto por névoa de guerra
 * para o observador atual. No modo visão do Mestre (não-playerView), nada fica oculto.
 */
export function isPointUnderFogMask(
  point: Point,
  fogMask: TacticalFogMask,
  canBypassFog: boolean
): boolean {
  if (canBypassFog) return false;
  let hidden = fogMask.base === 'hidden';
  for (const item of fogMask.ops) {
    let inside = false;
    if (item.shape === 'circle') {
      const dx = point.x - item.x;
      const dy = point.y - item.y;
      inside = dx * dx + dy * dy <= item.radius * item.radius;
    } else if (item.shape === 'rect') {
      inside =
        point.x >= item.x &&
        point.x <= item.x + item.width &&
        point.y >= item.y &&
        point.y <= item.y + item.height;
    } else if (item.shape === 'polygon' && Array.isArray(item.points) && item.points.length >= 3) {
      inside = isPointInPolygon(point, item.points);
    }
    if (inside) {
      hidden = item.op === 'hide';
    }
  }
  return hidden;
}

/**
 * Determina se um token está oculto para jogadores/visualizadores.
 */
export function isTokenHiddenFromPlayers(token: TacticalToken, npc?: NPC): boolean {
  if (token.isInstant) {
    return !!token.hiddenFromPlayers || token.layer === 'gm';
  }
  if (npc?.characterType === 'player') {
    return !!token.hiddenFromPlayers || token.layer === 'gm';
  }
  return !npc?.isVisibleToPlayer || !!token.hiddenFromPlayers || token.layer === 'gm';
}

/**
 * Resolve o token alvo sob a ponta da régua tática respeitando névoa de guerra e visibilidade.
 * Retorna undefined se o alvo estiver sob névoa ou oculto para o papel/visão atual.
 */
export function findVisibleRulerTargetToken(params: {
  targetCoord: HexCoord;
  targetPoint: Point;
  tokens: TacticalToken[];
  characters: NPC[];
  fogMask: TacticalFogMask;
  isMaster: boolean;
  isPlayerView: boolean;
}): TacticalToken | undefined {
  const { targetCoord, targetPoint, tokens, characters, fogMask, isMaster, isPlayerView } = params;
  const canBypass = !isPlayerView && isMaster;

  if (isPointUnderFogMask(targetPoint, fogMask, canBypass)) {
    return undefined;
  }

  return tokens.find((t) => {
    if (t.gridX !== targetCoord.col || t.gridY !== targetCoord.row) return false;
    if (!canBypass) {
      const npc = characters.find((c) => c.id === t.npcId);
      if (isTokenHiddenFromPlayers(t, npc)) return false;
    }
    return true;
  });
}

/**
 * Remove o campo `password` de todas as contas de usuário antes da transmissão de sync.
 */
export function sanitizeUsersForSync(users?: UserAccount[]): UserAccount[] {
  if (!Array.isArray(users)) return [];
  return users.map(({ password: _password, ...safeUser }) => safeUser) as UserAccount[];
}

/**
 * Remove entradas secretas do histórico de um NPC/Personagem antes da transmissão de sync.
 */
export function sanitizeNpcForSync(npc: NPC): NPC {
  return {
    ...npc,
    history: Array.isArray(npc.history) ? npc.history.filter((h) => !h?.isSecret) : npc.history,
  };
}

/**
 * Sanitiza um combate removendo eventos secretos e entradas secretas do histórico dos NPCs.
 */
export function sanitizeCombatForSync(combat: Combat): Combat {
  return {
    ...combat,
    npcs: Array.isArray(combat.npcs) ? combat.npcs.map(sanitizeNpcForSync) : [],
    events: Array.isArray(combat.events) ? combat.events.filter((e) => !e?.isSecret) : [],
  };
}

/**
 * Sanitiza qualquer payload de sincronização na fronteira de envio,
 * garantindo que `users[].password` nunca seja transmitido.
 */
export function sanitizeOutgoingSyncPayload<
  T extends { users?: UserAccount[]; combats?: Combat[]; players?: NPC[]; npc?: NPC }
>(payload: T): T {
  const next: T = { ...payload };
  if (Array.isArray(payload.users)) {
    next.users = sanitizeUsersForSync(payload.users);
  }
  if (Array.isArray(payload.combats)) {
    next.combats = payload.combats.map(sanitizeCombatForSync);
  }
  if (Array.isArray(payload.players)) {
    next.players = payload.players.map(sanitizeNpcForSync);
  }
  if (payload.npc) {
    next.npc = sanitizeNpcForSync(payload.npc);
  }
  return next;
}

/**
 * Modos de permissão de edição de um jogador na Mesa de RPG:
 * - 'spectator': Espectador (somente leitura)
 * - 'self': Autoedição (edita apenas o(s) próprio(s) personagem(ns) vinculado(s))
 * - 'editor': Editor (edita todos os personagens e controles liberados de edição)
 *
 * A persistência reaproveita `editorUserIds` (sincronizado pelo hub/Supabase em
 * `gurps_combat_master_editors_v1`) usando o prefixo `self:` para entradas de Autoedição.
 */
export type PlayerEditMode = 'spectator' | 'self' | 'editor';

export const SELF_EDITOR_PREFIX = 'self:';

function matchesUserEntry(rawToken: string, user?: { id?: string; name?: string } | null): boolean {
  if (!user || !rawToken) return false;
  const s = String(rawToken).toLowerCase().trim();
  const cid = String(user.id || '').toLowerCase().trim();
  const cnm = String(user.name || '').toLowerCase().trim();
  const sC = s.replace(/^user-/, '');
  const cidC = cid.replace(/^user-/, '');
  const cnmC = cnm.replace(/^user-/, '');
  if (!sC) return false;
  const matchesId = Boolean(cid && cidC) && (s === cid || sC === cidC || cid === `user-${sC}`);
  const matchesName = Boolean(cnm && cnmC) && (s === cnm || sC === cnmC || s === `user-${cnmC}`);
  return matchesId || matchesName;
}

export function getPlayerEditMode(
  user: { id?: string; name?: string } | null | undefined,
  editorUserIds?: string[] | null
): PlayerEditMode {
  if (!user || !Array.isArray(editorUserIds) || editorUserIds.length === 0) return 'spectator';

  let isSelf = false;
  for (const entry of editorUserIds) {
    if (!entry) continue;
    const raw = String(entry).trim();
    if (!raw) continue;
    if (raw.toLowerCase().startsWith(SELF_EDITOR_PREFIX)) {
      const inner = raw.slice(SELF_EDITOR_PREFIX.length);
      if (matchesUserEntry(inner, user)) {
        isSelf = true;
      }
    } else if (matchesUserEntry(raw, user)) {
      return 'editor';
    }
  }
  return isSelf ? 'self' : 'spectator';
}

export function setUserEditModeInList(
  editorUserIds: string[],
  user: { id: string; name?: string | null },
  mode: PlayerEditMode
): string[] {
  const cleaned = (Array.isArray(editorUserIds) ? editorUserIds : []).filter((entry) => {
    if (!entry) return false;
    const raw = String(entry).trim();
    const inner = raw.toLowerCase().startsWith(SELF_EDITOR_PREFIX)
      ? raw.slice(SELF_EDITOR_PREFIX.length)
      : raw;
    return !matchesUserEntry(inner, { id: user.id, name: user.name || undefined });
  });

  if (mode === 'spectator') return cleaned;

  const prefix = mode === 'self' ? SELF_EDITOR_PREFIX : '';
  const additions = [
    `${prefix}${user.id}`,
    ...(user.name && user.name !== user.id ? [`${prefix}${user.name}`] : []),
  ];
  return [...cleaned, ...additions];
}

export function isCharacterOwnedByUser(
  npc: NPC | null | undefined,
  user: { id?: string; name?: string } | null | undefined
): boolean {
  if (!npc || !user || npc.characterType !== 'player') return false;

  const uId = String(user.id || '').toLowerCase().trim();
  const uCleanId = uId.replace(/^user-/, '');
  const uName = String(user.name || '').toLowerCase().trim();

  const charUserId = String(npc.userId || '').toLowerCase().trim();
  const charCleanUserId = charUserId.replace(/^user-/, '');
  const charOwnerId = String((npc as any).ownerId || '').toLowerCase().trim();
  const charCleanOwnerId = charOwnerId.replace(/^user-/, '');

  if (charUserId || charOwnerId) {
    if (uId && (charUserId === uId || charOwnerId === uId)) return true;
    if (uCleanId && (charCleanUserId === uCleanId || charCleanOwnerId === uCleanId)) return true;
    return false;
  }

  const charPlayerName = String(npc.playerName || '').toLowerCase().trim();
  if (uName && charPlayerName && charPlayerName === uName) return true;

  return false;
}
