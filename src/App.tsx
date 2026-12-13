import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { Combat, NPC, ConditionDefinition, ActionLogEntry, UserAccount, UserRole, MesaRole, Weapon, ExtraItem } from './types/rpg';
import {
  INITIAL_COMBATS,
  EMPTY_COMBAT_PRESET,
  loadHoundsPresets,
  getHoundsPresets,
  findHoundsPreset,
  useHoundsPresetsState,
} from './utils/presets';
import { createNewNpc, DEFAULT_CONDITIONS, getNextIncrementalName, isSameLocation, normalizeLocationKey, COMBAT_MANEUVERS, BODY_PARTS_CONFIG, LIMB_RELATED_KEYS } from './utils/gurps';
import { onlineSyncService, SyncStatus, RemoteSyncPayload } from './utils/onlineSync';
import {
  sanitizeCombatForSync,
  sanitizeNpcForSync,
  sanitizeUsersForSync,
  getPlayerEditMode,
  isCharacterOwnedByUser,
  PlayerEditMode,
  setUserEditModeInList,
} from './utils/mesaPermissions';
import { TopNav, ViewMode } from './components/TopNav';
import { NpcListBar } from './components/NpcListBar';
import { NpcDetailView } from './components/NpcDetailView';
import { TacticalMapWorkspace } from './components/TacticalMap/TacticalMapWorkspace';
import { TacticalState, DEFAULT_TACTICAL_STATE, TacticalRulerPreview, TacticalMapPing, RoleplayScene } from './types/tactical';
import { clampHexSize, clampZoom } from './utils/tacticalMath';
import { DamageCalculatorModal } from './components/DamageCalculatorModal';
import { AvatarPickerModal } from './components/AvatarPickerModal';
import { CombatManagerModal } from './components/CombatManagerModal';
import { ConditionsCrudModal } from './components/ConditionsCrudModal';
import { UserAccountsCrudModal } from './components/UserAccountsCrudModal';
import { LoginModal } from './components/LoginModal';
import { WeaponModal } from './components/WeaponModal';
import { OnlineRoomModal } from './components/OnlineRoomModal';
import { PlayerPermissionsModal } from './components/PlayerPermissionsModal';
import { CombatPlayersModal } from './components/CombatPlayersModal';
import { GeneralCombatLog } from './components/GeneralCombatLog';
import { SystemLogModal } from './components/SystemLogModal';
import { PassDayModal } from './components/PassDayModal';
import { DiceRollOverlay, DiceRollResult } from './components/DiceRollOverlay';
import { systemLogger } from './utils/systemLogger';
import { hubAudio } from './utils/hubAudio';
import { Swords, Plus, EyeOff, Search, ChevronLeft, ChevronRight, ScrollText, PanelRightClose } from 'lucide-react';
import { hubAlert } from './utils/hubDialog';

const STORAGE_KEY = 'gurps_combat_master_data_v2';
const CONDITIONS_KEY = 'gurps_combat_master_conditions_v2';
const USERS_STORAGE_KEY = 'gurps_combat_master_users_v2';
const PLAYERS_STORAGE_KEY = 'gurps_fixed_personagens_v1';
const ACTIVE_COMBAT_KEY = 'gurps_combat_master_active_combat_id_v1';
const DELETED_KEY = 'gurps_combat_master_deleted_v1';
const EDITORS_STORAGE_KEY = 'gurps_combat_master_editors_v1';
const SESSION_VISIBLE_PLAYERS_KEY = 'gurps_mesa_visible_players_v1';
const SYNC_CHANNEL_NAME = 'gurps_combat_realtime_sync_v2';
const MESA_VIEW_STATE_KEY = 'hounds_mesa_view_state_v1';

// Mapa tático e Visão Dividida habilitados para o Tabuleiro de Combate integrado
const TACTICAL_MAP_ENABLED = true;
// Limite máximo de histórico retido na ficha de cada combatente em memória para evitar inchaço do JSON
const MAX_NPC_HISTORY = 30;

function getMesaSessionStorage(): Storage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {}
  try {
    if (typeof window !== 'undefined' && window.parent && window.parent.sessionStorage) {
      return window.parent.sessionStorage;
    }
  } catch {}
  return null;
}

function isMesaPageReload(): boolean {
  try {
    const navs = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    if (navs && navs.length > 0 && navs[0].type === 'reload') return true;
  } catch {}
  try {
    if (performance.navigation && performance.navigation.type === 1) return true;
  } catch {}
  try {
    if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
      const pNavs = window.parent.performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
      if (pNavs && pNavs.length > 0 && pNavs[0].type === 'reload') return true;
      if (window.parent.performance && window.parent.performance.navigation && window.parent.performance.navigation.type === 1) return true;
    }
  } catch {}
  return false;
}

function getInitialMesaViewState(): { isHomeScreen?: boolean; activeViewMode?: ViewMode; selectedNpcId?: string } | null {
  if (!isMesaPageReload()) {
    try {
      getMesaSessionStorage()?.removeItem(MESA_VIEW_STATE_KEY);
    } catch {}
    return null;
  }
  try {
    const storage = getMesaSessionStorage();
    const raw = storage?.getItem(MESA_VIEW_STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {}
  return null;
}

const initialMesaViewState = getInitialMesaViewState();

// Função de fusão granular por personagem (CRDT LWW) com suporte a adições e edições sem perda de registros
function mergeNpcLists(currentList: NPC[], incomingList: NPC[]): { merged: NPC[]; changed: boolean } {
  let changed = false;
  const currentMap = new Map<string, NPC>();
  currentList.forEach((n) => currentMap.set(n.id, n));

  for (const incoming of incomingList) {
    const existing = currentMap.get(incoming.id);
    const preset = findHoundsPreset(incoming.id, incoming.name);
    if (!incoming.spells || incoming.spells.length === 0) {
      if (existing && existing.spells && existing.spells.length > 0) {
        incoming.spells = existing.spells;
      } else if (preset && preset.spells && preset.spells.length > 0) {
        incoming.spells = preset.spells;
      }
    }

    if (!existing) {
      currentMap.set(incoming.id, incoming);
      changed = true;
    } else {
      const incomingTime = incoming.updatedAt || 0;
      const existingTime = existing.updatedAt || 0;

      // Qualquer diferença real de conteúdo entre o recebido e o existente
      const hasContentDiff = JSON.stringify(incoming) !== JSON.stringify(existing);

      if (
        incomingTime > existingTime ||
        (incomingTime === existingTime && hasContentDiff) ||
        (!incomingTime && hasContentDiff) ||
        (hasContentDiff && incoming.isVisibleToPlayer !== existing.isVisibleToPlayer)
      ) {
        currentMap.set(incoming.id, incoming);
        changed = true;
      } else if (incomingTime === existingTime) {
        const incActions = incoming.turnActions || { parryCount: 0, dodgeCount: 0, blockCount: 0 };
        const extActions = existing.turnActions || { parryCount: 0, dodgeCount: 0, blockCount: 0 };
        const incSum = (incActions.parryCount || 0) + (incActions.dodgeCount || 0) + (incActions.blockCount || 0);
        const extSum = (extActions.parryCount || 0) + (extActions.dodgeCount || 0) + (extActions.blockCount || 0);
        if (incSum > extSum) {
          currentMap.set(incoming.id, incoming);
          changed = true;
        }
      }
    }
  }

  return { merged: Array.from(currentMap.values()), changed };
}

function isEmptyCombat(c?: Combat | null): boolean {
  if (!c) return false;
  const n = (c.name || '').toLowerCase().trim();
  return c.id === 'combat-vazio' || n.includes('vazio') || n === 'sem combate' || n === 'roleplay';
}

// Combates excluídos: a lista viaja em toda sincronização e fica guardada, para que um cliente
// com a lista antiga não traga de volta um combate que alguém apagou.
let deletedCombatIdsMemory: string[] = [];

function getDeletedCombatIds(): string[] {
  let saved: unknown = null;
  try {
    saved = JSON.parse(localStorage.getItem(DELETED_KEY) || 'null');
  } catch {}
  return [...new Set([...(Array.isArray(saved) ? saved : []), ...deletedCombatIdsMemory])];
}

function addDeletedCombatIds(ids: unknown): string[] {
  const current = getDeletedCombatIds();
  const before = current.length;
  if (Array.isArray(ids)) {
    for (const id of ids) if (typeof id === 'string' && !current.includes(id)) current.push(id);
  }
  deletedCombatIdsMemory = current;
  if (current.length !== before) {
    try {
      localStorage.setItem(DELETED_KEY, JSON.stringify(current));
    } catch {}
  }
  return current;
}

const DELETED_LOGS_KEY = 'gurps_deleted_log_entries_v1';
let deletedLogEntryIdsMemory: string[] = [];

function getDeletedLogEntryIds(): string[] {
  let saved: unknown = null;
  try {
    const raw = localStorage.getItem(DELETED_LOGS_KEY);
    if (raw) saved = JSON.parse(raw);
  } catch {}
  const list = Array.isArray(saved) ? (saved as string[]) : [];
  const merged = Array.from(new Set([...list, ...deletedLogEntryIdsMemory]));
  deletedLogEntryIdsMemory = merged;
  return merged;
}

function addDeletedLogEntryId(id: string) {
  if (!id) return;
  const list = getDeletedLogEntryIds();
  if (!list.includes(id)) {
    list.push(id);
    deletedLogEntryIdsMemory = list;
    try {
      localStorage.setItem(DELETED_LOGS_KEY, JSON.stringify(list));
    } catch {}
  }
}

// Junta os combates locais com os recebidos: nenhum combate some por não ter vindo na lista,
// só os que estão na lista de excluídos (a local mais a que veio junto).
function mergeCombats(
  currentCombats: Combat[],
  incomingCombats: Combat[],
  incomingDeletedIds?: unknown
): { merged: Combat[]; changed: boolean } {
  let changed = false;
  const deleted = new Set(addDeletedCombatIds(incomingDeletedIds));
  const mergedMap = new Map<string, Combat>();
  currentCombats.forEach((c) => mergedMap.set(c.id, isEmptyCombat(c) ? { ...c, npcs: [] } : c));

  for (const incoming of incomingCombats) {
    if (deleted.has(incoming.id)) continue;
    const existing = mergedMap.get(incoming.id);
    if (!existing) {
      const sanitized = isEmptyCombat(incoming) ? { ...incoming, npcs: [] } : incoming;
      mergedMap.set(incoming.id, sanitized);
      changed = true;
    } else {
      const isNoCombatEntry = isEmptyCombat(existing) || isEmptyCombat(incoming);
      // Se incoming nao tem NPCs (combate inativo enviado leve), preserva os NPCs locais existentes
      const incomingHasNpcs = Array.isArray(incoming.npcs) && incoming.npcs.length > 0;
      const baseExistingNpcs = existing.npcs || [];
      const { merged: rawMergedNpcs, changed: rawNpcsChanged } = isNoCombatEntry
        ? { merged: [] as NPC[], changed: (existing.npcs?.length || 0) > 0 || (incoming.npcs?.length || 0) > 0 }
        : (incomingHasNpcs
            ? mergeNpcLists(baseExistingNpcs, incoming.npcs || [])
            : { merged: baseExistingNpcs, changed: false });
      const mergedNpcs = isNoCombatEntry ? [] : rawMergedNpcs;
      const npcsChanged = rawNpcsChanged;
      const playerIdsChanged = JSON.stringify(existing.playerIds || []) !== JSON.stringify(incoming.playerIds || []);
      const editorIdsChanged = JSON.stringify(existing.editorUserIds || []) !== JSON.stringify(incoming.editorUserIds || []);
      const nameChanged = existing.name !== incoming.name;
      const isActiveChanged = existing.isActive !== incoming.isActive;
      const existingRound = existing.currentRound ?? (existing as any).round ?? 0;
      const incomingRound = incoming.currentRound ?? (incoming as any).round ?? 0;
      const roundChanged = existingRound !== incomingRound;
      const sanitizeTactical = (st: any) => {
        if (!st) return null;
        const { panX, panY, zoom, ...rest } = st;
        return rest;
      };
      const tacticalChanged = JSON.stringify(sanitizeTactical(existing.tacticalState)) !== JSON.stringify(sanitizeTactical(incoming.tacticalState));
      const customOrderChanged = JSON.stringify(existing.customOrder || []) !== JSON.stringify(incoming.customOrder || []);

      // Mescla eventos e rolagens gerais do combate
      const existingEvents = existing.events || [];
      const incomingEvents = incoming.events || [];
      const existingEventIds = new Set(existingEvents.map((e) => e.id));
      let eventsChanged = false;
      const mergedEvents = [...existingEvents];
      for (const incEv of incomingEvents) {
        const idx = mergedEvents.findIndex((e) => e.id === incEv.id);
        if (idx >= 0) {
          if (mergedEvents[idx].comment !== incEv.comment || JSON.stringify(mergedEvents[idx]) !== JSON.stringify(incEv)) {
            mergedEvents[idx] = { ...mergedEvents[idx], ...incEv };
            eventsChanged = true;
          }
        } else {
          mergedEvents.push(incEv);
          eventsChanged = true;
        }
      }
      if (existingEvents.length !== incomingEvents.length && incomingEvents.length > 0) {
        eventsChanged = true;
      }
      mergedEvents.sort((a, b) => (b.timestampMs || 0) - (a.timestampMs || 0));

      if (npcsChanged || playerIdsChanged || editorIdsChanged || nameChanged || isActiveChanged || roundChanged || tacticalChanged || eventsChanged || customOrderChanged) {
        changed = true;
      }
      mergedMap.set(incoming.id, {
        ...existing,
        ...incoming,
        npcs: mergedNpcs,
        events: mergedEvents,
        currentRound: incoming.currentRound !== undefined ? incoming.currentRound : incomingRound,
        round: incoming.round !== undefined ? incoming.round : incomingRound,
        playerIds: incoming.playerIds !== undefined ? incoming.playerIds : existing.playerIds,
        editorUserIds: incoming.editorUserIds !== undefined ? incoming.editorUserIds : existing.editorUserIds,
        customOrder: incoming.customOrder !== undefined ? incoming.customOrder : existing.customOrder,
        isActive: incoming.isActive !== undefined ? incoming.isActive : existing.isActive,
      });
    }
  }

  for (const id of deleted) {
    if (mergedMap.delete(id)) changed = true;
  }

  return { merged: Array.from(mergedMap.values()), changed };
}

const DEFAULT_USERS: UserAccount[] = [
  {
    id: 'user-leandro',
    name: 'Leandro',
    role: 'mestre',
    // Sem senha fixa no código: o Mestre define a dele no primeiro acesso.
    password: '',
    needsPasswordReset: true,
    createdAt: new Date().toLocaleDateString('pt-BR'),
  },
  {
    id: 'user-jogador',
    name: 'Jogador',
    role: 'jogador',
    password: '123',
    needsPasswordReset: false,
    createdAt: new Date().toLocaleDateString('pt-BR'),
  },
];

export default function App() {
  const presetsState = useHoundsPresetsState();
  const [presetsBannerDismissed, setPresetsBannerDismissed] = useState(false);

  // Dispara o carregamento assíncrono dos presets externos (dados/hounds-presets.json) na inicialização
  useEffect(() => {
    void loadHoundsPresets();
  }, []);

  // 1. Combates Cadastrados (Opcionais; permite 0 combates para foco total no dia a dia dos personagens)
  const [combats, setCombats] = useState<Combat[]>(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved !== null) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          return parsed
            .filter((c: Combat) => c && c.id !== 'combat-vazio' && !isEmptyCombat(c))
            .map((c: Combat) => ({
              ...c,
              npcs: c.npcs || [],
            }));
        }
      }
    } catch (e) {
      console.error('Failed to load saved combats', e);
    }
    return [];
  });

  // 2. Personagens Fixos (Globais, persistem independente do combate selecionado)
  const [players, setPlayers] = useState<NPC[]>(() => {
    try {
      const saved = localStorage.getItem(PLAYERS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.filter((p: NPC) => p && p.characterType !== 'npc');
        }
      }
      // Se não havia chave específica, recupera os personagens de combates anteriores
      const savedCombats = localStorage.getItem(STORAGE_KEY);
      if (savedCombats) {
        const parsedCombats = JSON.parse(savedCombats);
        if (Array.isArray(parsedCombats)) {
          const found: NPC[] = [];
          const seen = new Set<string>();
          for (const c of parsedCombats) {
            for (const n of (c.npcs || [])) {
              if (n.characterType === 'player' && !seen.has(n.id)) {
                seen.add(n.id);
                found.push(n);
              }
            }
          }
          if (found.length > 0) {
            return found;
          }
        }
      }
    } catch (e) {
      console.error('Failed to load saved players', e);
    }
    // Sem dados locais: aguarda conclusão de loadHoundsPresets() antes de popular presets padrão
    return [];
  });
  const hadSavedPlayersOnBootRef = useRef<boolean>(players.length > 0);

  // Salva Personagens Fixos no LocalStorage (evitando gravar [] antes dos presets carregarem numa inicialização limpa)
  useEffect(() => {
    if (players.length === 0 && !hadSavedPlayersOnBootRef.current && presetsState.status !== 'ready') {
      return;
    }
    try {
      localStorage.setItem(PLAYERS_STORAGE_KEY, JSON.stringify(players));
    } catch (e) {}
  }, [players, presetsState.status]);

  // Hidratação pós-carregamento: popula personagens padrão (se inicialização limpa) e sincroniza magias faltantes somente após presetsState.status === 'ready'
  useEffect(() => {
    if (presetsState.status !== 'ready') return;

    const loadedPresets = getHoundsPresets();
    if (loadedPresets.length === 0) return;

    setPlayers((prev) => {
      if (prev.length === 0 && !hadSavedPlayersOnBootRef.current) {
        hadSavedPlayersOnBootRef.current = true;
        try {
          localStorage.setItem(PLAYERS_STORAGE_KEY, JSON.stringify(loadedPresets));
        } catch (e) {}
        return loadedPresets;
      }

      let changed = false;
      const updated = prev.map((p) => {
        const preset = findHoundsPreset(p.id, p.name);
        if (preset && preset.spells && preset.spells.length > 0 && (!p.spells || p.spells.length === 0)) {
          changed = true;
          return { ...p, spells: preset.spells, updatedAt: Date.now() };
        }
        return p;
      });
      if (changed) {
        try {
          localStorage.setItem(PLAYERS_STORAGE_KEY, JSON.stringify(updated));
        } catch (e) {}
        return updated;
      }
      return prev;
    });

    setSessionPlayerIds((prev) => (prev.length === 0 ? loadedPresets.map((p) => p.id) : prev));

    setCombats((prev) => {
      let changed = false;
      const updated = prev.map((c) => ({
        ...c,
        npcs: (c.npcs || []).map((n) => {
          const preset = findHoundsPreset(n.id, n.name);
          if (preset && preset.spells && preset.spells.length > 0 && (!n.spells || n.spells.length === 0)) {
            changed = true;
            return { ...n, spells: preset.spells, updatedAt: Date.now() };
          }
          return n;
        }),
      }));
      if (changed) {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
        } catch (e) {}
        return updated;
      }
      return prev;
    });
  }, [presetsState.status]);

  // Personagens visíveis na sessão (persiste mesmo sem combate ativo)
  const [sessionPlayerIds, setSessionPlayerIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(SESSION_VISIBLE_PLAYERS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return players.map((p) => p.id);
  });

  useEffect(() => {
    try {
      localStorage.setItem(SESSION_VISIBLE_PLAYERS_KEY, JSON.stringify(sessionPlayerIds));
    } catch {}
  }, [sessionPlayerIds]);

  // 3. Conditions CRUD State from LocalStorage
  const [conditions, setConditions] = useState<ConditionDefinition[]>(() => {
    try {
      const saved = localStorage.getItem(CONDITIONS_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch (e) {
      console.error('Failed to load saved conditions', e);
    }
    return DEFAULT_CONDITIONS;
  });

  // 4. User Accounts State (Default: Mestre Leandro)
  const [users, setUsers] = useState<UserAccount[]>(() => {
    try {
      const saved = localStorage.getItem(USERS_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch (e) {
      console.error('Failed to load users from localStorage', e);
    }
    return DEFAULT_USERS;
  });

  // Salva Usuários no LocalStorage sempre que houver alteração
  useEffect(() => {
    try {
      localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(users));
    } catch (e) {}
  }, [users]);

  // Current Logged-in User
  const [currentUser, setCurrentUser] = useState<UserAccount | null>(() => {
    try {
      if (typeof window !== 'undefined' && window.parent && (window.parent as any).hubUser) {
        return (window.parent as any).hubUser;
      }
      const saved = localStorage.getItem('hounds_active_user');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.id) return parsed;
      }
    } catch (e) {}
    return null;
  });

  const [activeCombatId, setActiveCombatId] = useState<string>(() => {
    try {
      const saved = localStorage.getItem(ACTIVE_COMBAT_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (typeof parsed === 'string' && combats.some((c) => c.id === parsed)) {
          return parsed;
        }
      }
    } catch (e) {}
    return combats[0]?.id || '';
  });

  // Salva Combate Ativo no LocalStorage
  useEffect(() => {
    try {
      localStorage.setItem(ACTIVE_COMBAT_KEY, JSON.stringify(activeCombatId));
    } catch (e) {}
  }, [activeCombatId]);

  // Mantém currentUser sincronizado no hubUser (window e window.parent) para permissões e sync realtime
  useEffect(() => {
    if (currentUser && typeof window !== 'undefined') {
      (window as any).hubUser = currentUser;
      try {
        if ((window as any).parent && (window as any).parent !== window) {
          (window as any).parent.hubUser = currentUser;
        }
      } catch (e) {}
    }
  }, [currentUser]);

  const activeCombat = activeCombatId ? combats.find((c) => c.id === activeCombatId) : undefined;
  const isNoCombat = !activeCombat || activeCombat.id === 'combat-vazio' || isEmptyCombat(activeCombat);
  // Rodada efetiva: no modo "Sem combate" todos os registros ficam na Rodada 0
  const effectiveRound = isNoCombat ? 0 : (activeCombat?.currentRound ?? (activeCombat as any)?.round ?? 0);

  // Eventos de sessão geral (rolagens e anotações quando nenhum combate estiver ativo)
  const [sessionEvents, setSessionEvents] = useState<ActionLogEntry[]>(() => {
    try {
      const saved = localStorage.getItem('gurps_session_events_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) {
          const clearedBefore = parseInt(localStorage.getItem('gurps_log_cleared_before_timestamp') || '0', 10);
          const deletedSet = new Set(getDeletedLogEntryIds());
          return parsed.filter((e: ActionLogEntry) => {
            if (deletedSet.has(e.id)) return false;
            const t = e.timestampMs || (e.timestamp ? Date.parse(e.timestamp) : 0) || 0;
            if (clearedBefore && t && t <= clearedBefore) return false;
            return true;
          });
        }
      }
    } catch (e) {}
    return [];
  });

  useEffect(() => {
    try {
      localStorage.setItem('gurps_session_events_v1', JSON.stringify(sessionEvents));
    } catch (e) {}
  }, [sessionEvents]);

  // Presence tracking for online players (isolado em window._houndsOnlineUsers + evento customizado para não re-renderizar App.tsx a cada 3s)
  const markUserOnline = useCallback((name?: string) => {
    if (name && name.trim()) {
      const lower = name.trim().toLowerCase();
      if (typeof window !== 'undefined') {
        (window as any)._houndsOnlineUsers = (window as any)._houndsOnlineUsers || {};
        (window as any)._houndsOnlineUsers[lower] = Date.now();
        window.dispatchEvent(new CustomEvent('hounds_presence_updated'));
      }
    }
  }, []);

  useEffect(() => {
    const sendPing = () => {
      const name = currentUser?.name || (typeof window !== 'undefined' && (window as any).parent?.hubUser?.name);
      if (!name) return;
      const ping = {
        type: 'PRESENCE_PING',
        clientId: onlineSyncService.getClientId(),
        userName: name,
        timestamp: Date.now(),
      };
      onlineSyncService.sendPayloadImmediate(ping as any);
      broadcastChannelRef.current?.postMessage(ping);
      if (typeof window !== 'undefined' && (window as any).parent?.hubMesaBus) {
        try {
          (window as any).parent.hubMesaBus.publish(JSON.stringify(ping));
        } catch (e) {}
      }
    };
    sendPing();
    const interval = setInterval(sendPing, 8000);
    return () => clearInterval(interval);
  }, [currentUser?.name]);

  // IDs dos personagens de jogadores visíveis na Mesa de RPG (Global, independe de combates)
  const activeCombatPlayerIds = sessionPlayerIds;

  // Lista unificada: Personagens da campanha (sempre presentes conforme visibilidade global da Mesa) + NPCs específicos do combate ativo
  const allCharacters = useMemo(() => {
    const list: NPC[] = [];
    const seen = new Set<string>();
    const activePlayerSet = new Set(
      sessionPlayerIds && sessionPlayerIds.length > 0 ? sessionPlayerIds : players.map((p) => p.id)
    );

    // Personagens da campanha sempre mantidos e sincronizados conforme visibilidade global da Mesa
    for (const p of players) {
      const isMyChar = Boolean(
        currentUser &&
        (p.userId === currentUser.id ||
          p.ownerId === currentUser.id ||
          p.name === currentUser.name ||
          (p.playerName && p.playerName.trim().toLowerCase() === currentUser.name.trim().toLowerCase()))
      );
      if (p.characterType !== 'npc' && (activePlayerSet.has(p.id) || isMyChar) && !seen.has(p.id)) {
        seen.add(p.id);
        const preset = presetsState.status === 'ready' ? findHoundsPreset(p.id, p.name) : undefined;
        if (preset && preset.spells && preset.spells.length > 0 && (!p.spells || p.spells.length === 0)) {
          list.push({ ...p, spells: preset.spells });
        } else {
          list.push(p);
        }
      }
    }
    // NPCs específicos do combate ativo (apenas quando um combate real estiver ativo)
    if (!isNoCombat && activeCombat) {
      for (const n of activeCombat.npcs || []) {
        if (n.characterType !== 'player' && !seen.has(n.id)) {
          seen.add(n.id);
          const preset = presetsState.status === 'ready' ? findHoundsPreset(n.id, n.name) : undefined;
          if (preset && preset.spells && preset.spells.length > 0 && (!n.spells || n.spells.length === 0)) {
            list.push({ ...n, spells: preset.spells });
          } else {
            list.push(n);
          }
        }
      }
    }
    return list;
  }, [players, activeCombat, sessionPlayerIds, isNoCombat, currentUser, presetsState.status]);

  // Lista unificada de Personagens de Jogadores (para modais e recarga de recursos)
  const allPlayerCharacters = useMemo(() => {
    const map = new Map<string, NPC>();
    (players || []).forEach((p) => {
      if (p.characterType !== 'npc') map.set(p.id, p);
    });
    (allCharacters || []).forEach((c) => {
      if (c.characterType === 'player' || !c.characterType) {
        map.set(c.id, c);
      }
    });
    return Array.from(map.values());
  }, [players, allCharacters]);

  const [selectedNpcId, setSelectedNpcId] = useState<string>(() => {
    if (initialMesaViewState?.selectedNpcId) {
      return initialMesaViewState.selectedNpcId;
    }
    return allCharacters[0]?.id || '';
  });
  const selectedNpcIdRef = useRef<string>(selectedNpcId);
  selectedNpcIdRef.current = selectedNpcId;
  const sessionPlayerIdsRef = useRef<string[]>(sessionPlayerIds);
  sessionPlayerIdsRef.current = sessionPlayerIds;

  const [activeFilterInfo, setActiveFilterInfo] = useState<{ filter: string; count: number }>({
    filter: 'all',
    count: 1,
  });

  const selectedNpc = allCharacters.find((n: NPC) => n.id === selectedNpcId) || allCharacters[0];

  // Online Sync Status State
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('disconnected');
  const [currentRoom, setCurrentRoom] = useState<string>(onlineSyncService.getRoom());
  const [onlineRoomModalOpen, setOnlineRoomModalOpen] = useState(false);
  const [passDayModalOpen, setPassDayModalOpen] = useState(false);

  // Modals state
  const [combatManagerOpen, setCombatManagerOpen] = useState(false);
  const [conditionsCrudOpen, setConditionsCrudOpen] = useState(false);
  const [userAccountsModalOpen, setUserAccountsModalOpen] = useState(false);
  const [loginModalOpen, setLoginModalOpen] = useState<boolean>(() => {
    try {
      if (typeof window !== 'undefined' && window.parent && (window.parent as any).hubUser) {
        return false;
      }
      const saved = localStorage.getItem('hounds_active_user');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.id) return false;
      }
    } catch (e) {}
    return true;
  });
  const [damageModalNpc, setDamageModalNpc] = useState<NPC | null>(null);
  const [avatarModalNpc, setAvatarModalNpc] = useState<NPC | null>(null);
  const [weaponModalState, setWeaponModalState] = useState<{ isOpen: boolean; weapon?: Weapon | null }>({
    isOpen: false,
    weapon: null,
  });
  const [systemLogModalOpen, setSystemLogModalOpen] = useState(false);
  const [systemLogsCount, setSystemLogsCount] = useState(0);
  const [playerPermsModalOpen, setPlayerPermsModalOpen] = useState(false);
  const [playerPermsFocusCharId, setPlayerPermsFocusCharId] = useState<string | null>(null);

  const handleOpenPlayerPermissions = useCallback((characterId?: string) => {
    setPlayerPermsFocusCharId(characterId || null);
    setPlayerPermsModalOpen(true);
  }, []);

  const handleOpenFullNpcSheet = useCallback((npcId: string) => {
    setSelectedNpcId(npcId);
    setIsHomeScreen(false);
    setActiveViewMode('sheets');
  }, []);

  const handleOpenDamageCalculator = useCallback((npc: NPC) => {
    setDamageModalNpc(npc);
  }, []);
  const [combatPlayersModalOpen, setCombatPlayersModalOpen] = useState(false);
  const [activeDiceRoll, setActiveDiceRoll] = useState<DiceRollResult | null>(null);
  const [hideGmRolls, setHideGmRolls] = useState<boolean>(() => {
    try {
      return localStorage.getItem('gurps_hide_gm_rolls') === 'true';
    } catch {
      return false;
    }
  });

  const handleToggleHideGmRolls = () => {
    setHideGmRolls((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('gurps_hide_gm_rolls', String(next));
      } catch {}
      return next;
    });
  };
  const [editorUserIds, setEditorUserIds] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('gurps_combat_master_editors_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  });

  // View Mode: 'global' | 'sheets' | 'tactical'
  const [isLogCollapsed, setIsLogCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('hounds_log_collapsed') === 'true';
    } catch {
      return false;
    }
  });

  const handleToggleLogCollapse = useCallback(() => {
    setIsLogCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('hounds_log_collapsed', String(next));
      } catch {}
      return next;
    });
  }, []);

  const [activeViewMode, setActiveViewMode] = useState<ViewMode>(() => {
    if (!TACTICAL_MAP_ENABLED) return 'sheets';
    if (initialMesaViewState?.activeViewMode && ['global', 'sheets', 'tactical'].includes(initialMesaViewState.activeViewMode)) {
      return initialMesaViewState.activeViewMode;
    }
    return 'sheets';
  });
  const [isHomeScreen, setIsHomeScreen] = useState<boolean>(() => {
    if (initialMesaViewState && typeof initialMesaViewState.isHomeScreen === 'boolean') {
      return initialMesaViewState.isHomeScreen;
    }
    return true;
  });

  useEffect(() => {
    try {
      const storage = getMesaSessionStorage();
      if (storage) {
        storage.setItem(
          MESA_VIEW_STATE_KEY,
          JSON.stringify({
            isHomeScreen,
            activeViewMode,
            selectedNpcId,
          })
        );
      }
    } catch {}
  }, [isHomeScreen, activeViewMode, selectedNpcId]);

  useEffect(() => {
    const handleResetHome = (e: MessageEvent) => {
      if (e.data?.type === 'HOUNDS_RESET_MESA_HOME') {
        setIsHomeScreen(true);
        setActiveViewMode('sheets');
        try {
          getMesaSessionStorage()?.removeItem(MESA_VIEW_STATE_KEY);
        } catch {}
      }
    };
    window.addEventListener('message', handleResetHome);
    return () => window.removeEventListener('message', handleResetHome);
  }, []);

  // Editores alterados em outra aba
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== EDITORS_STORAGE_KEY) return;
      try {
        const next = JSON.parse(e.newValue || '[]');
        if (Array.isArray(next)) setEditorUserIds(next);
      } catch {}
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Troca de usuário no hub: o hub grava hounds_active_user, avisa por mensagem e dispara hub:user (js/gate.js)
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== 'hounds_active_user' || !e.newValue) return;
      try {
        const user = JSON.parse(e.newValue);
        if (user && user.id) setCurrentUser(user);
      } catch {}
    };
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      if (e.data?.type === 'HUB_USER_UPDATE' && e.data.user) setCurrentUser(e.data.user);
    };
    const onHubUser = (e: Event) => {
      const user = (e as CustomEvent).detail;
      if (user) setCurrentUser(user);
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('message', onMessage);
    let hubWindow: Window | null = null;
    try {
      if (window.parent && window.parent !== window) {
        hubWindow = window.parent;
        hubWindow.addEventListener('hub:user', onHubUser);
      }
    } catch {}
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('message', onMessage);
      try {
        hubWindow?.removeEventListener('hub:user', onHubUser);
      } catch {}
    };
  }, []);

  useEffect(() => {
    return systemLogger.subscribe((logs) => {
      setSystemLogsCount(logs.length);
    });
  }, []);

  // Tactical State do combate ativo
  const activeTacticalState: TacticalState = useMemo(() => {
    const raw = activeCombat?.tacticalState;
    const rawFog = raw?.fogMask;
    const fogMask =
      rawFog && (rawFog.base === 'revealed' || rawFog.base === 'hidden') && Array.isArray(rawFog.ops)
        ? rawFog
        : { base: 'revealed' as const, ops: [] };

    if (isNoCombat) {
      const legacyUrl =
        raw?.customImageUrl && raw.customImageUrl.trim() !== ''
          ? raw.customImageUrl
          : 'imagens/mapa-grima.jpg';
      const scenes: RoleplayScene[] = Array.isArray(raw?.roleplayScenes)
        ? raw.roleplayScenes
        : [
            {
              id: 'scene-default-grima',
              name: legacyUrl === 'imagens/mapa-grima.jpg' ? 'Mapa de Grima' : 'Imagem Principal',
              imageUrl: legacyUrl,
              imageWidth: raw?.mapImageWidth ?? 1600,
              imageHeight: raw?.mapImageHeight ?? 1200,
              fogMask,
              pins: Array.isArray(raw?.pins) ? raw.pins : [],
              notes: Array.isArray(raw?.notes) ? raw.notes : [],
            },
          ];

      const activeScene =
        scenes.find((s) => s.id === raw?.activeRoleplaySceneId) || scenes[0];

      const sceneFog =
        activeScene?.fogMask &&
        (activeScene.fogMask.base === 'revealed' || activeScene.fogMask.base === 'hidden') &&
        Array.isArray(activeScene.fogMask.ops)
          ? activeScene.fogMask
          : { base: 'revealed' as const, ops: [] };

      return {
        ...DEFAULT_TACTICAL_STATE,
        ...(raw || {}),
        backgroundKey: activeScene ? ('custom' as const) : ('dark' as const),
        customImageUrl: activeScene ? activeScene.imageUrl : '',
        mapImageWidth: activeScene?.imageWidth ?? 1600,
        mapImageHeight: activeScene?.imageHeight ?? 1200,
        mapImageX: 0,
        mapImageY: 0,
        mapRotation: 0,
        mapImageLocked: true,
        gridOpacity: 0,
        tokens: [],
        props: [],
        walls: [],
        doors: [],
        lights: [],
        terrainCells: [],
        markers: [],
        notes: Array.isArray(activeScene?.notes) ? activeScene.notes : [],
        pins: Array.isArray(activeScene?.pins) ? activeScene.pins : [],
        roleplayScenes: scenes,
        activeRoleplaySceneId: activeScene?.id,
        lastTokenPositions: {},
        fogMask: sceneFog,
      };
    }

    return {
      ...DEFAULT_TACTICAL_STATE,
      ...(raw || {}),
      tokens: Array.isArray(raw?.tokens) ? raw.tokens : [],
      props: Array.isArray(raw?.props) ? raw.props : [],
      walls: Array.isArray(raw?.walls) ? raw.walls : [],
      doors: Array.isArray(raw?.doors) ? raw.doors : [],
      lights: Array.isArray(raw?.lights) ? raw.lights : [],
      terrainCells: Array.isArray(raw?.terrainCells) ? raw.terrainCells : [],
      markers: Array.isArray(raw?.markers) ? raw.markers : [],
      notes: Array.isArray(raw?.notes) ? raw.notes : [],
      pins: Array.isArray(raw?.pins) ? raw.pins : [],
      lastTokenPositions:
        raw?.lastTokenPositions && typeof raw.lastTokenPositions === 'object'
          ? raw.lastTokenPositions
          : {},
      fogMask,
    };
  }, [activeCombat?.tacticalState, isNoCombat]);

  const saveStorageTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeTacticalStateRef = useRef<TacticalState>(activeTacticalState);
  activeTacticalStateRef.current = activeTacticalState;

  const handleUpdateTacticalState = (updated: Partial<TacticalState>) => {
    const currentActiveId = stateRef.current.activeCombatId;
    const baseCombats = stateRef.current.combats.length > 0 ? stateRef.current.combats : combats;
    const activeTargetCombat = baseCombats.find((c) => c.id === currentActiveId);
    if (!currentActiveId || !activeTargetCombat) return;
    const current = activeTacticalStateRef.current;
    const sanitizedUpdated: Partial<TacticalState> = { ...updated };
    if (sanitizedUpdated.hexSize !== undefined) {
      sanitizedUpdated.hexSize = clampHexSize(sanitizedUpdated.hexSize);
    }
    if (sanitizedUpdated.zoom !== undefined) {
      sanitizedUpdated.zoom = clampZoom(sanitizedUpdated.zoom);
    }

    let merged: TacticalState = {
      ...current,
      ...sanitizedUpdated,
    };

    // No modo Roleplay, pins, névoa (ocultar/revelar) e lembretes ficam salvos por imagem
    if (isEmptyCombat(activeTargetCombat)) {
      let nextScenes: RoleplayScene[] = Array.isArray(sanitizedUpdated.roleplayScenes)
        ? sanitizedUpdated.roleplayScenes
        : Array.isArray(current.roleplayScenes)
        ? current.roleplayScenes
        : [];

      const sceneSelectionChanged =
        sanitizedUpdated.roleplayScenes !== undefined ||
        sanitizedUpdated.activeRoleplaySceneId !== undefined;

      let nextActiveSceneId =
        sanitizedUpdated.activeRoleplaySceneId !== undefined
          ? sanitizedUpdated.activeRoleplaySceneId
          : current.activeRoleplaySceneId;

      if (nextActiveSceneId && !nextScenes.some((s) => s.id === nextActiveSceneId)) {
        nextActiveSceneId = nextScenes[0]?.id;
      } else if (!nextActiveSceneId && nextScenes.length > 0) {
        nextActiveSceneId = nextScenes[0].id;
      }

      if (!sceneSelectionChanged && nextActiveSceneId) {
        const hasSceneContentUpdate =
          sanitizedUpdated.pins !== undefined ||
          sanitizedUpdated.fogMask !== undefined ||
          sanitizedUpdated.notes !== undefined;

        if (hasSceneContentUpdate) {
          nextScenes = nextScenes.map((scene) => {
            if (scene.id !== nextActiveSceneId) return scene;
            return {
              ...scene,
              ...(sanitizedUpdated.pins !== undefined ? { pins: sanitizedUpdated.pins } : {}),
              ...(sanitizedUpdated.fogMask !== undefined ? { fogMask: sanitizedUpdated.fogMask } : {}),
              ...(sanitizedUpdated.notes !== undefined ? { notes: sanitizedUpdated.notes } : {}),
            };
          });
        }
      }

      const activeScene = nextScenes.find((s) => s.id === nextActiveSceneId) || nextScenes[0];
      const activeSceneFog =
        activeScene?.fogMask &&
        (activeScene.fogMask.base === 'revealed' || activeScene.fogMask.base === 'hidden') &&
        Array.isArray(activeScene.fogMask.ops)
          ? activeScene.fogMask
          : { base: 'revealed' as const, ops: [] };

      merged = {
        ...merged,
        backgroundKey: activeScene ? 'custom' : 'dark',
        customImageUrl: activeScene ? activeScene.imageUrl : '',
        mapImageWidth: activeScene?.imageWidth ?? 1600,
        mapImageHeight: activeScene?.imageHeight ?? 1200,
        mapImageX: 0,
        mapImageY: 0,
        mapRotation: 0,
        mapImageLocked: true,
        gridOpacity: 0,
        tokens: [],
        markers: [],
        fogMask: activeSceneFog,
        pins: Array.isArray(activeScene?.pins) ? activeScene.pins : [],
        notes: Array.isArray(activeScene?.notes) ? activeScene.notes : [],
        roleplayScenes: nextScenes,
        activeRoleplaySceneId: activeScene?.id,
      };
    }

    activeTacticalStateRef.current = merged;
    const updatedCombats = baseCombats.map((c) =>
      c.id === currentActiveId ? { ...c, tacticalState: merged } : c
    );
    stateRef.current.combats = updatedCombats;
    setCombats(updatedCombats);
    // A persistência no localStorage é feita pelo ponto único com debounce em useEffect([combats])
    broadcastSync(updatedCombats);
  };

  // Broadcast efêmero para prévia de medição instantânea ("Para todos") — nunca grava no banco
  const handleBroadcastRulerPreview = useCallback((preview: TacticalRulerPreview) => {
    const clientId = onlineSyncService.getClientId();
    const payload = {
      type: 'RULER_PREVIEW' as const,
      clientId,
      sourceId: clientId,
      preview: { ...preview, clientId },
      timestamp: Date.now(),
    };
    try {
      broadcastChannelRef.current?.postMessage(payload);
    } catch {}
    try {
      onlineSyncService.sendPayloadImmediate(payload as any);
    } catch {}
    try {
      const bus = (window as any).parent?.hubMesaBus;
      if (bus && typeof bus.publish === 'function') {
        bus.publish(JSON.stringify(payload));
      }
    } catch {}
  }, []);

  // Broadcast efêmero para "Piscar / Ping" no mapa (duplo clique de qualquer usuário — aparece para todos)
  const handleBroadcastMapPing = useCallback((ping: TacticalMapPing) => {
    const clientId = onlineSyncService.getClientId();
    const payload = {
      type: 'MAP_PING' as const,
      clientId,
      sourceId: clientId,
      ping: { ...ping, clientId },
      timestamp: Date.now(),
    };
    try {
      broadcastChannelRef.current?.postMessage(payload);
    } catch {}
    try {
      onlineSyncService.sendPayloadImmediate(payload as any);
    } catch {}
    try {
      const bus = (window as any).parent?.hubMesaBus;
      if (bus && typeof bus.publish === 'function') {
        bus.publish(JSON.stringify(payload));
      }
    } catch {}
  }, []);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const broadcastChannelRef = useRef<BroadcastChannel | null>(null);

  const currentUserRef = useRef<UserAccount | null>(currentUser);
  currentUserRef.current = currentUser;
  const fetchSupabaseRollsRef = useRef<(() => void) | null>(null);
  const seenRollIdsRef = useRef<Set<string>>(new Set());

  const wakeAndSyncSystem = useCallback(() => {
    try {
      const bus = (typeof window !== 'undefined' && ((window as any).parent?.hubMesaBus || (window as any).hubMesaBus));
      if (bus && typeof bus.wake === 'function') {
        bus.wake();
      }
    } catch (e) {}
    onlineSyncService.checkAndResync();
    if (fetchSupabaseRollsRef.current) {
      try {
        fetchSupabaseRollsRef.current();
      } catch (e) {}
    }
  }, []);

  const lastLocalEditTimestampRef = useRef<number>(0);
  const lastAppliedRemoteTimestampRef = useRef<number>(0);

  const stateRef = useRef({ combats, conditions, users, activeCombatId, players, sessionPlayerIds, editorUserIds });
  const combatsPoolRef = useRef<Record<string, { npcs: NPC[]; events: ActionLogEntry[] }>>((() => {
    const pool: Record<string, { npcs: NPC[]; events: ActionLogEntry[] }> = {};
    try {
      const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
      if (Array.isArray(stored)) {
        stored.forEach((c: any) => {
          if (c && c.id && c.id !== 'combat-vazio' && Array.isArray(c.npcs) && c.npcs.length > 0) {
            pool[c.id] = { npcs: c.npcs, events: c.events || [] };
          }
        });
      }
      const snaps = JSON.parse(localStorage.getItem('hounds_mesa_snapshots_v1') || '[]');
      if (Array.isArray(snaps)) {
        snaps.forEach((s: any) => {
          const list = s?.data?.combats || s?.combats || [];
          if (Array.isArray(list)) {
            list.forEach((c: any) => {
              if (c && c.id && c.id !== 'combat-vazio' && Array.isArray(c.npcs) && c.npcs.length > 0 && !pool[c.id]) {
                pool[c.id] = { npcs: c.npcs, events: c.events || [] };
              }
            });
          }
        });
      }
    } catch (e) {}
    if (typeof window !== 'undefined') {
      (window as any)._houndsCombatsPool = pool;
    }
    return pool;
  })());

  useEffect(() => {
    combats.forEach((c) => {
      if (c && c.id && c.id !== 'combat-vazio' && Array.isArray(c.npcs) && c.npcs.length > 0) {
        combatsPoolRef.current[c.id] = {
          npcs: c.npcs,
          events: c.events || []
        };
      }
    });
  }, []);

  useEffect(() => {
    stateRef.current = { combats, conditions, users, activeCombatId, players, sessionPlayerIds, editorUserIds };
  }, [combats, conditions, users, activeCombatId, players, sessionPlayerIds, editorUserIds]);

  // Broadcast function: Syncs to local tabs (BroadcastChannel) AND online cross-browser (MQTT WebSocket & Supabase)
  const broadcastSync = (
    updatedCombats?: Combat[],
    updatedConditions?: ConditionDefinition[],
    updatedUsers?: UserAccount[],
    updatedActiveCombatId?: string,
    updatedPlayers?: NPC[],
    updatedNpc?: NPC,
    isImmediate?: boolean,
    isFullSnapshot?: boolean,
    updatedSessionPlayerIds?: string[]
  ) => {
    const editTimestamp = updatedNpc?.updatedAt || Date.now();
    lastLocalEditTimestampRef.current = editTimestamp;

    const finalCombats = updatedCombats || stateRef.current.combats;
    const finalConditions = updatedConditions || stateRef.current.conditions;
    const finalUsers = updatedUsers || stateRef.current.users;
    const finalActiveCombat =
      updatedActiveCombatId !== undefined ? updatedActiveCombatId : stateRef.current.activeCombatId;
    const finalPlayers = updatedPlayers || stateRef.current.players;
    const finalSessionPlayerIds = updatedSessionPlayerIds || sessionPlayerIdsRef.current;

    // Guarda NPCs no pool para qualquer combate com NPCs carregados
    finalCombats.forEach((c) => {
      if (c && c.id && c.id !== 'combat-vazio' && Array.isArray(c.npcs) && c.npcs.length > 0) {
        combatsPoolRef.current[c.id] = {
          npcs: c.npcs,
          events: c.events || []
        };
      }
    });

    const sanitizedUsers = sanitizeUsersForSync(finalUsers);
    const sanitizedUpdatedNpc = updatedNpc ? sanitizeNpcForSync(updatedNpc) : undefined;

    // Otimizacao Online: Envia pacote enxuto para rede e banco (salvo quando isFullSnapshot for true)
    const lightweightCombats = isFullSnapshot
      ? finalCombats.map(sanitizeCombatForSync)
      : finalCombats.map((c) => {
          if (c.id === finalActiveCombat) {
            const pooled = combatsPoolRef.current[c.id];
            const npcs = (c.npcs && c.npcs.length > 0) ? c.npcs : (pooled ? pooled.npcs : []);
            const events = (c.events && c.events.length > 0) ? c.events : (pooled ? pooled.events : (c.events || []));
            return sanitizeCombatForSync({ ...c, npcs, events, totalNpcs: npcs.length });
          }
          const poolCount = combatsPoolRef.current[c.id]?.npcs?.length;
          const count = poolCount != null ? poolCount : (c.totalNpcs != null ? c.totalNpcs : (c.npcs?.length || 0));
          return {
            ...c,
            totalNpcs: count,
            npcs: [],
            events: []
          };
        });

    systemLogger.addLog('SYNC_SEND', 'Sincronização enviada (Broadcast & MQTT)', {
      combatsCount: lightweightCombats.length,
      playersCount: finalPlayers.length,
      editTimestamp,
      npcName: sanitizedUpdatedNpc?.name,
    });

    // Se houver um NPC específico alterado, envia SYNC_NPC em tempo real (1.5 KB, imediato)
    if (sanitizedUpdatedNpc) {
      try {
        broadcastChannelRef.current?.postMessage({
          type: 'SYNC_NPC',
          sourceId: onlineSyncService.getClientId(),
          timestamp: editTimestamp,
          npc: sanitizedUpdatedNpc,
        });
      } catch (e) {}

      onlineSyncService.sendPayloadImmediate({
        type: 'SYNC_NPC',
        timestamp: editTimestamp,
        npc: sanitizedUpdatedNpc,
      });

      if (typeof window !== 'undefined' && (window as any).parent?.hubMesaBus) {
        try {
          (window as any).parent.hubMesaBus.publish(
            JSON.stringify({
              type: 'SYNC_NPC',
              npc: sanitizedUpdatedNpc,
              timestamp: editTimestamp,
            })
          );
        } catch (e) {}
      }
    }

    // E sincroniza o estado global via Broadcast, MQTT e Supabase
    try {
      broadcastChannelRef.current?.postMessage({
        type: 'SYNC_STATE',
        sourceId: onlineSyncService.getClientId(),
        timestamp: editTimestamp,
        combats: lightweightCombats,
        conditions: finalConditions,
        users: sanitizedUsers,
        activeCombatId: finalActiveCombat,
        players: finalPlayers.map(sanitizeNpcForSync),
        sessionPlayerIds: finalSessionPlayerIds,
        deletedCombatIds: getDeletedCombatIds(),
      });
    } catch (e) {}

    const fullPayload: RemoteSyncPayload = {
      type: 'SYNC_FULL',
      clientId: onlineSyncService.getClientId(),
      timestamp: editTimestamp,
      combats: lightweightCombats,
      conditions: finalConditions,
      users: sanitizedUsers,
      activeCombatId: finalActiveCombat,
      players: finalPlayers.map(sanitizeNpcForSync),
      sessionPlayerIds: finalSessionPlayerIds,
      deletedCombatIds: getDeletedCombatIds(),
    };

    if (isImmediate) {
      onlineSyncService.sendPayloadImmediate(fullPayload);
    } else {
      onlineSyncService.sendPayload(fullPayload);
    }

    if (typeof window !== 'undefined' && (window as any).parent?.hubMesaBus) {
      try {
        (window as any).parent.hubMesaBus.publish(JSON.stringify(fullPayload));
      } catch (e) {}
    }
  };

  // Connect online sync on mount
  useEffect(() => {
    onlineSyncService.connect();
    hubAudio().init(onlineSyncService.getClientId(), (payload) => {
      onlineSyncService.sendPayloadImmediate(payload as any);
    });

    const unsubStatus = onlineSyncService.onStatusChange((status) => {
      setSyncStatus(status);
    });

    const handleIncomingSync = (payload: RemoteSyncPayload) => {
      const myClientId = onlineSyncService.getClientId();
      if ((payload as any).sourceId && (payload as any).sourceId === myClientId) return;
      if (payload.clientId && payload.clientId === myClientId) return;
      if ((payload as any).userName) markUserOnline((payload as any).userName);
      if ((payload as any).authorName) markUserOnline((payload as any).authorName);
      if ((payload as any).type === 'PRESENCE_PING') return;
      if ((payload as any).type === 'RULER_PREVIEW' && (payload as any).preview) {
        window.dispatchEvent(new CustomEvent('hounds_ruler_preview', { detail: (payload as any).preview }));
        return;
      }

      if ((payload as any).type === 'MAP_PING' && (payload as any).ping) {
        window.dispatchEvent(new CustomEvent('hounds_map_ping', { detail: (payload as any).ping }));
        return;
      }
      if ((payload as any).type?.startsWith('AUDIO_STREAM_') || (payload as any).type?.startsWith('RTC_')) {
        hubAudio().handleSignalMessage(payload);
        return;
      }

      if ((payload as any).type === 'SYNC_SNAPSHOT_RESTORED') {
        const snapName = (payload as any).snapshotName || 'Retrato da Mesa';
        systemLogger.addLog('SYNC_RECV', `Retrato restaurado na mesa: ${snapName}`);
        return;
      }

      if ((payload as any).type === 'SYNC_SNAPSHOTS_LIST' && Array.isArray((payload as any).snapshots)) {
        const remoteSnaps = (payload as any).snapshots;
        try {
          localStorage.setItem('hounds_mesa_snapshots_v1', JSON.stringify(remoteSnaps));
          window.dispatchEvent(new StorageEvent('storage', { key: 'hounds_mesa_snapshots_v1', newValue: JSON.stringify(remoteSnaps) }));
        } catch (e) {}
        return;
      }

      if ((payload as any).type === 'SYNC_DICE_ROLL' && (payload as any).rollData) {
        const rollObj = (payload as any).rollData;
        const entry = (payload as any).logEntry;
        const rollId = rollObj.id || entry?.id;

        const alreadyPlayed = rollId && seenRollIdsRef.current.has(rollId);
        if (rollId) {
          seenRollIdsRef.current.add(rollId);
          if (seenRollIdsRef.current.size > 200) {
            const first = seenRollIdsRef.current.values().next().value;
            if (first) seenRollIdsRef.current.delete(first);
          }
        }

        if (!alreadyPlayed) {
          setActiveDiceRoll(rollObj);
        }

        if (entry) {
          const cId = entry.combatId || stateRef.current.activeCombatId;
          const charId = entry.npcId;

          if (charId) {
            setPlayers((prev) =>
              prev.map((p) =>
                p.id === charId ? { ...p, history: [entry, ...(p.history || []).filter((h) => h.id !== entry.id)].slice(0, MAX_NPC_HISTORY) } : p
              )
            );
          }

          // SEMPRE adiciona ao log global da Mesa
          setSessionEvents((prev) => [entry, ...(prev || []).filter((e) => e.id !== entry.id)]);

          setCombats((prev) =>
            prev.map((c) => {
              const matchesCombat = !cId || c.id === cId;
              const hasNpc = charId && (c.npcs || []).some((n) => n.id === charId);
              if (!matchesCombat && !hasNpc) return c;

              const updatedNpcs = charId
                ? (c.npcs || []).map((n) =>
                    n.id === charId ? { ...n, history: [entry, ...(n.history || []).filter((h) => h.id !== entry.id)].slice(0, MAX_NPC_HISTORY) } : n
                  )
                : c.npcs;

              const updatedEvents = matchesCombat
                ? [entry, ...(c.events || []).filter((e) => e.id !== entry.id)]
                : (c.events || []);

              return {
                ...c,
                npcs: updatedNpcs,
                events: updatedEvents,
              };
            })
          );
        }
        return;
      }

      if ((payload as any).type === 'SYNC_ENTRY_COMMENT' && (payload as any).entryId) {
        const { entryId, npcId, comment, timestamp } = payload as any;
        const now = timestamp || Date.now();

        setSessionEvents((prev) =>
          (prev || []).map((e) => (e.id === entryId ? { ...e, comment } : e))
        );

        setPlayers((prev) =>
          prev.map((p) => {
            const has = (p.history || []).some((h) => h.id === entryId) || (npcId && p.id === npcId);
            return has
              ? {
                  ...p,
                  history: (p.history || []).map((h) => (h.id === entryId ? { ...h, comment } : h)),
                  updatedAt: now,
                }
              : p;
          })
        );
        setCombats((prev) =>
          prev.map((c) => {
            const evHas = (c.events || []).some((e) => e.id === entryId);
            const npcsHas = (c.npcs || []).some(
              (n) => (n.history || []).some((h) => h.id === entryId) || (npcId && n.id === npcId)
            );
            if (!evHas && !npcsHas) return c;
            return {
              ...c,
              events: evHas
                ? (c.events || []).map((e) => (e.id === entryId ? { ...e, comment } : e))
                : c.events,
              npcs: npcsHas
                ? (c.npcs || []).map((n) => {
                    const has = (n.history || []).some((h) => h.id === entryId) || (npcId && n.id === npcId);
                    return has
                      ? {
                          ...n,
                          history: (n.history || []).map((h) => (h.id === entryId ? { ...h, comment } : h)),
                          updatedAt: now,
                        }
                      : n;
                  })
                : c.npcs,
            };
          })
        );

        Object.keys(combatsPoolRef.current).forEach((cid) => {
          const pool = combatsPoolRef.current[cid];
          if (pool) {
            pool.events = (pool.events || []).map((e) => (e.id === entryId ? { ...e, comment } : e));
            pool.npcs = (pool.npcs || []).map((n) => ({
              ...n,
              history: (n.history || []).map((h) => (h.id === entryId ? { ...h, comment } : h)),
            }));
          }
        });

        return;
      }

      if ((payload as any).type === 'SYNC_ENTRY_DELETE' && (payload as any).entryId) {
        const delId = (payload as any).entryId;
        addDeletedLogEntryId(delId);
        setSessionEvents((prev) => (prev || []).filter((e) => e.id !== delId));
        setPlayers((prev) =>
          prev.map((p) => ({
            ...p,
            history: (p.history || []).filter((h) => h.id !== delId),
          }))
        );
        setCombats((prev) =>
          prev.map((c) => ({
            ...c,
            events: (c.events || []).filter((e) => e.id !== delId),
            npcs: (c.npcs || []).map((n) => ({
              ...n,
              history: (n.history || []).filter((h) => h.id !== delId),
            })),
          }))
        );
        Object.keys(combatsPoolRef.current).forEach((cid) => {
          const pool = combatsPoolRef.current[cid];
          if (pool) {
            pool.events = (pool.events || []).filter((e) => e.id !== delId);
            pool.npcs = (pool.npcs || []).map((n) => ({
              ...n,
              history: (n.history || []).filter((h) => h.id !== delId),
            }));
          }
        });
        return;
      }

      if ((payload as any).type === 'SYNC_LOG_CLEAR') {
        const clearTime = (payload as any).timestamp || Date.now();
        try {
          localStorage.setItem('gurps_log_cleared_before_timestamp', String(clearTime));
          localStorage.removeItem('gurps_session_events_v1');
        } catch (e) {}
        setSessionEvents([]);
        setPlayers((prev) =>
          prev.map((p) => ({
            ...p,
            history: [],
            updatedAt: clearTime,
          }))
        );
        setCombats((prev) =>
          prev.map((c) => ({
            ...c,
            events: [],
            npcs: (Array.isArray(c.npcs) ? c.npcs : []).map((n) => ({ ...n, history: [], updatedAt: clearTime })),
          }))
        );
        Object.keys(combatsPoolRef.current).forEach((cid) => {
          const pool = combatsPoolRef.current[cid];
          if (pool) {
            pool.events = [];
            pool.npcs = (pool.npcs || []).map((n) => ({ ...n, history: [] }));
          }
        });
        return;
      }

      if ((payload as any).type === 'SYNC_EDITORS' && Array.isArray((payload as any).editorUserIds)) {
        const ids = (payload as any).editorUserIds;
        setEditorUserIds(ids);
        try {
          localStorage.setItem(EDITORS_STORAGE_KEY, JSON.stringify(ids));
        } catch {}
        return;
      }

      if (payload.type === 'SYNC_ROUND' && payload.combatId !== undefined) {
        const combatId = payload.combatId;
        const newRound = payload.round ?? 0;
        const updated = stateRef.current.combats.map((c) =>
          c.id === combatId ? { ...c, currentRound: newRound, round: newRound } : c
        );
        stateRef.current.combats = updated;
        setCombats(updated);
        systemLogger.addLog('SYNC_RECV', `Rodada do combate atualizada para ${newRound} em tempo real`);
        return;
      }

      // 1. Mensagem de NPC individual em tempo real (hiper-rápida, 0 debounce)
      if (payload.type === 'SYNC_NPC' && payload.npc) {
        const incomingNpc = payload.npc;
        const msgTime = payload.timestamp || 0;

        let playersChanged = false;
        let combatsChanged = false;

        let nextPlayers = stateRef.current.players;
        if (nextPlayers.some((p) => p.id === incomingNpc.id)) {
          const res = mergeNpcLists(nextPlayers, [incomingNpc]);
          if (res.changed) {
            nextPlayers = res.merged;
            playersChanged = true;
          }
        } else if (incomingNpc.characterType === 'player') {
          nextPlayers = [...nextPlayers, incomingNpc];
          playersChanged = true;
        }

        let nextCombats = stateRef.current.combats;
        let foundInCombats = false;
        nextCombats = nextCombats.map((c) => {
          if (Array.isArray(c.npcs) && c.npcs.some((n) => n.id === incomingNpc.id)) {
            foundInCombats = true;
            return {
              ...c,
              npcs: mergeNpcLists(c.npcs, [incomingNpc]).merged,
            };
          }
          if (c.id === stateRef.current.activeCombatId && incomingNpc.characterType !== 'player') {
            foundInCombats = true;
            return {
              ...c,
              npcs: mergeNpcLists(c.npcs || [], [incomingNpc]).merged,
            };
          }
          return c;
        });
        if (foundInCombats) combatsChanged = true;

        // Atualiza combatsPoolRef
        Object.keys(combatsPoolRef.current).forEach((cbId) => {
          const poolEntry = combatsPoolRef.current[cbId];
          if (poolEntry && Array.isArray(poolEntry.npcs)) {
            const idx = poolEntry.npcs.findIndex((n) => n.id === incomingNpc.id);
            if (idx >= 0) {
              poolEntry.npcs[idx] = incomingNpc;
            } else if (incomingNpc.characterType !== 'player' && cbId === stateRef.current.activeCombatId) {
              poolEntry.npcs.push(incomingNpc);
            }
          }
        });

        if (playersChanged) {
          stateRef.current.players = nextPlayers;
          setPlayers(nextPlayers);
          try {
            localStorage.setItem(PLAYERS_STORAGE_KEY, JSON.stringify(nextPlayers));
          } catch (e) {}
        }
        if (combatsChanged) {
          stateRef.current.combats = nextCombats;
          setCombats(nextCombats);
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(nextCombats));
          } catch (e) {}
        }

        if (playersChanged || combatsChanged) {
          systemLogger.addLog(
            'SYNC_RECV',
            `Ficha de "${incomingNpc.name}" atualizada em tempo real (${payload.clientId?.slice(0, 10)}...)`,
            {
              isVisibleToPlayer: incomingNpc.isVisibleToPlayer,
              parryCount: incomingNpc.turnActions?.parryCount ?? 0,
              dodgeCount: incomingNpc.turnActions?.dodgeCount ?? 0,
              blockCount: incomingNpc.turnActions?.blockCount ?? 0,
              msgTime,
            }
          );
        }
        return;
      }

      if (payload.type === 'SYNC_MASTER_ORDER' && Array.isArray(payload.customOrder)) {
        const newOrder = payload.customOrder;
        setLocalMasterOrder(newOrder);
        try {
          localStorage.setItem('gurps_mesa_master_order_v1', JSON.stringify(newOrder));
        } catch {}
        if (payload.combatId) {
          setCombats((prev) =>
            prev.map((c) => (c.id === payload.combatId ? { ...c, customOrder: newOrder } : c))
          );
        }
        systemLogger.addLog('SYNC_RECV', `Ordem do Mestre sincronizada em tempo real (${newOrder.length} combatentes)`);
        return;
      }

      if ((payload as any).type === 'SYNC_ACTIVE_COMBAT') {
        const targetId = (payload as any).activeCombatId !== undefined ? (payload as any).activeCombatId : '';
        let currentCombats = stateRef.current.combats;
        const incomingCombats: Combat[] = Array.isArray((payload as any).combats) ? [...(payload as any).combats] : [];
        if ((payload as any).activeCombat && (payload as any).activeCombat.id) {
          const ac = (payload as any).activeCombat;
          if (Array.isArray(ac.npcs) && ac.npcs.length > 0) {
            combatsPoolRef.current[ac.id] = { npcs: ac.npcs, events: ac.events || [] };
          }
          const exIdx = incomingCombats.findIndex((c) => c.id === ac.id);
          if (exIdx >= 0) incomingCombats[exIdx] = { ...incomingCombats[exIdx], ...ac };
          else incomingCombats.push(ac);
        }
        if (incomingCombats.length > 0) {
          const res = mergeCombats(stateRef.current.combats, incomingCombats);
          if (res.changed) {
            currentCombats = res.merged;
            stateRef.current.combats = res.merged;
            setCombats(res.merged);
          }
        }
        stateRef.current.activeCombatId = targetId;
        setActiveCombatId(targetId);
        setIsHomeScreen(false);
        try {
          localStorage.setItem(ACTIVE_COMBAT_KEY, JSON.stringify(targetId));
        } catch (e) {}

        if (targetId) {
          let targetCombat = currentCombats.find((c) => c.id === targetId);
          // Se não encontrou o combate ativo ou se está sem NPCs, recupera do pool, do localStorage ou snapshots
          if (!targetCombat || !targetCombat.npcs || targetCombat.npcs.length === 0) {
            let recoveredNpcs: NPC[] = [];
            let recoveredEvents: ActionLogEntry[] = [];
            let recoveredName = targetCombat?.name;

            const pooled = combatsPoolRef.current[targetId];
            if (pooled && Array.isArray(pooled.npcs) && pooled.npcs.length > 0) {
              recoveredNpcs = pooled.npcs;
              recoveredEvents = pooled.events || [];
            } else {
              try {
                const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
                if (Array.isArray(stored)) {
                  const f = stored.find((c: any) => c.id === targetId);
                  if (f && Array.isArray(f.npcs) && f.npcs.length > 0) {
                    recoveredNpcs = f.npcs;
                    recoveredEvents = f.events || [];
                    if (!recoveredName) recoveredName = f.name;
                  }
                }
              } catch (e) {}
              if (recoveredNpcs.length === 0) {
                try {
                  const snaps = JSON.parse(localStorage.getItem('hounds_mesa_snapshots_v1') || '[]');
                  if (Array.isArray(snaps)) {
                    for (const s of snaps) {
                      const list = s?.data?.combats || s?.combats || [];
                      if (Array.isArray(list)) {
                        const f = list.find((c: any) => c.id === targetId);
                        if (f && Array.isArray(f.npcs) && f.npcs.length > 0) {
                          recoveredNpcs = f.npcs;
                          recoveredEvents = f.events || [];
                          if (!recoveredName) recoveredName = f.name;
                          break;
                        }
                      }
                    }
                  }
                } catch (e) {}
              }
            }

            if (recoveredNpcs.length > 0) {
              combatsPoolRef.current[targetId] = { npcs: recoveredNpcs, events: recoveredEvents };
              currentCombats = currentCombats.map((c) => {
                if (c.id === targetId) {
                  return {
                    ...c,
                    npcs: recoveredNpcs,
                    events: recoveredEvents.length > 0 ? recoveredEvents : c.events,
                    totalNpcs: recoveredNpcs.length,
                  };
                }
                return c;
              });
              if (!currentCombats.some((c) => c.id === targetId)) {
                currentCombats = [
                  ...currentCombats,
                  {
                    id: targetId,
                    name: recoveredName || targetId,
                    isActive: true,
                    npcs: recoveredNpcs,
                    events: recoveredEvents,
                    totalNpcs: recoveredNpcs.length,
                  } as Combat,
                ];
              }
              stateRef.current.combats = currentCombats;
              setCombats(currentCombats);
              targetCombat = currentCombats.find((c) => c.id === targetId);
            } else {
              onlineSyncService.requestSync();
            }
          }

          if (targetCombat) {
            const curUser = currentUserRef.current;
            const myChar = (stateRef.current.players || []).find(
              (p) =>
                curUser &&
                (p.userId === curUser.id ||
                  p.ownerId === curUser.id ||
                  p.name === curUser.name ||
                  (p.playerName && p.playerName.trim().toLowerCase() === curUser.name.trim().toLowerCase()))
            ) || targetCombat.npcs?.find(
              (n) =>
                curUser &&
                (n.userId === curUser.id ||
                  n.ownerId === curUser.id ||
                  n.name === curUser.name ||
                  (n.playerName && n.playerName.trim().toLowerCase() === curUser.name.trim().toLowerCase()))
            );
            if (myChar) {
              selectedNpcIdRef.current = myChar.id;
              setSelectedNpcId(myChar.id);
            } else if (targetCombat.npcs && targetCombat.npcs.length > 0) {
              selectedNpcIdRef.current = targetCombat.npcs[0].id;
              setSelectedNpcId(targetCombat.npcs[0].id);
            } else if (stateRef.current.players && stateRef.current.players.length > 0) {
              selectedNpcIdRef.current = stateRef.current.players[0].id;
              setSelectedNpcId(stateRef.current.players[0].id);
            }
          }
        } else {
          // Sem combate ativo: seleciona o personagem do jogador na lista de personagens
          const curUser = currentUserRef.current;
          const myPlayerChar = (stateRef.current.players || []).find(
            (p) =>
              curUser &&
              (p.userId === curUser.id ||
                p.ownerId === curUser.id ||
                p.name === curUser.name ||
                (p.playerName && p.playerName.trim().toLowerCase() === curUser.name.trim().toLowerCase()))
          );
          if (myPlayerChar) {
            selectedNpcIdRef.current = myPlayerChar.id;
            setSelectedNpcId(myPlayerChar.id);
          } else if (stateRef.current.players.length > 0) {
            selectedNpcIdRef.current = stateRef.current.players[0].id;
            setSelectedNpcId(stateRef.current.players[0].id);
          }
        }
        return;
      }

      if (payload.type === 'SYNC_FULL') {
        const msgTime = payload.timestamp || 0;

        let playersChanged = false;
        let combatsChanged = false;
        let nextPlayers = stateRef.current.players;
        let nextCombats = stateRef.current.combats;

        if (payload.players && Array.isArray(payload.players) && payload.players.length > 0) {
          const validPlayers = payload.players.filter((p) => p && p.characterType !== 'npc');
          const res = mergeNpcLists(stateRef.current.players, validPlayers);
          if (res.changed) {
            nextPlayers = res.merged.filter((p) => p && p.characterType !== 'npc');
            playersChanged = true;
          }
        }

        if (payload.combats && Array.isArray(payload.combats) && payload.combats.length > 0) {
          const res = mergeCombats(stateRef.current.combats, payload.combats, payload.deletedCombatIds);
          if (res.changed) {
            nextCombats = res.merged;
            combatsChanged = true;
          }
        }

        if (playersChanged) {
          stateRef.current.players = nextPlayers;
          setPlayers(nextPlayers);
        }
        if (combatsChanged) {
          stateRef.current.combats = nextCombats;
          setCombats(nextCombats);
        }

        // Armazena no pool qualquer combate recebido com NPCs carregados
        nextCombats.forEach((c) => {
          if (c && c.id && c.id !== 'combat-vazio' && Array.isArray(c.npcs) && c.npcs.length > 0) {
            combatsPoolRef.current[c.id] = {
              npcs: c.npcs,
              events: c.events || []
            };
          }
        });

        if (playersChanged || combatsChanged) {
          systemLogger.addLog(
            'SYNC_RECV',
            `Atualização remota mesclada com sucesso (${payload.clientId?.slice(0, 10)}...)`,
            { playersChanged, combatsChanged, msgTime }
          );
        }

        if (payload.conditions && Array.isArray(payload.conditions) && payload.conditions.length > 0) {
          if (payload.conditions.length !== stateRef.current.conditions.length) {
            stateRef.current.conditions = payload.conditions;
            setConditions(payload.conditions);
          }
        }
        if (payload.users && Array.isArray(payload.users) && payload.users.length > 0) {
          setUsers((prevUsers) => {
            const map = new Map<string, UserAccount>();
            prevUsers.forEach((u) => map.set(u.id, u));
            payload.users!.forEach((u) => {
              map.set(u.id, u);
            });
            return Array.from(map.values());
          });
        }

        if (Array.isArray((payload as any).sessionPlayerIds)) {
          const sIds = (payload as any).sessionPlayerIds;
          stateRef.current.sessionPlayerIds = sIds;
          sessionPlayerIdsRef.current = sIds;
          setSessionPlayerIds(sIds);
          try {
            localStorage.setItem(SESSION_VISIBLE_PLAYERS_KEY, JSON.stringify(sIds));
          } catch (e) {}
        }

        const effectiveActiveId = payload.activeCombatId !== undefined ? payload.activeCombatId : stateRef.current.activeCombatId;
        const activeCombatIdChanged = payload.activeCombatId !== undefined && payload.activeCombatId !== stateRef.current.activeCombatId;

        if (activeCombatIdChanged) {
          stateRef.current.activeCombatId = effectiveActiveId;
          setActiveCombatId(effectiveActiveId);
          setIsHomeScreen(false);
          try {
            localStorage.setItem(ACTIVE_COMBAT_KEY, JSON.stringify(effectiveActiveId));
          } catch (e) {}
        }

        if (effectiveActiveId) {
          const newActiveCombat = nextCombats.find((c) => c.id === effectiveActiveId);
          if (newActiveCombat) {
            const curSelectedId = selectedNpcIdRef.current;
            const curUser = currentUserRef.current;
            const currentSelectedValid = (newActiveCombat.npcs || []).some((n) => n.id === curSelectedId) ||
              (nextPlayers || []).some((p) => p.id === curSelectedId);
            if (!currentSelectedValid || activeCombatIdChanged) {
              const myChar = (nextPlayers || []).find(
                (p) =>
                  curUser &&
                  (p.userId === curUser.id ||
                    p.ownerId === curUser.id ||
                    p.name === curUser.name ||
                    (p.playerName && p.playerName.trim().toLowerCase() === curUser.name.trim().toLowerCase()))
              ) || newActiveCombat.npcs?.find(
                (n) =>
                  curUser &&
                  (n.userId === curUser.id ||
                    n.ownerId === curUser.id ||
                    n.name === curUser.name ||
                    (n.playerName && n.playerName.trim().toLowerCase() === curUser.name.trim().toLowerCase()))
              );
              if (myChar) {
                selectedNpcIdRef.current = myChar.id;
                setSelectedNpcId(myChar.id);
              } else if (newActiveCombat.npcs && newActiveCombat.npcs.length > 0) {
                selectedNpcIdRef.current = newActiveCombat.npcs[0].id;
                setSelectedNpcId(newActiveCombat.npcs[0].id);
              } else if (nextPlayers && nextPlayers.length > 0) {
                selectedNpcIdRef.current = nextPlayers[0].id;
                setSelectedNpcId(nextPlayers[0].id);
              }
            }
          }
        } else {
          const curSelectedId = selectedNpcIdRef.current;
          const curUser = currentUserRef.current;
          const currentSelectedValid = (nextPlayers || []).some((p) => p.id === curSelectedId);
          if (!currentSelectedValid || activeCombatIdChanged) {
            const myPlayerChar = (nextPlayers || []).find(
              (p) =>
                curUser &&
                (p.userId === curUser.id ||
                  p.ownerId === curUser.id ||
                  p.name === curUser.name ||
                  (p.playerName && p.playerName.trim().toLowerCase() === curUser.name.trim().toLowerCase()))
            );
            if (myPlayerChar) {
              selectedNpcIdRef.current = myPlayerChar.id;
              setSelectedNpcId(myPlayerChar.id);
            } else if (nextPlayers && nextPlayers.length > 0) {
              selectedNpcIdRef.current = nextPlayers[0].id;
              setSelectedNpcId(nextPlayers[0].id);
            }
          }
        }
        if (Array.isArray((payload as any).snapshots) && (payload as any).snapshots.length > 0) {
          try {
            localStorage.setItem('hounds_mesa_snapshots_v1', JSON.stringify((payload as any).snapshots));
            window.dispatchEvent(new StorageEvent('storage', { key: 'hounds_mesa_snapshots_v1', newValue: JSON.stringify((payload as any).snapshots) }));
          } catch (e) {}
        }
      } else if (payload.type === 'REQUEST_SYNC') {
        if (stateRef.current.combats.length > 0 || stateRef.current.players.length > 0) {
          onlineSyncService.sendPayloadImmediate({
            type: 'SYNC_FULL',
            combats: stateRef.current.combats.map(sanitizeCombatForSync),
            conditions: stateRef.current.conditions,
            users: sanitizeUsersForSync(stateRef.current.users),
            activeCombatId: stateRef.current.activeCombatId,
            players: stateRef.current.players.map(sanitizeNpcForSync),
            sessionPlayerIds: sessionPlayerIdsRef.current,
            deletedCombatIds: getDeletedCombatIds(),
            timestamp: lastLocalEditTimestampRef.current || 1,
          });
        }
      }
    };

    const unsubMsg = onlineSyncService.onSyncMessage(handleIncomingSync);

    const fetchSupabaseRolls = () => {
      try {
        const bus = (typeof window !== 'undefined' && ((window as any).parent?.hubMesaBus || (window as any).hubMesaBus));
        if (bus && typeof bus.getRecentRolls === 'function') {
          bus.getRecentRolls(null, 30).then((rows: any[]) => {
            if (!Array.isArray(rows) || rows.length === 0) return;
            const isMestre = currentUserRef.current?.role === 'mestre';
            const deletedSet = new Set(getDeletedLogEntryIds());
            const clearedBefore = parseInt(localStorage.getItem('gurps_log_cleared_before_timestamp') || '0', 10);
            const fetchedLogEntries: any[] = [];
            rows.forEach((r) => {
              const log = r.dados_completos?.logEntry;
              if (!log) return;
              if (deletedSet.has(log.id) || deletedSet.has(r.id)) return;
              if (r.dados_completos?.rollData?.id && deletedSet.has(r.dados_completos.rollData.id)) return;
              const rowTime = r.criado_em ? Date.parse(r.criado_em) : 0;
              const logTime = log.timestampMs || (log.timestamp ? Date.parse(log.timestamp) : 0) || rowTime;
              if (clearedBefore && (rowTime <= clearedBefore || logTime <= clearedBefore)) return;
              if (log.isSecret && !isMestre) return;
              fetchedLogEntries.push(log);
            });
            if (fetchedLogEntries.length > 0) {
              setSessionEvents((prev) => {
                const existingMap = new Map((prev || []).map((e) => [e.id, e]));
                let changed = false;
                fetchedLogEntries.forEach((entry) => {
                  if (!existingMap.has(entry.id)) {
                    existingMap.set(entry.id, entry);
                    changed = true;
                  }
                });
                if (!changed) return prev;
                return Array.from(existingMap.values()).sort((a, b) => {
                  const ta = a.timestampMs || (a.timestamp ? Date.parse(a.timestamp) : 0) || 0;
                  const tb = b.timestampMs || (b.timestamp ? Date.parse(b.timestamp) : 0) || 0;
                  return tb - ta;
                });
              });

              fetchedLogEntries.forEach((entry) => {
                const charId = entry.npcId;
                const cId = entry.combatId;
                if (charId) {
                  setPlayers((prev) =>
                    prev.map((p) =>
                      p.id === charId && !(p.history || []).some((h) => h.id === entry.id)
                        ? { ...p, history: [entry, ...(p.history || [])].slice(0, MAX_NPC_HISTORY) }
                        : p
                    )
                  );
                }
                if (cId) {
                  setCombats((prev) =>
                    prev.map((c) =>
                      c.id === cId && !(c.events || []).some((e) => e.id === entry.id)
                        ? {
                            ...c,
                            events: [entry, ...(c.events || [])],
                            npcs: (c.npcs || []).map((n) =>
                              n.id === charId && !(n.history || []).some((h) => h.id === entry.id)
                                ? { ...n, history: [entry, ...(n.history || [])].slice(0, MAX_NPC_HISTORY) }
                                : n
                            ),
                          }
                        : c
                    )
                  );
                }
              });
            }
          }).catch(() => {});
        }
      } catch (e) {}
    };

    fetchSupabaseRollsRef.current = fetchSupabaseRolls;
    fetchSupabaseRolls();
    // Polling espaçado de segurança a cada 3 min (rolagens novas já chegam instantaneamente pelo Realtime e MQTT)
    const rollsPollInterval = setInterval(fetchSupabaseRolls, 180000);

    let unsubHub: (() => void) | null = null;
    if (typeof window !== 'undefined' && (window as any).parent?.hubMesaBus?.subscribe) {
      try {
        unsubHub = (window as any).parent.hubMesaBus.subscribe((msgStr: string) => {
          try {
            const p = typeof msgStr === 'string' ? JSON.parse(msgStr) : msgStr;
            if (p && p.type) {
              const myClientId = onlineSyncService.getClientId();
              if (p.clientId === myClientId || p.sourceId === myClientId) return;
              handleIncomingSync(p);
            }
          } catch (e) {}
        });
      } catch (e) {}
    }

    const initialSyncTimer = setTimeout(() => {
      wakeAndSyncSystem();
    }, 1200);

    return () => {
      clearTimeout(initialSyncTimer);
      fetchSupabaseRollsRef.current = null;
      unsubStatus();
      unsubMsg();
      if (unsubHub) {
        try {
          unsubHub();
        } catch (e) {}
      }
      clearInterval(rollsPollInterval);
    };
  }, []);

  // Monitora visibilidade da aba para reativar sincronização apenas se ficou oculta por mais de 60s
  useEffect(() => {
    let lastWake = Date.now();
    const handleVis = () => {
      const now = Date.now();
      if (document.visibilityState === 'visible' && now - lastWake > 60000) {
        lastWake = now;
        wakeAndSyncSystem();
      }
    };
    const handleOnline = () => {
      wakeAndSyncSystem();
    };
    document.addEventListener('visibilitychange', handleVis);
    window.addEventListener('online', handleOnline);
    return () => {
      document.removeEventListener('visibilitychange', handleVis);
      window.removeEventListener('online', handleOnline);
    };
  }, [wakeAndSyncSystem]);

  // Listen to same-browser tab BroadcastChannel (mantém canal persistente para não cancelar envios)
  useEffect(() => {
    try {
      const channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
      broadcastChannelRef.current = channel;

      channel.onmessage = (event) => {
        if (event.data?.userName) markUserOnline(event.data.userName);
        if (event.data?.authorName) markUserOnline(event.data.authorName);
        if (event.data?.type === 'PRESENCE_PING') return;
        if (event.data?.sourceId === onlineSyncService.getClientId()) return;
        if (event.data?.type === 'RULER_PREVIEW' && event.data?.preview) {
          window.dispatchEvent(new CustomEvent('hounds_ruler_preview', { detail: event.data.preview }));
          return;
        }

        if (event.data?.type === 'MAP_PING' && event.data?.ping) {
          window.dispatchEvent(new CustomEvent('hounds_map_ping', { detail: event.data.ping }));
          return;
        }

        if (event.data?.type === 'SYNC_DICE_ROLL' && event.data?.rollData) {
          const rollObj = event.data.rollData;
          const entry = event.data.logEntry;
          const rollId = rollObj.id || entry?.id;

          const alreadyPlayed = rollId && seenRollIdsRef.current.has(rollId);
          if (rollId) {
            seenRollIdsRef.current.add(rollId);
            if (seenRollIdsRef.current.size > 200) {
              const first = seenRollIdsRef.current.values().next().value;
              if (first) seenRollIdsRef.current.delete(first);
            }
          }

          if (!alreadyPlayed) {
            setActiveDiceRoll(rollObj);
          }

          if (entry) {
            const cId = entry.combatId || stateRef.current.activeCombatId;
            const charId = entry.npcId;

            if (charId) {
              setPlayers((prev) =>
                prev.map((p) =>
                  p.id === charId ? { ...p, history: [entry, ...(p.history || []).filter((h) => h.id !== entry.id)].slice(0, MAX_NPC_HISTORY) } : p
                )
              );
            }

            // SEMPRE adiciona ao log global da Mesa
            setSessionEvents((prev) => [entry, ...(prev || []).filter((e) => e.id !== entry.id)]);

            setCombats((prev) =>
              prev.map((c) => {
                const matchesCombat = !cId || c.id === cId;
                const hasNpc = charId && (c.npcs || []).some((n) => n.id === charId);
                if (!matchesCombat && !hasNpc) return c;

                const updatedNpcs = charId
                  ? (c.npcs || []).map((n) =>
                      n.id === charId ? { ...n, history: [entry, ...(n.history || []).filter((h) => h.id !== entry.id)].slice(0, MAX_NPC_HISTORY) } : n
                    )
                  : c.npcs;

                const updatedEvents = matchesCombat
                  ? [entry, ...(c.events || []).filter((e) => e.id !== entry.id)]
                  : (c.events || []);

                return {
                  ...c,
                  npcs: updatedNpcs,
                  events: updatedEvents,
                };
              })
            );
          }
          return;
        }

        if (event.data?.type === 'SYNC_ENTRY_COMMENT' && event.data.entryId) {
          const { entryId, npcId, comment, timestamp } = event.data;
          const now = timestamp || Date.now();
          setPlayers((prev) =>
            prev.map((p) => {
              const has = (p.history || []).some((h) => h.id === entryId) || (npcId && p.id === npcId);
              return has
                ? {
                    ...p,
                    history: (p.history || []).map((h) => (h.id === entryId ? { ...h, comment } : h)),
                    updatedAt: now,
                  }
                : p;
            })
          );
          setSessionEvents((prev) =>
            (prev || []).map((e) => (e.id === entryId ? { ...e, comment } : e))
          );

          setCombats((prev) =>
            prev.map((c) => {
              const evHas = (c.events || []).some((e) => e.id === entryId);
              const npcsHas = (c.npcs || []).some(
                (n) => (n.history || []).some((h) => h.id === entryId) || (npcId && n.id === npcId)
              );
              if (!evHas && !npcsHas) return c;
              return {
                ...c,
                events: evHas
                  ? (c.events || []).map((e) => (e.id === entryId ? { ...e, comment } : e))
                  : c.events,
                npcs: npcsHas
                  ? (c.npcs || []).map((n) => {
                      const has = (n.history || []).some((h) => h.id === entryId) || (npcId && n.id === npcId);
                      return has
                        ? {
                            ...n,
                            history: (n.history || []).map((h) => (h.id === entryId ? { ...h, comment } : h)),
                            updatedAt: now,
                          }
                        : n;
                    })
                  : c.npcs,
              };
            })
          );
          return;
        }

        if (event.data?.type === 'SYNC_ENTRY_DELETE' && event.data.entryId) {
          const delId = event.data.entryId;
          addDeletedLogEntryId(delId);
          setSessionEvents((prev) => (prev || []).filter((e) => e.id !== delId));
          setPlayers((prev) =>
            prev.map((p) => ({
              ...p,
              history: (p.history || []).filter((h) => h.id !== delId),
            }))
          );
          setCombats((prev) =>
            prev.map((c) => ({
              ...c,
              events: (c.events || []).filter((e) => e.id !== delId),
              npcs: (c.npcs || []).map((n) => ({
                ...n,
                history: (n.history || []).filter((h) => h.id !== delId),
              })),
            }))
          );
          Object.keys(combatsPoolRef.current).forEach((cid) => {
            const pool = combatsPoolRef.current[cid];
            if (pool) {
              pool.events = (pool.events || []).filter((e) => e.id !== delId);
              pool.npcs = (pool.npcs || []).map((n) => ({
                ...n,
                history: (n.history || []).filter((h) => h.id !== delId),
              }));
            }
          });
          return;
        }

        if (event.data?.type === 'SYNC_LOG_CLEAR') {
          const clearTime = event.data.timestamp || Date.now();
          try {
            localStorage.setItem('gurps_log_cleared_before_timestamp', String(clearTime));
            localStorage.removeItem('gurps_session_events_v1');
          } catch (e) {}
          setSessionEvents([]);
          setPlayers((prev) =>
            prev.map((p) => ({
              ...p,
              history: [],
              updatedAt: clearTime,
            }))
          );
          setCombats((prev) =>
            prev.map((c) => ({
              ...c,
              events: [],
              npcs: (Array.isArray(c.npcs) ? c.npcs : []).map((n) => ({ ...n, history: [], updatedAt: clearTime })),
            }))
          );
          Object.keys(combatsPoolRef.current).forEach((cid) => {
            const pool = combatsPoolRef.current[cid];
            if (pool) {
              pool.events = [];
              pool.npcs = (pool.npcs || []).map((n) => ({ ...n, history: [] }));
            }
          });
          return;
        }

        if (event.data?.type === 'SYNC_EDITORS' && Array.isArray(event.data.editorUserIds)) {
          const ids = event.data.editorUserIds;
          setEditorUserIds(ids);
          try {
            localStorage.setItem(EDITORS_STORAGE_KEY, JSON.stringify(ids));
          } catch {}
          return;
        }

        if (event.data?.type === 'SYNC_ROUND' && event.data.combatId !== undefined) {
          const combatId = event.data.combatId;
          const newRound = event.data.round ?? 0;
          const updated = stateRef.current.combats.map((c) =>
            c.id === combatId ? { ...c, currentRound: newRound, round: newRound } : c
          );
          stateRef.current.combats = updated;
          setCombats(updated);
          return;
        }

        // Atualização individual de NPC entre abas locais
        if (event.data?.type === 'SYNC_NPC' && event.data.npc) {
          const incomingNpc = event.data.npc;
          let playersChanged = false;
          let combatsChanged = false;

          let nextPlayers = stateRef.current.players;
          if (nextPlayers.some((p) => p.id === incomingNpc.id)) {
            const res = mergeNpcLists(nextPlayers, [incomingNpc]);
            if (res.changed) {
              nextPlayers = res.merged;
              playersChanged = true;
            }
          }

          let nextCombats = stateRef.current.combats;
          let foundInCombats = false;
          nextCombats = nextCombats.map((c) => {
            if (Array.isArray(c.npcs) && c.npcs.some((n) => n.id === incomingNpc.id)) {
              foundInCombats = true;
              return {
                ...c,
                npcs: mergeNpcLists(c.npcs, [incomingNpc]).merged,
              };
            }
            if (c.id === stateRef.current.activeCombatId && incomingNpc.characterType !== 'player') {
              foundInCombats = true;
              return {
                ...c,
                npcs: mergeNpcLists(c.npcs || [], [incomingNpc]).merged,
              };
            }
            return c;
          });
          if (foundInCombats) combatsChanged = true;

          // Atualiza combatsPoolRef
          Object.keys(combatsPoolRef.current).forEach((cbId) => {
            const poolEntry = combatsPoolRef.current[cbId];
            if (poolEntry && Array.isArray(poolEntry.npcs)) {
              const idx = poolEntry.npcs.findIndex((n) => n.id === incomingNpc.id);
              if (idx >= 0) {
                poolEntry.npcs[idx] = incomingNpc;
              } else if (incomingNpc.characterType !== 'player' && cbId === stateRef.current.activeCombatId) {
                poolEntry.npcs.push(incomingNpc);
              }
            }
          });

          if (playersChanged) {
            stateRef.current.players = nextPlayers;
            setPlayers(nextPlayers);
            try {
              localStorage.setItem(PLAYERS_STORAGE_KEY, JSON.stringify(nextPlayers));
            } catch (e) {}
          }
          if (combatsChanged) {
            stateRef.current.combats = nextCombats;
            setCombats(nextCombats);
            try {
              localStorage.setItem(STORAGE_KEY, JSON.stringify(nextCombats));
            } catch (e) {}
          }

          if (playersChanged || combatsChanged) {
            systemLogger.addLog('BROADCAST', `Ficha de "${incomingNpc.name}" atualizada via aba local`, {
              isVisibleToPlayer: incomingNpc.isVisibleToPlayer,
              parryCount: incomingNpc.turnActions?.parryCount ?? 0,
              dodgeCount: incomingNpc.turnActions?.dodgeCount ?? 0,
              blockCount: incomingNpc.turnActions?.blockCount ?? 0,
            });
          }
          return;
        }

        if (event.data?.type === 'SYNC_MASTER_ORDER' && Array.isArray(event.data.customOrder)) {
          const newOrder = event.data.customOrder;
          setLocalMasterOrder(newOrder);
          try {
            localStorage.setItem('gurps_mesa_master_order_v1', JSON.stringify(newOrder));
          } catch {}
          if (event.data.combatId) {
            setCombats((prev) =>
              prev.map((c) => (c.id === event.data.combatId ? { ...c, customOrder: newOrder } : c))
            );
          }
          return;
        }

        if (event.data?.type === 'SYNC_ACTIVE_COMBAT') {
          const targetId = event.data.activeCombatId !== undefined ? event.data.activeCombatId : '';
          let currentCombats = stateRef.current.combats;
          const incomingCombats: Combat[] = Array.isArray(event.data.combats) ? [...event.data.combats] : [];
          if (event.data.activeCombat && event.data.activeCombat.id) {
            const ac = event.data.activeCombat;
            if (Array.isArray(ac.npcs) && ac.npcs.length > 0) {
              combatsPoolRef.current[ac.id] = { npcs: ac.npcs, events: ac.events || [] };
            }
            const exIdx = incomingCombats.findIndex((c) => c.id === ac.id);
            if (exIdx >= 0) incomingCombats[exIdx] = { ...incomingCombats[exIdx], ...ac };
            else incomingCombats.push(ac);
          }
          if (incomingCombats.length > 0) {
            const res = mergeCombats(stateRef.current.combats, incomingCombats);
            if (res.changed) {
              currentCombats = res.merged;
              stateRef.current.combats = res.merged;
              setCombats(res.merged);
            }
          }
          stateRef.current.activeCombatId = targetId;
          setActiveCombatId(targetId);
          setIsHomeScreen(false);
          try {
            localStorage.setItem(ACTIVE_COMBAT_KEY, JSON.stringify(targetId));
          } catch (e) {}

          if (targetId) {
            let targetCombat = currentCombats.find((c) => c.id === targetId);
            if (!targetCombat || !targetCombat.npcs || targetCombat.npcs.length === 0) {
              let recoveredNpcs: NPC[] = [];
              let recoveredEvents: ActionLogEntry[] = [];
              let recoveredName = targetCombat?.name;

              const pooled = combatsPoolRef.current[targetId];
              if (pooled && Array.isArray(pooled.npcs) && pooled.npcs.length > 0) {
                recoveredNpcs = pooled.npcs;
                recoveredEvents = pooled.events || [];
              } else {
                try {
                  const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
                  if (Array.isArray(stored)) {
                    const f = stored.find((c: any) => c.id === targetId);
                    if (f && Array.isArray(f.npcs) && f.npcs.length > 0) {
                      recoveredNpcs = f.npcs;
                      recoveredEvents = f.events || [];
                      if (!recoveredName) recoveredName = f.name;
                    }
                  }
                } catch (e) {}
                if (recoveredNpcs.length === 0) {
                  try {
                    const snaps = JSON.parse(localStorage.getItem('hounds_mesa_snapshots_v1') || '[]');
                    if (Array.isArray(snaps)) {
                      for (const s of snaps) {
                        const list = s?.data?.combats || s?.combats || [];
                        if (Array.isArray(list)) {
                          const f = list.find((c: any) => c.id === targetId);
                          if (f && Array.isArray(f.npcs) && f.npcs.length > 0) {
                            recoveredNpcs = f.npcs;
                            recoveredEvents = f.events || [];
                            if (!recoveredName) recoveredName = f.name;
                            break;
                          }
                        }
                      }
                    }
                  } catch (e) {}
                }
              }

              if (recoveredNpcs.length > 0) {
                combatsPoolRef.current[targetId] = { npcs: recoveredNpcs, events: recoveredEvents };
                currentCombats = currentCombats.map((c) => {
                  if (c.id === targetId) {
                    return {
                      ...c,
                      npcs: recoveredNpcs,
                      events: recoveredEvents.length > 0 ? recoveredEvents : c.events,
                      totalNpcs: recoveredNpcs.length,
                    };
                  }
                  return c;
                });
                if (!currentCombats.some((c) => c.id === targetId)) {
                  currentCombats = [
                    ...currentCombats,
                    {
                      id: targetId,
                      name: recoveredName || targetId,
                      isActive: true,
                      npcs: recoveredNpcs,
                      events: recoveredEvents,
                      totalNpcs: recoveredNpcs.length,
                    } as Combat,
                  ];
                }
                stateRef.current.combats = currentCombats;
                setCombats(currentCombats);
                targetCombat = currentCombats.find((c) => c.id === targetId);
              }
            }

            if (targetCombat) {
              const curUser = currentUserRef.current;
              const myChar = (stateRef.current.players || []).find(
                (p) =>
                  curUser &&
                  (p.userId === curUser.id ||
                    p.ownerId === curUser.id ||
                    p.name === curUser.name ||
                    (p.playerName && p.playerName.trim().toLowerCase() === curUser.name.trim().toLowerCase()))
              ) || targetCombat.npcs?.find(
                (n) =>
                  curUser &&
                  (n.userId === curUser.id ||
                    n.ownerId === curUser.id ||
                    n.name === curUser.name ||
                    (n.playerName && n.playerName.trim().toLowerCase() === curUser.name.trim().toLowerCase()))
              );
              if (myChar) {
                selectedNpcIdRef.current = myChar.id;
                setSelectedNpcId(myChar.id);
              } else if (targetCombat.npcs && targetCombat.npcs.length > 0) {
                selectedNpcIdRef.current = targetCombat.npcs[0].id;
                setSelectedNpcId(targetCombat.npcs[0].id);
              } else if (stateRef.current.players && stateRef.current.players.length > 0) {
                selectedNpcIdRef.current = stateRef.current.players[0].id;
                setSelectedNpcId(stateRef.current.players[0].id);
              }
            }
          } else {
            const curUser = currentUserRef.current;
            const myPlayerChar = (stateRef.current.players || []).find(
              (p) =>
                curUser &&
                (p.userId === curUser.id ||
                  p.ownerId === curUser.id ||
                  p.name === curUser.name ||
                  (p.playerName && p.playerName.trim().toLowerCase() === curUser.name.trim().toLowerCase()))
            );
            if (myPlayerChar) {
              selectedNpcIdRef.current = myPlayerChar.id;
              setSelectedNpcId(myPlayerChar.id);
            } else if (stateRef.current.players.length > 0) {
              selectedNpcIdRef.current = stateRef.current.players[0].id;
              setSelectedNpcId(stateRef.current.players[0].id);
            }
          }
          return;
        }

        if (event.data?.type === 'SYNC_STATE') {
          let playersChanged = false;
          let combatsChanged = false;
          let nextPlayers = stateRef.current.players;
          let nextCombats = stateRef.current.combats;

          if (event.data.players && Array.isArray(event.data.players)) {
            const validPlayers = event.data.players.filter((p: NPC) => p && p.characterType !== 'npc');
            const res = mergeNpcLists(stateRef.current.players, validPlayers);
            if (res.changed) {
              nextPlayers = res.merged.filter((p: NPC) => p && p.characterType !== 'npc');
              playersChanged = true;
            }
          }

          if (event.data.combats && Array.isArray(event.data.combats)) {
            const res = mergeCombats(stateRef.current.combats, event.data.combats, event.data.deletedCombatIds);
            if (res.changed) {
              nextCombats = res.merged;
              combatsChanged = true;
            }
          }

          if (playersChanged) {
            stateRef.current.players = nextPlayers;
            setPlayers(nextPlayers);
          }
          if (combatsChanged) {
            stateRef.current.combats = nextCombats;
            setCombats(nextCombats);
          }

          nextCombats.forEach((c) => {
            if (c && c.id && c.id !== 'combat-vazio' && Array.isArray(c.npcs) && c.npcs.length > 0) {
              combatsPoolRef.current[c.id] = {
                npcs: c.npcs,
                events: c.events || []
              };
            }
          });

          if (playersChanged || combatsChanged) {
            systemLogger.addLog('BROADCAST', `Sincronização entre abas mesclada`, {
              playersChanged,
              combatsChanged,
              sourceId: event.data.sourceId,
            });
          }

          if (event.data.conditions && Array.isArray(event.data.conditions)) {
            stateRef.current.conditions = event.data.conditions;
            setConditions(event.data.conditions);
          }
          if (event.data.users && Array.isArray(event.data.users)) {
            stateRef.current.users = event.data.users;
            setUsers(event.data.users);
          }

          if (Array.isArray(event.data.sessionPlayerIds)) {
            stateRef.current.sessionPlayerIds = event.data.sessionPlayerIds;
            sessionPlayerIdsRef.current = event.data.sessionPlayerIds;
            setSessionPlayerIds(event.data.sessionPlayerIds);
            try {
              localStorage.setItem(SESSION_VISIBLE_PLAYERS_KEY, JSON.stringify(event.data.sessionPlayerIds));
            } catch (e) {}
          }

          const effectiveActiveId = event.data.activeCombatId !== undefined ? event.data.activeCombatId : stateRef.current.activeCombatId;
          const activeCombatIdChanged = event.data.activeCombatId !== undefined && event.data.activeCombatId !== stateRef.current.activeCombatId;

          if (activeCombatIdChanged) {
            stateRef.current.activeCombatId = effectiveActiveId;
            setActiveCombatId(effectiveActiveId);
            setIsHomeScreen(false);
            try {
              localStorage.setItem(ACTIVE_COMBAT_KEY, JSON.stringify(effectiveActiveId));
            } catch (e) {}
          }

          if (effectiveActiveId) {
            const newActiveCombat = nextCombats.find((c) => c.id === effectiveActiveId);
            if (newActiveCombat) {
              const curSelectedId = selectedNpcIdRef.current;
              const curUser = currentUserRef.current;
              const currentSelectedValid = (newActiveCombat.npcs || []).some((n) => n.id === curSelectedId) ||
                (nextPlayers || []).some((p) => p.id === curSelectedId);
              if (!currentSelectedValid || activeCombatIdChanged) {
                const myChar = (nextPlayers || []).find(
                  (p) =>
                    curUser &&
                    (p.userId === curUser.id ||
                      p.ownerId === curUser.id ||
                      p.name === curUser.name ||
                      (p.playerName && p.playerName.trim().toLowerCase() === curUser.name.trim().toLowerCase()))
                ) || newActiveCombat.npcs?.find(
                  (n) =>
                    curUser &&
                    (n.userId === curUser.id ||
                      n.ownerId === curUser.id ||
                      n.name === curUser.name ||
                      (n.playerName && n.playerName.trim().toLowerCase() === curUser.name.trim().toLowerCase()))
                );
                if (myChar) {
                  selectedNpcIdRef.current = myChar.id;
                  setSelectedNpcId(myChar.id);
                } else if (newActiveCombat.npcs && newActiveCombat.npcs.length > 0) {
                  selectedNpcIdRef.current = newActiveCombat.npcs[0].id;
                  setSelectedNpcId(newActiveCombat.npcs[0].id);
                } else if (nextPlayers && nextPlayers.length > 0) {
                  selectedNpcIdRef.current = nextPlayers[0].id;
                  setSelectedNpcId(nextPlayers[0].id);
                }
              }
            }
          } else {
            const curSelectedId = selectedNpcIdRef.current;
            const curUser = currentUserRef.current;
            const currentSelectedValid = (nextPlayers || []).some((p) => p.id === curSelectedId);
            if (!currentSelectedValid || activeCombatIdChanged) {
              const myPlayerChar = (nextPlayers || []).find(
                (p) =>
                  curUser &&
                  (p.userId === curUser.id ||
                    p.ownerId === curUser.id ||
                    p.name === curUser.name ||
                    (p.playerName && p.playerName.trim().toLowerCase() === curUser.name.trim().toLowerCase()))
              );
              if (myPlayerChar) {
                selectedNpcIdRef.current = myPlayerChar.id;
                setSelectedNpcId(myPlayerChar.id);
              } else if (nextPlayers && nextPlayers.length > 0) {
                selectedNpcIdRef.current = nextPlayers[0].id;
                setSelectedNpcId(nextPlayers[0].id);
              }
            }
          }
        }
      };

      return () => {
        channel.close();
        broadcastChannelRef.current = null;
      };
    } catch (e) {}
  }, []);

  // Save Combats to LocalStorage (ponto único com debounce de 150ms + flush no pagehide/unmount)
  useEffect(() => {
    if (saveStorageTimerRef.current) clearTimeout(saveStorageTimerRef.current);
    saveStorageTimerRef.current = setTimeout(() => {
      saveStorageTimerRef.current = null;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(combats));
      } catch (e) {
        console.error('Failed to save combats to localStorage', e);
      }
    }, 150);
    return () => {
      if (saveStorageTimerRef.current) {
        clearTimeout(saveStorageTimerRef.current);
        saveStorageTimerRef.current = null;
      }
    };
  }, [combats]);

  useEffect(() => {
    const flushCombatsToStorage = () => {
      if (saveStorageTimerRef.current) {
        clearTimeout(saveStorageTimerRef.current);
        saveStorageTimerRef.current = null;
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(stateRef.current.combats));
        } catch (e) {}
      }
    };
    window.addEventListener('pagehide', flushCombatsToStorage);
    return () => {
      window.removeEventListener('pagehide', flushCombatsToStorage);
      flushCombatsToStorage();
    };
  }, []);

  // Save Conditions to LocalStorage
  useEffect(() => {
    try {
      localStorage.setItem(CONDITIONS_KEY, JSON.stringify(conditions));
    } catch (e) {
      console.error('Failed to save conditions to localStorage', e);
    }
  }, [conditions]);

  // Combat Handlers
  const handleSelectCombat = (id: string) => {
    if (currentUser && currentUser.role !== 'mestre') return;

    if (!id || id === 'combat-vazio') {
      setActiveCombatId('');
      stateRef.current.activeCombatId = '';
      setIsHomeScreen(false);
      try {
        localStorage.setItem(ACTIVE_COMBAT_KEY, JSON.stringify(''));
      } catch (e) {}

      // Sincronização em tempo real imediata da troca para "Sem combate"
      const syncMsg = {
        type: 'SYNC_ACTIVE_COMBAT' as const,
        activeCombatId: '',
        combats: stateRef.current.combats,
        sourceId: onlineSyncService.getClientId(),
        timestamp: Date.now(),
      };
      try {
        broadcastChannelRef.current?.postMessage(syncMsg);
        onlineSyncService.sendPayloadImmediate(syncMsg);
        if (typeof window !== 'undefined' && (window as any).parent?.hubMesaBus) {
          (window as any).parent.hubMesaBus.publish(JSON.stringify(syncMsg));
        }
      } catch (e) {}

      broadcastSync(stateRef.current.combats, undefined, undefined, '', undefined, undefined, true);
      return;
    }

    // Salva o combate que estava ativo no pool antes de trocar
    const prevActive = stateRef.current.combats.find((c) => c.id === stateRef.current.activeCombatId);
    if (prevActive && prevActive.id !== 'combat-vazio' && prevActive.npcs && prevActive.npcs.length > 0) {
      combatsPoolRef.current[prevActive.id] = {
        npcs: prevActive.npcs,
        events: prevActive.events || []
      };
    }

        // Prepara os combates: busca no pool local, com fallback para localStorage e Snapshots
    let targetPool = combatsPoolRef.current[id];
    if (!targetPool || !targetPool.npcs || targetPool.npcs.length === 0) {
      try {
        const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
        const found = stored.find((x: any) => x.id === id);
        if (found && found.npcs && found.npcs.length > 0) {
          targetPool = { npcs: found.npcs, events: found.events || [] };
          combatsPoolRef.current[id] = targetPool;
        }
      } catch (e) {}
    }
    if (!targetPool || !targetPool.npcs || targetPool.npcs.length === 0) {
      try {
        const snaps = JSON.parse(localStorage.getItem('hounds_mesa_snapshots_v1') || '[]');
        for (const snap of snaps) {
          const cList = snap.data?.combats || snap.combats || [];
          const found = cList.find((x: any) => x.id === id);
          if (found && found.npcs && found.npcs.length > 0) {
            targetPool = { npcs: found.npcs, events: found.events || [] };
            combatsPoolRef.current[id] = targetPool;
            break;
          }
        }
      } catch (e) {}
    }
    const updatedCombats = stateRef.current.combats.map((c) => {
      if (c.id === id) {
        const npcs = (c.npcs && c.npcs.length > 0) ? c.npcs : (targetPool ? targetPool.npcs : []);
        const events = (c.events && c.events.length > 0) ? c.events : (targetPool ? targetPool.events : (c.events || []));
        return {
          ...c,
          npcs,
          events,
          totalNpcs: npcs.length
        };
      }
      return c;
    });

    setCombats(updatedCombats);
    stateRef.current.combats = updatedCombats;
    setActiveCombatId(id);
    stateRef.current.activeCombatId = id;
    setIsHomeScreen(false);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updatedCombats));
      localStorage.setItem(ACTIVE_COMBAT_KEY, JSON.stringify(id));
    } catch (e) {}

    const target = updatedCombats.find((c) => c.id === id);
    // Preserva o personagem selecionado se for um Personagem fixo; caso contrário ajusta
    const isCurrentPlayer = players.some((p) => p.id === selectedNpcId);
    if (!isCurrentPlayer) {
      const targetNpcs = target?.npcs?.filter((n) => n.characterType !== 'player') || [];
      if (targetNpcs.length > 0) {
        setSelectedNpcId(targetNpcs[0].id);
      } else if (players.length > 0) {
        setSelectedNpcId(players[0].id);
      }
    }
    // Sincronização em tempo real imediata da troca de combate
    const syncMsg = {
      type: 'SYNC_ACTIVE_COMBAT' as const,
      activeCombatId: id,
      combats: updatedCombats,
      sourceId: onlineSyncService.getClientId(),
      timestamp: Date.now(),
    };
    try {
      broadcastChannelRef.current?.postMessage(syncMsg);
      onlineSyncService.sendPayloadImmediate(syncMsg);
      if (typeof window !== 'undefined' && (window as any).parent?.hubMesaBus) {
        (window as any).parent.hubMesaBus.publish(JSON.stringify(syncMsg));
      }
    } catch (e) {}

    broadcastSync(updatedCombats, undefined, undefined, id, undefined, undefined, true);
  };

  const handleRestoreSnapshot = (snap: any) => {
    if (!snap || !snap.data) return;
    const newCombats = snap.data.combats || [];
    const newPlayers = snap.data.players || [];
    const newActiveId = snap.data.activeCombatId || (newCombats[0]?.id || 'combat-vazio');

    // Popula imediatamente o pool de combates com todos os combates do snapshot restaurado
    newCombats.forEach((c: any) => {
      if (c && c.id && c.id !== 'combat-vazio' && Array.isArray(c.npcs) && c.npcs.length > 0) {
        combatsPoolRef.current[c.id] = {
          npcs: c.npcs,
          events: c.events || []
        };
      }
    });

    setCombats(newCombats);
    if (newPlayers.length > 0) setPlayers(newPlayers);
    setActiveCombatId(newActiveId);
    setIsHomeScreen(false);

    stateRef.current.combats = newCombats;
    if (newPlayers.length > 0) stateRef.current.players = newPlayers;
    stateRef.current.activeCombatId = newActiveId;

    const targetActive = newCombats.find((c: any) => c.id === newActiveId);
    if (targetActive && targetActive.npcs && targetActive.npcs.length > 0) {
      setSelectedNpcId(targetActive.npcs[0].id);
    } else if (newPlayers.length > 0) {
      setSelectedNpcId(newPlayers[0].id);
    }

    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(newCombats));
      if (newPlayers.length > 0) localStorage.setItem(PLAYERS_STORAGE_KEY, JSON.stringify(newPlayers));
      localStorage.setItem(ACTIVE_COMBAT_KEY, JSON.stringify(newActiveId));
      if (snap.data.deletedCombatIds) {
        localStorage.setItem(DELETED_KEY, JSON.stringify(snap.data.deletedCombatIds));
      }
    } catch (e) {}

    broadcastSync(
      newCombats,
      undefined, // Preserva as condições globais da Mesa sem sobrescrever
      undefined,
      newActiveId,
      newPlayers,
      undefined,
      true,
      true // isFullSnapshot: envia combates completos para que todos os clientes recebam
    );

    try {
      onlineSyncService.sendPayloadImmediate({
        type: 'SYNC_SNAPSHOT_RESTORED' as any,
        snapshotName: snap.name,
        timestamp: Date.now(),
      } as any);
      if (typeof window !== 'undefined' && (window as any).parent?.hubMesaBus) {
        (window as any).parent.hubMesaBus.publish(
          JSON.stringify({
            type: 'SYNC_SNAPSHOT_RESTORED',
            snapshotName: snap.name,
            timestamp: Date.now(),
          })
        );
      }
    } catch (e) {}
  };

  const handleCreateCombat = (name: string, description?: string) => {
    const id = `combat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newCombat: Combat = {
      id,
      name,
      description: description || '',
      createdAt: new Date().toLocaleDateString('pt-BR'),
      npcs: [],
      playerIds: players.map((p) => p.id),
      isActive: true,
      currentRound: 0,
      round: 0,
      events: [],
      editorUserIds: [],
    };
    const cleanCombats = combats.filter((c) => c.id !== 'combat-vazio' && !isEmptyCombat(c));
    const updated = [newCombat, ...cleanCombats];
    setCombats(updated);
    stateRef.current.combats = updated;
    setActiveCombatId(newCombat.id);
    stateRef.current.activeCombatId = newCombat.id;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
      localStorage.setItem(ACTIVE_COMBAT_KEY, JSON.stringify(newCombat.id));
    } catch (e) {}
    broadcastSync(updated, undefined, undefined, newCombat.id);
  };

  const handleToggleCombatActive = (id: string) => {
    const target = combats.find((c) => c.id === id);
    if (!target) return;
    const newActiveState = target.isActive === false ? true : false;
    const updated = combats.map((c) => (c.id === id ? { ...c, isActive: newActiveState } : c));
    setCombats(updated);

    if (!newActiveState && activeCombatId === id) {
      const remainingActive = updated.filter(
        (c) => c.isActive !== false && !isEmptyCombat(c)
      );
      const nextId = remainingActive.length > 0 ? remainingActive[0].id : '';
      setActiveCombatId(nextId);
      broadcastSync(updated, undefined, undefined, nextId);
    } else {
      broadcastSync(updated);
    }
  };

  const handleTogglePlayerInCombat = (playerId: string) => {
    const current = sessionPlayerIds;
    const isPresent = current.includes(playerId);
    const updatedIds = isPresent ? current.filter((id) => id !== playerId) : [...current, playerId];
    
    setSessionPlayerIds(updatedIds);
    stateRef.current.sessionPlayerIds = updatedIds;
    try {
      localStorage.setItem(SESSION_VISIBLE_PLAYERS_KEY, JSON.stringify(updatedIds));
    } catch (e) {}

    // Sincroniza playerIds em todos os combates para garantir visibilidade global independente do combate ativo
    const updatedCombats = combats.map((c) => ({
      ...c,
      playerIds: updatedIds,
      playerIdsMigratedV2: true,
    }));
    setCombats(updatedCombats);
    stateRef.current.combats = updatedCombats;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updatedCombats));
    } catch (e) {}

    broadcastSync(updatedCombats, undefined, undefined, undefined, undefined, undefined, true, false, updatedIds);

    if (!isPresent) {
      setSelectedNpcId(playerId);
    } else if (selectedNpcId === playerId) {
      const rem = allCharacters.filter((c) => c.id !== playerId);
      setSelectedNpcId(rem.length > 0 ? rem[0].id : '');
    }
  };

  const handleSetAllPlayersInCombat = (show: boolean) => {
    const updatedIds = show ? players.map((p) => p.id) : [];
    setSessionPlayerIds(updatedIds);
    stateRef.current.sessionPlayerIds = updatedIds;
    try {
      localStorage.setItem(SESSION_VISIBLE_PLAYERS_KEY, JSON.stringify(updatedIds));
    } catch (e) {}

    // Sincroniza playerIds em todos os combates para garantir visibilidade global independente do combate ativo
    const updatedCombats = combats.map((c) => ({
      ...c,
      playerIds: updatedIds,
      playerIdsMigratedV2: true,
    }));
    setCombats(updatedCombats);
    stateRef.current.combats = updatedCombats;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updatedCombats));
    } catch (e) {}

    broadcastSync(updatedCombats, undefined, undefined, undefined, undefined, undefined, true, false, updatedIds);

    if (show && players.length > 0) {
      setSelectedNpcId(players[0].id);
    } else if (!show) {
      const remNpcs = (!isNoCombat && activeCombat) ? (activeCombat.npcs || []) : [];
      setSelectedNpcId(remNpcs.length > 0 ? remNpcs[0].id : '');
    }
  };

  const handleUpdateCombatRound = (newRound: number) => {
    if (!activeCombat) return;
    const roundVal = Math.max(0, newRound);
    const updatedCombats = combats.map((c) =>
      c.id === activeCombat.id ? { ...c, currentRound: roundVal, round: roundVal } : c
    );
    stateRef.current.combats = updatedCombats;
    setCombats(updatedCombats);

    try {
      broadcastChannelRef.current?.postMessage({
        type: 'SYNC_ROUND',
        combatId: activeCombat.id,
        round: roundVal,
        sourceId: onlineSyncService.getClientId(),
      });
    } catch (e) {}

    onlineSyncService.sendPayloadImmediate({
      type: 'SYNC_ROUND',
      combatId: activeCombat.id,
      round: roundVal,
      timestamp: Date.now(),
    });

    broadcastSync(updatedCombats);
  };

  const handleDeleteCombat = (id: string) => {
    const nextCombats = combats.filter((c) => c.id !== id && c.id !== 'combat-vazio' && !isEmptyCombat(c));
    addDeletedCombatIds([id]);
    systemLogger.addLog('DELETE_ITEM', 'Combate removido: ' + (combats.find((c) => c.id === id)?.name || id), { combatId: id });
    setCombats(nextCombats);
    stateRef.current.combats = nextCombats;
    const nextActiveId = activeCombatId === id ? (nextCombats[0]?.id || '') : activeCombatId;
    setActiveCombatId(nextActiveId);
    stateRef.current.activeCombatId = nextActiveId;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(nextCombats));
      localStorage.setItem(ACTIVE_COMBAT_KEY, JSON.stringify(nextActiveId));
    } catch (e) {}
    broadcastSync(nextCombats, undefined, undefined, nextActiveId);
  };

  const handleRenameCombat = (id: string, name: string, description?: string) => {
    const updated = combats.map((c) => (c.id === id ? { ...c, name, description } : c));
    setCombats(updated);
    broadcastSync(updated);
  };

  // Criação de Personagem (Fixo / Global)
  const handleAddNewPlayer = () => {
    const count = players.length + 1;
    const newPlayer: NPC = {
      ...createNewNpc(`Personagem ${count}`),
      characterType: 'player',
      playerName: `Jogador ${count}`,
      title: 'Membro de The Hounds',
      isVisibleToPlayer: true,
      extraItems: [
        { id: `it-arr-${Date.now()}`, name: 'Flechas', current: 20, max: 20 },
        { id: `it-mana-${Date.now()}`, name: 'Pedras de Mana', current: 5, max: 5 },
        { id: `it-shd-${Date.now()}`, name: 'Escudo (Durabilidade)', current: 30, max: 30 },
      ],
    };
    const updatedPlayers = [...players, newPlayer];
    const updatedSession = [...sessionPlayerIds, newPlayer.id];
    setSessionPlayerIds(updatedSession);
    try {
      localStorage.setItem(SESSION_VISIBLE_PLAYERS_KEY, JSON.stringify(updatedSession));
    } catch (e) {}
    setPlayers(updatedPlayers);
    setSelectedNpcId(newPlayer.id);
    setIsHomeScreen(false);
    broadcastSync(undefined, undefined, undefined, undefined, updatedPlayers);
  };

  // Exclusão de Personagem (Fixo / Global)
  const handleDeletePlayer = (playerId: string) => {
    const updatedPlayers = players.filter((p) => p.id !== playerId);
    const updatedCombats = combats.map((cb) =>
      Array.isArray(cb.playerIds) ? { ...cb, playerIds: cb.playerIds.filter((id) => id !== playerId) } : cb
    );
    const updatedSessionPlayerIds = sessionPlayerIds.filter((id) => id !== playerId);
    setSessionPlayerIds(updatedSessionPlayerIds);
    setPlayers(updatedPlayers);
    stateRef.current.players = updatedPlayers;
    stateRef.current.sessionPlayerIds = updatedSessionPlayerIds;
    setCombats(updatedCombats);
    stateRef.current.combats = updatedCombats;
    try {
      localStorage.setItem(PLAYERS_STORAGE_KEY, JSON.stringify(updatedPlayers));
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updatedCombats));
      localStorage.setItem(SESSION_VISIBLE_PLAYERS_KEY, JSON.stringify(updatedSessionPlayerIds));
    } catch (e) {}
    broadcastSync(updatedCombats, undefined, undefined, undefined, updatedPlayers, undefined, true, false, updatedSessionPlayerIds);
    if (selectedNpcId === playerId) {
      const remaining = allCharacters.filter((c) => c.id !== playerId);
      setSelectedNpcId(remaining[0]?.id || '');
    }
  };

  // Criação de NPC (Específico do Combate Ativo)
  const handleAddNewNpc = () => {
    if (!activeCombat || isNoCombat) return;
    const newNpc = createNewNpc('NOVO NPC');
    newNpc.characterType = 'npc';
    const updated = combats.map((c) =>
      c.id === activeCombat.id ? { ...c, npcs: [...c.npcs, newNpc] } : c
    );
    setCombats(updated);
    broadcastSync(updated);
    setSelectedNpcId(newNpc.id);
    setIsHomeScreen(false);
  };

  // Resolve de forma padronizada o papel e nome do usuário cadastrante para qualquer lançamento de log
  const getCurrentAuthorInfo = (explicitAuthorName?: string, explicitAuthor?: string) => {
    const user = currentUserRef.current || currentUser;
    const isMestreRole = user ? user.role === 'mestre' : isMaster;
    const author = explicitAuthor || (isMestreRole ? 'mestre' : 'assistente');
    const explicit = typeof explicitAuthorName === 'string' ? explicitAuthorName.trim() : '';
    const userName = typeof user?.name === 'string' ? user.name.trim() : '';
    const authorName = explicit || userName || (author === 'mestre' ? 'Mestre' : 'Jogador');
    return { author, authorName };
  };

  // Passar o Dia: recarrega +N de mana para os itens de mana selecionados dos personagens conforme dias passados
  const handleConfirmPassDay = (selectedByChar: { [charId: string]: string[] }, days: number = 1) => {
    let anyUpdated = false;
    const now = Date.now();
    const effectiveDays = Math.max(1, days || 1);
    const summaryDetails: string[] = [];

    const updatedPlayers = players.map((p) => {
      const selectedItemIds = new Set(selectedByChar[p.id] || []);
      if (selectedItemIds.size === 0) return p;

      let charChanged = false;
      const charUpdatedItems: string[] = [];

      const nextItems = (p.extraItems || []).map((it) => {
        if (selectedItemIds.has(it.id)) {
          const currentVal = it.current || 0;
          const maxVal = it.max || (currentVal + effectiveDays);
          const nextVal = Math.min(currentVal + effectiveDays, maxVal);
          if (nextVal > currentVal) {
            anyUpdated = true;
            charChanged = true;
            charUpdatedItems.push(`${it.name} (${currentVal}➔${nextVal})`);
          }
          return {
            ...it,
            current: nextVal,
          };
        }
        return it;
      });

      if (!charChanged) return p;
      if (charUpdatedItems.length > 0) {
        summaryDetails.push(`${p.name}: ${charUpdatedItems.join(', ')}`);
      }
      return {
        ...p,
        extraItems: nextItems,
        updatedAt: now,
      };
    });

    if (anyUpdated) {
      setPlayers(updatedPlayers);
      try {
        localStorage.setItem(PLAYERS_STORAGE_KEY, JSON.stringify(updatedPlayers));
      } catch (e) {}

      const timeStr = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      const dayLabel = effectiveDays > 1 ? `${effectiveDays} Dias` : '1 Dia';
      const descText = summaryDetails.length > 0
        ? `Passar ${dayLabel} (+${effectiveDays} Mana): ${summaryDetails.join(' | ')}.`
        : `Passar ${dayLabel} (+${effectiveDays} Mana): Recursos de mana dos Personagens recuperados em +${effectiveDays} ponto(s).`;
      const { author: passDayAuthor, authorName: passDayAuthorName } = getCurrentAuthorInfo();
      const logEntry: ActionLogEntry = {
        id: `passday-${now}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: timeStr,
        timestampMs: now,
        round: effectiveRound,
        author: passDayAuthor,
        authorName: passDayAuthorName,
        type: 'item',
        npcName: 'Passar o Dia',
        itemName: 'Passar o Dia',
        amount: effectiveDays,
        description: descText,
      };

      if (activeCombat) {
        const nextCombats = combats.map((c) => {
          let combatNpcsChanged = false;
          const nextNpcs = (c.npcs || []).map((npc) => {
            const selectedItemIds = new Set(selectedByChar[npc.id] || []);
            if (selectedItemIds.size === 0) return npc;
            combatNpcsChanged = true;
            return {
              ...npc,
              extraItems: (npc.extraItems || []).map((it) => {
                if (selectedItemIds.has(it.id)) {
                  const currentVal = it.current || 0;
                  const maxVal = it.max || (currentVal + effectiveDays);
                  return { ...it, current: Math.min(currentVal + effectiveDays, maxVal) };
                }
                return it;
              }),
              updatedAt: now,
            };
          });

          if (c.id === activeCombat.id) {
            return {
              ...c,
              npcs: combatNpcsChanged ? nextNpcs : c.npcs,
              events: [logEntry, ...(c.events || []).filter((e) => e.id !== logEntry.id)],
            };
          }
          return combatNpcsChanged ? { ...c, npcs: nextNpcs } : c;
        });
        // SEMPRE adiciona ao log global da Mesa (sessionEvents)
        setSessionEvents((prev) => [logEntry, ...(prev || []).filter((e) => e.id !== logEntry.id)]);
        setCombats(nextCombats);
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(nextCombats));
        } catch (e) {}
        broadcastSync(nextCombats, undefined, undefined, undefined, updatedPlayers);
      } else {
        setSessionEvents((prev) => [logEntry, ...(prev || []).filter((e) => e.id !== logEntry.id)]);
        broadcastSync(undefined, undefined, undefined, undefined, updatedPlayers);
      }
    }
  };

  const [localMasterOrder, setLocalMasterOrder] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem('gurps_mesa_master_order_v1');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return [];
  });

  const handleSaveMasterOrder = (newOrderIds: string[]) => {
    setLocalMasterOrder(newOrderIds);
    try {
      localStorage.setItem('gurps_mesa_master_order_v1', JSON.stringify(newOrderIds));
    } catch {}

    let updatedCombats = combats;
    if (activeCombat) {
      updatedCombats = combats.map((c) =>
        c.id === activeCombat.id ? { ...c, customOrder: newOrderIds } : c
      );
      setCombats(updatedCombats);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(updatedCombats));
      } catch {}
    }

    // Notificação direta e imediata de alteração da Ordem do Mestre para todos os usuários
    onlineSyncService.sendPayloadImmediate({
      type: 'SYNC_MASTER_ORDER',
      combatId: activeCombat?.id,
      customOrder: newOrderIds,
      timestamp: Date.now(),
    });

    try {
      broadcastChannelRef.current?.postMessage({
        type: 'SYNC_MASTER_ORDER',
        combatId: activeCombat?.id,
        customOrder: newOrderIds,
        sourceId: onlineSyncService.getClientId(),
        timestamp: Date.now(),
      });
    } catch {}

    if (typeof window !== 'undefined' && (window as any).parent?.hubMesaBus) {
      try {
        (window as any).parent.hubMesaBus.publish(
          JSON.stringify({
            type: 'SYNC_MASTER_ORDER',
            combatId: activeCombat?.id,
            customOrder: newOrderIds,
            timestamp: Date.now(),
          })
        );
      } catch {}
    }

    broadcastSync(updatedCombats, undefined, undefined, undefined, undefined, undefined, true);
  };

  // Auxiliares de log automático para todas as alterações na ficha (sem apagar ao voltar ao estado inicial)
  const hubFlat = (o?: NPC): Record<string, any> => {
    if (!o) return {};
    const F: Record<string, any> = {};
    const P: (keyof NPC)[] = [
      'name', 'title', 'playerName', 'hpCurrent', 'hpMax', 'fpCurrent', 'fpMax',
      'st', 'dx', 'iq', 'ht', 'per', 'will', 'basicSpeed', 'basicMove', 'naturalDr',
      'dodge', 'block', 'weight', 'height', 'combatManeuver', 'isDead', 'isVisibleToPlayer'
    ];
    for (const k of P) F[k as string] = o[k] === undefined || o[k] === null ? '' : o[k];
    F.avatar = (o.avatar || '') + '|' + (o.avatarPreset || '');
    for (const k of ['advantages', 'disadvantages', 'skills', 'combatSkills', 'combatPerks', 'equipment', 'assistantNotes'] as (keyof NPC)[]) {
      F['txt.' + k] = o[k] || '';
    }
    F.cond = (o.statusConditions || []).map((x) => typeof x === 'string' ? x : (x && (x as any).id) || (x as any).name).filter(Boolean).sort().join('|');
    const ta = o.turnActions || ({} as any);
    for (const k of ['parryCount', 'dodgeCount', 'blockCount', 'usedRetreat', 'shock', 'usedFatigueThisTurn', 'notes'] as (keyof NPC['turnActions'])[]) {
      F['ta.' + k] = ta[k] === undefined || ta[k] === null ? '' : ta[k];
    }
    for (const it of o.extraItems || []) {
      if (it && it.id) {
        F['item.' + it.id] = (it.name || 'Item') + '\x01' + (it.current ?? '') + '\x01' + (it.max ?? '');
      }
    }
    for (const k of ['weapons', 'parries', 'spells', 'armorLocations'] as (keyof NPC)[]) {
      F['arr.' + k] = JSON.stringify(o[k] || []);
    }
    for (const sp of o.activeSpells || []) {
      if (sp && sp.id) {
        F['actSpell.' + sp.id] = (sp.spellName || 'Magia') + '\x01' + (sp.targetName || '') + '\x01' + (sp.cost || 0);
      }
    }
    for (const sp of o.affectedSpells || []) {
      if (sp && sp.id) {
        F['affSpell.' + sp.id] = (sp.spellName || 'Magia') + '\x01' + (sp.casterName || '');
      }
    }
    return F;
  };

  const hubDescribe = (A: Record<string, any>, B: Record<string, any>, keys: string[], conds: ConditionDefinition[]): string => {
    const L: Record<string, string> = {
      name: 'Nome', title: 'Título', playerName: 'Jogador', hpCurrent: 'PV', hpMax: 'PV máx.',
      fpCurrent: 'FP', fpMax: 'FP máx.', st: 'ST', dx: 'DX', iq: 'IQ', ht: 'HT', per: 'Per', will: 'Will',
      basicSpeed: 'Speed', basicMove: 'Move', naturalDr: 'RD Nat.', dodge: 'Esquiva', block: 'Bloqueio',
      weight: 'Peso', height: 'Altura',
      'ta.parryCount': 'Aparar no turno', 'ta.dodgeCount': 'Esquiva no turno', 'ta.blockCount': 'Bloqueio no turno',
      'ta.usedRetreat': 'Recuo', 'ta.shock': 'Choque', 'ta.usedFatigueThisTurn': 'Fadiga no turno', 'ta.notes': 'Notas do turno'
    };
    const TX: Record<string, string> = {
      advantages: 'Vantagens', disadvantages: 'Desvantagens', skills: 'Perícias', combatSkills: 'Perícias de combate',
      combatPerks: 'Talentos', equipment: 'Equipamento', assistantNotes: 'Observações gerais'
    };
    const AR: Record<string, string> = {
      weapons: 'Armas', parries: 'Defesas de aparar', spells: 'Magias', armorLocations: 'Armaduras'
    };
    const v = (x: any) => (x === true ? 'sim' : x === false ? 'não' : x === '' ? '—' : String(x));
    const man = (id: any) => {
      const m = COMBAT_MANEUVERS.find((z) => z.id === id);
      return m ? m.name : id || 'Nenhuma';
    };
    const cn = (id: any) => {
      const m = (conds || []).find((z) => z && (z.id === id || z.label === id));
      return m ? m.label || m.id : id;
    };

    const out: string[] = [];
    for (const k of keys) {
      const a = A[k], b = B[k];
      if (k === 'isDead') out.push(b ? 'Marcado como morto' : 'Marcado como vivo');
      else if (k === 'isVisibleToPlayer') out.push(b ? 'Visível para os jogadores' : 'Oculto dos jogadores');
      else if (k === 'combatManeuver') out.push('Manobra: ' + man(a) + ' → ' + man(b));
      else if (k === 'avatar') out.push('Avatar alterado');
      else if (k.startsWith('txt.')) out.push((TX[k.slice(4)] || k.slice(4)) + ' editado');
      else if (k.startsWith('arr.')) out.push((AR[k.slice(4)] || k.slice(4)) + ' editado');
      else if (k === 'cond') {
        const x = new Set((a || '').split('|').filter(Boolean));
        const y = new Set((b || '').split('|').filter(Boolean));
        const ad = [...y].filter((z) => !x.has(z)).map(cn);
        const rm = [...x].filter((z) => !y.has(z)).map(cn);
        if (ad.length) out.push('Condição adicionada: ' + ad.join(', '));
        if (rm.length) out.push('Condição removida: ' + rm.join(', '));
      } else if (k.startsWith('item.')) {
        const pa = a === undefined ? null : String(a).split('\x01');
        const pb = b === undefined ? null : String(b).split('\x01');
        if (!pa) out.push('Item adicionado: ' + pb![0] + (pb![1] ? ' (' + pb![1] + ')' : ''));
        else if (!pb) out.push('Item removido: ' + pa[0]);
        else {
          if (pa[0] !== pb[0]) out.push('Item renomeado: ' + pa[0] + ' → ' + pb[0]);
          if (pa[1] !== pb[1]) out.push(pb[0] + ': ' + v(pa[1]) + ' → ' + v(pb[1]));
          if (pa[2] !== pb[2]) out.push(pb[0] + ' (máx.): ' + v(pa[2]) + ' → ' + v(pb[2]));
        }
      } else if (k.startsWith('actSpell.')) {
        const pa = a === undefined ? null : String(a).split('\x01');
        const pb = b === undefined ? null : String(b).split('\x01');
        if (!pa) out.push('Magia ativa adicionada: ' + pb![0] + (pb![1] ? ' no alvo ' + pb![1] : '') + (Number(pb![2]) ? ' (Custo: ' + pb![2] + ' FP)' : ''));
        else if (!pb) out.push('Magia ativa encerrada: ' + pa[0]);
        else out.push('Magia ativa alterada: ' + pb[0]);
      } else if (k.startsWith('affSpell.')) {
        const pa = a === undefined ? null : String(a).split('\x01');
        const pb = b === undefined ? null : String(b).split('\x01');
        if (!pa) out.push('Efeito de magia recebido: ' + pb![0] + (pb![1] ? ' de ' + pb![1] : ''));
        else if (!pb) out.push('Efeito de magia removido: ' + pa[0]);
      } else if (k === 'ta.usedRetreat') {
        out.push(b ? 'Recuo utilizado no turno' : 'Recuo desmarcado');
      } else if (k === 'ta.usedFatigueThisTurn') {
        out.push(b ? 'Fadiga utilizada no turno' : 'Fadiga do turno zerada');
      } else if (k === 'ta.notes') {
        out.push('Notas do turno editadas');
      } else {
        out.push((L[k] || k) + ': ' + v(a) + ' → ' + v(b));
      }
    }
    return out.join(' · ');
  };

  const hubAuto = (neu: NPC, old: NPC | undefined): NPC => {
    try {
      if (!neu || !old) return neu;
      const hn = neu.history || [], ho = old.history || [];
      // Se já houver um registro manual novo (ex: DamageCalculatorModal), não duplica
      if (hn.length !== ho.length || (hn[0] && hn[0].id) !== (ho[0] && ho[0].id)) return neu;
      const A = hubFlat(old), B = hubFlat(neu);
      const keys = [...new Set([...Object.keys(A), ...Object.keys(B)])].filter((k) =>
        A[k] !== B[k] && /^(hpCurrent|hpMax|fpCurrent|fpMax|cond|combatManeuver|isDead|ta\..*|item\..*|actSpell\..*|affSpell\..*)$/.test(k)
      ).sort();
      if (!keys.length) return neu;

      const now = Date.now();
      const { author, authorName } = getCurrentAuthorInfo();
      const currentRound = effectiveRound;
      const combatId = activeCombat ? activeCombat.id : undefined;

      const variableKey = keys.join(',');
      const lastEntry = ho[0];

      // Se o último registro do histórico for na mesma variável, mesma rodada e mesmo autor (dentro da janela de 90s)
      const lastTime = lastEntry ? (lastEntry.timestampMs || parseInt(lastEntry.id.split('-')[1] || '0', 10)) : 0;
      const isRecent = !lastTime || (now - lastTime < 90000);

      const isSameVariable =
        lastEntry &&
        (lastEntry.type === 'edit' || (lastEntry as any).auto === 1) &&
        (lastEntry.variableKey === variableKey || (lastEntry as any).keys === variableKey) &&
        lastEntry.round === currentRound &&
        lastEntry.author === author &&
        isRecent;

      if (isSameVariable) {
        // Constrói o estado inicial A a partir do valor inicial guardado neste registro
        const startA = { ...A };
        if (keys.length === 1) {
          if (lastEntry.initialValue !== undefined) {
            startA[keys[0]] = lastEntry.initialValue;
          }
        } else if (lastEntry.initialValues) {
          Object.assign(startA, lastEntry.initialValues);
        }

        // Se voltou exatamente ao valor inicial de quando começou a editar esta variável (ex: -1 e depois +1),
        // remove o registro para não poluir o histórico
        const returnedToInitial = keys.every((k) => startA[k] === B[k]);
        if (returnedToInitial) {
          return {
            ...neu,
            history: ho.slice(1),
          };
        }

        const d = hubDescribe(startA, B, keys, conditions);
        if (!d) return neu;

        const updatedEntry: ActionLogEntry = {
          ...lastEntry,
          author: lastEntry.author || author,
          authorName: authorName || lastEntry.authorName,
          timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
          timestampMs: now,
          description: d + (authorName ? ' — por ' + authorName : ''),
        };

        return {
          ...neu,
          history: [updatedEntry, ...ho.slice(1)],
        };
      }

      // Se trocou a variável (ou primeiro clique nesta variável), abre um NOVO registro
      const d = hubDescribe(A, B, keys, conditions);
      if (!d) return neu;

      const newEntry: ActionLogEntry = {
        id: `log-${now}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
        timestampMs: now,
        author: author,
        authorName: authorName,
        type: 'edit',
        variableKey: variableKey,
        initialValue: keys.length === 1 ? A[keys[0]] : undefined,
        initialValues: keys.length > 1 ? Object.fromEntries(keys.map((k) => [k, A[k]])) : undefined,
        description: d + (authorName ? ' — por ' + authorName : ''),
        combatId: combatId,
        round: currentRound,
      };

      return {
        ...neu,
        history: [newEntry, ...hn],
      };
    } catch (e) {
      return neu;
    }
  };

  // Atualização unificada de Personagem ou NPC (usando stateRef para garantir sincronização síncrona sem race conditions)
  const handleUpdateNpc = (updatedNpc: NPC) => {
    const oldNpc = stateRef.current.players.find((p) => p.id === updatedNpc.id) ||
      stateRef.current.combats.flatMap((c) => c.npcs || []).find((n) => n.id === updatedNpc.id);
    const autoLoggedNpc = hubAuto(updatedNpc, oldNpc);
    const editTimestamp = Date.now();
    const npcWithTimestamp: NPC = {
      ...autoLoggedNpc,
      updatedAt: editTimestamp,
    };
    lastLocalEditTimestampRef.current = editTimestamp;

    let playersChanged = false;
    let nextPlayers = stateRef.current.players;
    if (nextPlayers.some((p: NPC) => p.id === npcWithTimestamp.id)) {
      nextPlayers = nextPlayers.map((p: NPC) => (p.id === npcWithTimestamp.id ? npcWithTimestamp : p));
      playersChanged = true;
    } else if (npcWithTimestamp.characterType === 'player') {
      nextPlayers = [...nextPlayers, npcWithTimestamp];
      playersChanged = true;
    }

    let combatsChanged = false;
    let nextCombats = stateRef.current.combats;
    if (nextCombats.some((c: Combat) => (c.npcs || []).some((n: NPC) => n.id === npcWithTimestamp.id))) {
      nextCombats = nextCombats.map((c: Combat) => ({
        ...c,
        npcs: (c.npcs || []).map((n: NPC) => (n.id === npcWithTimestamp.id ? npcWithTimestamp : n)),
      }));
      combatsChanged = true;
    } else if (npcWithTimestamp.characterType !== 'player') {
      const currentActiveId = stateRef.current.activeCombatId;
      nextCombats = nextCombats.map((c: Combat) =>
        c.id === currentActiveId
          ? {
              ...c,
              npcs: [...(c.npcs || []).filter((n) => n.id !== npcWithTimestamp.id), npcWithTimestamp],
            }
          : c
      );
      combatsChanged = true;
    }

    // Sincronização unificada: se o NPC mudou isVisibleToPlayer na ficha/lista, sincroniza o token no tabuleiro tático
    if (
      npcWithTimestamp.characterType !== 'player' &&
      typeof npcWithTimestamp.isVisibleToPlayer === 'boolean' &&
      oldNpc &&
      oldNpc.isVisibleToPlayer !== npcWithTimestamp.isVisibleToPlayer
    ) {
      const isVisible = npcWithTimestamp.isVisibleToPlayer;
      let tokenUpdated = false;
      nextCombats = nextCombats.map((c: Combat) => {
        if (!c.tacticalState?.tokens?.some((t) => t.npcId === npcWithTimestamp.id)) return c;
        const updatedTokens = c.tacticalState.tokens.map((t) =>
          t.npcId === npcWithTimestamp.id
            ? {
                ...t,
                hiddenFromPlayers: !isVisible,
                layer: (isVisible ? 'tokens' : 'gm') as any,
              }
            : t
        );
        tokenUpdated = true;
        return {
          ...c,
          tacticalState: {
            ...c.tacticalState,
            tokens: updatedTokens,
          },
        };
      });
      if (tokenUpdated) {
        combatsChanged = true;
      }
    }

    // Atualiza combatsPoolRef
    Object.keys(combatsPoolRef.current).forEach((cbId) => {
      const poolEntry = combatsPoolRef.current[cbId];
      if (poolEntry && Array.isArray(poolEntry.npcs)) {
        const idx = poolEntry.npcs.findIndex((n) => n.id === npcWithTimestamp.id);
        if (idx >= 0) {
          poolEntry.npcs[idx] = npcWithTimestamp;
        } else if (npcWithTimestamp.characterType !== 'player' && cbId === stateRef.current.activeCombatId) {
          poolEntry.npcs.push(npcWithTimestamp);
        }
      }
    });

    if (playersChanged) {
      stateRef.current.players = nextPlayers;
      setPlayers(nextPlayers);
    }
    if (combatsChanged) {
      stateRef.current.combats = nextCombats;
      setCombats(nextCombats);
    }

    setDamageModalNpc((prev) => (prev && prev.id === npcWithTimestamp.id ? npcWithTimestamp : prev));

    systemLogger.addLog(
      'LOCAL_EDIT',
      `Ficha de "${npcWithTimestamp.name}" atualizada localmente`,
      {
        id: npcWithTimestamp.id,
        characterType: npcWithTimestamp.characterType,
        hp: `${npcWithTimestamp.hpCurrent}/${npcWithTimestamp.hpMax}`,
        fp: `${npcWithTimestamp.fpCurrent}/${npcWithTimestamp.fpMax}`,
        parryCount: npcWithTimestamp.turnActions?.parryCount ?? 0,
        dodgeCount: npcWithTimestamp.turnActions?.dodgeCount ?? 0,
        blockCount: npcWithTimestamp.turnActions?.blockCount ?? 0,
        extraItemsCount: npcWithTimestamp.extraItems?.length ?? 0,
        isVisibleToPlayer: npcWithTimestamp.isVisibleToPlayer,
        updatedAt: npcWithTimestamp.updatedAt,
      }
    );

    broadcastSync(
      combatsChanged ? nextCombats : undefined,
      undefined,
      undefined,
      undefined,
      playersChanged ? nextPlayers : undefined,
      npcWithTimestamp,
      true
    );
  };

  const handlePartialUpdateNpc = (id: string, updates: Partial<NPC>) => {
    const editTimestamp = Date.now();
    lastLocalEditTimestampRef.current = editTimestamp;
    const target = allCharacters.find((c: NPC) => c.id === id);
    if (!target) return;
    handleUpdateNpc({ ...target, ...updates, updatedAt: editTimestamp });
  };

  // Exclusão unificada de Personagem ou NPC
  const handleDeleteNpc = (npcId: string) => {
    const isPlayer = players.some((p) => p.id === npcId);
    if (isPlayer) {
      handleDeletePlayer(npcId);
      return;
    } else if (activeCombat) {
      const updated = combats.map((c) => {
        if (c.id !== activeCombat.id) return c;
        const updatedList = c.npcs.filter((n: NPC) => n.id !== npcId);
        return { ...c, npcs: updatedList };
      });
      setCombats(updated);
      stateRef.current.combats = updated;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
      } catch (e) {}
      broadcastSync(updated);
      if (selectedNpcId === npcId) {
        const remainingNpcs = activeCombat.npcs.filter((n: NPC) => n.id !== npcId && n.characterType !== 'player');
        setSelectedNpcId(players[0]?.id || remainingNpcs[0]?.id || '');
      }
    }
  };

  // Duplicação com numeração incremental
  const handleDuplicateNpc = (npc: NPC) => {
    const isPlayerChar = npc.characterType === 'player' || players.some((p) => p.id === npc.id);
    if (!isPlayerChar && (!activeCombat || isNoCombat)) return;

    const dupId = `char-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const existingNames = allCharacters.map((n: NPC) => n.name);
    const newIncrementalName = getNextIncrementalName(npc.name, existingNames);

    const dupNow = Date.now();
    const { author: dupAuthor, authorName: dupAuthorName } = getCurrentAuthorInfo();
    const duplicated: NPC = {
      ...npc,
      id: dupId,
      name: newIncrementalName,
      history: [
        {
          id: `hist-${dupNow}`,
          timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
          timestampMs: dupNow,
          round: effectiveRound,
          author: dupAuthor,
          authorName: dupAuthorName,
          type: 'note',
          description: `Duplicado a partir de ${npc.name}`,
        },
      ],
    };

    if (isPlayerChar) {
      const updatedPlayers = [...players, duplicated];
      setPlayers(updatedPlayers);
      broadcastSync(undefined, undefined, undefined, undefined, updatedPlayers);
    } else if (activeCombat && !isNoCombat) {
      const updated = combats.map((c) =>
        c.id === activeCombat.id ? { ...c, npcs: [...c.npcs, duplicated] } : c
      );
      setCombats(updated);
      broadcastSync(updated);
    }
    setSelectedNpcId(dupId);
    setIsHomeScreen(false);
  };

  // Weapon Modal Handlers
  const handleSaveWeapon = (savedWeapon: Weapon) => {
    if (!selectedNpc) return;
    const currentWeapons = Array.isArray(selectedNpc.weapons) ? selectedNpc.weapons : [];
    const exists = currentWeapons.some((w: Weapon) => w.id === savedWeapon.id);
    const updatedWeapons = exists
      ? currentWeapons.map((w: Weapon) => (w.id === savedWeapon.id ? savedWeapon : w))
      : [...currentWeapons, savedWeapon];
    handleUpdateNpc({
      ...selectedNpc,
      weapons: updatedWeapons,
    });
    setWeaponModalState({ isOpen: false, weapon: null });
  };

  // Conditions CRUD Handlers (Globais da Mesa de RPG)
  const handleCreateCondition = (conditionData: Omit<ConditionDefinition, 'id'>) => {
    const newCond: ConditionDefinition = {
      ...conditionData,
      id: `cond-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    };
    const updated = [...conditions, newCond];
    setConditions(updated);
    stateRef.current.conditions = updated;
    try {
      localStorage.setItem(CONDITIONS_KEY, JSON.stringify(updated));
    } catch (e) {}
    broadcastSync(undefined, updated);
  };

  const handleUpdateCondition = (id: string, updatedData: Omit<ConditionDefinition, 'id'>) => {
    const updated = conditions.map((c) => (c.id === id ? { ...updatedData, id } : c));
    setConditions(updated);
    stateRef.current.conditions = updated;
    try {
      localStorage.setItem(CONDITIONS_KEY, JSON.stringify(updated));
    } catch (e) {}
    broadcastSync(undefined, updated);
  };

  const handleDeleteCondition = (conditionId: string) => {
    const updated = conditions.filter((c) => c.id !== conditionId);
    setConditions(updated);
    stateRef.current.conditions = updated;
    try {
      localStorage.setItem(CONDITIONS_KEY, JSON.stringify(updated));
    } catch (e) {}
    // Remove também de qualquer NPC ou Personagem que a possua
    const updatedPlayers = players.map((p) => ({
      ...p,
      statusConditions: (p.statusConditions || []).filter((id) => id !== conditionId),
    }));
    setPlayers(updatedPlayers);
    stateRef.current.players = updatedPlayers;
    try {
      localStorage.setItem(PLAYERS_STORAGE_KEY, JSON.stringify(updatedPlayers));
    } catch (e) {}

    const updatedCombats = combats.map((c) => ({
      ...c,
      npcs: (Array.isArray(c.npcs) ? c.npcs : []).map((n) => ({
        ...n,
        statusConditions: (n.statusConditions || []).filter((id) => id !== conditionId),
      })),
    }));
    setCombats(updatedCombats);
    stateRef.current.combats = updatedCombats;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updatedCombats));
    } catch (e) {}
    broadcastSync(updatedCombats, updated, undefined, undefined, updatedPlayers);
  };

  const handleToggleNpcCondition = (conditionId: string, duration?: number, round?: number) => {
    if (!selectedNpc) return;
    const current = selectedNpc.statusConditions || [];
    const exists = current.includes(conditionId);
    const updated = exists ? current.filter((c: string) => c !== conditionId) : [...current, conditionId];
    
    const nextMeta = { ...(selectedNpc.conditionMetadata || {}) };
    if (exists) {
      delete nextMeta[conditionId];
    } else {
      const curRnd = isNoCombat ? 0 : (round !== undefined ? round : effectiveRound);
      nextMeta[conditionId] = {
        startRound: curRnd,
        duration: duration,
      };
    }

    handleUpdateNpc({
      ...selectedNpc,
      statusConditions: updated,
      conditionMetadata: nextMeta,
    });
  };

  // User Accounts CRUD Handlers
  const handleCreateUser = (name: string, role: UserRole, initialPassword: string) => {
    const newUser: UserAccount = {
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      role,
      password: initialPassword || '123',
      needsPasswordReset: false,
      createdAt: new Date().toLocaleDateString('pt-BR'),
    };
    const updated = [...users, newUser];
    setUsers(updated);
    broadcastSync(undefined, undefined, updated);
  };

  const handleResetUserPassword = (userId: string) => {
    const updated = users.map((u) => (u.id === userId ? { ...u, needsPasswordReset: true } : u));
    setUsers(updated);
    broadcastSync(undefined, undefined, updated);
  };

  const handleDeleteUser = (userId: string) => {
    const updated = users.filter((u) => u.id !== userId);
    setUsers(updated);
    broadcastSync(undefined, undefined, updated);
  };

  const handleUpdateUserPassword = (userId: string, newPassword: string) => {
    const updated = users.map((u) => (u.id === userId ? { ...u, password: newPassword, needsPasswordReset: false } : u));
    setUsers(updated);
    broadcastSync(undefined, undefined, updated);
  };

  const handleSwitchUser = () => {
    setCurrentUser(null);
    try {
      localStorage.removeItem('hounds_active_user');
      if (typeof window !== 'undefined') {
        (window as any).hubUser = null;
        if ((window as any).parent) (window as any).parent.hubUser = null;
      }
    } catch {}
    setLoginModalOpen(true);
  };

  const persistAndSyncEditors = (next: string[]) => {
    setEditorUserIds(next);
    stateRef.current.editorUserIds = next;
    try {
      localStorage.setItem(EDITORS_STORAGE_KEY, JSON.stringify(next));
      broadcastChannelRef.current?.postMessage({
        type: 'SYNC_EDITORS',
        editorUserIds: next,
        sourceId: onlineSyncService.getClientId(),
      });
      onlineSyncService.sendPayloadImmediate({
        type: 'SYNC_EDITORS',
        editorUserIds: next,
        timestamp: Date.now(),
      });
      if ((window as any).parent?.hubMesaBus) {
        (window as any).parent.hubMesaBus.publish(
          JSON.stringify({ type: 'SYNC_EDITORS', editorUserIds: next, timestamp: Date.now() })
        );
      }
    } catch {}
    const currentCombats = stateRef.current.combats || combats;
    const updatedCombats = currentCombats.map((c) => ({ ...c, editorUserIds: next }));
    stateRef.current.combats = updatedCombats;
    setCombats(updatedCombats);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updatedCombats));
    } catch {}
    broadcastSync(updatedCombats);
  };

  const handleSetPlayerPermissionMode = (userId: string, mode: PlayerEditMode) => {
    const targetUser = users.find((u) => u.id === userId || u.name === userId);
    const targetId = targetUser ? targetUser.id : userId;
    const targetName = targetUser ? targetUser.name : null;

    const next = setUserEditModeInList(
      editorUserIds,
      { id: targetId, name: targetName },
      mode
    );
    persistAndSyncEditors(next);
  };

  const handleTogglePlayerPermission = (userId: string) => {
    const targetUser = users.find((u) => u.id === userId || u.name === userId);
    const targetId = targetUser ? targetUser.id : userId;
    const targetName = targetUser ? targetUser.name : null;
    const currentMode = getPlayerEditMode({ id: targetId, name: targetName || undefined }, editorUserIds);
    handleSetPlayerPermissionMode(userId, currentMode === 'editor' ? 'spectator' : 'editor');
  };

  // Habilita ou retira a edição de todos os jogadores de uma vez (id e nome, como no Toggle individual)
  const handleSetAllPlayerPermissions = (allow: boolean) => {
    const playerUsers = (Array.isArray(users) ? users : []).filter((u) => u.role !== 'mestre');
    const next = allow ? playerUsers.flatMap((u) => (u.name ? [u.id, u.name] : [u.id])) : [];
    setEditorUserIds(next);
    stateRef.current.editorUserIds = next;
    try {
      localStorage.setItem(EDITORS_STORAGE_KEY, JSON.stringify(next));
      broadcastChannelRef.current?.postMessage({
        type: 'SYNC_EDITORS',
        editorUserIds: next,
        sourceId: onlineSyncService.getClientId(),
      });
      onlineSyncService.sendPayloadImmediate({
        type: 'SYNC_EDITORS',
        editorUserIds: next,
        timestamp: Date.now(),
      });
      if ((window as any).parent?.hubMesaBus) {
        (window as any).parent.hubMesaBus.publish(
          JSON.stringify({ type: 'SYNC_EDITORS', editorUserIds: next, timestamp: Date.now() })
        );
      }
    } catch {}
    const currentCombats = stateRef.current.combats || combats;
    const updatedCombats = currentCombats.map((c) => ({ ...c, editorUserIds: next }));
    stateRef.current.combats = updatedCombats;
    setCombats(updatedCombats);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(updatedCombats));
    } catch {}
    broadcastSync(updatedCombats);
  };

  const handleLinkCharacterToUser =(characterId: string, userId: string | null) => {
    const targetUser = userId ? users.find((u) => u.id === userId) : null;
    const uName = targetUser?.name || '';
    const now = Date.now();

    let playersChanged = false;
    const nextPlayers = stateRef.current.players.map((p) => {
      if (p.id === characterId) {
        playersChanged = true;
        return {
          ...p,
          userId: userId || undefined,
          playerName: uName,
          updatedAt: now,
        };
      }
      return p;
    });

    if (playersChanged) {
      stateRef.current.players = nextPlayers;
      setPlayers(nextPlayers);
      try {
        localStorage.setItem(PLAYERS_STORAGE_KEY, JSON.stringify(nextPlayers));
      } catch {}
    }

    let combatsChanged = false;
    const nextCombats = stateRef.current.combats.map((cb) => {
      let npcsChanged = false;
      const updatedNpcs = (cb.npcs || []).map((nc) => {
        if (nc.id === characterId) {
          npcsChanged = true;
          return {
            ...nc,
            userId: userId || undefined,
            playerName: uName,
            updatedAt: now,
          };
        }
        return nc;
      });

      if (npcsChanged) {
        combatsChanged = true;
        return { ...cb, npcs: updatedNpcs };
      }
      return cb;
    });

    if (combatsChanged) {
      stateRef.current.combats = nextCombats;
      setCombats(nextCombats);
    }

    if (playersChanged || combatsChanged) {
      broadcastSync(
        combatsChanged ? nextCombats : stateRef.current.combats,
        conditions,
        users,
        activeCombatId,
        playersChanged ? nextPlayers : stateRef.current.players
      );
    }
  };

  // Log and Damage Handlers
  const handleApplyDamage = (
    npcId: string,
    finalDamage: number,
    logEntry: Omit<ActionLogEntry, 'id'>
  ) => {
    const roundNumber = isNoCombat
      ? 0
      : (logEntry.round !== undefined 
        ? logEntry.round 
        : effectiveRound);
    const now = Date.now();
    const { author: resolvedAuthor, authorName: resolvedAuthorName } = getCurrentAuthorInfo(
      logEntry.authorName,
      logEntry.author
    );
    const entryWithId: ActionLogEntry = {
      ...logEntry,
      round: roundNumber,
      author: resolvedAuthor,
      authorName: resolvedAuthorName,
      timestampMs: logEntry.timestampMs ?? now,
      id: `log-${now}-${Math.random().toString(36).slice(2, 6)}`,
    };

    let updatedNpc: NPC | undefined;

    const applyDamageToLocations = (locs: NPC['armorLocations'] = []) => {
      if (!entryWithId.hitLocation || entryWithId.hitLocation.toLowerCase().includes('sem parte')) {
        return locs;
      }
      const isHeal = entryWithId.type === 'heal' || finalDamage < 0;
      const partDamage = entryWithId.bodyPartDamage ?? Math.abs(finalDamage);
      const normTarget = normalizeLocationKey(entryWithId.hitLocation);

      if (!isHeal) {
        return locs.map((loc) => {
          if (isSameLocation(loc.location, entryWithId.hitLocation || '')) {
            return {
              ...loc,
              damageTaken: (loc.damageTaken || 0) + partDamage,
            };
          }
          return loc;
        });
      }

      // Se for cura:
      let remainingHeal = partDamage;
      const updated = locs.map((loc) => {
        if (isSameLocation(loc.location, entryWithId.hitLocation || '')) {
          const currentDmg = loc.damageTaken || 0;
          const deduct = Math.min(currentDmg, remainingHeal);
          remainingHeal -= deduct;
          return {
            ...loc,
            damageTaken: currentDmg - deduct,
          };
        }
        return loc;
      });

      // Se sobrou cura e tem partes irmãs/membro pai (ex: curou Right Leg mas dano estava em Right Shins)
      if (remainingHeal > 0 && LIMB_RELATED_KEYS[normTarget]) {
        return updated.map((loc) => {
          const locNorm = normalizeLocationKey(loc.location);
          if (remainingHeal > 0 && LIMB_RELATED_KEYS[normTarget].includes(locNorm)) {
            const currentDmg = loc.damageTaken || 0;
            if (currentDmg > 0) {
              const deduct = Math.min(currentDmg, remainingHeal);
              remainingHeal -= deduct;
              return {
                ...loc,
                damageTaken: currentDmg - deduct,
              };
            }
          }
          return loc;
        });
      }

      return updated;
    };

    const updateOverridesForHeal = (overrides?: Record<string, number>) => {
      if (!overrides || !entryWithId.hitLocation) return overrides;
      const isHeal = entryWithId.type === 'heal' || finalDamage < 0;
      if (!isHeal) return overrides;
      const healVal = Math.abs(entryWithId.bodyPartDamage ?? finalDamage);
      const normLoc = normalizeLocationKey(entryWithId.hitLocation);
      const next = { ...overrides };
      let changed = false;

      if (next[normLoc] !== undefined) {
        next[normLoc] = Math.max(0, next[normLoc] - healVal);
        changed = true;
      }
      if (normLoc === 'right_shins' && next['right_leg'] !== undefined) {
        next['right_leg'] = Math.max(0, next['right_leg'] - healVal);
        changed = true;
      } else if (normLoc === 'left_shins' && next['left_leg'] !== undefined) {
        next['left_leg'] = Math.max(0, next['left_leg'] - healVal);
        changed = true;
      } else if (normLoc === 'right_forearm' && next['right_arm'] !== undefined) {
        next['right_arm'] = Math.max(0, next['right_arm'] - healVal);
        changed = true;
      } else if (normLoc === 'left_forearm' && next['left_arm'] !== undefined) {
        next['left_arm'] = Math.max(0, next['left_arm'] - healVal);
        changed = true;
      }
      return changed ? next : overrides;
    };

    const isPlayer = players.some((p) => p.id === npcId);
    if (isPlayer) {
      const updatedPlayers = players.map((p) => {
        if (p.id !== npcId) return p;
        const isHeal = finalDamage < 0 || entryWithId.type === 'heal';
        let newHp: number;
        if (isHeal) {
          const healVal = Math.abs(finalDamage);
          if (p.hpCurrent >= p.hpMax) {
            newHp = p.hpCurrent;
          } else {
            newHp = Math.min(p.hpMax, p.hpCurrent + healVal);
          }
        } else {
          newHp = p.hpCurrent - finalDamage;
        }

        const effectiveLogEntry: ActionLogEntry = {
          ...entryWithId,
          hpAfter: newHp,
        };

        // A morte é 100% manual e definida apenas pelo Mestre e Jogador Editor
        const updatedLocations = applyDamageToLocations(p.armorLocations);
        const updatedKits = p.armorKits?.map((kit) => {
          if (kit.id === p.activeArmorKitId || kit.isActive) {
            return { ...kit, locations: applyDamageToLocations(kit.locations) };
          }
          return kit;
        });

        updatedNpc = {
          ...p,
          hpCurrent: newHp,
          isDead: p.isDead,
          armorLocations: updatedLocations,
          armorKits: updatedKits,
          bodyPartDamageOverrides: updateOverridesForHeal(p.bodyPartDamageOverrides),
          history: [effectiveLogEntry, ...p.history],
          updatedAt: now,
        };
        return updatedNpc;
      });
      setPlayers(updatedPlayers);
      broadcastSync(undefined, undefined, undefined, undefined, updatedPlayers, updatedNpc);
    } else if (activeCombat) {
      const updated = combats.map((c) => {
        if (c.id !== activeCombat.id) return c;
        return {
          ...c,
          npcs: (Array.isArray(c.npcs) ? c.npcs : []).map((n) => {
            if (n.id !== npcId) return n;
            const isHeal = finalDamage < 0 || entryWithId.type === 'heal';
            let newHp: number;
            if (isHeal) {
              const healVal = Math.abs(finalDamage);
              if (n.hpCurrent >= n.hpMax) {
                newHp = n.hpCurrent;
              } else {
                newHp = Math.min(n.hpMax, n.hpCurrent + healVal);
              }
            } else {
              newHp = n.hpCurrent - finalDamage;
            }

            const effectiveLogEntry: ActionLogEntry = {
              ...entryWithId,
              hpAfter: newHp,
            };

            // A morte é 100% manual e definida apenas pelo Mestre e Jogador Editor
            const updatedLocations = applyDamageToLocations(n.armorLocations);
            const updatedKits = n.armorKits?.map((kit) => {
              if (kit.id === n.activeArmorKitId || kit.isActive) {
                return { ...kit, locations: applyDamageToLocations(kit.locations) };
              }
              return kit;
            });

            updatedNpc = {
              ...n,
              hpCurrent: newHp,
              isDead: n.isDead,
              armorLocations: updatedLocations,
              armorKits: updatedKits,
              bodyPartDamageOverrides: updateOverridesForHeal(n.bodyPartDamageOverrides),
              history: [effectiveLogEntry, ...(Array.isArray(n.history) ? n.history : [])],
              updatedAt: now,
            };
            return updatedNpc;
          }),
        };
      });
      setCombats(updated);
      broadcastSync(updated, undefined, undefined, undefined, undefined, updatedNpc);
    }
  };

  const handleApplyFatigue = (
    npcId: string,
    fpDelta: number,
    logEntry: Omit<ActionLogEntry, 'id'>,
    spellData?: {
      spellName: string;
      isActiveSpell: boolean;
      targetId: string;
      targetName: string;
      round: number;
      duration?: number;
    },
    manaStoneUsage?: {
      itemId: string;
      amount: number;
    }
  ) => {
    const now = Date.now();
    const spellInstanceId = `spell-${now}-${Math.random().toString(36).slice(2, 6)}`;
    const roundNumber = isNoCombat
      ? 0
      : (logEntry.round !== undefined 
        ? logEntry.round 
        : effectiveRound);
    // Busca o conjurador
    const caster = allCharacters.find((c: NPC) => c.id === npcId);
    const casterName = caster?.name || 'Conjurador';

    const stone = manaStoneUsage?.itemId
      ? (caster?.extraItems || []).find((it: any) => it.id === manaStoneUsage.itemId)
      : undefined;
    const stoneCurrent = stone ? (stone.current ?? stone.max ?? 0) : undefined;
    const stoneAfter = stone && manaStoneUsage ? Math.max(0, (stone.current ?? stone.max ?? 0) - manaStoneUsage.amount) : undefined;
    const isManaStoneSpent = Boolean(manaStoneUsage || logEntry.itemId || logEntry.itemBefore !== undefined);

    const { author: resolvedAuthor, authorName: resolvedAuthorName } = getCurrentAuthorInfo(
      logEntry.authorName,
      logEntry.author
    );
    const entryWithId: ActionLogEntry = {
      ...logEntry,
      round: roundNumber,
      author: resolvedAuthor,
      authorName: resolvedAuthorName,
      timestampMs: logEntry.timestampMs ?? now,
      id: `log-${now}-${Math.random().toString(36).slice(2, 6)}`,
      ...(manaStoneUsage?.itemId ? { itemId: manaStoneUsage.itemId } : {}),
      ...(stone ? {
        itemName: logEntry.itemName || stone.name,
        itemBefore: logEntry.itemBefore !== undefined ? logEntry.itemBefore : stoneCurrent,
        itemAfter: logEntry.itemAfter !== undefined ? logEntry.itemAfter : stoneAfter,
      } : {}),
      ...(isManaStoneSpent && fpDelta === 0 ? { fpBefore: undefined, fpAfter: undefined } : {}),
      ...(spellData ? {
        spellName: spellData.spellName,
        spellTargetName: spellData.targetName,
        ...(spellData.isActiveSpell ? { spellId: spellInstanceId } : {}),
      } : {}),
    };

    let nextPlayers = [...players];
    let nextCombats = [...combats];
    let playersChanged = false;
    let combatsChanged = false;

    // 1. Atualizar Conjurador (FP + Itens Extras se Pedra de Mana + Log + activeSpells se isActiveSpell)
    const updateCasterInList = (list: NPC[]): { list: NPC[]; updated?: NPC } => {
      let updated: NPC | undefined;
      const newList = list.map((n) => {
        if (n.id !== npcId) return n;
        let newFp: number;
        if (fpDelta > 0) {
          if (n.fpCurrent >= n.fpMax) {
            newFp = n.fpCurrent;
          } else {
            newFp = Math.min(n.fpMax, n.fpCurrent + fpDelta);
          }
        } else {
          newFp = Math.max(-n.fpMax, n.fpCurrent + fpDelta);
        }

        const effectiveLogEntry: ActionLogEntry = {
          ...entryWithId,
          ...(entryWithId.fpAfter !== undefined ? { fpAfter: newFp } : {}),
        };

        let nextExtraItems = n.extraItems || [];
        if (manaStoneUsage && manaStoneUsage.amount > 0) {
          nextExtraItems = nextExtraItems.map((it) => {
            if (it.id === manaStoneUsage.itemId) {
              return {
                ...it,
                current: Math.max(0, (it.current ?? 0) - manaStoneUsage.amount),
              };
            }
            return it;
          });
        }

        let nextActiveSpells = n.activeSpells || [];
        if (spellData && spellData.isActiveSpell) {
          nextActiveSpells = [
            ...nextActiveSpells,
            {
              id: spellInstanceId,
              spellName: spellData.spellName,
              targetId: spellData.targetId,
              targetName: spellData.targetName,
              round: spellData.round,
              duration: spellData.duration,
              cost: Math.abs(fpDelta) + (manaStoneUsage?.amount || 0),
              casterId: n.id,
              casterName: n.name,
              createdAt: new Date().toISOString(),
            },
          ];
        }
        updated = {
          ...n,
          fpCurrent: newFp,
          extraItems: nextExtraItems,
          activeSpells: nextActiveSpells,
          history: [effectiveLogEntry, ...(Array.isArray(n.history) ? n.history : [])],
          updatedAt: now,
        };
        return updated;
      });
      return { list: newList, updated };
    };

    const isCasterPlayer = nextPlayers.some((p) => p.id === npcId);
    let updatedCasterNpc: NPC | undefined;
    if (isCasterPlayer) {
      const res = updateCasterInList(nextPlayers);
      nextPlayers = res.list;
      updatedCasterNpc = res.updated;
      playersChanged = true;
    } else if (activeCombat) {
      nextCombats = nextCombats.map((c) => {
        if (c.id !== activeCombat.id) return c;
        const res = updateCasterInList(c.npcs);
        updatedCasterNpc = res.updated;
        return { ...c, npcs: res.list };
      });
      combatsChanged = true;
    }

    // 2. Se for Magia Ativa (e não for em área), atualizar o Alvo (affectedSpells)
    if (spellData && spellData.isActiveSpell && spellData.targetId && spellData.targetId !== 'area' && !(spellData as any).isAreaSpell) {
      const targetId = spellData.targetId;

      const updateTargetInList = (list: NPC[]) => {
        return list.map((n) => {
          if (n.id !== targetId) return n;
          const nextAffected = [
            ...(n.affectedSpells || []),
            {
              id: spellInstanceId,
              spellName: spellData.spellName,
              casterId: npcId,
              casterName: casterName,
              round: spellData.round,
              duration: spellData.duration,
              createdAt: new Date().toISOString(),
            },
          ];
          return {
            ...n,
            affectedSpells: nextAffected,
            updatedAt: now,
          };
        });
      };

      if (nextPlayers.some((p) => p.id === targetId)) {
        nextPlayers = updateTargetInList(nextPlayers);
        playersChanged = true;
      }
      if (activeCombat && nextCombats.some((c) => c.id === activeCombat.id && c.npcs.some((n) => n.id === targetId))) {
        nextCombats = nextCombats.map((c) => {
          if (c.id !== activeCombat.id) return c;
          return { ...c, npcs: updateTargetInList(c.npcs) };
        });
        combatsChanged = true;
      }
    }

    if (playersChanged) setPlayers(nextPlayers);
    if (combatsChanged) setCombats(nextCombats);

    // Conjurador com o estado final (contendo activeSpells e affectedSpells se ele próprio for o alvo)
    const finalCaster = nextPlayers.find((p) => p.id === npcId) || (nextCombats.find((c) => c.id === activeCombat?.id)?.npcs || []).find((n) => n.id === npcId);
    const finalTarget = (spellData && spellData.isActiveSpell && spellData.targetId !== npcId)
      ? (nextPlayers.find((p) => p.id === spellData.targetId) || (nextCombats.find((c) => c.id === activeCombat?.id)?.npcs || []).find((n) => n.id === spellData.targetId))
      : undefined;

    broadcastSync(
      combatsChanged ? nextCombats : undefined,
      undefined,
      undefined,
      undefined,
      playersChanged ? nextPlayers : undefined,
      finalCaster
    );

    if (finalTarget) {
      try {
        broadcastChannelRef.current?.postMessage({
          type: 'SYNC_NPC',
          sourceId: onlineSyncService.getClientId(),
          timestamp: now,
          npc: finalTarget,
        });
      } catch (e) {}
      onlineSyncService.sendPayloadImmediate({
        type: 'SYNC_NPC',
        timestamp: now,
        npc: finalTarget,
      });
    }
  };

  // Remove Magia Ativa (remove do conjurador e do respectivo alvo)
  const handleRemoveActiveSpell = (casterId: string, spellId: string) => {
    const now = Date.now();
    let nextPlayers = [...players];
    let nextCombats = [...combats];
    let playersChanged = false;
    let combatsChanged = false;

    // Remove do conjurador (activeSpells) e do alvo (affectedSpells)
    const cleanSpellsFromList = (list: NPC[]): NPC[] => {
      return list.map((n) => {
        let changed = false;
        let newActive = n.activeSpells;
        let newAffected = n.affectedSpells;

        if (n.activeSpells?.some((s) => s.id === spellId)) {
          newActive = n.activeSpells.filter((s) => s.id !== spellId);
          changed = true;
        }
        if (n.affectedSpells?.some((s) => s.id === spellId)) {
          newAffected = n.affectedSpells.filter((s) => s.id !== spellId);
          changed = true;
        }

        if (changed) {
          const removedName = n.activeSpells?.find((s) => s.id === spellId)?.spellName ||
            n.affectedSpells?.find((s) => s.id === spellId)?.spellName || 'Magia';
          const { author: spellAuthor, authorName: spellAuthorName } = getCurrentAuthorInfo();
          const spellLog: ActionLogEntry = {
            id: `log-${now}-${Math.random().toString(36).slice(2, 6)}`,
            timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
            timestampMs: now,
            author: spellAuthor,
            authorName: spellAuthorName,
            type: 'spell',
            description: `Magia encerrada: ${removedName}${spellAuthorName ? ' — por ' + spellAuthorName : ''}`,
            combatId: activeCombat?.id,
            round: effectiveRound,
          };
          return {
            ...n,
            activeSpells: newActive,
            affectedSpells: newAffected,
            history: [spellLog, ...(n.history || [])],
            updatedAt: now,
          };
        }
        return n;
      });
    };

    if (nextPlayers.some((p) => p.activeSpells?.some((s) => s.id === spellId) || p.affectedSpells?.some((s) => s.id === spellId))) {
      nextPlayers = cleanSpellsFromList(nextPlayers);
      playersChanged = true;
    }

    if (activeCombat) {
      nextCombats = nextCombats.map((c) => {
        if (c.id !== activeCombat.id) return c;
        return { ...c, npcs: cleanSpellsFromList(c.npcs) };
      });
      combatsChanged = true;
    }

    if (playersChanged) setPlayers(nextPlayers);
    if (combatsChanged) setCombats(nextCombats);

    broadcastSync(
      combatsChanged ? nextCombats : undefined,
      undefined,
      undefined,
      undefined,
      playersChanged ? nextPlayers : undefined
    );
  };

  // Remove Magia de Sob Efeito (remove do alvo e do respectivo conjurador)
  const handleRemoveAffectedSpell = (targetId: string, spellId: string) => {
    handleRemoveActiveSpell(targetId, spellId);
  };

  const handleApplyItemChange = (
    npcId: string,
    itemId: string,
    delta: number,
    logEntry: Omit<ActionLogEntry, 'id'>
  ) => {
    const roundNumber = isNoCombat
      ? 0
      : (logEntry.round !== undefined 
        ? logEntry.round 
        : effectiveRound);
    const now = Date.now();
    const { author: resolvedAuthor, authorName: resolvedAuthorName } = getCurrentAuthorInfo(
      logEntry.authorName,
      logEntry.author
    );
    const entryWithId: ActionLogEntry = {
      ...logEntry,
      round: roundNumber,
      author: resolvedAuthor,
      authorName: resolvedAuthorName,
      timestampMs: logEntry.timestampMs ?? now,
      id: `log-${now}-${Math.random().toString(36).slice(2, 6)}`,
    };

    let updatedNpc: NPC | undefined;
    const isPlayer = players.some((p) => p.id === npcId);
    if (isPlayer) {
      const updatedPlayers = players.map((p) => {
        if (p.id !== npcId) return p;
        const currentItems = p.extraItems || [];
        const updatedItems = currentItems.map((it) => {
          if (it.id === itemId) {
            const nextVal = Math.max(0, (Number(it.current) || 0) + delta);
            return { ...it, current: nextVal };
          }
          return it;
        });
        updatedNpc = {
          ...p,
          extraItems: updatedItems,
          history: [entryWithId, ...(p.history || [])],
          updatedAt: now,
        };
        return updatedNpc;
      });
      setPlayers(updatedPlayers);
      broadcastSync(undefined, undefined, undefined, undefined, updatedPlayers, updatedNpc);
    } else if (activeCombat) {
      const updated = combats.map((c) => {
        if (c.id !== activeCombat.id) return c;
        return {
          ...c,
          npcs: (Array.isArray(c.npcs) ? c.npcs : []).map((n) => {
            if (n.id !== npcId) return n;
            const currentItems = n.extraItems || [];
            const updatedItems = currentItems.map((it) => {
              if (it.id === itemId) {
                const nextVal = Math.max(0, (Number(it.current) || 0) + delta);
                return { ...it, current: nextVal };
              }
              return it;
            });
            updatedNpc = {
              ...n,
              extraItems: updatedItems,
              history: [entryWithId, ...(n.history || [])].slice(0, MAX_NPC_HISTORY),
              updatedAt: now,
            };
            return updatedNpc;
          }),
        };
      });
      setCombats(updated);
      broadcastSync(updated, undefined, undefined, undefined, undefined, updatedNpc);
    }
  };

  const handleRollDice = (diceCount: number, diceSides: number = 6) => {
    const rolls: number[] = [];
    for (let i = 0; i < diceCount; i++) {
      rolls.push(Math.floor(Math.random() * diceSides) + 1);
    }
    const total = rolls.reduce((acc, val) => acc + val, 0);

    const isMestreUser = currentUser?.role === 'mestre';
    const curName = (currentUser?.name || '').trim().toLowerCase();

    let char: NPC | null = null;
    let charName = 'Mestre';
    let playerName = currentUser?.name || 'Mestre';

    if (!isMestreUser) {
      // Jogador: vincula estritamente ao personagem do usuário logado
      const curId = currentUser?.id;
      char =
        allCharacters.find(
          (c: NPC) => (curId && c.userId === curId) || (c.playerName && c.playerName.trim().toLowerCase() === curName)
        ) ||
        players.find(
          (p: NPC) => (curId && p.userId === curId) || (p.playerName && p.playerName.trim().toLowerCase() === curName)
        ) ||
        null;
      charName = char?.name || currentUser?.name || 'Jogador';
      playerName = char?.playerName || currentUser?.name || 'Jogador';
    } else {
      // Mestre: NÃO tem personagem, rolamento é do próprio Mestre
      char = null;
      charName = 'Mestre';
      playerName = currentUser?.name || 'Mestre';
    }

    const isSecretRoll = isMestreUser && hideGmRolls;

    const now = Date.now();
    const roundNumber = effectiveRound;
    const rollSharedId = `roll-${now}-${Math.random().toString(36).slice(2, 6)}`;
    const logDescription =
      diceCount === 3 && diceSides === 6
        ? `Rolou 3D6: [${rolls.join(', ')}] = ${total}`
        : diceCount === 1 && diceSides === 6
        ? `Rolou 1D6: [${rolls[0]}] = ${total}`
        : `Rolou ${diceCount}D${diceSides}: [${rolls.join(', ')}] = ${total}`;

    const { author: rollAuthor, authorName: rollAuthorName } = getCurrentAuthorInfo();
    const newEntry: ActionLogEntry = {
      id: rollSharedId,
      timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      timestampMs: now,
      author: rollAuthor,
      authorName: rollAuthorName,
      type: 'roll',
      combatId: activeCombat?.id,
      round: roundNumber,
      description: logDescription,
      amount: total,
      rolls: rolls,
      diceCount: diceCount,
      diceSides: diceSides,
      npcId: char?.id,
      npcName: char ? char.name : 'Mestre',
      npcAvatar: char?.avatar,
      npcPreset: char?.avatarPreset,
      npcCharacterType: char?.characterType || (isMestreUser ? 'npc' : 'player'),
      playerName: playerName,
      isSecret: isSecretRoll,
    } as any;

    if (char) {
      handleUpdateNpc({
        ...char,
        updatedAt: now,
        history: [newEntry, ...(char.history || [])].slice(0, MAX_NPC_HISTORY),
      });
    }

    // SEMPRE adiciona ao log global da Mesa (sessionEvents)
    setSessionEvents((prev) => [newEntry, ...prev.filter((e) => e.id !== newEntry.id)]);

    const latestActiveId = stateRef.current.activeCombatId || activeCombat?.id;
    const latestCombats = stateRef.current.combats.length > 0 ? stateRef.current.combats : combats;
    if (latestActiveId && latestCombats.some((c) => c.id === latestActiveId)) {
      // Vincula também aos eventos do combate usando stateRef mais recente para não perder mutação do mesmo tick
      const updatedCombats = latestCombats.map((c) =>
        c.id === latestActiveId ? { ...c, events: [newEntry, ...(c.events || []).filter((e) => e.id !== newEntry.id)] } : c
      );
      stateRef.current.combats = updatedCombats;
      setCombats(updatedCombats);
      if (!isSecretRoll) {
        broadcastSync(updatedCombats);
      }
    }

    const rollData: DiceRollResult = {
      id: rollSharedId,
      rolls,
      total,
      diceCount,
      diceSides,
      characterName: charName,
      playerName,
      avatar: char?.avatar,
      avatarPreset: char?.avatarPreset,
      timestamp: now,
    };

    // Registra para evitar que o eco de rede/realtime reinicie a animação já iniciada localmente
    if (rollSharedId) seenRollIdsRef.current.add(rollSharedId);
    if (newEntry?.id) seenRollIdsRef.current.add(newEntry.id);

    // Sincroniza o rolamento de dados pela rede apenas se NÃO for rolagem oculta do Mestre
    if (!isSecretRoll) {
      try {
        broadcastChannelRef.current?.postMessage({
          type: 'SYNC_DICE_ROLL',
          rollData,
          logEntry: newEntry,
          sourceId: onlineSyncService.getClientId(),
        });
      } catch (e) {}

      onlineSyncService.sendPayloadImmediate({
        type: 'SYNC_DICE_ROLL',
        rollData,
        logEntry: newEntry,
        timestamp: now,
      });

      if (typeof (window as any).parent !== 'undefined' && (window as any).parent?.hubMesaBus) {
        try {
          (window as any).parent.hubMesaBus.publish(
            JSON.stringify({
              type: 'SYNC_DICE_ROLL',
              rollData,
              logEntry: newEntry,
              timestamp: now,
            })
          );
          if (typeof (window as any).parent.hubMesaBus.saveRoll === 'function') {
            (window as any).parent.hubMesaBus.saveRoll(rollData, newEntry);
          }
        } catch (e) {}
      }
    } else {
      if (typeof (window as any).parent !== 'undefined' && (window as any).parent?.hubMesaBus) {
        try {
          if (typeof (window as any).parent.hubMesaBus.saveRoll === 'function') {
            (window as any).parent.hubMesaBus.saveRoll(rollData, newEntry);
          }
        } catch (e) {}
      }
    }

    setActiveDiceRoll(rollData);
  };

  const handleCloseDiceRollOverlay = useCallback(() => {
    setActiveDiceRoll(null);
  }, []);

  const handleClearActiveCombatHistory = () => {
    const now = Date.now();

    // 1. Marca todos os IDs de eventos conhecidos como excluídos
    const toDelete = new Set<string>();
    (sessionEvents || []).forEach((e) => { if (e.id) toDelete.add(e.id); });
    combats.forEach((c) => {
      (c.events || []).forEach((e) => { if (e.id) toDelete.add(e.id); });
      (c.npcs || []).forEach((n) => {
        (n.history || []).forEach((h) => { if (h.id) toDelete.add(h.id); });
      });
    });
    players.forEach((p) => {
      (p.history || []).forEach((h) => { if (h.id) toDelete.add(h.id); });
    });
    toDelete.forEach((id) => addDeletedLogEntryId(id));

    // 2. Define marco temporal de limpeza para bloquear restauração de rolagens antigas
    try {
      localStorage.setItem('gurps_log_cleared_before_timestamp', String(now));
      localStorage.removeItem('gurps_session_events_v1');
    } catch (e) {}

    // 3. Exclui do banco de dados (Supabase mesa_rolagens) se conectado
    const bus = (typeof window !== 'undefined' && ((window as any).parent?.hubMesaBus || (window as any).hubMesaBus));
    if (bus && typeof bus.clearAllRolls === 'function') {
      try { bus.clearAllRolls(); } catch (e) {}
    } else if (bus && typeof bus.deleteRoll === 'function') {
      toDelete.forEach((id) => {
        try { bus.deleteRoll(id); } catch (e) {}
      });
    }

    const updatedCombats = combats.map((c) => ({
      ...c,
      events: [],
      npcs: (Array.isArray(c.npcs) ? c.npcs : []).map((n) => ({ ...n, history: [], updatedAt: now })),
    }));
    const updatedPlayers = players.map((p) => ({
      ...p,
      history: [],
      updatedAt: now,
    }));
    setSessionEvents([]);
    stateRef.current.combats = updatedCombats;
    stateRef.current.players = updatedPlayers;
    setCombats(updatedCombats);
    setPlayers(updatedPlayers);
    broadcastSync(updatedCombats, undefined, undefined, undefined, updatedPlayers);

    // 4. Notifica outras abas e conexões em tempo real
    const clearPayload = { type: 'SYNC_LOG_CLEAR' as const, sourceId: onlineSyncService.getClientId(), timestamp: now };
    onlineSyncService.sendPayloadImmediate(clearPayload);
    if (broadcastChannelRef.current) {
      try { broadcastChannelRef.current.postMessage(clearPayload); } catch (e) {}
    }
    if (bus && typeof bus.publish === 'function') {
      try { bus.publish(JSON.stringify(clearPayload)); } catch (e) {}
    }
  };

  // Função de reversão completa do estado alterado por um registro do log
  const revertCharacterFromLogEntry = (
    npc: NPC,
    entry: ActionLogEntry
  ): { revertedNpc: NPC; spellInstanceIdToRemove?: string } => {
    const updated: NPC = {
      ...npc,
      turnActions: { ...npc.turnActions },
      extraItems: npc.extraItems ? [...npc.extraItems] : undefined,
      armorLocations: npc.armorLocations ? [...npc.armorLocations] : npc.armorLocations,
      armorKits: npc.armorKits ? [...npc.armorKits] : undefined,
      activeSpells: npc.activeSpells ? [...npc.activeSpells] : undefined,
      affectedSpells: npc.affectedSpells ? [...npc.affectedSpells] : undefined,
      statusConditions: npc.statusConditions ? [...npc.statusConditions] : [],
    };

    let spellInstanceIdToRemove: string | undefined;

    const revertDamageLocations = (locs: NPC['armorLocations'] = [], locName: string, dmg: number) => {
      if (!locName || locName.toLowerCase().includes('sem parte') || dmg <= 0) return locs;
      return locs.map((loc) => {
        if (isSameLocation(loc.location, locName)) {
          return {
            ...loc,
            damageTaken: Math.max(0, (loc.damageTaken || 0) - dmg),
          };
        }
        return loc;
      });
    };

    const type = entry.type || '';
    const desc = entry.description || '';
    const vk = entry.variableKey || (entry as any).keys || '';

    // 1. DANO (type === 'damage' ou indícios claros de dano aos PV)
    const isDamageEvent =
      type === 'damage' ||
      (entry.finalDamage !== undefined && entry.finalDamage > 0) ||
      (entry.rawDamage !== undefined && entry.rawDamage > 0) ||
      (type !== 'heal' && type !== 'rest' && desc.includes('Final: -') && desc.includes('PV'));

    if (isDamageEvent) {
      let dmg = entry.finalDamage ?? entry.amount;
      if (dmg === undefined && entry.hpBefore !== undefined && entry.hpAfter !== undefined) {
        dmg = entry.hpBefore - entry.hpAfter;
      }
      if (dmg === undefined || isNaN(dmg) || dmg <= 0) {
        const match = desc.match(/Final:\s*-?(\d+)\s*PV|-\s*(\d+)\s*PV/i);
        if (match) {
          dmg = parseInt(match[1] || match[2], 10);
        }
      }
      dmg = typeof dmg === 'number' && !isNaN(dmg) ? Math.max(0, dmg) : 0;

      if (dmg > 0) {
        const maxHp = Math.max(updated.hpMax, updated.hpCurrent);
        updated.hpCurrent = Math.min(maxHp, updated.hpCurrent + dmg);

        if (entry.hitLocation) {
          const partDmg = entry.bodyPartDamage ?? dmg;
          updated.armorLocations = revertDamageLocations(updated.armorLocations, entry.hitLocation, partDmg);
          if (updated.armorKits) {
            updated.armorKits = updated.armorKits.map((kit) => ({
              ...kit,
              locations: revertDamageLocations(kit.locations, entry.hitLocation!, partDmg),
            }));
          }
        }
      }
    }

    // 2. CURA (type === 'heal' ou indícios claros de recuperação de PV)
    else if (type === 'heal' || desc.includes('Recuperação de PV:') || (desc.startsWith('PV:') && desc.includes('+'))) {
      let heal: number | undefined = undefined;
      if (entry.hpAfter !== undefined && entry.hpBefore !== undefined) {
        heal = entry.hpAfter - entry.hpBefore;
      } else {
        heal = entry.amount;
      }
      if (heal === undefined || isNaN(heal) || heal <= 0) {
        const match = desc.match(/\+\s*(\d+)\s*PV/i);
        if (match) {
          heal = parseInt(match[1], 10);
        }
      }
      heal = typeof heal === 'number' && !isNaN(heal) ? Math.max(0, heal) : 0;
      if (heal > 0) {
        updated.hpCurrent = updated.hpCurrent - heal;
        if (entry.hitLocation) {
          const partDmg = entry.bodyPartDamage ?? heal;
          const addBackToLocs = (locs: NPC['armorLocations'] = []) => {
            return locs.map((loc) => {
              if (isSameLocation(loc.location, entry.hitLocation || '')) {
                return {
                  ...loc,
                  damageTaken: (loc.damageTaken || 0) + partDmg,
                };
              }
              return loc;
            });
          };
          updated.armorLocations = addBackToLocs(updated.armorLocations);
          if (updated.armorKits) {
            updated.armorKits = updated.armorKits.map((kit) => ({
              ...kit,
              locations: addBackToLocs(kit.locations),
            }));
          }
          if (updated.bodyPartDamageOverrides) {
            const normLoc = normalizeLocationKey(entry.hitLocation);
            const next = { ...updated.bodyPartDamageOverrides };
            let changed = false;
            if (next[normLoc] !== undefined) {
              next[normLoc] = next[normLoc] + partDmg;
              changed = true;
            }
            if (normLoc === 'right_shins' && next['right_leg'] !== undefined) {
              next['right_leg'] = next['right_leg'] + partDmg;
              changed = true;
            } else if (normLoc === 'left_shins' && next['left_leg'] !== undefined) {
              next['left_leg'] = next['left_leg'] + partDmg;
              changed = true;
            } else if (normLoc === 'right_forearm' && next['right_arm'] !== undefined) {
              next['right_arm'] = next['right_arm'] + partDmg;
              changed = true;
            } else if (normLoc === 'left_forearm' && next['left_arm'] !== undefined) {
              next['left_arm'] = next['left_arm'] + partDmg;
              changed = true;
            }
            if (changed) {
              updated.bodyPartDamageOverrides = next;
            }
          }
        }
      }
    }

    // 3. FADIGA (type === 'fatigue' ou indícios de gasto de fadiga)
    else if (type === 'fatigue' || desc.startsWith('Gasto de fadiga:') || desc.includes('FP: -')) {
      let fpSpent: number | undefined = undefined;
      if (entry.fpBefore !== undefined && entry.fpAfter !== undefined) {
        fpSpent = entry.fpBefore - entry.fpAfter;
      } else if (entry.amount !== undefined && !desc.includes('Mana [')) {
        fpSpent = entry.amount;
      }
      if (fpSpent === undefined || isNaN(fpSpent) || fpSpent <= 0) {
        const match = desc.match(/-\s*(\d+)\s*FP/i);
        if (match) {
          fpSpent = parseInt(match[1], 10);
        }
      }
      fpSpent = typeof fpSpent === 'number' && !isNaN(fpSpent) ? Math.max(0, fpSpent) : 0;

      if (fpSpent > 0) {
        const maxFp = Math.max(updated.fpMax, updated.fpCurrent);
        updated.fpCurrent = Math.min(maxFp, updated.fpCurrent + fpSpent);
      }

      // Restaura pedra de mana caso o gasto tenha sido via pedra
      let targetStone = entry.itemId
        ? (updated.extraItems || []).find((it) => it.id === entry.itemId)
        : undefined;
      if (!targetStone && desc) {
        targetStone = (updated.extraItems || []).find((it) => desc.includes(`[${it.name}]`));
      }
      if (targetStone) {
        const stoneAmt = entry.amount || (entry.itemBefore !== undefined && entry.itemAfter !== undefined ? entry.itemBefore - entry.itemAfter : 0) || 0;
        if (stoneAmt > 0) {
          updated.extraItems = (updated.extraItems || []).map((it) => {
            if (it.id === targetStone!.id) {
              return {
                ...it,
                current: Math.min(it.max, (it.current ?? 0) + stoneAmt),
              };
            }
            return it;
          });
        }
      }

      // Se lançou magia ativa associada a esta fadiga, remove dos activeSpells do conjurador e affectedSpells do alvo
      let spellInstanceId: string | undefined = entry.spellId || (entry as any).spellInstanceId;
      if (!spellInstanceId && desc.includes('Magia Ativa [')) {
        const match = desc.match(/Magia Ativa \[(.*?)\]/i);
        if (match) {
          const spellName = match[1];
          const activeSp = (updated.activeSpells || []).find(
            (s) => s.spellName === spellName && (entry.round === undefined || s.round === entry.round)
          );
          if (activeSp) {
            spellInstanceId = activeSp.id;
          }
        }
      }
      if (spellInstanceId) {
        spellInstanceIdToRemove = spellInstanceId;
        updated.activeSpells = (updated.activeSpells || []).filter((s) => s.id !== spellInstanceId);
      }
    }

    // 4. DESCANSO / RESTAURAÇÃO DE FADIGA (type === 'rest' ou indícios)
    else if (type === 'rest' || desc.includes('Descanso / Recuperação de Fadiga:') || (desc.startsWith('FP:') && desc.includes('+'))) {
      let fpGained: number | undefined = undefined;
      if (entry.fpAfter !== undefined && entry.fpBefore !== undefined) {
        fpGained = entry.fpAfter - entry.fpBefore;
      } else {
        fpGained = entry.amount;
      }
      if (fpGained === undefined || isNaN(fpGained) || fpGained <= 0) {
        const match = desc.match(/\+\s*(\d+)\s*FP/i);
        if (match) {
          fpGained = parseInt(match[1], 10);
        }
      }
      fpGained = typeof fpGained === 'number' && !isNaN(fpGained) ? Math.max(0, fpGained) : 0;
      if (fpGained > 0) {
        updated.fpCurrent = updated.fpCurrent - fpGained;
      }
    }

    // 5. ITENS EXTRAS (type === 'item')
    else if (type === 'item') {
      let targetItem = entry.itemId
        ? (updated.extraItems || []).find((it) => it.id === entry.itemId)
        : undefined;
      if (!targetItem && entry.itemName) {
        targetItem = (updated.extraItems || []).find((it) => it.name === entry.itemName);
      }
      let delta = entry.amount;
      if (delta === undefined && entry.itemAfter !== undefined && entry.itemBefore !== undefined) {
        delta = entry.itemAfter - entry.itemBefore;
      }
      if (targetItem && delta !== undefined && delta !== 0) {
        updated.extraItems = (updated.extraItems || []).map((it) => {
          if (it.id === targetItem!.id) {
            return {
              ...it,
              current: Math.max(0, Math.min(it.max, (it.current ?? 0) - delta!)),
            };
          }
          return it;
        });
      }
    }

    // 6. EDIÇÕES VIA hubAuto (type === 'edit' ou variableKey presente)
    else if (type === 'edit' || vk) {
      const revertMap: Record<string, any> = {};
      if (entry.initialValues) {
        Object.assign(revertMap, entry.initialValues);
      }
      if (vk && entry.initialValue !== undefined) {
        revertMap[vk] = entry.initialValue;
      }

      const keys = (vk ? vk.split(',') : Object.keys(revertMap)).filter(Boolean);

      for (const k of keys) {
        if (k === 'hpCurrent') {
          if (revertMap['hpCurrent'] !== undefined) {
            updated.hpCurrent = Number(revertMap['hpCurrent']);
          } else {
            const m = desc.match(/PV:\s*(-?\d+)\s*→/);
            if (m) updated.hpCurrent = Number(m[1]);
          }
        } else if (k === 'hpMax') {
          if (revertMap['hpMax'] !== undefined) {
            updated.hpMax = Number(revertMap['hpMax']);
          } else {
            const m = desc.match(/PV máx\.:\s*(-?\d+)\s*→/);
            if (m) updated.hpMax = Number(m[1]);
          }
        } else if (k === 'fpCurrent') {
          if (revertMap['fpCurrent'] !== undefined) {
            updated.fpCurrent = Number(revertMap['fpCurrent']);
          } else {
            const m = desc.match(/FP:\s*(-?\d+)\s*→/);
            if (m) updated.fpCurrent = Number(m[1]);
          }
        } else if (k === 'fpMax') {
          if (revertMap['fpMax'] !== undefined) {
            updated.fpMax = Number(revertMap['fpMax']);
          } else {
            const m = desc.match(/FP máx\.:\s*(-?\d+)\s*→/);
            if (m) updated.fpMax = Number(m[1]);
          }
        } else if (k === 'isDead') {
          if (revertMap['isDead'] !== undefined) {
            updated.isDead = Boolean(revertMap['isDead']);
          } else if (desc.includes('Marcado como morto')) {
            updated.isDead = false;
          } else if (desc.includes('Marcado como vivo')) {
            updated.isDead = true;
          }
        } else if (k === 'combatManeuver') {
          if (revertMap['combatManeuver'] !== undefined) {
            updated.combatManeuver = String(revertMap['combatManeuver']);
          } else if (desc.includes('Manobra:')) {
            const m = desc.match(/Manobra:\s*(.*?)\s*→/);
            if (m) {
              const manObj = COMBAT_MANEUVERS.find((z) => z.name.toLowerCase() === m[1].trim().toLowerCase());
              updated.combatManeuver = manObj ? manObj.id : (m[1].trim() === 'Nenhuma' ? '' : m[1].trim());
            }
          }
        } else if (k === 'cond') {
          if (revertMap['cond'] !== undefined) {
            updated.statusConditions = String(revertMap['cond']).split('|').filter(Boolean);
          } else {
            if (desc.includes('Condição adicionada:')) {
              const m = desc.match(/Condição adicionada:\s*([^·—]+)/);
              if (m) {
                const addedList = m[1].split(',').map((s) => s.trim().toLowerCase());
                updated.statusConditions = (updated.statusConditions || []).filter(
                  (c) => !addedList.includes(c.toLowerCase())
                );
              }
            }
            if (desc.includes('Condição removida:')) {
              const m = desc.match(/Condição removida:\s*([^·—]+)/);
              if (m) {
                const removedList = m[1].split(',').map((s) => s.trim());
                updated.statusConditions = [...new Set([...(updated.statusConditions || []), ...removedList])];
              }
            }
          }
        } else if (k.startsWith('ta.')) {
          const field = k.slice(3);
          if (revertMap[k] !== undefined) {
            (updated.turnActions as any)[field] = revertMap[k];
          } else {
            const m = desc.match(new RegExp(`${field}:\\s*(-?\\d+)\\s*→`, 'i'));
            if (m) {
              (updated.turnActions as any)[field] = Number(m[1]);
            }
          }
        } else if (k.startsWith('item.')) {
          const itemId = k.slice(5);
          if (revertMap[k] !== undefined) {
            const parts = String(revertMap[k]).split('\x01');
            const itemName = parts[0];
            const itemCur = parts[1];
            const itemMax = parts[2];
            updated.extraItems = (updated.extraItems || []).map((it) => {
              if (it.id === itemId) {
                return {
                  ...it,
                  name: itemName || it.name,
                  current: itemCur !== '' && itemCur !== undefined ? Number(itemCur) : it.current,
                  max: itemMax !== '' && itemMax !== undefined ? Number(itemMax) : it.max,
                };
              }
              return it;
            });
          }
        } else if (k in updated && revertMap[k] !== undefined) {
          (updated as any)[k] = revertMap[k];
        }
      }

      // Checagens adicionais por descrição para 'ta.' caso não tenha vindo em keys
      if (!keys.some((k: string) => k.startsWith('ta.'))) {
        const nextTa = { ...updated.turnActions };
        let taUpdated = false;
        if (desc.includes('Recuo utilizado no turno')) {
          nextTa.usedRetreat = false;
          taUpdated = true;
        } else if (desc.includes('Recuo desmarcado')) {
          nextTa.usedRetreat = true;
          taUpdated = true;
        }
        if (desc.includes('Fadiga utilizada no turno')) {
          nextTa.usedFatigueThisTurn = false;
          taUpdated = true;
        } else if (desc.includes('Fadiga do turno zerada')) {
          nextTa.usedFatigueThisTurn = true;
          taUpdated = true;
        }
        const mChoque = desc.match(/Choque:\s*(-?\d+)\s*→/);
        if (mChoque) {
          nextTa.shock = Number(mChoque[1]);
          taUpdated = true;
        }
        const mAparar = desc.match(/Aparar no turno:\s*(-?\d+)\s*→/);
        if (mAparar) {
          nextTa.parryCount = Number(mAparar[1]);
          taUpdated = true;
        }
        const mEsquiva = desc.match(/Esquiva no turno:\s*(-?\d+)\s*→/);
        if (mEsquiva) {
          nextTa.dodgeCount = Number(mEsquiva[1]);
          taUpdated = true;
        }
        const mBloqueio = desc.match(/Bloqueio no turno:\s*(-?\d+)\s*→/);
        if (mBloqueio) {
          nextTa.blockCount = Number(mBloqueio[1]);
          taUpdated = true;
        }
        if (taUpdated) {
          updated.turnActions = nextTa;
        }
      }
    }

    // 7. FALLBACK GERAL (se não caiu em nenhum acima, mas tem valores antes e depois de PV ou FP)
    else {
      if (entry.hpBefore !== undefined && entry.hpAfter !== undefined) {
        const hpDelta = entry.hpBefore - entry.hpAfter;
        if (hpDelta > 0) {
          const maxHp = Math.max(updated.hpMax, updated.hpCurrent);
          updated.hpCurrent = Math.min(maxHp, updated.hpCurrent + hpDelta);
        } else if (hpDelta < 0) {
          updated.hpCurrent = updated.hpCurrent + hpDelta;
        }
      }
      if (entry.fpBefore !== undefined && entry.fpAfter !== undefined) {
        const fpDelta = entry.fpBefore - entry.fpAfter;
        if (fpDelta > 0) {
          const maxFp = Math.max(updated.fpMax, updated.fpCurrent);
          updated.fpCurrent = Math.min(maxFp, updated.fpCurrent + fpDelta);
        } else if (fpDelta < 0) {
          updated.fpCurrent = updated.fpCurrent + fpDelta;
        }
      }
    }

    // Remove o registro do histórico do personagem
    updated.history = (updated.history || []).filter((h) => h.id !== entry.id);

    return {
      revertedNpc: updated,
      spellInstanceIdToRemove,
    };
  };

  const handleUpdateLogEntryComment = (entryId: string, npcId?: string, comment?: string) => {
    const now = Date.now();
    let plChanged = false;
    let cbChanged = false;
    let updatedChar: NPC | null = null;

    const nextPlayers = players.map((p) => {
      const hasEntry = (p.history || []).some((h) => h.id === entryId);
      if (hasEntry || (npcId && p.id === npcId)) {
        plChanged = true;
        const upd = {
          ...p,
          history: (p.history || []).map((h) => (h.id === entryId ? { ...h, comment } : h)),
          updatedAt: now,
        };
        updatedChar = upd;
        return upd;
      }
      return p;
    });

    const nextCombats = combats.map((c) => {
      let thisCombatChanged = false;
      let nextEvents = c.events || [];
      if (nextEvents.some((e) => e.id === entryId)) {
        nextEvents = nextEvents.map((e) => (e.id === entryId ? { ...e, comment } : e));
        thisCombatChanged = true;
      }

      const nextNpcs = (c.npcs || []).map((n) => {
        if ((n.history || []).some((h) => h.id === entryId) || (npcId && n.id === npcId)) {
          thisCombatChanged = true;
          const upd = {
            ...n,
            history: (n.history || []).map((h) => (h.id === entryId ? { ...h, comment } : h)),
            updatedAt: now,
          };
          if (!updatedChar) updatedChar = upd;
          return upd;
        }
        return n;
      });

      if (thisCombatChanged) {
        cbChanged = true;
        return {
          ...c,
          events: nextEvents,
          npcs: nextNpcs,
        };
      }
      return c;
    });

    setSessionEvents((prev) =>
      (prev || []).map((e) => (e.id === entryId ? { ...e, comment } : e))
    );

    Object.keys(combatsPoolRef.current).forEach((cid) => {
      const pool = combatsPoolRef.current[cid];
      if (pool) {
        pool.events = (pool.events || []).map((e) => (e.id === entryId ? { ...e, comment } : e));
        pool.npcs = (pool.npcs || []).map((n) => ({
          ...n,
          history: (n.history || []).map((h) => (h.id === entryId ? { ...h, comment } : h)),
        }));
      }
    });

    if (plChanged) {
      stateRef.current.players = nextPlayers;
      setPlayers(nextPlayers);
      try {
        localStorage.setItem(PLAYERS_STORAGE_KEY, JSON.stringify(nextPlayers));
      } catch (e) {}
    }
    if (cbChanged) {
      stateRef.current.combats = nextCombats;
      setCombats(nextCombats);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(nextCombats));
      } catch (e) {}
    }

    broadcastSync(
      cbChanged ? nextCombats : undefined,
      undefined,
      undefined,
      undefined,
      plChanged ? nextPlayers : undefined,
      updatedChar || undefined
    );

    // Envio IMEDIATO dedicado para que todos os clientes vejam o comentário no exato instante do clique em Salvar
    try {
      const commentPayload = {
        type: 'SYNC_ENTRY_COMMENT' as const,
        entryId,
        npcId: npcId || (updatedChar as NPC | null)?.id,
        comment: comment || '',
        timestamp: now,
      };
      onlineSyncService.sendPayloadImmediate(commentPayload);
      broadcastChannelRef.current?.postMessage({
        ...commentPayload,
        sourceId: onlineSyncService.getClientId(),
      });
      if ((window as any).parent?.hubMesaBus) {
        (window as any).parent.hubMesaBus.publish(JSON.stringify(commentPayload));
      }
    } catch (e) {}
  };

  const handleDeleteLogEntry = (entryId: string, npcId?: string, revertValues: boolean = true) => {
    const now = Date.now();
    addDeletedLogEntryId(entryId);

    // 0. Exclusão permanente do banco de dados (Supabase mesa_rolagens) se for rolagem
    const bus = (typeof window !== 'undefined' && ((window as any).parent?.hubMesaBus || (window as any).hubMesaBus));
    if (bus && typeof bus.deleteRoll === 'function') {
      try {
        bus.deleteRoll(entryId);
      } catch (e) {}
    }

    // 1. Sempre remove de sessionEvents e do pool de combates
    setSessionEvents((prev) => (prev || []).filter((e) => e.id !== entryId));

    Object.keys(combatsPoolRef.current).forEach((cid) => {
      const pool = combatsPoolRef.current[cid];
      if (pool) {
        pool.events = (pool.events || []).filter((e) => e.id !== entryId);
        pool.npcs = (pool.npcs || []).map((n) => ({
          ...n,
          history: (n.history || []).filter((h) => h.id !== entryId),
        }));
      }
    });

    // Envia payload de exclusão para todas as abas e clientes conectados
    const deletePayload = { type: 'SYNC_ENTRY_DELETE' as const, entryId, sourceId: onlineSyncService.getClientId(), timestamp: now };
    onlineSyncService.sendPayloadImmediate(deletePayload);
    if (broadcastChannelRef.current) {
      try { broadcastChannelRef.current.postMessage(deletePayload); } catch (e) {}
    }
    if (bus && typeof bus.publish === 'function') {
      try { bus.publish(JSON.stringify(deletePayload)); } catch (e) {}
    }

    // Identifica o personagem que contém o registro
    const targetCharacter =
      (npcId ? (players.find((p) => p.id === npcId) || combats.flatMap((c) => c.npcs || []).find((n) => n.id === npcId)) : undefined) ||
      allCharacters.find((c) => (c.history || []).some((h) => h.id === entryId));

    const entryToDelete = targetCharacter?.history?.find((h) => h.id === entryId);

    if (!targetCharacter || !entryToDelete) {
      // Se não encontrou combatente ou o log era uma rolagem avulsa, apenas filtra o histórico em todos por segurança
      const updatedPlayers = players.map((p) => ({
        ...p,
        history: (p.history || []).filter((h) => h.id !== entryId),
        updatedAt: now,
      }));
      const updatedCombats = combats.map((c) => ({
        ...c,
        events: (c.events || []).filter((e) => e.id !== entryId),
        npcs: (Array.isArray(c.npcs) ? c.npcs : []).map((n) => ({
          ...n,
          history: (n.history || []).filter((h) => h.id !== entryId),
          updatedAt: now,
        })),
      }));
      stateRef.current.players = updatedPlayers;
      stateRef.current.combats = updatedCombats;
      setPlayers(updatedPlayers);
      setCombats(updatedCombats);
      broadcastSync(updatedCombats, undefined, undefined, undefined, updatedPlayers);
      return;
    }

    // 2. Se revertValues for true, reverte status/atributos. Se false ("Confirmar sem Registrar"), apenas remove do histórico sem alterar valores
    let finalNpc: NPC;
    let spellInstanceIdToRemove: string | undefined;

    if (revertValues) {
      const res = revertCharacterFromLogEntry(targetCharacter, entryToDelete);
      finalNpc = res.revertedNpc;
      spellInstanceIdToRemove = res.spellInstanceIdToRemove;
    } else {
      finalNpc = {
        ...targetCharacter,
        history: (targetCharacter.history || []).filter((h) => h.id !== entryId),
      };
    }
    finalNpc.updatedAt = now;

    const isPlayer = players.some((p) => p.id === finalNpc.id);
    let nextPlayers = [...players];
    let nextCombats = combats.map((c) => ({
      ...c,
      events: (c.events || []).filter((e) => e.id !== entryId),
    }));
    let playersChanged = false;
    let combatsChanged = true;

    if (isPlayer) {
      nextPlayers = nextPlayers.map((p) => (p.id === finalNpc.id ? finalNpc : p));
      playersChanged = true;
    } else {
      nextCombats = nextCombats.map((c) => ({
        ...c,
        npcs: (Array.isArray(c.npcs) ? c.npcs : []).map((n) => (n.id === finalNpc.id ? finalNpc : n)),
      }));
    }

    // 3. Se havia magia ativa associada e revertValues é true, limpa também de affectedSpells nos alvos
    if (spellInstanceIdToRemove) {
      const cleanAffected = (list: NPC[]) =>
        list.map((n) => {
          if (n.affectedSpells?.some((s) => s.id === spellInstanceIdToRemove)) {
            return {
              ...n,
              affectedSpells: n.affectedSpells.filter((s) => s.id !== spellInstanceIdToRemove),
              updatedAt: now,
            };
          }
          return n;
        });

      if (nextPlayers.some((p) => p.affectedSpells?.some((s) => s.id === spellInstanceIdToRemove))) {
        nextPlayers = cleanAffected(nextPlayers);
        playersChanged = true;
      }
      if (nextCombats.some((c) => c.npcs.some((n) => n.affectedSpells?.some((s) => s.id === spellInstanceIdToRemove)))) {
        nextCombats = nextCombats.map((c) => ({
          ...c,
          npcs: cleanAffected(c.npcs),
        }));
        combatsChanged = true;
      }
    }

    // 4. Aplica atualizações de estado síncronas e assíncronas
    stateRef.current.players = nextPlayers;
    stateRef.current.combats = nextCombats;
    if (playersChanged) setPlayers(nextPlayers);
    setCombats(nextCombats);

    systemLogger.addLog(
      'LOG_REVERT',
      revertValues
        ? `Registro "${entryId}" excluído do log de ${finalNpc.name}. Status restaurados no aplicativo.`
        : `Registro "${entryId}" excluído do log de ${finalNpc.name} sem restaurar valores.`,
      {
        entryId,
        npcId: finalNpc.id,
        npcName: finalNpc.name,
        type: entryToDelete.type,
        revertedValues: revertValues,
        hpCurrent: finalNpc.hpCurrent,
        fpCurrent: finalNpc.fpCurrent,
      }
    );

    broadcastSync(
      nextCombats,
      undefined,
      undefined,
      undefined,
      playersChanged ? nextPlayers : undefined,
      finalNpc
    );
  };

  // Export & Import
  const handleExport = () => {
    const fullBackup = {
      combats,
      players,
      conditions,
      users,
      exportedAt: new Date().toISOString(),
    };
    const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(fullBackup, null, 2));
    const downloadAnchor = document.createElement('a');
    downloadAnchor.setAttribute('href', dataStr);
    downloadAnchor.setAttribute(
      'download',
      `gurps_campanha_${new Date().toISOString().slice(0, 10)}.json`
    );
    document.body.appendChild(downloadAnchor);
    downloadAnchor.click();
    downloadAnchor.remove();
  };

  const handleImport = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const parsed = JSON.parse(event.target?.result as string);
        if (parsed.combats && Array.isArray(parsed.combats)) {
          setCombats(parsed.combats);
          if (parsed.players && Array.isArray(parsed.players)) {
            setPlayers(parsed.players);
          }
          if (parsed.conditions && Array.isArray(parsed.conditions)) {
            setConditions(parsed.conditions);
          }
          if (parsed.users && Array.isArray(parsed.users)) {
            setUsers(parsed.users);
          }
          setActiveCombatId(parsed.combats[0]?.id || '');
          setSelectedNpcId(parsed.players?.[0]?.id || parsed.combats[0]?.npcs[0]?.id || '');
          broadcastSync(parsed.combats, parsed.conditions, parsed.users, parsed.combats[0]?.id, parsed.players);
          hubAlert('Campanha importada com sucesso!');
        } else if (Array.isArray(parsed) && parsed.length > 0) {
          setCombats(parsed);
          setActiveCombatId(parsed[0].id);
          setSelectedNpcId(parsed[0].npcs[0]?.id || '');
          broadcastSync(parsed);
          hubAlert('Combates importados com sucesso!');
        } else {
          hubAlert('Arquivo JSON inválido.');
        }
      } catch (err) {
        hubAlert('Erro ao importar JSON. Verifique a formatação do arquivo.');
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const isMaster = Boolean(currentUser && currentUser.role === 'mestre');
  const effectiveEditorIds = useMemo(
    () =>
      [...new Set(editorUserIds)].filter((x) => {
        if (!x) return false;
        const cleaned = String(x).toLowerCase().trim().replace(/^user-/, '');
        return cleaned.length > 0;
      }),
    [editorUserIds]
  );
  const localClientId = useMemo(() => onlineSyncService.getClientId(), []);

  // Refs para estabilizar callbacks passados a componentes memoizados (TacticalMapWorkspace e NpcDetailView)
  const latestHandlersRef = useRef({
    handleUpdateTacticalState,
    handleUpdateNpc,
    handleDeleteNpc,
    handleDuplicateNpc,
    handleRemoveActiveSpell,
    handleRemoveAffectedSpell,
    handleTogglePlayerPermission,
    handleSetAllPlayerPermissions,
  });
  latestHandlersRef.current = {
    handleUpdateTacticalState,
    handleUpdateNpc,
    handleDeleteNpc,
    handleDuplicateNpc,
    handleRemoveActiveSpell,
    handleRemoveAffectedSpell,
    handleTogglePlayerPermission,
    handleSetAllPlayerPermissions,
  };

  const stableUpdateTacticalState = useCallback(
    (updated: Partial<TacticalState>) => latestHandlersRef.current.handleUpdateTacticalState(updated),
    []
  );
  const stableUpdateNpc = useCallback(
    (updatedNpc: NPC) => latestHandlersRef.current.handleUpdateNpc(updatedNpc),
    []
  );
  const stableDeleteNpc = useCallback(
    (npcId: string) => latestHandlersRef.current.handleDeleteNpc(npcId),
    []
  );
  const stableDuplicateNpc = useCallback(
    (npc: NPC) => latestHandlersRef.current.handleDuplicateNpc(npc),
    []
  );
  const stableRemoveActiveSpell = useCallback(
    (casterId: string, spellId: string) =>
      latestHandlersRef.current.handleRemoveActiveSpell(casterId, spellId),
    []
  );
  const stableRemoveAffectedSpell = useCallback(
    (targetId: string, spellId: string) =>
      latestHandlersRef.current.handleRemoveAffectedSpell(targetId, spellId),
    []
  );
  const stableTogglePlayerPermission = useCallback(
    (userId: string) => latestHandlersRef.current.handleTogglePlayerPermission(userId),
    []
  );
  const stableSetAllPlayerPermissions = useCallback(
    (allow: boolean) => latestHandlersRef.current.handleSetAllPlayerPermissions(allow),
    []
  );
  const handleOpenAvatarPicker = useCallback((npc: NPC) => setAvatarModalNpc(npc), []);
  const handleOpenConditionsCrud = useCallback(() => setConditionsCrudOpen(true), []);
  const handleOpenWeaponModal = useCallback(
    (weapon?: Weapon | null) => setWeaponModalState({ isOpen: true, weapon: weapon || null }),
    []
  );
  const currentPlayerEditMode: PlayerEditMode = useMemo(
    () => (isMaster ? 'editor' : getPlayerEditMode(currentUser, effectiveEditorIds)),
    [isMaster, currentUser, effectiveEditorIds]
  );
  const isEditor = !isMaster && currentPlayerEditMode === 'editor';
  const isSelfEditor = !isMaster && currentPlayerEditMode === 'self';
  const canEditCurrent = isMaster || isEditor;
  const canEditSelectedNpc =
    isMaster || isEditor || (isSelfEditor && isCharacterOwnedByUser(selectedNpc, currentUser));
  const isPlayerUser = !isMaster;
  const effectiveRole: MesaRole = isMaster ? 'mestre' : canEditCurrent ? 'jogador' : 'visualizador';

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 flex flex-col font-sans selection:bg-amber-500 selection:text-slate-950">
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileChange}
        accept=".json"
        className="hidden"
      />

      {/* 1. TOP BAR */}
      <TopNav
        combats={combats}
        activeCombatId={activeCombatId}
        onSelectCombat={handleSelectCombat}
        onNewCombat={() => setCombatManagerOpen(true)}
        onExport={handleExport}
        onImport={handleImport}
        currentUser={currentUser}
        onOpenUserAccounts={() => {
          // Dentro do hub, as contas são geridas na aba Usuários dele
          try {
            if (window.parent && window.parent !== window) {
              window.parent.location.hash = 'usuarios';
              return;
            }
          } catch {}
          setUserAccountsModalOpen(true);
        }}
        onSwitchUser={handleSwitchUser}
        syncStatus={syncStatus}
        currentRoom={currentRoom}
        onOpenOnlineRoomModal={() => setOnlineRoomModalOpen(true)}
        onOpenSystemLog={() => setSystemLogModalOpen(true)}
        systemLogsCount={systemLogsCount}
        activeViewMode={activeViewMode === 'tactical' ? 'tactical' : (isHomeScreen ? 'global' : 'sheets')}
        onSelectViewMode={
          TACTICAL_MAP_ENABLED
            ? (mode) => {
                if (mode === 'global') {
                  setIsHomeScreen(true);
                  setActiveViewMode('sheets');
                } else if (mode === 'sheets') {
                  setIsHomeScreen(false);
                  setActiveViewMode('sheets');
                  if (!selectedNpcId && allCharacters.length > 0) {
                    setSelectedNpcId(allCharacters[0].id);
                  }
                } else if (mode === 'tactical') {
                  setIsHomeScreen(false);
                  setActiveViewMode('tactical');
                }
              }
            : undefined
        }
        onOpenPlayerPermissions={() => handleOpenPlayerPermissions()}
        editorCount={effectiveEditorIds.length}
        canEditCurrent={canEditCurrent}
        isHomeScreen={isHomeScreen && activeViewMode === 'sheets'}
        onRollDice={handleRollDice}
        onOpenPassDayModal={() => setPassDayModalOpen(true)}
        isMestre={isMaster}
        hideGmRolls={hideGmRolls}
        onToggleHideGmRolls={handleToggleHideGmRolls}
      />

      {presetsState.status === 'error' && !presetsBannerDismissed && (
        <div
          role="alert"
          className="bg-amber-950/80 border-b border-amber-700/60 px-4 py-2 text-xs text-amber-100 flex flex-wrap items-center justify-between gap-2"
        >
          <span>
            <strong className="text-amber-300">Personagens padrão indisponíveis:</strong>{' '}
            {presetsState.errorMessage || 'Não foi possível carregar dados/hounds-presets.json.'}
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                setPresetsBannerDismissed(false);
                void loadHoundsPresets({ forceReload: true });
              }}
              className="px-2.5 py-1 rounded bg-amber-600/80 hover:bg-amber-500 text-slate-950 font-semibold transition-colors cursor-pointer"
            >
              Tentar novamente
            </button>
            <button
              type="button"
              onClick={() => setPresetsBannerDismissed(true)}
              className="px-2 py-1 rounded bg-slate-800/80 hover:bg-slate-700 text-slate-200 transition-colors cursor-pointer"
            >
              Fechar
            </button>
          </div>
        </div>
      )}

      {/* 2. BARRA DE PERSONAGENS & NPCS (Oculta na visão tática para liberar o espaço total do tabuleiro) */}
      {activeViewMode !== 'tactical' && (
      <NpcListBar
        npcs={allCharacters}
        selectedNpcId={isHomeScreen && activeViewMode === 'sheets' ? '' : selectedNpcId}
        onSelectNpc={(id) => {
          setSelectedNpcId(id);
          setIsHomeScreen(false);
        }}
        onAddNewNpc={handleAddNewNpc}
        onOpenPassDayModal={() => setPassDayModalOpen(true)}
        canPassDay={canEditCurrent}
        onFilterChange={(filter, count) => setActiveFilterInfo({ filter, count })}
        onUpdateNpc={handlePartialUpdateNpc}
        currentUserRole={effectiveRole}
        currentRound={effectiveRound}
        onUpdateRound={handleUpdateCombatRound}
        canControlRound={canEditCurrent}
        isNoCombat={isNoCombat}
        isHomeScreen={isHomeScreen && activeViewMode === 'sheets'}
        customMasterOrder={activeCombat?.customOrder || localMasterOrder}
        onSaveMasterOrder={handleSaveMasterOrder}
        users={users}
      />
      )}

      {/* 3. MAIN WORKSPACE (Conforme Modo Selecionado: Mesa Tática, Fichas ou Dividida) */}
      {!(isHomeScreen && activeViewMode === 'sheets') && (
      <main className="flex-1 w-full p-2.5 sm:p-3.5 lg:px-5">
        {activeViewMode === 'tactical' ? (
          /* MODO TABULEIRO TÁTICO COM LOG DE COMBATE INTEGRADO À DIREITA */
          <div className="flex flex-col xl:flex-row gap-3 items-start w-full relative">
            <div className="flex-1 min-w-0 w-full transition-all">
              <TacticalMapWorkspace
                tacticalState={activeTacticalState}
                onUpdateTacticalState={stableUpdateTacticalState}
                isRoleplayMode={isNoCombat}
                characters={allCharacters}
                selectedNpcId={selectedNpcId}
                onSelectNpc={setSelectedNpcId}
                onUpdateNpc={stableUpdateNpc}
                currentUserRole={effectiveRole}
                currentUser={currentUser}
                onOpenFullNpcSheet={handleOpenFullNpcSheet}
                onOpenDamageCalculator={handleOpenDamageCalculator}
                hasEditPermission={canEditCurrent}
                onOpenPlayerPermissions={handleOpenPlayerPermissions}
                editorCount={effectiveEditorIds.length}
                users={users}
                editorUserIds={effectiveEditorIds}
                onTogglePlayerPermission={stableTogglePlayerPermission}
                onSetAllPlayerPermissions={stableSetAllPlayerPermissions}
                isLogCollapsed={isLogCollapsed}
                onToggleLogCollapse={handleToggleLogCollapse}
                onBroadcastRulerPreview={handleBroadcastRulerPreview}
                onBroadcastMapPing={handleBroadcastMapPing}
                localClientId={localClientId}
              />
            </div>

            {/* BOTÃO LATERAL RETRÁTIL COM SETA (DIVISOR / BORDA ENTRE TABULEIRO E LOG) */}
            <div
              className="hidden xl:flex sticky z-30 shrink-0 self-start"
              style={{ top: 'calc(var(--mesa-top-offset, 48px) + 24px)' }}
            >
              <button
                type="button"
                onClick={handleToggleLogCollapse}
                className={`flex items-center justify-center transition-all cursor-pointer group active:scale-90 shadow-2xl ${
                  isLogCollapsed
                    ? 'w-6 h-20 bg-slate-900/95 hover:bg-slate-850 text-amber-400 hover:text-amber-300 border border-amber-500/70 hover:border-amber-400 rounded-l-xl -ml-2'
                    : 'w-5 h-20 -mx-1 bg-slate-900/90 hover:bg-slate-850 text-slate-400 hover:text-amber-400 border border-slate-700/80 hover:border-amber-500/70 rounded-full'
                }`}
                title={isLogCollapsed ? 'Expandir Log da Mesa (◀)' : 'Recolher Log da Mesa (▶)'}
                aria-label={isLogCollapsed ? 'Expandir Log' : 'Recolher Log'}
              >
                {isLogCollapsed ? (
                  <ChevronLeft size={18} className="group-hover:-translate-x-1 transition-transform" />
                ) : (
                  <ChevronRight size={16} className="group-hover:translate-x-1 transition-transform" />
                )}
              </button>
            </div>

            {/* Coluna da Direita: Log de Combate e Rolagens em Tempo Real */}
            {!isLogCollapsed && (
              <div
                className="w-full xl:w-[380px] 2xl:w-[440px] shrink-0 xl:sticky transition-all"
                style={{ top: 'calc(var(--mesa-top-offset, 48px) + 10px)' }}
              >
                <GeneralCombatLog
                  activeCombat={activeCombat}
                  additionalCharacters={allCharacters}
                  sessionEvents={sessionEvents}
                  onSelectNpc={(npcId) => {
                    setSelectedNpcId(npcId);
                  }}
                  selectedNpcId={selectedNpcId}
                  currentUserRole={effectiveRole}
                  currentUserName={currentUser?.name}
                  canDelete={canEditCurrent}
                  onClearHistory={handleClearActiveCombatHistory}
                  onDeleteEntry={handleDeleteLogEntry}
                  onUpdateEntryComment={handleUpdateLogEntryComment}
                  onToggleCollapse={handleToggleLogCollapse}
                />
              </div>
            )}
          </div>
        ) : (
          /* MODO FICHAS & LOG GERAL */
          <div className="flex flex-col xl:flex-row gap-4 items-start w-full">
            {/* Coluna da Esquerda: Ficha do Personagem/NPC Selecionado */}
            <div className="flex-1 min-w-0 w-full">
              {activeFilterInfo.filter !== 'all' && activeFilterInfo.count === 0 ? (
                <div className="py-20 text-center space-y-3 max-w-md mx-auto bg-slate-900/60 border border-slate-800 rounded-2xl p-8 shadow-xl">
                  <div className="w-12 h-12 rounded-xl bg-slate-800 text-amber-400 mx-auto flex items-center justify-center">
                    <Search size={24} />
                  </div>
                  <h2 className="text-base font-bold text-white">Nenhum combatente encontrado</h2>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Não há {activeFilterInfo.filter === 'players' ? 'personagens' : activeFilterInfo.filter === 'npcs' ? 'NPCs' : activeFilterInfo.filter === 'alive' ? 'combatentes vivos' : 'combatentes mortos'} para exibir com o filtro selecionado.
                  </p>
                </div>
              ) : allCharacters.length === 0 ? (
                isPlayerUser ? (
                  <div className="py-20 text-center space-y-3 max-w-md mx-auto bg-slate-900/60 border border-slate-800 rounded-2xl p-8 shadow-xl">
                    <div className="w-12 h-12 rounded-xl bg-slate-800 text-slate-400 mx-auto flex items-center justify-center">
                      <EyeOff size={24} className="text-slate-500" />
                    </div>
                    <h2 className="text-base font-bold text-white">Cena Oculta ou em Preparação</h2>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      Nenhum personagem ou NPC visível no momento. Aguarde as orientações do Mestre.
                    </p>
                  </div>
                ) : (
                  <div className="py-16 text-center space-y-4 max-w-md mx-auto bg-slate-900/40 border border-dashed border-slate-800 rounded-2xl p-8">
                    <div className="w-14 h-14 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-400 mx-auto flex items-center justify-center">
                      <Swords size={28} />
                    </div>
                    <h2 className="text-lg font-bold text-white">Nenhum Personagem ou NPC</h2>
                    <p className="text-xs text-slate-400 leading-relaxed">
                      Use os botões na barra superior esquerda para cadastrar novos Personagens ou NPCs.
                    </p>
                    <div className="pt-2 flex items-center justify-center gap-2">
                      {/* Abre a lista dos personagens salvos (pôr de volta no jogo ou criar um novo), como no mesa.html */}
                      <button
                        onClick={() => setCombatPlayersModalOpen(true)}
                        className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold rounded-xl shadow transition-colors"
                      >
                        <Plus size={15} />
                        <span>Cadastrar Personagem</span>
                      </button>
                      <button
                        onClick={handleAddNewNpc}
                        className="flex items-center gap-1.5 px-4 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold rounded-xl shadow transition-colors"
                      >
                        <Plus size={15} />
                        <span>Criar NPC</span>
                      </button>
                    </div>
                  </div>
                )
              ) : selectedNpc ? (
                <NpcDetailView
                  npc={selectedNpc}
                  onUpdateNpc={stableUpdateNpc}
                  onDeleteNpc={stableDeleteNpc}
                  onDuplicateNpc={stableDuplicateNpc}
                  onOpenAvatarPicker={handleOpenAvatarPicker}
                  onOpenConditionsCrud={handleOpenConditionsCrud}
                  onOpenDamageCalculator={handleOpenDamageCalculator}
                  onOpenWeaponModal={handleOpenWeaponModal}
                  onRemoveActiveSpell={stableRemoveActiveSpell}
                  onRemoveAffectedSpell={stableRemoveAffectedSpell}
                  isPlayerUser={isPlayerUser}
                  currentUserRole={effectiveRole}
                  hasEditPermission={canEditSelectedNpc}
                  currentRound={effectiveRound}
                  conditions={conditions}
                  users={users}
                  allCharacters={allCharacters}
                  onOpenPlayerPermissions={handleOpenPlayerPermissions}
                />
              ) : (
                <div className="py-12 text-center text-xs text-slate-400">
                  Selecione um Personagem ou NPC nos cards acima para exibir e controlar a ficha completa.
                </div>
              )}
            </div>

            {/* Coluna da Direita: Log Geral de Combate */}
            <div className="w-full xl:w-[380px] 2xl:w-[440px] shrink-0 xl:sticky" style={{ top: 'calc(var(--mesa-top-offset, 48px) + 10px)' }}>
              <GeneralCombatLog
                activeCombat={activeCombat}
                additionalCharacters={allCharacters}
                sessionEvents={sessionEvents}
                onSelectNpc={(npcId) => {
                  setSelectedNpcId(npcId);
                  setIsHomeScreen(false);
                }}
                selectedNpcId={selectedNpcId}
                currentUserRole={effectiveRole}
                currentUserName={currentUser?.name}
                canDelete={canEditCurrent}
                onClearHistory={handleClearActiveCombatHistory}
                onDeleteEntry={handleDeleteLogEntry}
                onUpdateEntryComment={handleUpdateLogEntryComment}
              />
            </div>
          </div>
        )}
      </main>
      )}

      {/* 4. MODALS */}
      {/* Online Room Sync Modal */}
      <OnlineRoomModal
        isOpen={onlineRoomModalOpen}
        onClose={() => setOnlineRoomModalOpen(false)}
        syncStatus={syncStatus}
        currentRoom={currentRoom}
        onConnectRoom={(newRoom) => {
          setCurrentRoom(newRoom);
          onlineSyncService.connect(newRoom);
        }}
        onForceSync={() => broadcastSync()}
      />

      {/* Conditions CRUD Modal */}
      <ConditionsCrudModal
        isOpen={conditionsCrudOpen}
        onClose={() => setConditionsCrudOpen(false)}
        conditions={conditions}
        activeNpcConditions={selectedNpc?.statusConditions || []}
        onToggleNpcCondition={handleToggleNpcCondition}
        onCreateCondition={handleCreateCondition}
        onUpdateCondition={handleUpdateCondition}
        onDeleteCondition={handleDeleteCondition}
        currentRound={effectiveRound}
      />

      {/* Passar o Dia Modal */}
      <PassDayModal
        isOpen={passDayModalOpen}
        onClose={() => setPassDayModalOpen(false)}
        players={allPlayerCharacters}
        onConfirm={handleConfirmPassDay}
      />

      {/* Weapon Modal */}
      <WeaponModal
        isOpen={weaponModalState.isOpen}
        initialWeapon={weaponModalState.weapon}
        onClose={() => setWeaponModalState({ isOpen: false, weapon: null })}
        onSave={handleSaveWeapon}
      />

      {/* User Accounts CRUD Modal */}
      {currentUser && (
        <UserAccountsCrudModal
          isOpen={userAccountsModalOpen}
          onClose={() => setUserAccountsModalOpen(false)}
          users={users}
          currentUser={currentUser}
          onCreateUser={handleCreateUser}
          onResetUserPassword={handleResetUserPassword}
          onDeleteUser={handleDeleteUser}
        />
      )}

      {/* Player Permissions Modal (Jogadores e Personagens: permissões, criação, exclusão e vínculo) */}
      <PlayerPermissionsModal
        isOpen={playerPermsModalOpen}
        onClose={() => setPlayerPermsModalOpen(false)}
        users={users}
        editorUserIds={effectiveEditorIds}
        onTogglePermission={handleTogglePlayerPermission}
        onSetPermissionMode={handleSetPlayerPermissionMode}
        onSetAllPermissions={handleSetAllPlayerPermissions}
        characters={players}
        onLinkCharacter={handleLinkCharacterToUser}
        activePlayerIds={activeCombatPlayerIds}
        onTogglePlayerVisibility={handleTogglePlayerInCombat}
        onSetAllPlayersVisibility={handleSetAllPlayersInCombat}
        onAddNewPlayer={handleAddNewPlayer}
        onDeleteCharacter={handleDeletePlayer}
      />

      {/* Combat Players Modal (+ Personagens: Gerenciar personagens ativos no combate) */}
      <CombatPlayersModal
        isOpen={combatPlayersModalOpen}
        onClose={() => setCombatPlayersModalOpen(false)}
        players={players}
        activePlayerIds={activeCombatPlayerIds}
        onTogglePlayer={handleTogglePlayerInCombat}
        onSetAllPlayers={handleSetAllPlayersInCombat}
        onAddNewPlayer={() => {
          handleAddNewPlayer();
          setCombatPlayersModalOpen(false);
        }}
        onDeletePlayer={handleDeletePlayer}
      />

      {/* Login & Redefinição de Senha Modal */}
      <LoginModal
        isOpen={loginModalOpen || !currentUser}
        users={users}
        canDismiss={!!currentUser}
        onClose={() => setLoginModalOpen(false)}
        onLoginSuccess={(user) => {
          setCurrentUser(user);
          try {
            localStorage.setItem('hounds_active_user', JSON.stringify(user));
            if (typeof window !== 'undefined') {
              (window as any).hubUser = user;
              if ((window as any).parent) (window as any).parent.hubUser = user;
            }
          } catch {}
          setLoginModalOpen(false);
        }}
        onUpdateUserPassword={handleUpdateUserPassword}
      />

      {/* Damage & Fatigue Calculator Modal */}
      {damageModalNpc && (
        <DamageCalculatorModal
          npc={damageModalNpc}
          isOpen={true}
          onClose={() => setDamageModalNpc(null)}
          onApplyDamage={handleApplyDamage}
          onApplyFatigue={handleApplyFatigue}
          onApplyItemChange={handleApplyItemChange}
          onAddQuickItem={(npcId, item) => {
            const target = allCharacters.find((n: NPC) => n.id === npcId);
            if (target) {
              const current = target.extraItems || [];
              if (!current.some((it: ExtraItem) => it.id === item.id)) {
                handleUpdateNpc({
                  ...target,
                  extraItems: [...current, item],
                });
              }
            }
          }}
          onAddSpell={(npcId, spell) => {
            const target = allCharacters.find((n: NPC) => n.id === npcId);
            if (target) {
              const current = target.spells || [];
              const exists = current.some((s: Spell) => s.id === spell.id);
              const nextSpells = exists
                ? current.map((s: Spell) => (s.id === spell.id ? spell : s))
                : [...current, spell];
              const updatedNpc = {
                ...target,
                spells: nextSpells,
              };
              handleUpdateNpc(updatedNpc);
              if (damageModalNpc && damageModalNpc.id === npcId) {
                setDamageModalNpc(updatedNpc);
              }
            }
          }}
          isPlayerView={!isMaster}
          combatants={allCharacters}
          currentRound={effectiveRound}
          currentUserName={currentUser?.name}
        />
      )}

      {/* Avatar Picker / Upload Modal */}
      {avatarModalNpc && (
        <AvatarPickerModal
          currentAvatar={avatarModalNpc.avatar}
          currentPreset={avatarModalNpc.avatarPreset}
          npcName={avatarModalNpc.name}
          isOpen={true}
          onClose={() => setAvatarModalNpc(null)}
          onSave={(avatarDataUrl, preset) => {
            handleUpdateNpc({
              ...avatarModalNpc,
              avatar: avatarDataUrl,
              avatarPreset: preset,
            });
          }}
        />
      )}

      {/* Combat Creator & Switcher Modal */}
      <CombatManagerModal
        isOpen={combatManagerOpen}
        onClose={() => setCombatManagerOpen(false)}
        combats={combats}
        activeCombatId={activeCombatId}
        onSelectCombat={handleSelectCombat}
        onCreateCombat={handleCreateCombat}
        onDeleteCombat={handleDeleteCombat}
        onRenameCombat={handleRenameCombat}
        onToggleCombatActive={handleToggleCombatActive}
        onRestoreFullSnapshot={(data, name) => handleRestoreSnapshot({ data, name })}
        getFullCombats={() =>
          stateRef.current.combats.map((c) => {
            const pooled = combatsPoolRef.current[c.id];
            if (!pooled) return c;
            return {
              ...c,
              npcs: c.npcs && c.npcs.length > 0 ? c.npcs : pooled.npcs,
              events: c.events && c.events.length > 0 ? c.events : pooled.events,
            };
          })
        }
        players={players}
      />

      {/* System Debug / Sync Log Modal */}
      <SystemLogModal
        isOpen={systemLogModalOpen}
        onClose={() => setSystemLogModalOpen(false)}
      />

      {/* 3D Dice Roll Animation Overlay (Roll20 style) */}
      <DiceRollOverlay
        rollData={activeDiceRoll}
        onClose={handleCloseDiceRollOverlay}
      />
    </div>
  );
}
