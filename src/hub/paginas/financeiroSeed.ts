export interface FinanceiroLancamento {
  id: string;
  personagem_nome: string;
  tipo: 'Ganho' | 'Perda';
  valor: number;
  descricao: string;
  data_operacao: string; // ISO string
  excluido: boolean;
  excluido_em?: string | null;
  criado_por?: string | null;
}

export const DEFAULT_PESO_POR_TOSCO = 0.0006;

/**
 * Carga inicial idêntica aos 31 registros da planilha histórica (usada como fallback local
 * caso a migration 20261211120000_jj_financeiro.sql ainda não tenha sido aplicada no Supabase).
 */
export const FINANCEIRO_SEED_LANCAMENTOS: FinanceiroLancamento[] = [
  { id: 'fin-sheet-01', personagem_nome: 'Gildur', tipo: 'Perda', valor: 100,   descricao: 'Carta para a irmã',                   data_operacao: '2026-07-06T12:00:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-02', personagem_nome: 'Gildur', tipo: 'Perda', valor: 200,   descricao: 'Noite no Brevarr com Olam e Família', data_operacao: '2026-07-06T12:01:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-03', personagem_nome: 'Gildur', tipo: 'Ganho', valor: 480,   descricao: 'Venda Heavy mail',                    data_operacao: '2026-07-06T12:02:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-04', personagem_nome: 'Gildur', tipo: 'Perda', valor: 175,   descricao: '1 Poção de Major Healing',            data_operacao: '2026-07-06T12:03:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-05', personagem_nome: 'Gildur', tipo: 'Perda', valor: 100,   descricao: 'Doação Templo',                       data_operacao: '2026-07-01T12:00:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-06', personagem_nome: 'Vecna',  tipo: 'Perda', valor: 295,   descricao: 'Custo de Vida',                       data_operacao: '2026-07-01T12:01:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-07', personagem_nome: 'Vecna',  tipo: 'Ganho', valor: 2080,  descricao: 'Recompensa Missão',                   data_operacao: '2026-07-01T12:02:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-08', personagem_nome: 'Gildur', tipo: 'Perda', valor: 1300,  descricao: 'Dois escudos novos',                  data_operacao: '2026-07-01T12:03:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-09', personagem_nome: 'Gildur', tipo: 'Perda', valor: 475,   descricao: 'Custo de Vida',                       data_operacao: '2026-07-01T12:04:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-10', personagem_nome: 'Gildur', tipo: 'Ganho', valor: 2080,  descricao: 'Recompensa Missão',                   data_operacao: '2026-07-01T12:05:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-11', personagem_nome: 'Gildur', tipo: 'Perda', valor: 189,   descricao: 'Aquamarine na Caneca',                data_operacao: '2026-06-26T12:00:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-12', personagem_nome: 'Jaher',  tipo: 'Perda', valor: 190,   descricao: 'Aquamarine Colar',                    data_operacao: '2026-06-26T12:01:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-13', personagem_nome: 'Gildur', tipo: 'Perda', valor: 100,   descricao: 'Caneca Barril',                       data_operacao: '2026-06-26T12:02:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-14', personagem_nome: 'Thoren', tipo: 'Perda', valor: 200,   descricao: 'Carta a Sera',                        data_operacao: '2026-06-26T12:03:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-15', personagem_nome: 'Vane',   tipo: 'Ganho', valor: 14539, descricao: 'Inicial',                             data_operacao: '2026-05-28T12:00:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-16', personagem_nome: 'Khor',   tipo: 'Ganho', valor: 4210,  descricao: 'Inicial',                             data_operacao: '2026-05-28T12:01:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-17', personagem_nome: 'Vecna',  tipo: 'Ganho', valor: 201,   descricao: 'Inicial',                             data_operacao: '2026-05-28T12:02:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-18', personagem_nome: 'Jaher',  tipo: 'Ganho', valor: 11065, descricao: 'Inicial',                             data_operacao: '2026-05-28T12:03:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-19', personagem_nome: 'Thoren', tipo: 'Ganho', valor: 20468, descricao: 'Inicial',                             data_operacao: '2026-05-28T12:04:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-20', personagem_nome: 'Azur',   tipo: 'Ganho', valor: 10750, descricao: 'Inicial',                             data_operacao: '2026-05-28T12:05:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-21', personagem_nome: 'Warren', tipo: 'Ganho', valor: 8437,  descricao: 'Inicial',                             data_operacao: '2026-05-28T12:06:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-22', personagem_nome: 'Duenne', tipo: 'Ganho', valor: 3656,  descricao: 'Inicial',                             data_operacao: '2026-05-28T12:07:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-23', personagem_nome: 'Gildur', tipo: 'Ganho', valor: 2294,  descricao: 'Inicial',                             data_operacao: '2026-05-28T12:08:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-24', personagem_nome: 'Vecna',  tipo: 'Perda', valor: 30,    descricao: 'Agrado ao Elanor',                    data_operacao: '2026-07-07T23:14:44-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-25', personagem_nome: 'Vecna',  tipo: 'Perda', valor: 280,   descricao: 'Stealth com Elanor',                  data_operacao: '2026-07-07T23:18:11-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-26', personagem_nome: 'Vecna',  tipo: 'Perda', valor: 150,   descricao: 'Strongbow com Elanor',                data_operacao: '2026-07-07T23:23:17-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-27', personagem_nome: 'Vecna',  tipo: 'Perda', valor: 90,    descricao: 'Ajuste ST no Arco',                   data_operacao: '2026-07-07T23:25:28-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-28', personagem_nome: 'Vecna',  tipo: 'Perda', valor: 150,   descricao: 'Gesture com Elanor',                  data_operacao: '2026-07-07T23:28:52-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-29', personagem_nome: 'Vecna',  tipo: 'Perda', valor: 150,   descricao: 'Area Knowledge com Elanor',           data_operacao: '2026-07-07T23:30:44-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-30', personagem_nome: 'Tuck',   tipo: 'Ganho', valor: 15700, descricao: 'Inicial',                             data_operacao: '2026-05-28T12:09:00-03:00', excluido: false, excluido_em: null, criado_por: 'importacao-planilha' },
  { id: 'fin-sheet-31', personagem_nome: 'Vane',   tipo: 'Perda', valor: 1000,  descricao: '',                                    data_operacao: '2026-07-30T19:31:43-03:00', excluido: true,  excluido_em: '2026-07-30T19:31:43-03:00', criado_por: 'importacao-planilha' },
];
