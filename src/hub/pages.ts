import type {ComponentType} from 'react';
import {WeaponPage} from './paginas/Arma';
import {WeaponsPage} from './paginas/Armas';
import {ArmorPage} from './paginas/Armadura';
import {ArmorsPage} from './paginas/Armaduras';
import {CinematicPage} from './paginas/Cinematica';
import {CombatPage} from './paginas/Combate';
import {DisadvantagePage} from './paginas/Desvantagem';
import {DisadvantagesPage} from './paginas/Desvantagens';
import {StylePage} from './paginas/Estilo';
import {EventPage} from './paginas/Evento';
import {EventsPage} from './paginas/Eventos';
import {ItemPage} from './paginas/Item';
import {ItemsPage} from './paginas/Itens';
import {LocaisPage} from './paginas/Locais';
import {LocalPage} from './paginas/Local';
import {SpellPage} from './paginas/Magia';
import {SpellsPage} from './paginas/Magias';
import {MapPage} from './paginas/Mapa';
import {MapsPage} from './paginas/Mapas';
import {ImprovementPage} from './paginas/Melhoramento';
import {ImprovementsPage} from './paginas/Melhoramentos';
import {OrgPage} from './paginas/Organizacao';
import {OrgsPage} from './paginas/Organizacoes';
import {CharPage} from './paginas/Personagem';
import {CharsPage} from './paginas/Personagens';
import {SkillPage} from './paginas/Pericia';
import {SkillsPage} from './paginas/Pericias';
import {TechniquePage} from './paginas/Tecnica';
import {UsersPage} from './paginas/Usuarios';
import {AdvantagePage} from './paginas/Vantagem';
import {AdvantagesPage} from './paginas/Vantagens';
import {TabuleiroPage} from './paginas/Tabuleiro';
import {FinanceiroPage} from './paginas/Financeiro';

// Os dados vêm de useHub() (src/hub/data.ts); a rota, daqui. O estado de interface de uma página (busca,
// confirmações, caixas abertas) fica no próprio componente: a casca o remonta a cada item (HubApp.tsx).
export type HubPageProps = {route: Route};

// As páginas do hub já migradas para React, pela chave `page` da rota (js/rotas.js: 'notes', 'note', 'users'…).
// Uma página que não está aqui continua sendo desenhada pelo renderPage de js/app.js, no #pageRoot.
export const PAGES: Partial<Record<string, ComponentType<HubPageProps>>> = {
  users: UsersPage,
  events: EventsPage,
  event: EventPage,
  orgs: OrgsPage,
  org: OrgPage,
  locais: LocaisPage,
  local: LocalPage,
  maps: MapsPage,
  map: MapPage,
  chars: CharsPage,
  char: CharPage,
  spells: SpellsPage,
  spell: SpellPage,
  advs: AdvantagesPage,
  adv: AdvantagePage,
  perks: AdvantagesPage,
  perk: AdvantagePage,
  disadvs: DisadvantagesPage,
  disadv: DisadvantagePage,
  skills: SkillsPage,
  skill: SkillPage,
  combat: CombatPage,
  tech: TechniquePage,
  style: StylePage,
  cinematic: CinematicPage,
  weapons: WeaponsPage,
  weapon: WeaponPage,
  armors: ArmorsPage,
  armor: ArmorPage,
  items: ItemsPage,
  item: ItemPage,
  improvements: ImprovementsPage,
  improvement: ImprovementPage,
  tabuleiro: TabuleiroPage,
  financeiro: FinanceiroPage,
};

// As listas longas de cartões usam a largura da tela (a classe wide do .page-inner), como a ficha que o renderPage de
// js/app.js marca.
export const WIDE_PAGES = new Set(['spells', 'advs', 'perks', 'disadvs', 'skills', 'combat', 'weapons', 'armors', 'items', 'improvements', 'financeiro']);
