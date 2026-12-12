import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Coins,
  Eye,
  EyeOff,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
  Trash2,
} from 'lucide-react';
import { useHub } from '../data';
import {
  DEFAULT_PESO_POR_TOSCO,
  FINANCEIRO_SEED_LANCAMENTOS,
  FinanceiroLancamento,
} from './financeiroSeed';

const LOCAL_STORAGE_KEY = 'hounds_financeiro_local_v1';
const MESA_PLAYERS_KEY = 'gurps_fixed_personagens_v1';
const MESA_COMBATS_KEY = 'gurps_combat_master_data_v2';

interface MesaPlayerInfo {
  id?: string;
  name: string;
  avatar?: string;
  userId?: string;
  ownerId?: string;
  playerName?: string;
}

interface LocalFinanceiroStore {
  pesoPorTosco: number;
  lancamentos: FinanceiroLancamento[];
}

function normKey(s?: string | null): string {
  return String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function formatDateShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yy = String(d.getFullYear()).slice(-2);
  return `${dd}/${mm}/${yy}`;
}

function formatDateFull(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso || '';
  return d.toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatToscos(val: number): string {
  const n = Number(val) || 0;
  return Number.isInteger(n)
    ? n.toLocaleString('pt-BR')
    : n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatPesoLbs(toscos: number, pesoPorTosco: number): string {
  const lbs = (Number(toscos) || 0) * (Number(pesoPorTosco) || 0);
  return lbs.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function readLocalFallback(): LocalFinanceiroStore {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.lancamentos)) {
        return {
          pesoPorTosco:
            typeof parsed.pesoPorTosco === 'number' && !Number.isNaN(parsed.pesoPorTosco)
              ? parsed.pesoPorTosco
              : DEFAULT_PESO_POR_TOSCO,
          lancamentos: parsed.lancamentos,
        };
      }
    }
  } catch {}
  const initial: LocalFinanceiroStore = {
    pesoPorTosco: DEFAULT_PESO_POR_TOSCO,
    lancamentos: FINANCEIRO_SEED_LANCAMENTOS,
  };
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(initial));
  } catch {}
  return initial;
}

function writeLocalFallback(data: LocalFinanceiroStore) {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(data));
  } catch {}
}

/**
 * Extrai os personagens de jogadores cadastrados na Mesa de Combate (localStorage hidratado pelo MesaSync).
 */
function readMesaPlayersFromStorage(): MesaPlayerInfo[] {
  const byKey = new Map<string, MesaPlayerInfo>();

  const register = (raw: any) => {
    if (!raw || !raw.name) return;
    if (raw.characterType && raw.characterType !== 'player') return;
    const key = normKey(raw.name);
    if (!key) return;
    const prev = byKey.get(key);
    byKey.set(key, {
      id: raw.id || prev?.id,
      name: String(raw.name).trim(),
      avatar: raw.avatar || prev?.avatar,
      userId: raw.userId || prev?.userId,
      ownerId: raw.ownerId || prev?.ownerId,
      playerName: raw.playerName || prev?.playerName,
    });
  };

  try {
    const playersRaw = localStorage.getItem(MESA_PLAYERS_KEY);
    if (playersRaw) {
      const list = JSON.parse(playersRaw);
      if (Array.isArray(list)) list.forEach(register);
    }
  } catch {}

  try {
    const combatsRaw = localStorage.getItem(MESA_COMBATS_KEY);
    if (combatsRaw) {
      const combats = JSON.parse(combatsRaw);
      if (Array.isArray(combats)) {
        combats.forEach((c: any) => {
          if (Array.isArray(c?.npcs)) {
            c.npcs.forEach((n: any) => {
              if (n && n.characterType === 'player') register(n);
            });
          }
        });
      }
    }
  } catch {}

  return Array.from(byKey.values()).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

function isPlayerOwnedByUser(char: MesaPlayerInfo, user: any): boolean {
  if (!user) return false;
  const cleanId = (s?: string | null) => normKey(s).replace(/^user-/, '');

  const uId = normKey(user.id);
  const uCleanId = cleanId(user.id);
  const uName = normKey(user.name);

  const cUserId = normKey(char.userId);
  const cCleanUserId = cleanId(char.userId);
  const cOwnerId = normKey(char.ownerId);
  const cCleanOwnerId = cleanId(char.ownerId);
  const cPlayerName = normKey(char.playerName);
  const cName = normKey(char.name);

  if (uId && (cUserId === uId || cOwnerId === uId)) return true;
  if (uCleanId && (cCleanUserId === uCleanId || cCleanOwnerId === uCleanId)) return true;
  if (uName && cPlayerName && (cPlayerName === uName || cPlayerName === uCleanId)) return true;
  if (uId && cPlayerName && (cPlayerName === uId || cPlayerName === uCleanId)) return true;
  if (uName && cName && cName === uName) return true;
  return false;
}

function isMissingTableError(err: any): boolean {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '');
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('Could not find the table') ||
    msg.includes('schema cache')
  );
}

export function FinanceiroPage() {
  const { W, user } = useHub();
  const isMaster = typeof isMestre === 'function' ? isMestre() : false;

  const [lancamentos, setLancamentos] = useState<FinanceiroLancamento[]>([]);
  const [pesoPorTosco, setPesoPorTosco] = useState<number>(DEFAULT_PESO_POR_TOSCO);
  const [pesoInput, setPesoInput] = useState<string>(String(DEFAULT_PESO_POR_TOSCO));
  const [savingWeight, setSavingWeight] = useState(false);

  const [mesaPlayers, setMesaPlayers] = useState<MesaPlayerInfo[]>(() => readMesaPlayersFromStorage());
  const [loading, setLoading] = useState(true);
  const [usingLocalFallback, setUsingLocalFallback] = useState(false);

  const [selectedChar, setSelectedChar] = useState<string>('');
  const [tipoForm, setTipoForm] = useState<'Ganho' | 'Perda' | ''>('');
  const [valorForm, setValorForm] = useState<string>('');
  const [descForm, setDescForm] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);

  const [showDeleted, setShowDeleted] = useState(false);
  const [showAllHistory, setShowAllHistory] = useState(false);

  const supabaseClient = (W as any)?.store?.kind === 'supabase' ? (W as any).store.client : null;

  // Hidrata personagens da Mesa de Combate a partir do Supabase caso ainda não estejam no localStorage
  useEffect(() => {
    let active = true;
    setMesaPlayers(readMesaPlayersFromStorage());
    const prepare = (window as any).hubMesaPrepare;
    if (typeof prepare === 'function') {
      Promise.resolve(prepare())
        .then(() => {
          if (active) setMesaPlayers(readMesaPlayersFromStorage());
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, []);

  // Carrega dados do Supabase (ou fallback local caso a migration ainda não tenha sido aplicada)
  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      if (supabaseClient) {
        const [cfgRes, lancRes] = await Promise.all([
          supabaseClient.from('financeiro_config').select('peso_por_tosco').eq('id', 'padrao').maybeSingle(),
          supabaseClient
            .from('financeiro_lancamentos')
            .select('id, personagem_nome, tipo, valor, descricao, data_operacao, excluido, excluido_em, criado_por')
            .order('data_operacao', { ascending: false }),
        ]);

        if (cfgRes.error || lancRes.error) {
          const err = lancRes.error || cfgRes.error;
          if (isMissingTableError(err)) {
            const local = readLocalFallback();
            setPesoPorTosco(local.pesoPorTosco);
            setPesoInput(String(local.pesoPorTosco));
            setLancamentos(local.lancamentos);
            setUsingLocalFallback(true);
            return;
          }
          throw err;
        }

        const peso =
          cfgRes.data && cfgRes.data.peso_por_tosco != null
            ? Number(cfgRes.data.peso_por_tosco)
            : DEFAULT_PESO_POR_TOSCO;
        const rows: FinanceiroLancamento[] = (lancRes.data || []).map((r: any) => ({
          id: String(r.id),
          personagem_nome: String(r.personagem_nome),
          tipo: r.tipo === 'Perda' ? 'Perda' : 'Ganho',
          valor: Number(r.valor) || 0,
          descricao: String(r.descricao || ''),
          data_operacao: String(r.data_operacao),
          excluido: Boolean(r.excluido),
          excluido_em: r.excluido_em ? String(r.excluido_em) : null,
          criado_por: r.criado_por ? String(r.criado_por) : null,
        }));

        setPesoPorTosco(Number.isFinite(peso) ? peso : DEFAULT_PESO_POR_TOSCO);
        setPesoInput(String(Number.isFinite(peso) ? peso : DEFAULT_PESO_POR_TOSCO));
        setLancamentos(rows);
        setUsingLocalFallback(false);
        return;
      }

      const local = readLocalFallback();
      setPesoPorTosco(local.pesoPorTosco);
      setPesoInput(String(local.pesoPorTosco));
      setLancamentos(local.lancamentos);
      setUsingLocalFallback(true);
    } catch (e: any) {
      if (typeof toast === 'function') {
        toast(typeof errorText === 'function' ? errorText(e) : 'Erro ao carregar Financeiro.', true);
      }
    } finally {
      setLoading(false);
    }
  }, [supabaseClient]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Lista unificada de personagens: prioriza Mesa de Combate (com foto/vínculo) + nomes presentes nos lançamentos
  const allCharacters = useMemo<MesaPlayerInfo[]>(() => {
    const map = new Map<string, MesaPlayerInfo>();
    mesaPlayers.forEach((p) => {
      map.set(normKey(p.name), p);
    });
    lancamentos.forEach((l) => {
      const k = normKey(l.personagem_nome);
      if (k && !map.has(k)) {
        map.set(k, { name: l.personagem_nome });
      }
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }, [mesaPlayers, lancamentos]);

  // Filtra conforme permissão: Mestre vê todos; Jogador vê apenas o(s) próprio(s) personagem(ns)
  const visibleCharacters = useMemo<MesaPlayerInfo[]>(() => {
    if (isMaster) return allCharacters;
    return allCharacters.filter((c) => isPlayerOwnedByUser(c, user));
  }, [isMaster, allCharacters, user]);

  // Garante seleção inicial adequada (especialmente para o Jogador, que já abre no próprio personagem)
  useEffect(() => {
    if (visibleCharacters.length === 0) {
      setSelectedChar('');
      return;
    }
    const stillVisible = visibleCharacters.some((c) => normKey(c.name) === normKey(selectedChar));
    if (!stillVisible) {
      if (!isMaster) {
        setSelectedChar(visibleCharacters[0].name);
      } else if (selectedChar) {
        setSelectedChar('');
      }
    }
  }, [visibleCharacters, selectedChar, isMaster]);

  // Agrupa saldos e históricos por personagem (chave normalizada)
  const statsByChar = useMemo(() => {
    const map = new Map<
      string,
      {
        total: number;
        ativos: FinanceiroLancamento[];
        todos: FinanceiroLancamento[];
      }
    >();

    const sorted = [...lancamentos].sort(
      (a, b) => new Date(b.data_operacao).getTime() - new Date(a.data_operacao).getTime()
    );

    sorted.forEach((item) => {
      const k = normKey(item.personagem_nome);
      let entry = map.get(k);
      if (!entry) {
        entry = { total: 0, ativos: [], todos: [] };
        map.set(k, entry);
      }
      entry.todos.push(item);
      if (!item.excluido) {
        entry.ativos.push(item);
        entry.total += item.tipo === 'Ganho' ? item.valor : -item.valor;
      }
    });

    return map;
  }, [lancamentos]);

  const selectedCharInfo = useMemo(
    () => visibleCharacters.find((c) => normKey(c.name) === normKey(selectedChar)) || null,
    [visibleCharacters, selectedChar]
  );

  const selectedStats = useMemo(() => {
    if (!selectedCharInfo) return { total: 0, ativos: [], todos: [] };
    return statsByChar.get(normKey(selectedCharInfo.name)) || { total: 0, ativos: [], todos: [] };
  }, [selectedCharInfo, statsByChar]);

  const visibleHistoryRows = useMemo(() => {
    const base = isMaster && showDeleted ? selectedStats.todos : selectedStats.ativos;
    return showAllHistory ? base : base.slice(0, 20);
  }, [isMaster, showDeleted, showAllHistory, selectedStats]);

  const totalDeletedForSelected = useMemo(
    () => selectedStats.todos.length - selectedStats.ativos.length,
    [selectedStats]
  );

  // Salvar multiplicador de peso do Tosco (apenas Mestre)
  const handleSaveWeight = async () => {
    if (!isMaster) return;
    const parsed = Number(pesoInput.replace(',', '.'));
    if (Number.isNaN(parsed) || parsed < 0) {
      if (typeof toast === 'function') toast('Informe um peso válido para o Tosco.', true);
      return;
    }
    setSavingWeight(true);
    try {
      if (!usingLocalFallback && supabaseClient) {
        const { error } = await supabaseClient
          .from('financeiro_config')
          .upsert({ id: 'padrao', peso_por_tosco: parsed, updated_at: new Date().toISOString() });
        if (error) throw error;
      } else {
        writeLocalFallback({ pesoPorTosco: parsed, lancamentos });
      }
      setPesoPorTosco(parsed);
      setPesoInput(String(parsed));
      if (typeof toast === 'function') toast(`Peso atualizado para ${parsed} lbs por Tosco.`);
    } catch (e: any) {
      if (typeof toast === 'function') {
        toast(typeof errorText === 'function' ? errorText(e) : 'Não foi possível salvar o peso.', true);
      }
    } finally {
      setSavingWeight(false);
    }
  };

  // Registrar nova operação (apenas Mestre)
  const handleRegistrar = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isMaster) return;
    if (!selectedChar) {
      if (typeof toast === 'function') toast('Selecione um personagem.', true);
      return;
    }
    if (!tipoForm) {
      if (typeof toast === 'function') toast('Selecione Ganho ou Perda.', true);
      return;
    }
    const parsedVal = Number(valorForm.replace(',', '.'));
    if (!parsedVal || Number.isNaN(parsedVal) || parsedVal <= 0) {
      if (typeof toast === 'function') toast('Digite um valor numérico maior que zero.', true);
      return;
    }

    const newRow: FinanceiroLancamento = {
      id: `fin-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      personagem_nome: selectedChar,
      tipo: tipoForm,
      valor: parsedVal,
      descricao: descForm.trim(),
      data_operacao: new Date().toISOString(),
      excluido: false,
      excluido_em: null,
      criado_por: user?.id || user?.name || 'mestre',
    };

    setSubmitting(true);
    try {
      if (!usingLocalFallback && supabaseClient) {
        const { error } = await supabaseClient.from('financeiro_lancamentos').insert(newRow);
        if (error) throw error;
        setLancamentos((prev) => [newRow, ...prev]);
      } else {
        const next = [newRow, ...lancamentos];
        setLancamentos(next);
        writeLocalFallback({ pesoPorTosco, lancamentos: next });
      }
      setValorForm('');
      setDescForm('');
      setTipoForm('');
      if (typeof toast === 'function') {
        toast(`${tipoForm} de ${formatToscos(parsedVal)} Toscos registrado para ${selectedChar}.`);
      }
    } catch (e: any) {
      if (typeof toast === 'function') {
        toast(typeof errorText === 'function' ? errorText(e) : 'Erro ao registrar operação.', true);
      }
    } finally {
      setSubmitting(false);
    }
  };

  // Soft-delete ou restauração de um lançamento (apenas Mestre)
  const handleToggleSoftDelete = async (row: FinanceiroLancamento) => {
    if (!isMaster) return;
    const willDelete = !row.excluido;
    if (
      willDelete &&
      !window.confirm(
        'Deseja marcar este registro como excluído? Ele continuará salvo no histórico (soft-delete), mas sairá dos cálculos de saldo.'
      )
    ) {
      return;
    }

    const excluidoEm = willDelete ? new Date().toISOString() : null;
    try {
      if (!usingLocalFallback && supabaseClient) {
        const { error } = await supabaseClient
          .from('financeiro_lancamentos')
          .update({ excluido: willDelete, excluido_em: excluidoEm })
          .eq('id', row.id);
        if (error) throw error;
      }
      const next = lancamentos.map((l) =>
        l.id === row.id ? { ...l, excluido: willDelete, excluido_em: excluidoEm } : l
      );
      setLancamentos(next);
      if (usingLocalFallback) {
        writeLocalFallback({ pesoPorTosco, lancamentos: next });
      }
      if (typeof toast === 'function') {
        toast(willDelete ? 'Lançamento marcado como excluído.' : 'Lançamento restaurado nos cálculos.');
      }
    } catch (e: any) {
      if (typeof toast === 'function') {
        toast(typeof errorText === 'function' ? errorText(e) : 'Erro ao atualizar lançamento.', true);
      }
    }
  };

  const renderAvatar = (char: MesaPlayerInfo) => {
    if (char.avatar) {
      return <img src={char.avatar} alt={char.name} className="fin-avatar" />;
    }
    const label = typeof initials === 'function' ? initials(char.name) : char.name.slice(0, 2).toUpperCase();
    return <div className="fin-avatar">{label}</div>;
  };

  const totalGrupo = useMemo(() => {
    let sum = 0;
    for (const c of visibleCharacters) {
      const st = statsByChar.get(normKey(c.name));
      if (st) sum += st.total;
    }
    return sum;
  }, [visibleCharacters, statsByChar]);

  const valorNumericoPreview = useMemo(() => {
    const n = Number(String(valorForm).replace(',', '.'));
    return Number.isFinite(n) && n > 0 ? n : 0;
  }, [valorForm]);

  return (
    <div className="fin-page">
      {/* Barra Superior Compacta (1 linha) */}
      <div className="fin-topbar">
        <div className="fin-topbar-left">
          <div className="fin-topbar-ico">
            <Coins size={16} />
          </div>
          <h1>Financeiro</h1>
          {isMaster && visibleCharacters.length > 0 && (
            <span className="fin-pill" title="Soma dos saldos ativos de todos os personagens">
              <span>Grupo:</span>
              <strong>{formatToscos(totalGrupo)} Toscos</strong>
              <span>·</span>
              <strong>{formatPesoLbs(totalGrupo, pesoPorTosco)} lbs</strong>
            </span>
          )}
          {isMaster && usingLocalFallback && (
            <span
              className="fin-pill warn"
              title="Modo de prévia local: os 31 registros da planilha estão no navegador. Para gravar no Supabase, aplique supabase/migrations/20261211120000_jj_financeiro.sql."
            >
              Prévia local
            </span>
          )}
        </div>

        <div className="fin-topbar-actions">
          {isMaster ? (
            <div className="fin-weight-box" title="Peso em libras (lbs) de cada moeda de Tosco">
              <span>Peso / Tosco:</span>
              <input
                type="number"
                step="0.0001"
                min="0"
                value={pesoInput}
                onChange={(e) => setPesoInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSaveWeight();
                }}
                className="fin-weight-input"
              />
              <span>lbs</span>
              <button
                type="button"
                className="btn fin-btn-compact"
                disabled={savingWeight || Number(pesoInput.replace(',', '.')) === pesoPorTosco}
                onClick={handleSaveWeight}
                title="Salvar novo peso por Tosco"
              >
                <Save size={12} />
                <span>Salvar</span>
              </button>
            </div>
          ) : (
            <div className="fin-weight-box">
              <span>Peso / Tosco:</span>
              <strong>{pesoPorTosco} lbs</strong>
            </div>
          )}

          <button
            type="button"
            className="btn ghost fin-btn-compact"
            onClick={loadData}
            disabled={loading}
            title="Atualizar dados"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            <span>Atualizar</span>
          </button>
        </div>
      </div>

      {/* Caso o jogador logado não tenha personagem vinculado na Mesa de Combate */}
      {!isMaster && visibleCharacters.length === 0 && !loading && (
        <div className="fin-panel fin-empty-state">
          <Shield size={36} style={{ opacity: 0.5 }} />
          <p>
            Nenhum personagem vinculado à sua conta foi encontrado na Mesa de Combate. Peça ao Mestre para vincular seu usuário ao seu personagem.
          </p>
        </div>
      )}

      {/* Faixa Superior Compacta de Personagens (1 linha, sem rolamento) */}
      {visibleCharacters.length > 0 && (
        <div className={`fin-strip${visibleCharacters.length === 1 ? ' single' : ''}`}>
          {visibleCharacters.map((char) => {
            const st = statsByChar.get(normKey(char.name)) || { total: 0, ativos: [], todos: [] };
            const isActive = normKey(char.name) === normKey(selectedChar);
            const ultima = st.ativos[0];

            return (
              <button
                key={char.name}
                type="button"
                onClick={() => setSelectedChar(char.name)}
                className={`fin-char-card${isActive ? ' active' : ''}`}
                title={
                  ultima
                    ? `Última: ${formatDateShort(ultima.data_operacao)} (${ultima.tipo === 'Ganho' ? '+' : '-'}${formatToscos(ultima.valor)}) — ${ultima.descricao || 'Sem desc.'}`
                    : `${char.name} — Sem registros`
                }
              >
                {renderAvatar(char)}
                <div className="fin-char-meta">
                  <div className="fin-char-row1">
                    <span className="fin-char-name">{char.name}</span>
                    {ultima && (
                      <span className={`fin-char-last ${ultima.tipo === 'Ganho' ? 'fin-gain' : 'fin-loss'}`}>
                        {ultima.tipo === 'Ganho' ? '+' : '-'}
                        {formatToscos(ultima.valor)}
                      </span>
                    )}
                  </div>
                  <div className="fin-char-row2">
                    <span className="fin-char-val">
                      {formatToscos(st.total)}
                      <span>T</span>
                    </span>
                    <span className="fin-char-peso">{formatPesoLbs(st.total, pesoPorTosco)} lbs</span>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Área Principal travada na altura da janela: Formulário (Mestre) + Histórico com scroll interno */}
      {visibleCharacters.length > 0 && (
        <div className={`fin-workspace${!isMaster ? ' player-only' : ''}`}>
          {/* Coluna Esquerda: Nova Operação (somente Mestre) */}
          {isMaster && (
            <form className="fin-panel fin-form-panel" onSubmit={handleRegistrar}>
              <div className="fin-panel-head">
                <h2>
                  <Coins size={15} />
                  <span>Nova Operação</span>
                </h2>
                {selectedCharInfo && (
                  <span className="fin-selected-tag" title={`Lançar para ${selectedCharInfo.name}`}>
                    {selectedCharInfo.name}
                  </span>
                )}
              </div>

              <div className="fin-field">
                <span className="fin-label">Tipo</span>
                <div className="fin-tipo-grid">
                  <button
                    type="button"
                    onClick={() => setTipoForm('Ganho')}
                    className={`fin-btn-sel ganho${tipoForm === 'Ganho' ? ' active' : ''}`}
                  >
                    <ArrowUp size={13} />
                    <span>Ganho</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setTipoForm('Perda')}
                    className={`fin-btn-sel perda${tipoForm === 'Perda' ? ' active' : ''}`}
                  >
                    <ArrowDown size={13} />
                    <span>Perda</span>
                  </button>
                </div>
              </div>

              <div className="fin-field">
                <div className="fin-label-row">
                  <label className="fin-label" htmlFor="fin-inp-valor">
                    Valor (Toscos)
                  </label>
                  {valorNumericoPreview > 0 && (
                    <span className="fin-label-hint">
                      {tipoForm === 'Ganho' ? '+' : '-'}
                      {formatPesoLbs(valorNumericoPreview, pesoPorTosco)} lbs
                    </span>
                  )}
                </div>
                <input
                  id="fin-inp-valor"
                  type="number"
                  min="0"
                  step="any"
                  className="fin-input mono"
                  placeholder="Ex: 150"
                  value={valorForm}
                  onChange={(e) => setValorForm(e.target.value)}
                />
              </div>

              <div className="fin-field">
                <label className="fin-label" htmlFor="fin-inp-desc">
                  Descrição
                </label>
                <textarea
                  id="fin-inp-desc"
                  rows={2}
                  className="fin-textarea"
                  placeholder="O que aconteceu?"
                  value={descForm}
                  onChange={(e) => setDescForm(e.target.value)}
                />
              </div>

              <button type="submit" className="fin-btn-submit" disabled={submitting || !selectedChar}>
                {submitting
                  ? 'Registrando...'
                  : `Registrar ${tipoForm} — ${selectedChar || 'Selecione'}`}
              </button>
            </form>
          )}

          {/* Coluna Direita: Detalhes e Relatório do Personagem */}
          <div className="fin-panel fin-ledger-panel">
            {selectedCharInfo ? (
              <>
                <div className="fin-ledger-head">
                  <div className="fin-ledger-who">
                    {renderAvatar(selectedCharInfo)}
                    <h2>{selectedCharInfo.name}</h2>
                  </div>

                  <div className="fin-ledger-kpis">
                    <div className="fin-kpi">
                      <span className="fin-kpi-lbl">Saldo</span>
                      <span className="fin-kpi-val">{formatToscos(selectedStats.total)} Toscos</span>
                    </div>
                    <div className="fin-kpi">
                      <span className="fin-kpi-lbl">Peso</span>
                      <span className="fin-kpi-val muted">
                        {formatPesoLbs(selectedStats.total, pesoPorTosco)} lbs
                      </span>
                    </div>
                  </div>
                </div>

                <div className="fin-hist-bar">
                  <h3>
                    {showAllHistory ? 'Todas as Operações' : 'Últimas 20 Operações'} (
                    {visibleHistoryRows.length})
                  </h3>

                  <div className="fin-hist-filters">
                    {isMaster && (
                      <>
                        <button
                          type="button"
                          onClick={() => setShowDeleted(false)}
                          className={`fin-chip${!showDeleted ? ' active' : ''}`}
                        >
                          <EyeOff size={11} />
                          <span>Sem excluídos</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowDeleted(true)}
                          className={`fin-chip${showDeleted ? ' active' : ''}`}
                        >
                          <Eye size={11} />
                          <span>Com excluídos ({totalDeletedForSelected})</span>
                        </button>
                      </>
                    )}
                    {(isMaster && showDeleted ? selectedStats.todos.length : selectedStats.ativos.length) > 20 && (
                      <button
                        type="button"
                        onClick={() => setShowAllHistory((v) => !v)}
                        className={`fin-chip${showAllHistory ? ' active' : ''}`}
                      >
                        {showAllHistory ? 'Mostrar últimas 20' : 'Ver todas'}
                      </button>
                    )}
                  </div>
                </div>

                {visibleHistoryRows.length === 0 ? (
                  <div className="fin-empty-state">
                    <p>Nenhuma operação registrada para {selectedCharInfo.name}.</p>
                  </div>
                ) : (
                  <div className="fin-table-wrap">
                    <table className="fin-table">
                      <thead>
                        <tr>
                          <th style={{ width: '92px' }}>Data</th>
                          <th style={{ width: '92px' }}>Tipo</th>
                          <th style={{ width: '100px' }}>Valor</th>
                          <th>Descrição</th>
                          {isMaster && <th style={{ width: '64px', textAlign: 'center' }}>Ações</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {visibleHistoryRows.map((h) => (
                          <tr key={h.id} className={h.excluido ? 'is-deleted' : undefined}>
                            <td
                              title={formatDateFull(h.data_operacao)}
                              style={{ fontFamily: 'var(--font-mono)', whiteSpace: 'nowrap', color: 'var(--muted)' }}
                            >
                              {formatDateShort(h.data_operacao)}
                            </td>
                            <td>
                              <span className={`fin-type-pill ${h.tipo === 'Ganho' ? 'ganho' : 'perda'}`}>
                                {h.tipo === 'Ganho' ? <ArrowUp size={11} /> : <ArrowDown size={11} />}
                                <span>{h.tipo}</span>
                              </span>
                            </td>
                            <td
                              className={h.tipo === 'Ganho' ? 'fin-gain' : 'fin-loss'}
                              style={{ whiteSpace: 'nowrap' }}
                            >
                              {h.tipo === 'Ganho' ? '+' : '-'}
                              {formatToscos(h.valor)}
                            </td>
                            <td>
                              <span>{h.descricao || '—'}</span>
                              {h.excluido && <span className="fin-badge-del">Excluído</span>}
                            </td>
                            {isMaster && (
                              <td className="fin-no-strike" style={{ textAlign: 'center' }}>
                                {h.excluido ? (
                                  <button
                                    type="button"
                                    className="fin-icon-btn restore"
                                    onClick={() => handleToggleSoftDelete(h)}
                                    title="Restaurar lançamento"
                                  >
                                    <RotateCcw size={14} />
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="fin-icon-btn"
                                    onClick={() => handleToggleSoftDelete(h)}
                                    title="Excluir lançamento (soft-delete)"
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                )}
                              </td>
                            )}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            ) : (
              <div className="fin-empty-state">
                <Shield size={36} style={{ opacity: 0.45 }} />
                <p>Selecione um personagem acima para ver o histórico</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
