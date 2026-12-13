import React, { useMemo, useState, useEffect } from 'react';
import { ActionLogEntry, UserRole, MesaRole } from '../types/rpg';
import { resolveLogAuthorName } from '../utils/mesaPermissions';
import { NpcAvatar } from './NpcAvatar';
import { Heart, Zap, Sparkles, Coffee, Shield, Target, FileText, Package, Trash2, AlertTriangle, RotateCcw, Dices, MessageSquare, Pencil, Check, X, Plus, User } from 'lucide-react';
import { ConfirmModal } from './ConfirmModal';

interface CombatLogCardProps {
  entry: ActionLogEntry;
  showNpcInfo?: boolean;
  onSelectNpc?: (npcId: string) => void;
  isCompact?: boolean;
  showFullDateTime?: boolean;
  currentUserRole?: MesaRole;
  currentUserName?: string;
  isPlayer?: boolean;
  onDeleteEntry?: (entryId: string, npcId?: string, revertValues?: boolean) => void;
  onUpdateEntryComment?: (entryId: string, npcId: string | undefined, comment: string) => void;
}

export const CombatLogCard: React.FC<CombatLogCardProps> = ({
  entry,
  showNpcInfo = false,
  onSelectNpc,
  isCompact = false,
  showFullDateTime = false,
  currentUserRole,
  currentUserName,
  isPlayer = false,
  onDeleteEntry,
  onUpdateEntryComment,
}) => {
  const isDamage = entry.type === 'damage';
  const isFatigue = entry.type === 'fatigue';
  const isHeal = entry.type === 'heal';
  const isRest = entry.type === 'rest';
  const isItem = entry.type === 'item';

  const isManaStoneUsage = Boolean(
    entry.itemId ||
    entry.itemBefore !== undefined ||
    (entry.itemName && entry.itemName !== 'Passar o Dia') ||
    (isFatigue && entry.description && (entry.description.includes('Mana') || entry.description.includes('Pedra')))
  );

  const extraItemName = useMemo(() => {
    if (entry.itemName && entry.itemName !== 'Passar o Dia') return entry.itemName;
    if (entry.description) {
      const match = entry.description.match(/\[([^\]]+)\]\s*\.?$/);
      if (match) return match[1];
      if (entry.description.includes('Mana')) return 'Pedras de Mana';
    }
    return 'Item Extra';
  }, [entry.itemName, entry.description]);

  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [isEditingComment, setIsEditingComment] = useState(false);
  const [commentText, setCommentText] = useState(entry.comment || '');

  useEffect(() => {
    setCommentText(entry.comment || '');
  }, [entry.comment]);

  const isPlayerView = isPlayer || currentUserRole !== 'mestre';
  // Qualquer usuário pode colocar comentário em um rolamento
  const canEditComment = true;
  const isNpcTarget = (entry as any).npcCharacterType !== 'player';

  // Sanitize description for players on NPCs (never leak RD, armor, penetration or formulas)
  const displayDescription = useMemo(() => {
    if (!entry.description) return '';
    if (!isPlayerView || !isNpcTarget) return entry.description;
    
    // If it's an auto-generated formula with RD / Penetrante / Mod, omit it because the player card already shows local and damage
    if (
      entry.description.includes('RD:') ||
      entry.description.includes('RD ') ||
      entry.description.includes('Penetrante:') ||
      entry.description.includes('Mod:') ||
      entry.description.includes('Dano Rolado') ||
      entry.description.includes('Local:') ||
      entry.description.includes('Final no Personagem:') ||
      entry.description.includes('Dano na Parte:') ||
      entry.description.includes('Dano Direto') ||
      entry.description.includes('Final:')
    ) {
      return '';
    }

    // Strip any residual RD mentions from custom notes
    return entry.description
      .replace(/\|?\s*RD\s*[^|,\n]*/gi, '')
      .replace(/\|?\s*Penetrante\s*[^|,\n]*/gi, '')
      .replace(/\|?\s*Mod\s*[^|,\n]*/gi, '')
      .replace(/\|?\s*Final\s*[^|,\n]*/gi, '')
      .trim();
  }, [entry.description, isPlayerView, isNpcTarget]);

  // Formatted timestamp com suporte a Dia e Hora
  const formattedTimestamp = useMemo(() => {
    let dateObj: Date | null = null;
    if (entry.timestampMs && typeof entry.timestampMs === 'number' && entry.timestampMs > 1000000000000) {
      dateObj = new Date(entry.timestampMs);
    } else if (entry.id) {
      const parts = String(entry.id).split('-');
      for (let i = 1; i < parts.length; i++) {
        const num = parseInt(parts[i], 10);
        if (!isNaN(num) && num > 1000000000000) {
          dateObj = new Date(num);
          break;
        }
      }
    }
    if (!dateObj && entry.timestamp && entry.timestamp.includes('T')) {
      const parsed = Date.parse(entry.timestamp);
      if (!isNaN(parsed)) dateObj = new Date(parsed);
    }

    if (dateObj && !isNaN(dateObj.getTime())) {
      const timeStr = dateObj.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      if (showFullDateTime || !isCompact) {
        const dateStr = dateObj.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
        return `${dateStr} ${timeStr}`;
      }
      return timeStr;
    }

    if (entry.timestamp) {
      if ((showFullDateTime || !isCompact) && !entry.timestamp.includes('/') && !entry.timestamp.includes('-')) {
        const todayStr = new Date().toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
        return `${todayStr} ${entry.timestamp}`;
      }
      return entry.timestamp;
    }
    return '';
  }, [entry.timestamp, entry.timestampMs, entry.id, showFullDateTime, isCompact]);

  // Badge styles based on type and variableKey
  const getTypeBadge = () => {
    switch (entry.type) {
      case 'damage': {
        const isRawView = isPlayerView && isNpcTarget;
        const rawAmt = entry.rawDamage ?? entry.amount ?? 0;
        return {
          icon: <Heart size={12} className="text-rose-400" />,
          label: isRawView ? `${rawAmt} Dano Bruto` : `-${entry.finalDamage ?? entry.amount ?? 0} PV`,
          bg: 'bg-rose-950/70 border-rose-800/80 text-rose-300',
        };
      }
      case 'fatigue': {
        if (isManaStoneUsage) {
          return {
            icon: <Sparkles size={12} className="text-purple-400" />,
            label: `-${entry.amount ?? 0} Mana`,
            bg: 'bg-purple-950/70 border-purple-800/80 text-purple-300',
          };
        }
        return {
          icon: <Zap size={12} className="text-cyan-400" />,
          label: `-${entry.amount ?? 0} FP`,
          bg: 'bg-cyan-950/70 border-cyan-800/80 text-cyan-300',
        };
      }
      case 'heal':
        return {
          icon: <Sparkles size={12} className="text-emerald-400" />,
          label: `+${entry.amount ?? 0} PV`,
          bg: 'bg-emerald-950/70 border-emerald-800/80 text-emerald-300',
        };
      case 'rest':
        return {
          icon: <Coffee size={12} className="text-blue-400" />,
          label: `+${entry.amount ?? 0} FP`,
          bg: 'bg-blue-950/70 border-blue-800/80 text-blue-300',
        };
      case 'item': {
        const amt = entry.amount ?? 0;
        const sign = amt > 0 ? `+${amt}` : `${amt}`;
        const isPassDay = entry.itemName === 'Passar o Dia' || (entry.id && entry.id.includes('passday'));
        return {
          icon: <Package size={12} className="text-amber-400" />,
          label: isPassDay ? '+1 Mana (Dia)' : (amt !== 0 ? `${sign} ${entry.itemName || 'Item'}` : `${entry.itemName || 'Item'}`),
          bg: 'bg-amber-950/70 border-amber-800/80 text-amber-300',
        };
      }
      case 'roll': {
        const is3D = entry.description?.includes('3D6') || (entry as any).rolls?.length === 3;
        const match = entry.description?.match(/(\d+D\d+)/i);
        const rollLabel = match ? match[1].toUpperCase() : (is3D ? '3D6' : '1D6');
        return {
          icon: <Dices size={12} className="text-amber-400" />,
          label: rollLabel,
          bg: 'bg-amber-950/70 border-amber-800/80 text-amber-300',
        };
      }
      default: {
        const vk = entry.variableKey || (entry as any).keys || '';
        const desc = entry.description || '';
        if (vk === 'hpCurrent' || vk === 'hpMax' || desc.startsWith('PV:') || desc.startsWith('PV máx.:')) {
          return {
            icon: <Heart size={12} className="text-rose-400" />,
            label: 'PV',
            bg: 'bg-rose-950/70 border-rose-800/80 text-rose-300',
          };
        }
        if (vk === 'fpCurrent' || vk === 'fpMax' || desc.startsWith('FP:') || desc.startsWith('FP máx.:')) {
          return {
            icon: <Zap size={12} className="text-cyan-400" />,
            label: 'Fadiga',
            bg: 'bg-cyan-950/70 border-cyan-800/80 text-cyan-300',
          };
        }
        if (
          vk.startsWith('ta.parry') ||
          vk.startsWith('ta.dodge') ||
          vk.startsWith('ta.block') ||
          vk === 'ta.usedRetreat' ||
          desc.includes('Aparar') ||
          desc.includes('Esquiva') ||
          desc.includes('Bloqueio') ||
          desc.includes('Recuo')
        ) {
          return {
            icon: <Shield size={12} className="text-amber-400" />,
            label: 'Defesa',
            bg: 'bg-amber-950/70 border-amber-800/80 text-amber-300',
          };
        }
        if (vk === 'ta.shock' || desc.startsWith('Choque:')) {
          return {
            icon: <AlertTriangle size={12} className="text-amber-400" />,
            label: 'Choque',
            bg: 'bg-amber-950/70 border-amber-800/80 text-amber-300',
          };
        }
        if (vk.startsWith('item.')) {
          return {
            icon: <Package size={12} className="text-amber-400" />,
            label: 'Item',
            bg: 'bg-amber-950/70 border-amber-800/80 text-amber-300',
          };
        }
        if (entry.type === 'spell' || vk.startsWith('actSpell.') || vk.startsWith('affSpell.')) {
          return {
            icon: <Sparkles size={12} className="text-purple-400" />,
            label: 'Magia',
            bg: 'bg-purple-950/70 border-purple-800/80 text-purple-300',
          };
        }
        if (entry.type === 'turn' || desc.startsWith('Turno de')) {
          return {
            icon: <RotateCcw size={12} className="text-blue-400" />,
            label: 'Turno',
            bg: 'bg-blue-950/70 border-blue-800/80 text-blue-300',
          };
        }
        if (entry.type === 'condition' || vk === 'cond' || desc.startsWith('Condição')) {
          return {
            icon: <AlertTriangle size={12} className="text-purple-400" />,
            label: 'Condição',
            bg: 'bg-purple-950/70 border-purple-800/80 text-purple-300',
          };
        }
        return {
          icon: <FileText size={12} className="text-slate-400" />,
          label: entry.type === 'edit' ? 'Ajuste' : 'Nota',
          bg: 'bg-slate-800 border-slate-700 text-slate-300',
        };
      }
    }
  };

  const badge = getTypeBadge();
  const vk = entry.variableKey || (entry as any).keys || '';
  const desc = entry.description || '';
  const isHp = isDamage || vk === 'hpCurrent' || desc.startsWith('PV:');
  const isFp = isFatigue || vk === 'fpCurrent' || desc.startsWith('FP:');
  const isDef = vk.startsWith('ta.parry') || vk.startsWith('ta.dodge') || vk.startsWith('ta.block') || vk === 'ta.shock';

  const isPassDay =
    entry.itemName === 'Passar o Dia' ||
    entry.npcName === 'Passar o Dia' ||
    (entry.id && String(entry.id).includes('passday')) ||
    (entry.description && entry.description.startsWith('Passar '));

  const isMasterRoll = entry.author === 'mestre' || entry.npcName === 'Mestre';
  const registeredBy = resolveLogAuthorName(entry);

  return (
    <div
      className={`bg-slate-950/80 border rounded-xl transition-all shadow-sm ${
        isHp
          ? 'border-rose-950/60 hover:border-rose-800/80'
          : isFp
          ? 'border-cyan-950/60 hover:border-cyan-800/80'
          : isDef
          ? 'border-amber-950/60 hover:border-amber-800/80'
          : 'border-slate-800/80 hover:border-slate-750'
      } ${
        isCompact ? 'p-2 space-y-1.5' : 'p-3 space-y-2'
      }`}
    >
      {/* Header: NPC Identity, Type Badge, Author & Time */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {showNpcInfo ? (
            isPassDay ? (
              <div className="flex flex-col min-w-0 leading-tight">
                <span className="text-[11px] font-bold text-amber-300 bg-amber-950/70 border border-amber-800/80 px-2 py-0.5 rounded-md flex items-center gap-1 shrink-0 w-fit">
                  🌅 Passar o Dia
                </span>
                <span
                  className="text-[10px] text-slate-400 font-medium inline-flex items-center gap-1 truncate max-w-[140px] sm:max-w-[180px] mt-0.5"
                  title={`Cadastrado por: ${registeredBy}`}
                >
                  <User size={9} className={entry.author === 'mestre' ? 'text-amber-400 shrink-0' : 'text-cyan-400 shrink-0'} />
                  <span className="truncate">{registeredBy}</span>
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-1.5 min-w-0">
                {!isMasterRoll && (
                  <NpcAvatar
                    avatar={entry.npcAvatar}
                    preset={entry.npcPreset}
                    name={entry.npcName || 'NPC'}
                    size="sm"
                  />
                )}
                <div className="flex flex-col min-w-0 leading-tight">
                  <span
                    className="text-xs font-bold text-white truncate max-w-[130px] sm:max-w-[170px]"
                    title={entry.npcName || 'Mestre'}
                  >
                    {entry.npcName || 'Mestre'}
                  </span>
                  <span
                    className="text-[10px] text-slate-400 font-medium inline-flex items-center gap-1 truncate max-w-[130px] sm:max-w-[170px]"
                    title={`Cadastrado por: ${registeredBy}`}
                  >
                    <User size={9} className={entry.author === 'mestre' ? 'text-amber-400 shrink-0' : 'text-cyan-400 shrink-0'} />
                    <span className="truncate">{registeredBy}</span>
                  </span>
                </div>
              </div>
            )
          ) : (
            <span
              className="text-[10px] text-slate-400 font-medium inline-flex items-center gap-1 truncate max-w-[120px] shrink-0"
              title={`Cadastrado por: ${registeredBy}`}
            >
              <User size={10} className={entry.author === 'mestre' ? 'text-amber-400 shrink-0' : 'text-cyan-400 shrink-0'} />
              <span className="truncate">{registeredBy}</span>
            </span>
          )}

          <span
            className={`inline-flex items-center gap-1 text-[10px] font-mono font-bold px-2 py-0.5 rounded-md border shrink-0 ${badge.bg}`}
          >
            {badge.icon}
            <span>{badge.label}</span>
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span
            className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-slate-900 border border-slate-750 text-amber-300 shrink-0"
            title={entry.round === 0 ? 'Rodada 0 (Preparação)' : `Rodada ${entry.round ?? 0}`}
          >
            R{entry.round !== undefined ? entry.round : 0}
          </span>
          {entry.type === 'roll' && currentUserRole === 'mestre' && (entry.author === 'mestre' || entry.isSecret) && (
            <span
              className={`text-[9px] font-bold px-1.5 py-0.5 rounded border inline-flex items-center gap-0.5 shrink-0 ${
                entry.isSecret
                  ? 'bg-rose-950/80 text-rose-300 border-rose-700/60'
                  : 'bg-emerald-950/80 text-emerald-300 border-emerald-700/60'
              }`}
              title={entry.isSecret ? 'Rolagem Oculta do Mestre' : 'Rolagem Visível para todos'}
            >
              {entry.isSecret ? '👁️‍🗨️ Oculta' : '👁️ Visível'}
            </span>
          )}
          <span className="text-[10px] text-slate-500 font-mono shrink-0">
            {formattedTimestamp}
          </span>
          {entry.type === 'roll' && onUpdateEntryComment && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setIsEditingComment(true);
              }}
              className="p-1 text-slate-400 hover:text-amber-300 hover:bg-slate-800 rounded transition-colors cursor-pointer flex items-center justify-center shrink-0"
              title={entry.comment ? 'Editar comentário da rolagem' : 'Adicionar comentário à rolagem'}
            >
              {entry.comment ? <Pencil size={11} /> : <Plus size={12} className="text-amber-400 font-bold" />}
            </button>
          )}
          {onDeleteEntry && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setDeleteConfirmOpen(true);
              }}
              className="p-1 text-slate-500 hover:text-rose-400 hover:bg-rose-950/60 rounded transition-colors shrink-0"
              title="Excluir este registro"
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>
      </div>

      {/* Attacker / Damage Dealer Info */}
      {entry.attackerName && (
        <div className="flex items-center gap-1.5 text-[11px] bg-amber-950/30 border border-amber-900/40 px-2 py-0.5 rounded-md text-amber-200">
          <span className="text-amber-400/80 font-sans text-[10px] font-semibold">Atacante:</span>
          <span className="font-bold font-sans flex items-center gap-1">⚔️ {entry.attackerName}</span>
        </div>
      )}

      {/* Detailed GURPS Damage Breakdown */}
      {isDamage && (
        <div className="bg-slate-900/90 border border-slate-800/90 rounded-lg p-2 space-y-1.5">
          {/* VISÃO COMPLETA (Mestre ou alvo Personagem): Tabela completa com Local, Dano Rolado, RD Total e Penetrante/Mod */}
          {(!isPlayerView || !isNpcTarget) ? (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px] font-mono">
                {/* Local Atingido */}
                <div className="bg-slate-950 border border-slate-800/80 rounded px-1.5 py-1">
                  <div className="text-[9px] text-slate-400 font-sans flex items-center gap-1">
                    <Target size={10} className="text-amber-400" />
                    <span>Local</span>
                  </div>
                  <div className="text-amber-300 font-bold truncate">
                    {entry.hitLocation || 'Geral'}
                  </div>
                </div>

                {/* Dano Rolado */}
                <div className="bg-slate-950 border border-slate-800/80 rounded px-1.5 py-1">
                  <div className="text-[9px] text-slate-400 font-sans">Dano Rolado</div>
                  <div className="text-white font-bold">
                    {entry.rawDamage ?? '-'} <span className="text-[10px] text-slate-400 font-normal">({entry.damageType || 'corte'})</span>
                  </div>
                </div>

                {/* RD Total (Armadura & Natural) */}
                <div className="bg-slate-950 border border-slate-800/80 rounded px-1.5 py-1">
                  <div className="text-[9px] text-slate-400 font-sans flex items-center gap-1">
                    <Shield size={10} className="text-cyan-400" />
                    <span>RD Total</span>
                  </div>
                  <div className="text-cyan-300 font-bold" title={`RD Armadura: ${entry.armorDr ?? 0} | RD Natural: ${entry.naturalDr ?? 0}`}>
                    {entry.totalDr ?? ((entry.armorDr || 0) + (entry.naturalDr || 0))}
                    <span className="text-[9px] text-slate-500 font-normal ml-1">
                      ({entry.armorDr ?? 0} arm + {entry.naturalDr ?? 0} nat)
                    </span>
                  </div>
                </div>

                {/* Dano Penetrante & Modificador */}
                <div className="bg-slate-950 border border-slate-800/80 rounded px-1.5 py-1">
                  <div className="text-[9px] text-slate-400 font-sans">Penetrante / Mod</div>
                  <div className="text-amber-200 font-bold">
                    {entry.penetratingDamage ?? '-'} <span className="text-[10px] text-slate-400 font-normal">(x{entry.woundMultiplier ?? '1.0'})</span>
                  </div>
                </div>
              </div>

              {/* Dano Final Aplicado (Mestre) */}
              <div className="flex items-center justify-between border-t border-slate-800/70 pt-1 text-[11px] font-mono">
                <span className="text-slate-400">Dano Final Aplicado:</span>
                <div className="flex items-center gap-1.5">
                  <span className="text-rose-400 font-bold">
                    -{entry.finalDamage ?? entry.amount ?? 0} PV
                  </span>
                  {entry.hpBefore !== undefined && entry.hpAfter !== undefined && (
                    <span className="text-[10px] text-slate-400 bg-slate-950 px-1.5 py-0.5 rounded border border-slate-800">
                      PV: {entry.hpBefore} → <strong className={entry.hpAfter <= 0 ? 'text-red-400' : 'text-emerald-400'}>{entry.hpAfter}</strong>
                    </span>
                  )}
                </div>
              </div>
            </>
          ) : (
            /* VISÃO DO JOGADOR: APENAS O DANO QUE DEU E O LOCAL, SEM NENHUMA MENÇÃO A RD OU CÁLCULOS */
            <div className="flex items-center justify-between bg-slate-950/90 border border-rose-950/80 rounded-lg px-2.5 py-1.5 text-xs font-mono">
              <div className="flex items-center gap-2">
                <span className="text-slate-400 font-sans text-[11px] flex items-center gap-1">
                  <Target size={11} className="text-amber-400" />
                  <span>Local:</span>
                </span>
                <span className="text-amber-300 font-bold">
                  {entry.hitLocation || 'Geral'}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                {isNpcTarget ? (
                  <div className="flex items-center gap-1.5 font-sans">
                    <span className="text-slate-400 text-[11px]">Dano bruto dado:</span>
                    <span className="text-rose-300 font-bold text-xs bg-rose-950/60 px-2 py-0.5 rounded border border-rose-900/60 font-mono">
                      {entry.rawDamage ?? entry.amount ?? 0} {entry.damageType ? `(${entry.damageType})` : ''}
                    </span>
                  </div>
                ) : (
                  <>
                    <span className="text-slate-400 font-sans text-[11px]">Dano sofrido:</span>
                    <span className="text-rose-400 font-bold text-sm">
                      -{entry.finalDamage ?? entry.amount ?? 0} PV
                    </span>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Item Extra / Mana Stone indicator */}
      {!isDamage && (isManaStoneUsage || isItem || (entry.itemBefore !== undefined && entry.itemAfter !== undefined)) && (
        <div className="flex items-center justify-between text-[11px] font-mono bg-slate-900/60 px-2 py-1 rounded border border-slate-800/60">
          <span className="text-slate-400">
            {extraItemName}:
          </span>
          <span className="text-white font-bold">
            {isNpcTarget && isPlayerView ? (
              'Item alterado'
            ) : entry.itemBefore !== undefined && entry.itemAfter !== undefined ? (
              `${entry.itemBefore} → ${entry.itemAfter}`
            ) : isManaStoneUsage ? (
              `-${entry.amount || 0} Mana`
            ) : (
              `${(entry.amount ?? 0) > 0 ? `+${entry.amount}` : entry.amount ?? 0} ${extraItemName}`
            )}
          </span>
        </div>
      )}

      {/* Fatigue / Heal Vitals indicator (somente se não for pedra de mana ou se houve mudança real em FP/PV) */}
      {!isDamage && (
        (entry.fpBefore !== undefined && entry.fpAfter !== undefined && entry.fpBefore !== entry.fpAfter) ||
        (entry.hpBefore !== undefined && entry.hpAfter !== undefined && entry.hpBefore !== entry.hpAfter) ||
        (!isManaStoneUsage && !isItem && (entry.fpBefore !== undefined || entry.hpBefore !== undefined))
      ) && (
        <div className="flex items-center justify-between text-[11px] font-mono bg-slate-900/60 px-2 py-1 rounded border border-slate-800/60">
          <span className="text-slate-400">
            {isFatigue ? 'Fadiga:' : isHeal ? 'PV:' : 'Recurso:'}
          </span>
          <span className="text-white font-bold">
            {isNpcTarget && isPlayerView
              ? isFatigue
                ? 'Fadiga alterada'
                : isHeal
                ? 'Recuperação de PV'
                : 'Recurso ajustado'
              : isFatigue && entry.fpBefore !== undefined && entry.fpAfter !== undefined
              ? (isPlayerView ? `Fadiga gasta: -${entry.amount || 0} FP` : `FP: ${entry.fpBefore} → ${entry.fpAfter}`)
              : isHeal && entry.hpBefore !== undefined && entry.hpAfter !== undefined
              ? (isPlayerView ? `Cura: +${entry.amount || 0} PV` : `PV: ${entry.hpBefore} → ${entry.hpAfter}`)
              : isRest && entry.fpBefore !== undefined && entry.fpAfter !== undefined
              ? (isPlayerView ? `Descanso: +${entry.amount || 0} FP` : `FP: ${entry.fpBefore} → ${entry.fpAfter}`)
              : ''}
          </span>
        </div>
      )}

      {/* Roll result visual block */}
      {entry.type === 'roll' && (
        <div className="flex items-center gap-2.5 bg-slate-900/90 border border-amber-500/30 rounded-lg px-2.5 py-1.5 font-mono">
          <div className="flex items-center justify-center bg-amber-950/70 border border-amber-500/40 px-2.5 py-0.5 rounded-lg shrink-0">
            <span className="text-base sm:text-lg font-black text-amber-300">
              {entry.amount ?? ((entry as any).rolls ? (entry as any).rolls.reduce((a: number, b: number) => a + b, 0) : 0)}
            </span>
          </div>
          <div className="flex items-center min-w-0">
            <span className="text-xs sm:text-sm font-bold text-amber-300/90 font-mono tracking-wide">
              {(() => {
                const match = entry.description?.match(/(\d+D\d+)/i);
                const notation = match ? match[1].toUpperCase() : ((entry as any).rolls?.length > 1 ? `${(entry as any).rolls.length}D6` : '1D6');
                return (entry as any).rolls && (entry as any).rolls.length > 1
                  ? `${notation}: [ ${(entry as any).rolls.join(' + ')} ]`
                  : `${notation}: [ ${(entry as any).rolls?.[0] ?? (entry.amount ?? 0)} ]`;
              })()}
            </span>
          </div>
        </div>
      )}

      {/* Roll Comment Section (somente aparece se estiver editando ou se já houver comentário) */}
      {entry.type === 'roll' && (isEditingComment || entry.comment) && (
        <>
          {isEditingComment ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                onUpdateEntryComment?.(entry.id, entry.npcId, commentText.trim());
                setIsEditingComment(false);
              }}
              className="flex items-center gap-1.5 pt-0.5"
              onClick={(e) => e.stopPropagation()}
            >
              <input
                type="text"
                autoFocus
                value={commentText}
                onChange={(e) => setCommentText(e.target.value)}
                placeholder="Adicionar anotação (ex: Ataque espada no braço...)"
                className="flex-1 bg-slate-900 border border-amber-500/60 rounded-lg px-2.5 py-1 text-xs text-white placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-amber-500"
              />
              <button
                type="submit"
                className="flex items-center gap-1 px-2.5 py-1 bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs rounded-lg transition-colors cursor-pointer shrink-0 shadow-xs"
                title="Salvar anotação"
              >
                <Check size={12} />
                <span>Salvar</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setCommentText(entry.comment || '');
                  setIsEditingComment(false);
                }}
                className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
                title="Cancelar"
              >
                <X size={13} />
              </button>
            </form>
          ) : (
            <div className="flex items-start justify-between gap-2 p-1.5 bg-slate-900/60 border border-amber-500/20 rounded-lg text-xs font-sans">
              <div className="flex items-start gap-1.5 min-w-0">
                <MessageSquare size={12} className="text-amber-400 shrink-0 mt-0.5" />
                <span className="text-amber-200/90 italic break-words text-[11px] leading-relaxed">
                  {entry.comment}
                </span>
              </div>
              {onUpdateEntryComment && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsEditingComment(true);
                  }}
                  className="text-slate-400 hover:text-amber-300 p-0.5 rounded hover:bg-slate-800/60 transition-colors shrink-0 cursor-pointer"
                  title="Editar comentário da rolagem"
                >
                  <Pencil size={11} />
                </button>
              )}
            </div>
          )}
        </>
      )}

      {/* Description / Custom Note (para dano, exibe apenas na visão detalhada) */}
      {displayDescription && entry.type !== 'roll' && (!isDamage || (!isCompact && showFullDateTime)) && (
        <div className="text-[11px] text-slate-300 font-sans leading-relaxed">
          {displayDescription}
        </div>
      )}

      <ConfirmModal
        isOpen={deleteConfirmOpen}
        title="Excluir Registro de Combate"
        message="Deseja excluir este registro do histórico de combate? Clique em Confirmar para restaurar os valores no personagem, ou em &quot;Confirmar sem Registrar&quot; para apagar apenas o histórico."
        confirmText="Confirmar"
        cancelText="Cancelar"
        secondaryConfirmText="Confirmar sem Registrar"
        isDanger={true}
        onConfirm={() => {
          onDeleteEntry?.(entry.id, entry.npcId, true);
          setDeleteConfirmOpen(false);
        }}
        onSecondaryConfirm={() => {
          onDeleteEntry?.(entry.id, entry.npcId, false);
          setDeleteConfirmOpen(false);
        }}
        onCancel={() => setDeleteConfirmOpen(false)}
      />
    </div>
  );
};
