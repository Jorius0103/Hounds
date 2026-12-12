-- ============================================================
-- 65 · FINANCEIRO (TESOURO / TOSCOS DO GRUPO)
-- Migração do controle financeiro da planilha para o Supabase do Hounds:
--   - public.financeiro_config: guarda o peso unitário do Tosco (lbs)
--   - public.financeiro_lancamentos: histórico de ganhos e perdas com soft-delete
-- Permissões (RLS):
--   - Apenas usuários autenticados ligados a uma conta do hub (usuario_atual).
--   - Mestre: leitura total (incluindo excluídos), inserção, soft-delete,
--     restauração e edição do peso da moeda.
--   - Jogadores: apenas leitura de lançamentos ativos (NOT excluido) e da
--     configuração de peso; sem permissão de gravação.
-- Inclui a carga inicial idempotente dos 31 registros históricos da planilha.
-- ============================================================

CREATE TABLE IF NOT EXISTS public.financeiro_config (
  id             TEXT PRIMARY KEY,
  peso_por_tosco NUMERIC(10, 6) NOT NULL DEFAULT 0.0006 CHECK (peso_por_tosco >= 0),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.financeiro_lancamentos (
  id              TEXT PRIMARY KEY,
  personagem_nome TEXT NOT NULL CHECK (btrim(personagem_nome) <> ''),
  tipo            TEXT NOT NULL CHECK (tipo IN ('Ganho', 'Perda')),
  valor           NUMERIC(14, 2) NOT NULL CHECK (valor > 0),
  descricao       TEXT NOT NULL DEFAULT '',
  data_operacao   TIMESTAMPTZ NOT NULL DEFAULT now(),
  excluido        BOOLEAN NOT NULL DEFAULT false,
  excluido_em     TIMESTAMPTZ,
  criado_por      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_financeiro_lancamentos_personagem_data
  ON public.financeiro_lancamentos (personagem_nome, data_operacao DESC);

CREATE INDEX IF NOT EXISTS idx_financeiro_lancamentos_excluido
  ON public.financeiro_lancamentos (excluido);

-- ---------- RLS ----------
ALTER TABLE public.financeiro_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financeiro_lancamentos ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.financeiro_config FROM anon;
REVOKE ALL ON public.financeiro_lancamentos FROM anon;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.financeiro_config TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.financeiro_lancamentos TO authenticated;

-- financeiro_config
DROP POLICY IF EXISTS "Leitura config financeiro" ON public.financeiro_config;
CREATE POLICY "Leitura config financeiro" ON public.financeiro_config
  FOR SELECT TO authenticated
  USING ((SELECT hounds_interno.usuario_atual()) IS NOT NULL);

DROP POLICY IF EXISTS "Escrita config financeiro mestre" ON public.financeiro_config;
CREATE POLICY "Escrita config financeiro mestre" ON public.financeiro_config
  FOR ALL TO authenticated
  USING ((SELECT hounds_interno.eh_mestre()))
  WITH CHECK ((SELECT hounds_interno.eh_mestre()));

-- financeiro_lancamentos
DROP POLICY IF EXISTS "Leitura lancamentos financeiro" ON public.financeiro_lancamentos;
CREATE POLICY "Leitura lancamentos financeiro" ON public.financeiro_lancamentos
  FOR SELECT TO authenticated
  USING (
    (SELECT hounds_interno.usuario_atual()) IS NOT NULL
    AND (NOT excluido OR (SELECT hounds_interno.eh_mestre()))
  );

DROP POLICY IF EXISTS "Insercao lancamentos financeiro mestre" ON public.financeiro_lancamentos;
CREATE POLICY "Insercao lancamentos financeiro mestre" ON public.financeiro_lancamentos
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT hounds_interno.eh_mestre()));

DROP POLICY IF EXISTS "Atualizacao lancamentos financeiro mestre" ON public.financeiro_lancamentos;
CREATE POLICY "Atualizacao lancamentos financeiro mestre" ON public.financeiro_lancamentos
  FOR UPDATE TO authenticated
  USING ((SELECT hounds_interno.eh_mestre()))
  WITH CHECK ((SELECT hounds_interno.eh_mestre()));

DROP POLICY IF EXISTS "Exclusao lancamentos financeiro mestre" ON public.financeiro_lancamentos;
CREATE POLICY "Exclusao lancamentos financeiro mestre" ON public.financeiro_lancamentos
  FOR DELETE TO authenticated
  USING ((SELECT hounds_interno.eh_mestre()));

-- ---------- Carga inicial (planilha histórica) ----------
INSERT INTO public.financeiro_config (id, peso_por_tosco)
VALUES ('padrao', 0.0006)
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.financeiro_lancamentos (
  id, personagem_nome, tipo, valor, descricao, data_operacao, excluido, excluido_em, criado_por
) VALUES
  ('fin-sheet-01', 'Gildur', 'Perda', 100,   'Carta para a irmã',                      '2026-07-06T12:00:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-02', 'Gildur', 'Perda', 200,   'Noite no Brevarr com Olam e Família',    '2026-07-06T12:01:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-03', 'Gildur', 'Ganho', 480,   'Venda Heavy mail',                       '2026-07-06T12:02:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-04', 'Gildur', 'Perda', 175,   '1 Poção de Major Healing',               '2026-07-06T12:03:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-05', 'Gildur', 'Perda', 100,   'Doação Templo',                          '2026-07-01T12:00:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-06', 'Vecna',  'Perda', 295,   'Custo de Vida',                          '2026-07-01T12:01:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-07', 'Vecna',  'Ganho', 2080,  'Recompensa Missão',                      '2026-07-01T12:02:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-08', 'Gildur', 'Perda', 1300,  'Dois escudos novos',                     '2026-07-01T12:03:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-09', 'Gildur', 'Perda', 475,   'Custo de Vida',                          '2026-07-01T12:04:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-10', 'Gildur', 'Ganho', 2080,  'Recompensa Missão',                      '2026-07-01T12:05:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-11', 'Gildur', 'Perda', 189,   'Aquamarine na Caneca',                   '2026-06-26T12:00:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-12', 'Jaher',  'Perda', 190,   'Aquamarine Colar',                       '2026-06-26T12:01:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-13', 'Gildur', 'Perda', 100,   'Caneca Barril',                          '2026-06-26T12:02:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-14', 'Thoren', 'Perda', 200,   'Carta a Sera',                           '2026-06-26T12:03:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-15', 'Vane',   'Ganho', 14539, 'Inicial',                                '2026-05-28T12:00:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-16', 'Khor',   'Ganho', 4210,  'Inicial',                                '2026-05-28T12:01:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-17', 'Vecna',  'Ganho', 201,   'Inicial',                                '2026-05-28T12:02:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-18', 'Jaher',  'Ganho', 11065, 'Inicial',                                '2026-05-28T12:03:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-19', 'Thoren', 'Ganho', 20468, 'Inicial',                                '2026-05-28T12:04:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-20', 'Azur',   'Ganho', 10750, 'Inicial',                                '2026-05-28T12:05:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-21', 'Warren', 'Ganho', 8437,  'Inicial',                                '2026-05-28T12:06:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-22', 'Duenne', 'Ganho', 3656,  'Inicial',                                '2026-05-28T12:07:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-23', 'Gildur', 'Ganho', 2294,  'Inicial',                                '2026-05-28T12:08:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-24', 'Vecna',  'Perda', 30,    'Agrado ao Elanor',                       '2026-07-07T23:14:44-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-25', 'Vecna',  'Perda', 280,   'Stealth com Elanor',                     '2026-07-07T23:18:11-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-26', 'Vecna',  'Perda', 150,   'Strongbow com Elanor',                   '2026-07-07T23:23:17-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-27', 'Vecna',  'Perda', 90,    'Ajuste ST no Arco',                      '2026-07-07T23:25:28-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-28', 'Vecna',  'Perda', 150,   'Gesture com Elanor',                     '2026-07-07T23:28:52-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-29', 'Vecna',  'Perda', 150,   'Area Knowledge com Elanor',              '2026-07-07T23:30:44-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-30', 'Tuck',   'Ganho', 15700, 'Inicial',                                '2026-05-28T12:09:00-03:00', false, NULL, 'importacao-planilha'),
  ('fin-sheet-31', 'Vane',   'Perda', 1000,  '',                                       '2026-07-30T19:31:43-03:00', true,  '2026-07-30T19:31:43-03:00', 'importacao-planilha')
ON CONFLICT (id) DO NOTHING;
